import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import * as express from 'express';
import * as path from 'path';
import { AppModule } from './app.module';
import { BrowserService } from './browser/browser.service';
import { WsHubService } from './events/ws-hub.service';
import { TranslationService } from './translation/translation.service';
import { WorkforceService } from './workforce/workforce.service';
import { getStudioAuthToken } from './security/security.config';
import { createProtectedOutputsHandler, createSecurityMiddleware } from './security/security.middleware';
import { SafeExceptionFilter } from './security/safe-exception.filter';
import { sanitizeJobForClient } from './security/path-safety';

const STREAMING_UPLOAD_PATHS = new Set([
  '/api/jobs/upload-stream',
  '/api/jobs/upload-video-only',
  '/api/jobs/novel-upload-preview'
]);

function parseTimeoutMs(raw: string | undefined, fallback: number, min = 1000): number {
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
}

/**
 * HTTP Timeout Policy:
 * - headersTimeout (default 65s): bounds slow-header (Slowloris) attacks globally.
 * - keepAliveTimeout (default 60s): bounds idle keep-alive sockets (< headersTimeout).
 * - serverRequestTimeout (= max(requestTimeout, uploadTimeoutMs, mediaJobTimeoutMs)):
 *   bounds Node.js server-level requestTimeout so legitimate multi-GB streaming uploads
 *   are not killed at 5 minutes while still maintaining a strict non-zero global ceiling.
 * - Streaming upload routes:
 *   - socket idle timeout = uploadIdleTimeoutMs (default 2m) to drop stalled uploads and trigger temp-file cleanup.
 *   - wall-clock total deadline = uploadTimeoutMs (default 1h).
 * - Long media job routes: wall-clock + socket timeout = mediaJobTimeoutMs (default 30m).
 * - Extended media/SSE response routes: socket timeout = uploadTimeoutMs (default 1h).
 * - All standard API routes:
 *   - wall-clock deadline = requestTimeout (default 5m) enforced in route middleware.
 *   - socket idle timeout = socketTimeout (default 5m).
 */
export function getHttpTimeoutConfig() {
  const keepAliveTimeout = parseTimeoutMs(process.env.HTTP_KEEP_ALIVE_TIMEOUT_MS, 60_000, 1000);
  const headersTimeout = Math.max(
    keepAliveTimeout + 1000,
    parseTimeoutMs(process.env.HTTP_HEADERS_TIMEOUT_MS, 65_000, 2000)
  );
  const requestTimeout = parseTimeoutMs(process.env.HTTP_REQUEST_TIMEOUT_MS, 300_000, 500);
  const socketTimeout = parseTimeoutMs(process.env.HTTP_SOCKET_TIMEOUT_MS, 300_000, 500);
  const uploadTimeoutMs = parseTimeoutMs(process.env.HTTP_UPLOAD_TIMEOUT_MS, 3_600_000, 1000);
  const uploadIdleTimeoutMs = Math.min(
    uploadTimeoutMs,
    parseTimeoutMs(process.env.HTTP_UPLOAD_IDLE_TIMEOUT_MS, 120_000, 250)
  );
  const mediaJobTimeoutMs = parseTimeoutMs(process.env.HTTP_MEDIA_JOB_TIMEOUT_MS, 1_800_000, 1000);
  const serverRequestTimeout = Math.max(requestTimeout, uploadTimeoutMs, mediaJobTimeoutMs);
  return {
    keepAliveTimeout,
    headersTimeout,
    requestTimeout,
    serverRequestTimeout,
    socketTimeout,
    uploadTimeoutMs,
    uploadIdleTimeoutMs,
    mediaJobTimeoutMs
  };
}

export function configureServerTimeouts(httpServer: any) {
  const cfg = getHttpTimeoutConfig();
  httpServer.keepAliveTimeout = cfg.keepAliveTimeout;
  httpServer.headersTimeout = cfg.headersTimeout;
  // Server-level requestTimeout must accommodate configured upload/media ceilings
  // while standard API routes enforce the stricter cfg.requestTimeout in middleware.
  httpServer.requestTimeout = cfg.serverRequestTimeout;
  httpServer.setTimeout(cfg.socketTimeout);
  return cfg;
}

function isStreamingUploadRoute(urlPath: string): boolean {
  return STREAMING_UPLOAD_PATHS.has(urlPath);
}

function isExtendedMediaStreamRoute(urlPath: string): boolean {
  return (
    urlPath.endsWith('/video-stream') ||
    urlPath.endsWith('/sfx-audio') ||
    urlPath.endsWith('/download-video') ||
    urlPath.startsWith('/outputs/') ||
    urlPath === '/v1/chat/completions'
  );
}

function isLongMediaJobRoute(urlPath: string): boolean {
  return (
    urlPath.endsWith('/mux-video') ||
    urlPath.endsWith('/export-reel') ||
    urlPath.endsWith('/export-parts') ||
    urlPath === '/api/jobs/novel-export-video' ||
    urlPath.endsWith('/align-voice') ||
    urlPath.endsWith('/clone-voices')
  );
}

