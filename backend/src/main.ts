import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import * as express from 'express';
import * as path from 'path';
import { AppModule } from './app.module';
import { BrowserService } from './browser/browser.service';
import { WsHubService } from './events/ws-hub.service';
import { TranslationService } from './translation/translation.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    bodyParser: false
  });

  app.enableCors({
    origin: '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    allowedHeaders: '*'
  });

  const expressApp = app.getHttpAdapter().getInstance();

  // Only parse JSON/urlencoded when NOT streaming a binary upload
  expressApp.use((req: any, res: any, next: any) => {
    if (req.path === '/api/jobs/upload-stream' || req.path === '/api/jobs/novel-upload-preview') {
      return next();
    }
    express.json({ limit: '50mb' })(req, res, next);
  });

  const rootDir = path.resolve(__dirname, '..', '..');
  expressApp.use('/outputs', express.static(path.join(rootDir, 'data', 'outputs')));

  const wsHub = app.get(WsHubService);
  const browserService = app.get(BrowserService);
  const translationService = app.get(TranslationService);

  const httpServer = app.getHttpServer();
  // Disable Node's default 5-minute requestTimeout so long video / VoxCPM2 renders never abort
  httpServer.requestTimeout = 0;
  httpServer.headersTimeout = 0;
  httpServer.setTimeout(0);
  wsHub.attachToServer(httpServer);

  wsHub.onClientConnected = (socket) => {
    wsHub.sendToSocket(socket, {
      type: 'init',
      payload: {
        browser: browserService.getStatus(),
        languages: translationService.getLanguages(),
        jobs: translationService.getAllJobs(),
        logs: wsHub.getLogs()
      }
    });
  };

  const port = Number(process.env.PORT) || 3456;
  await app.listen(port);
  console.log(`\n=============================================================`);
  console.log(`🚀 NestJS Gemini Router Backend running on http://localhost:${port}`);
  console.log(`🔌 OpenAI API Router    : http://localhost:${port}/v1/chat/completions`);
  console.log(`✨ Gemini API Router    : http://localhost:${port}/v1beta/models/gemini-pro:generateContent`);
  console.log(`=============================================================\n`);
}

bootstrap();

