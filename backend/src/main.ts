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

export function configureApp(app: INestApplication) {
  const expressApp = app.getHttpAdapter().getInstance();

  // Security middleware: trusted CORS, rate limiting, security headers, and token/session auth
  expressApp.use(createSecurityMiddleware());

  // Only parse JSON/urlencoded when NOT streaming a binary upload
  expressApp.use((req: any, res: any, next: any) => {
    if (
      req.path === '/api/jobs/upload-stream' ||
      req.path === '/api/jobs/upload-video-only' ||
      req.path === '/api/jobs/novel-upload-preview'
    ) {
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
  // Disable Node's default 5-minute requestTimeout so long video / VoxCPM2 renders never abort
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 0;
  httpServer.setTimeout(0);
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