export function configureApp(app: INestApplication) {
  const expressApp = app.getHttpAdapter().getInstance();

  // Security middleware: trusted CORS, rate limiting, security headers, and token/session auth
  expressApp.use(createSecurityMiddleware());

  // Apply route-scoped socket inactivity & total wall-clock request timeouts
  expressApp.use((req: any, res: any, next: any) => {
    const cfg = getHttpTimeoutConfig();
    const urlPath = String(req.path || req.url || '').split('?')[0];
    let wallClockTimer: ReturnType<typeof setTimeout> | null = null;

    const clearWallClockTimer = () => {
      if (wallClockTimer !== null) {
        clearTimeout(wallClockTimer);
        wallClockTimer = null;
      }
    };

    const armWallClockDeadline = (timeoutMs: number, isUpload: boolean) => {
      wallClockTimer = setTimeout(() => {
        wallClockTimer = null;
        if (res.writableEnded || res.destroyed) return;
        if (isUpload) {
          // Notify streaming upload handler so temp files & concurrency slots are cleaned up
          if (typeof req.emit === 'function') {
            req.emit('timeout');
          }
          if (!res.headersSent) {
            res.setHeader('Connection', 'close');
          }
          return;
        }
        if (!res.headersSent) {
          res.setHeader('Connection', 'close');
          res.status(408).json({
            statusCode: 408,
            error: 'Request Timeout',
            message: 'Request exceeded maximum allowed duration'
          });
        } else if (!res.writableEnded) {
          res.end();
        }
        if (!req.complete && typeof req.destroy === 'function') {
          req.destroy();
        }
      }, timeoutMs);
      if (typeof wallClockTimer.unref === 'function') {
        wallClockTimer.unref();
      }
    };

    res.once('finish', clearWallClockTimer);
    res.once('close', clearWallClockTimer);

    if (isStreamingUploadRoute(urlPath)) {
      // Protect against stalled uploads via uploadIdleTimeoutMs while allowing
      // active multi-GB uploads to run up to uploadTimeoutMs.
      if (typeof req.setTimeout === 'function') req.setTimeout(cfg.uploadIdleTimeoutMs);
      armWallClockDeadline(cfg.uploadTimeoutMs, true);
    } else if (isExtendedMediaStreamRoute(urlPath)) {
      if (typeof req.setTimeout === 'function') req.setTimeout(cfg.uploadTimeoutMs);
      if (typeof res.setTimeout === 'function') res.setTimeout(cfg.uploadTimeoutMs);
    } else if (isLongMediaJobRoute(urlPath)) {
      if (typeof req.setTimeout === 'function') req.setTimeout(cfg.mediaJobTimeoutMs);
      if (typeof res.setTimeout === 'function') res.setTimeout(cfg.mediaJobTimeoutMs);
      armWallClockDeadline(cfg.mediaJobTimeoutMs, false);
    } else {
      if (typeof req.setTimeout === 'function') req.setTimeout(cfg.socketTimeout);
      if (typeof res.setTimeout === 'function') res.setTimeout(cfg.socketTimeout);
      armWallClockDeadline(cfg.requestTimeout, false);
    }
    return next();
  });

  // Only parse JSON/urlencoded when NOT streaming a binary upload
  expressApp.use((req: any, res: any, next: any) => {
    if (STREAMING_UPLOAD_PATHS.has(req.path)) {
      return next();
    }
    express.json({ limit: '50mb' })(req, res, next);
  });

  app.useGlobalFilters(new SafeExceptionFilter());

  const rootDir = path.resolve(__dirname, '..', '..');
  const outputsDir = path.join(rootDir, 'data', 'outputs');
  expressApp.use('/outputs', createProtectedOutputsHandler(outputsDir));

  const wsHub = app.get(WsHubService);
  const browserService = app.get(BrowserService);
  const translationService = app.get(TranslationService);
  const workforceService = app.get(WorkforceService);

  wsHub.onClientConnected = (socket) => {
    wsHub.sendToSocket(socket, {
      type: 'init',
      payload: {
        browser: browserService.getStatus(),
        languages: translationService.getLanguages(),
        jobs: translationService.getAllJobs().map((j: any) => sanitizeJobForClient(j)),
        logs: wsHub.getLogs(),
        workforce: workforceService.getSnapshot()
      }
    });
  };
}

async function bootstrap() {
  // Ensure auth token is initialized (stored with 0600 permissions in backend/data/.studio_token)
  getStudioAuthToken();

  const app = await NestFactory.create(AppModule, {
    bodyParser: false
  });

  app.enableShutdownHooks();
  configureApp(app);

  const wsHub = app.get(WsHubService);
  const httpServer = app.getHttpServer();
  // Safe bounded HTTP timeouts globally; streaming upload & media routes use per-request extended timeouts
  configureServerTimeouts(httpServer);
  wsHub.attachToServer(httpServer);

  const port = Number(process.env.PORT) || 3456;
  await app.listen(port, process.env.STUDIO_BIND_HOST || '127.0.0.1');
  console.log(`\n=============================================================`);
  console.log(`🚀 NestJS Gemini Router Backend running on http://localhost:${port}`);
  console.log(`🔌 OpenAI API Router    : http://localhost:${port}/v1/chat/completions`);
  console.log(`✨ Gemini API Router    : http://localhost:${port}/v1beta/models/gemini-pro:generateContent`);
  console.log(`🔒 Security             : Strict CORS + Token/Session Auth active for remote/tunnel traffic`);
  console.log(`=============================================================\n`);
}

if (require.main === module) {
  bootstrap();
}
