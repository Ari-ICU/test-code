import './assert-isolated';
import 'reflect-metadata';
import * as assert from 'assert';
import * as http from 'http';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { TranslationService } from '../src/translation/translation.service';
import { resetCachedAuthConfig } from '../src/security/security.config';
import { resetRateLimitsForTest } from '../src/security/security.middleware';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { isProjectDevProcess } = require('../../scripts/dev');

function httpRequest(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string>,
  body?: string
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks)
          });
        });
      }
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function runPhase6Tests() {
  const TEST_TOKEN = 'phase6-low-priority-token-1234567890';
  process.env.STUDIO_AUTH_TOKEN = TEST_TOKEN;
  process.env.STUDIO_REQUIRE_AUTH_LOCAL = 'true';
  process.env.STUDIO_DISABLE_RATE_LIMIT = 'true';
  process.env.STUDIO_PERSIST_SESSIONS = 'false';
  resetCachedAuthConfig();
  resetRateLimitsForTest();

  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  ✔ ${msg}`);
  };

  console.log('\n[Phase 6 Tests: L-01 Safe Dev Ports, L-02 POST /api/tts]');

  // =========================================================================
  // L-01: Safer Dev Port Identification
  // =========================================================================
  {
    const repoRoot = path.resolve(__dirname, '..', '..');
    assert.strictEqual(
      isProjectDevProcess(
        {
          pid: 12345,
          port: 3456,
          command: 'node',
          args: 'node ./node_modules/.bin/ts-node -T src/main.ts',
          cwd: path.join(repoRoot, 'backend')
        },
        repoRoot
      ),
      true,
      'Must identify repo NestJS backend dev process'
    );
    assert.strictEqual(
      isProjectDevProcess(
        {
          pid: 12346,
          port: 3000,
          command: 'node',
          args: 'node ./node_modules/.bin/next dev -p 3000',
          cwd: path.join(repoRoot, 'frontend')
        },
        repoRoot
      ),
      true,
      'Must identify repo Next.js frontend dev process'
    );
    assert.strictEqual(
      isProjectDevProcess(
        {
          pid: 20001,
          port: 3000,
          command: 'python3',
          args: 'python3 -m http.server 3000',
          cwd: '/tmp'
        },
        repoRoot
      ),
      false,
      'Must NEVER identify unrelated python process as project dev process'
    );
    assert.strictEqual(
      isProjectDevProcess(
        {
          pid: 20002,
          port: 3000,
          command: 'node',
          args: 'node ./node_modules/.bin/next dev -p 3000',
          cwd: '/Users/someone/other-project/frontend'
        },
        repoRoot
      ),
      false,
      'Must NEVER identify another repository Next.js app as this project'
    );
    pass('L-01: Dev port manager accurately identifies project dev servers and protects unrelated processes');
  }

  // =========================================================================
  // L-02: POST /api/tts with JSON Body & Input Validation
  // =========================================================================
  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error'] });
  configureApp(app);
  const ts = app.get(TranslationService);
  const fakeMp3 = Buffer.from('ID3FAKE_MP3_AUDIO_BYTES');
  let capturedTtsCall: any = null;
  (ts as any).synthesizeTtsAudio = async (text: string, lang: string, opts: any) => {
    capturedTtsCall = { text, lang, opts };
    return fakeMp3;
  };

  const httpServer = app.getHttpServer();
  await app.listen(0, '127.0.0.1');
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };

  try {
    // 1. Valid POST /api/tts with JSON body
    const okRes = await httpRequest(
      port,
      'POST',
      '/api/tts',
      { ...authHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({ text: 'សួស្តី វ៉ាង លីន', lang: 'km', gender: 'male', engine: 'edge' })
    );
    assert.strictEqual(okRes.status, 200, `Expected 200, got ${okRes.status}`);
    assert.strictEqual(okRes.headers['content-type'], 'audio/mpeg');
    assert.ok(okRes.body.equals(fakeMp3));
    assert.strictEqual(capturedTtsCall.text, 'សួស្តី វ៉ាង លីន');
    assert.strictEqual(capturedTtsCall.lang, 'km');
    pass('L-02: POST /api/tts synthesizes audio from JSON body without exposing text in URL');

    // 2. Input validation (empty, non-string, oversized, invalid gender/engine/jobId)
    for (const badBody of [
      { text: '' },
      { text: 12345 },
      { text: 'a'.repeat(2001) },
      { text: 'សួស្តី', gender: 'robot' },
      { text: 'សួស្តី', engine: 'unknown_engine' },
      { text: 'សួស្តី', jobId: '../escape' }
    ]) {
      const badRes = await httpRequest(
        port,
        'POST',
        '/api/tts',
        { ...authHeaders, 'Content-Type': 'application/json' },
        JSON.stringify(badBody)
      );
      assert.strictEqual(badRes.status, 400, `Expected 400 for ${JSON.stringify(badBody)}, got ${badRes.status}`);
    }
    pass('L-02: POST /api/tts validates text type, length, gender, engine, and jobId strictly');

    // 3. Deprecated GET migration compatibility + opt-out flag
    const legacyGet = await httpRequest(
      port,
      'GET',
      `/api/tts?text=${encodeURIComponent('សួស្តី')}&lang=km`,
      authHeaders
    );
    assert.strictEqual(legacyGet.status, 200);
    assert.strictEqual(legacyGet.headers['deprecation'], 'true');

    process.env.ALLOW_LEGACY_GET_TTS = 'false';
    const disabledGet = await httpRequest(
      port,
      'GET',
      `/api/tts?text=${encodeURIComponent('សួស្តី')}&lang=km`,
      authHeaders
    );
    assert.strictEqual(disabledGet.status, 400);
    delete process.env.ALLOW_LEGACY_GET_TTS;
    pass('L-02: Legacy GET /api/tts marks Deprecation header and can be disabled via ALLOW_LEGACY_GET_TTS=false');

    console.log(`\n✅ ALL ${passed} PHASE 6 TESTS PASSED!\n`);
  } finally {
    delete process.env.ALLOW_LEGACY_GET_TTS;
    await app.close();
  }
}

runPhase6Tests().catch((err) => {
  console.error('\n❌ PHASE 6 TESTS FAILED:', err);
  process.exit(1);
});
