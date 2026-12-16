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

export function getHttpTimeoutConfig() {
  const keepAliveTimeout = parseTimeoutMs(process.env.HTTP_KEEP_ALIVE_TIMEOUT_MS, 60_000, 1000);
  const headersTimeout = Math.max(
    keepAliveTimeout + 1000,
    parseTimeoutMs(process.env.HTTP_HEADERS_TIMEOUT_MS, 65_000, 2000)
  );
  const requestTimeout = parseTimeoutMs(process.env.HTTP_REQUEST_TIMEOUT_MS, 300_000, 5000);
  const socketTimeout = parseTimeoutMs(process.env.HTTP_SOCKET_TIMEOUT_MS, 300_000, 5000);
  const uploadTimeoutMs = parseTimeoutMs(process.env.HTTP_UPLOAD_TIMEOUT_MS, 3_600_000, 30_000);
  const mediaJobTimeoutMs = parseTimeoutMs(process.env.HTTP_MEDIA_JOB_TIMEOUT_MS, 1_800_000, 30_000);
  return {
    keepAliveTimeout,
    headersTimeout,
    requestTimeout,
    socketTimeout,
    uploadTimeoutMs,
    mediaJobTimeoutMs
  };
}

export function configureServerTimeouts(httpServer: any) {
  const cfg = getHttpTimeoutConfig();
  httpServer.keepAliveTimeout = cfg.keepAliveTimeout;
  httpServer.headersTimeout = cfg.headersTimeout;
  httpServer.requestTimeout = cfg.requestTimeout;
  httpServer.setTimeout(cfg.socketTimeout);
  return cfg;
}

function isExtendedMediaStreamRoute(urlPath: string): boolean {
  return (
    STREAMING_UPLOAD_PATHS.has(urlPath) ||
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

  // Apply scoped extended timeouts ONLY to large media uploads, streams, SSE, and long media jobs
  expressApp.use((req: any, res: any, next: any) => {
    const cfg = getHttpTimeoutConfig();
    const urlPath = String(req.path || req.url || '').split('?')[0];
    if (isExtendedMediaStreamRoute(urlPath)) {
      if (typeof req.setTimeout === 'function') req.setTimeout(cfg.uploadTimeoutMs);
      if (typeof res.setTimeout === 'function') res.setTimeout(cfg.uploadTimeoutMs);
    } else if (isLongMediaJobRoute(urlPath)) {
      if (typeof req.setTimeout === 'function') req.setTimeout(cfg.mediaJobTimeoutMs);
      if (typeof res.setTimeout === 'function') res.setTimeout(cfg.mediaJobTimeoutMs);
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

  configureApp(app);

  const wsHub = app.get(WsHubService);
  const httpServer = app.getHttpServer();
  // Safe bounded HTTP timeouts globally; streaming upload & media routes use per-request extended timeouts
  configureServerTimeouts(httpServer);
  wsHub.attachToServer(httpServer);

  const port = Number(process.env.PORT) || 3456;
  await app.listen(port);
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
