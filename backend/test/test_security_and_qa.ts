import './assert-isolated';
import 'reflect-metadata';
import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { WsHubService } from '../src/events/ws-hub.service';
import { TranslationService } from '../src/translation/translation.service';
import { resetCachedAuthConfig } from '../src/security/security.config';
import { resetRateLimitsForTest } from '../src/security/security.middleware';
import { parseByteRangeHeader } from '../src/security/media-streamer';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  parseSubtitles,
  formatCuesToSrt,
  formatCuesToVtt,
  validateSrtContent,
  validateVttContent
} = require('../src/engine/subtitleParser');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { detectTranslationIssues, isSoundEffectCue } = require('../src/engine/khmerUtils');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  autoRepairCuesForExport,
  analyzeWavClipping,
  validateAudioSegments,
  runFullQualityControl
} = require('../src/engine/qualityControl');

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function httpRequest(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string> = {},
  body?: string | Buffer
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers
      },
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
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

function rawWsUpgrade(
  port: number,
  reqPath: string,
  extraHeaders: Record<string, string> = {}
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      const lines = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version: 13',
        ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
        '',
        ''
      ];
      socket.write(lines.join('\r\n'));
    });
    let resp = '';
    socket.on('data', (chunk) => {
      resp += chunk.toString('utf8');
      if (resp.includes('\r\n\r\n')) {
        socket.destroy();
        resolve(resp.split('\r\n')[0]);
      }
    });
    socket.on('error', reject);
  });
}

async function runAllTests() {
  const TEST_TOKEN = 'test-studio-secret-token-9876543210';
  process.env.STUDIO_AUTH_TOKEN = TEST_TOKEN;
  process.env.STUDIO_REQUIRE_AUTH_LOCAL = 'true';
  process.env.STUDIO_DISABLE_RATE_LIMIT = 'true';
  process.env.ALLOWED_ORIGINS = 'https://trusted.donghua.test';
  resetCachedAuthConfig();
  resetRateLimitsForTest();

  const rootDir = path.resolve(__dirname, '..', '..');
  const uploadsDir = path.join(rootDir, 'data', 'uploads');
  const outputsDir = path.join(rootDir, 'data', 'outputs');
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(outputsDir, { recursive: true });

  // Create real fixture media files via ffmpeg
  const fixtureId = `qa_fixture_${Date.now()}`;
  const sampleVideoPath = path.join(uploadsDir, `${fixtureId}.mp4`);
  const emptyVideoPath = path.join(uploadsDir, `${fixtureId}_empty.mp4`);
  const sampleWavPath = path.join(uploadsDir, `${fixtureId}.wav`);
  const corruptWavPath = path.join(uploadsDir, `${fixtureId}_corrupt.wav`);
  const sampleSrtOutPath = path.join(outputsDir, `${fixtureId}.km.srt`);
  const symlinkEscapePath = path.join(outputsDir, `${fixtureId}_escape_link.txt`);

  execFileSync('ffmpeg', [
    '-y',
    '-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x180:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k',
    sampleVideoPath
  ], { stdio: 'ignore' });

  execFileSync('ffmpeg', [
    '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=24000',
    '-af', 'volume=0.3',
    '-c:a', 'pcm_s16le',
    sampleWavPath
  ], { stdio: 'ignore' });

  fs.writeFileSync(emptyVideoPath, Buffer.alloc(0));
  fs.writeFileSync(corruptWavPath, Buffer.from('NOT_A_WAV_FILE_AT_ALL_000000000000000000000000000000'));
  fs.writeFileSync(
    sampleSrtOutPath,
    '1\n00:00:00,500 --> 00:00:01,800\nវ៉ាង លីន ប្រយ័ត្នផង!\n',
    'utf8'
  );
  try {
    fs.symlinkSync('/etc/hosts', symlinkEscapePath);
  } catch (_) {}

  const videoBytes = fs.readFileSync(sampleVideoPath);
  const videoSize = videoBytes.length;
  assert.ok(videoSize > 2048, 'Fixture MP4 should be > 2KB');

  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    logger: ['error']
  });
  configureApp(app);

  const wsHub = app.get(WsHubService);
  const httpServer = app.getHttpServer();
  wsHub.attachToServer(httpServer);

  await app.listen(0, '127.0.0.1');
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  assert.ok(port > 0, 'Test server should bind to ephemeral port');

  const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
  let passedCount = 0;
  const pass = (name: string) => {
    passedCount++;
    console.log(`  ✔ ${name}`);
  };

  try {
    console.log('\n[1/5] Running Phase 1 Security Tests...');

    // Public health & auth status
    const healthRes = await httpRequest(port, 'GET', '/api/health');
    assert.strictEqual(healthRes.status, 200);
    pass('GET /api/health returns 200 without auth');

    const statusUnauth = await httpRequest(port, 'GET', '/api/auth/status');
    assert.strictEqual(statusUnauth.status, 200);
    assert.strictEqual(JSON.parse(statusUnauth.body.toString()).authenticated, false);
    pass('GET /api/auth/status reports unauthenticated when no credentials sent');

    // Reject unauthenticated API, browser, accounts, router, outputs
    for (const ep of [
      '/api/jobs',
      '/api/accounts',
      '/api/browser/status',
      '/api/browser/screenshot',
      `/outputs/${fixtureId}.km.srt`
    ]) {
      const r = await httpRequest(port, 'GET', ep);
      assert.strictEqual(r.status, 401, `Expected 401 for unauthenticated ${ep}, got ${r.status}`);
    }
    pass('Unauthorized API, browser, accounts, and /outputs requests are rejected (401)');

    const routerUnauth = await httpRequest(
      port,
      'POST',
      '/v1/chat/completions',
      { 'Content-Type': 'application/json' },
      JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] })
    );
    assert.strictEqual(routerUnauth.status, 401);
    pass('Unauthorized OpenAI router request is rejected (401)');

    // CORS enforcement
    const untrustedCors = await httpRequest(port, 'GET', '/api/health', {
      Origin: 'https://evil-attacker.example'
    });
    assert.strictEqual(untrustedCors.status, 403);
    assert.strictEqual(untrustedCors.headers['access-control-allow-origin'], undefined);
    pass('Untrusted CORS origin is rejected (403) with no wildcard header');

    const trustedCors = await httpRequest(port, 'GET', '/api/health', {
      Origin: 'https://trusted.donghua.test'
    });
    assert.strictEqual(trustedCors.status, 200);
    assert.strictEqual(trustedCors.headers['access-control-allow-origin'], 'https://trusted.donghua.test');
    pass('Trusted CORS origin is allowed and echoed cleanly');

    // Login & session cookie flow
    const badLogin = await httpRequest(
      port,
      'POST',
      '/api/auth/login',
      { 'Content-Type': 'application/json' },
      JSON.stringify({ token: 'wrong-token' })
    );
    assert.strictEqual(badLogin.status, 401);

    const goodLogin = await httpRequest(
      port,
      'POST',
      '/api/auth/login',
      { 'Content-Type': 'application/json' },
      JSON.stringify({ token: TEST_TOKEN })
    );
    assert.strictEqual(goodLogin.status, 200);
    const setCookie = goodLogin.headers['set-cookie']?.[0] || '';
    assert.ok(setCookie.includes('studio_session=') && setCookie.includes('HttpOnly'), 'Session cookie must be HttpOnly');
    const cookieHeader = setCookie.split(';')[0];

    const authedWithCookie = await httpRequest(port, 'GET', '/api/jobs', { Cookie: cookieHeader });
    assert.strictEqual(authedWithCookie.status, 200);
    pass('Session login issues HttpOnly cookie and authenticates API requests');

    // Query-string tokens must NOT be accepted (prevent URL/log token exposure)
    const queryTokenRes = await httpRequest(port, 'GET', `/api/jobs?token=${TEST_TOKEN}`);
    assert.strictEqual(queryTokenRes.status, 401, 'Query-string ?token= must be rejected (401)');
    pass('Query-string ?token= authentication is rejected to prevent URL/log secret exposure');

    // WebSocket auth & origin check (cookie or header auth, never query-string token)
    const wsUnauth = await rawWsUpgrade(port, '/');
    assert.ok(wsUnauth.includes('401'), `Expected 401 on unauth WS upgrade, got: ${wsUnauth}`);
    const wsQueryTok = await rawWsUpgrade(port, `/?token=${TEST_TOKEN}`);
    assert.ok(wsQueryTok.includes('401'), `Expected 401 on query-token WS upgrade, got: ${wsQueryTok}`);
    const wsBadOrigin = await rawWsUpgrade(port, '/', {
      Cookie: cookieHeader,
      Origin: 'https://evil.example'
    });
    assert.ok(wsBadOrigin.includes('403'), `Expected 403 on untrusted WS origin, got: ${wsBadOrigin}`);
    const wsOk = await rawWsUpgrade(port, '/', { Cookie: cookieHeader });
    assert.ok(wsOk.includes('101'), `Expected 101 on valid cookie WS upgrade, got: ${wsOk}`);
    pass('WebSocket upgrade enforces HttpOnly session cookie/header auth and trusted origin');

    // Cloudflare Tunnel remote enforcement & loopback-only pick-folder check
    process.env.STUDIO_REQUIRE_AUTH_LOCAL = 'false';
    const cfUnauth = await httpRequest(port, 'GET', '/api/jobs', {
      'CF-Connecting-IP': '203.0.113.55',
      'CF-Ray': '8a1b2c3d4e5f-SIN'
    });
    assert.strictEqual(cfUnauth.status, 401, 'Cloudflare Tunnel traffic must require auth even when local dev bypass is on');
    const cfPickFolder = await httpRequest(port, 'POST', '/api/jobs/pick-folder', {
      ...authHeaders,
      'CF-Connecting-IP': '203.0.113.55',
      'CF-Ray': '8a1b2c3d4e5f-SIN'
    });
    assert.strictEqual(cfPickFolder.status, 403, 'Host OS folder picker must be forbidden over Cloudflare Tunnel');
    process.env.STUDIO_REQUIRE_AUTH_LOCAL = 'true';
    pass('Cloudflare Tunnel requests always require auth and block host OS folder picker (403)');

    // Rate limiting + proxy header spoofing prevention
    process.env.STUDIO_DISABLE_RATE_LIMIT = 'false';
    resetRateLimitsForTest();
    let hit429 = false;
    let retryAfterHeader: string | undefined;
    for (let i = 0; i < 25; i++) {
      const rlRes = await httpRequest(
        port,
        'POST',
        '/api/auth/login',
        {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `198.51.100.${i + 1}`,
          'CF-Connecting-IP': `198.51.100.${i + 1}`
        },
        JSON.stringify({ token: 'wrong-token' })
      );
      if (rlRes.status === 429) {
        hit429 = true;
        retryAfterHeader = String(rlRes.headers['retry-after'] || '');
        break;
      }
    }
    process.env.STUDIO_DISABLE_RATE_LIMIT = 'true';
    resetRateLimitsForTest();
    assert.strictEqual(hit429, true, 'Rate limiter must enforce 429 even when client spoofs X-Forwarded-For/CF-Connecting-IP');
    assert.ok(Number(retryAfterHeader) >= 1, '429 response must include valid Retry-After header');
    pass('Rate limiter enforces 429 + Retry-After and resists spoofed proxy headers');

    // Path traversal & symlink escape protection
    const traversalLocal = await httpRequest(
      port,
      'POST',
      '/api/jobs/local-path',
      { ...authHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({ filePath: '/etc/passwd' })
    );
    assert.strictEqual(traversalLocal.status, 403);
    assert.ok(!traversalLocal.body.toString().includes('/Users/'), 'Error must not leak host paths');

    const traversalOutput = await httpRequest(port, 'GET', '/outputs/..%2F..%2Fetc%2Fpasswd', authHeaders);
    assert.ok(traversalOutput.status === 400 || traversalOutput.status === 403);

    const symlinkResp = await httpRequest(port, 'GET', `/outputs/${fixtureId}_escape_link.txt`, authHeaders);
    assert.strictEqual(symlinkResp.status, 403, 'Symlink escape outside outputsDir must be blocked');

    const validOutput = await httpRequest(port, 'GET', `/outputs/${fixtureId}.km.srt`, authHeaders);
    assert.strictEqual(validOutput.status, 200);
    pass('Path traversal and symlink escape attempts are blocked; authorized output download succeeds');

    // Invalid job ID rejection
    const badJobIdRes = await httpRequest(port, 'GET', '/api/jobs/bad$id!traverse', authHeaders);
    assert.strictEqual(badJobIdRes.status, 400);
    pass('Invalid job IDs are rejected (400)');

    // Create a real job via load-with-srt (also tests Phase 6 workflow)
    console.log('\n[2/5] Running Phase 2 Video Streaming & Range Tests...');
    const loadRes = await httpRequest(
      port,
      'POST',
      '/api/jobs/load-with-srt',
      { ...authHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({
        filePath: sampleVideoPath,
        fileName: `${fixtureId}.mp4`,
        srtPath: sampleSrtOutPath,
        targetLanguage: 'km'
      })
    );
    assert.strictEqual(loadRes.status, 201, `load-with-srt failed: ${loadRes.body.toString()}`);
    const loadedJob = JSON.parse(loadRes.body.toString());
    const jobId = loadedJob.jobId;
    assert.ok(jobId);

    // Ensure GET /api/jobs/:jobId does not leak raw filePath
    const jobDetailRes = await httpRequest(port, 'GET', `/api/jobs/${jobId}`, authHeaders);
    assert.strictEqual(jobDetailRes.status, 200);
    const jobDetail = JSON.parse(jobDetailRes.body.toString());
    assert.strictEqual(jobDetail.filePath, undefined, 'Job API must not expose raw local filePath');
    pass('GET /api/jobs/:jobId sanitizes internal host file paths');

    // Unauthorized video stream rejected
    const unauthStream = await httpRequest(port, 'GET', `/api/jobs/${jobId}/video-stream`);
    assert.strictEqual(unauthStream.status, 401);
    pass('Unauthorized video-stream request is rejected (401)');

    // Full video stream (200)
    const fullVideo = await httpRequest(port, 'GET', `/api/jobs/${jobId}/video-stream`, authHeaders);
    assert.strictEqual(fullVideo.status, 200);
    assert.strictEqual(fullVideo.headers['accept-ranges'], 'bytes');
    assert.strictEqual(fullVideo.headers['content-type'], 'video/mp4');
    assert.strictEqual(Number(fullVideo.headers['content-length']), videoSize);
    assert.ok(fullVideo.body.equals(videoBytes), 'Full video stream bytes must match source file');
    pass('Full video stream returns 200 with exact Content-Length, Content-Type, and bytes');

    // HEAD request
    const headVideo = await httpRequest(port, 'HEAD', `/api/jobs/${jobId}/video-stream`, authHeaders);
    assert.strictEqual(headVideo.status, 200);
    assert.strictEqual(Number(headVideo.headers['content-length']), videoSize);
    assert.strictEqual(headVideo.body.length, 0);
    pass('HEAD video-stream returns 200 with headers and empty body');

    // Normal Range request (206)
    const rangeNormal = await httpRequest(port, 'GET', `/api/jobs/${jobId}/video-stream`, {
      ...authHeaders,
      Range: 'bytes=0-1023'
    });
    assert.strictEqual(rangeNormal.status, 206);
    assert.strictEqual(rangeNormal.headers['content-range'], `bytes 0-1023/${videoSize}`);
    assert.strictEqual(Number(rangeNormal.headers['content-length']), 1024);
    assert.ok(rangeNormal.body.equals(videoBytes.subarray(0, 1024)));
    pass('Normal byte Range (bytes=0-1023) returns 206 with exact slice');

    // Open-ended Range request (206)
    const rangeOpen = await httpRequest(port, 'GET', `/api/jobs/${jobId}/video-stream`, {
      ...authHeaders,
      Range: 'bytes=1024-'
    });
    assert.strictEqual(rangeOpen.status, 206);
    assert.strictEqual(rangeOpen.headers['content-range'], `bytes 1024-${videoSize - 1}/${videoSize}`);
    assert.ok(rangeOpen.body.equals(videoBytes.subarray(1024)));
    pass('Open-ended byte Range (bytes=1024-) returns 206 with exact slice');

    // Suffix Range request (206)
    const rangeSuffix = await httpRequest(port, 'GET', `/api/jobs/${jobId}/video-stream`, {
      ...authHeaders,
      Range: 'bytes=-512'
    });
    assert.strictEqual(rangeSuffix.status, 206);
    assert.strictEqual(rangeSuffix.headers['content-range'], `bytes ${videoSize - 512}-${videoSize - 1}/${videoSize}`);
    assert.strictEqual(Number(rangeSuffix.headers['content-length']), 512);
    assert.ok(rangeSuffix.body.equals(videoBytes.subarray(videoSize - 512)));
    pass('Suffix byte Range (bytes=-512) returns 206 with exact tail bytes');

    // Invalid Ranges (416)
    for (const badRange of [
      `bytes=${videoSize + 100}-`,
      'bytes=500-100',
      'bytes=-0',
      'bytes=0-abc',
      'items=0-100'
    ]) {
      const r416 = await httpRequest(port, 'GET', `/api/jobs/${jobId}/video-stream`, {
        ...authHeaders,
        Range: badRange
      });
      assert.strictEqual(r416.status, 416, `Expected 416 for ${badRange}, got ${r416.status}`);
      assert.strictEqual(r416.headers['content-range'], `bytes */${videoSize}`);
    }
    assert.strictEqual(parseByteRangeHeader('bytes=0-10', 0), null);
    pass('Invalid Range headers return 416 with Content-Range: bytes */<size>');

    // Missing job -> 404
    const missingStream = await httpRequest(port, 'GET', '/api/jobs/nonexistent_job_123/video-stream', authHeaders);
    assert.strictEqual(missingStream.status, 404);
    pass('Missing video job returns 404');

    // Empty file handling
    const ts = app.get(TranslationService);
    const emptyJobRes = await httpRequest(
      port,
      'POST',
      '/api/jobs/load-with-srt',
      { ...authHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({
        filePath: emptyVideoPath,
        fileName: `${fixtureId}_empty.mp4`,
        srtContent: '1\n00:00:00,100 --> 00:00:01,000\nសួស្តី\n',
        targetLanguage: 'km'
      })
    );
    const emptyJobId = JSON.parse(emptyJobRes.body.toString()).jobId;
    const emptyFull = await httpRequest(port, 'GET', `/api/jobs/${emptyJobId}/video-stream`, authHeaders);
    assert.strictEqual(emptyFull.status, 200);
    assert.strictEqual(Number(emptyFull.headers['content-length']), 0);
    const emptyRange = await httpRequest(port, 'GET', `/api/jobs/${emptyJobId}/video-stream`, {
      ...authHeaders,
      Range: 'bytes=0-10'
    });
    assert.strictEqual(emptyRange.status, 416);
    pass('Empty 0-byte video file returns 200 (full) and 416 (range)');

    // Interrupted / aborted request cleanup (simulates browser seek / Cloudflare cancel code 0)
    await new Promise<void>((resolve) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'GET',
          path: `/api/jobs/${jobId}/video-stream`,
          headers: { ...authHeaders, Range: 'bytes=0-' }
        },
        (res) => {
          res.once('data', () => {
            req.destroy();
            setTimeout(resolve, 60);
          });
        }
      );
      req.on('error', () => resolve());
      req.end();
    });
    const postAbortCheck = await httpRequest(port, 'GET', `/api/jobs/${jobId}/video-stream`, {
      ...authHeaders,
      Range: 'bytes=0-255'
    });
    assert.strictEqual(postAbortCheck.status, 206);
    pass('Client cancellation / aborted stream cleans up cleanly without server errors');

    // Concurrent video range requests (10 simultaneous seeks)
    const concurrentReqs = Array.from({ length: 10 }, (_, i) => {
      const start = i * 200;
      const end = start + 199;
      return httpRequest(port, 'GET', `/api/jobs/${jobId}/video-stream`, {
        ...authHeaders,
        Range: `bytes=${start}-${end}`
      }).then((r) => {
        assert.strictEqual(r.status, 206);
        assert.ok(r.body.equals(videoBytes.subarray(start, end + 1)));
      });
    });
    await Promise.all(concurrentReqs);
    pass('10 concurrent video seeking requests complete with zero corruption');

    // Phase 3: Translation QA Tests
    console.log('\n[3/5] Running Phase 3 Translation Quality & QA Tests...');
    assert.strictEqual(isSoundEffectCue('[雷声]'), true);
    assert.strictEqual(isSoundEffectCue('（剑鸣）'), true);
    assert.strictEqual(isSoundEffectCue('王林小心！'), false);

    const allowedZhCheck = detectTranslationIssues('王林', '王林 ប្រយ័ត្នផង!', 'km', {
      allowedChineseTerms: ['王林']
    });
    assert.strictEqual(allowedZhCheck.ok, true, 'Explicitly allowed Chinese proper names should not be rejected');

    const badCjkPunct = detectTranslationIssues('你好！', 'សួស្តី！', 'km');
    assert.ok(!badCjkPunct.ok && badCjkPunct.reasons.includes('cjk_punctuation_leak'));

    const qcClean = runFullQualityControl(
      [
        { index: 1, startMs: 500, endMs: 2500, text: '王林，快离开雷仙殿！', translatedText: 'វ៉ាង លីន! ឆាប់ចាកចេញពីវិមានរន្ទះភ្លាម!' },
        { index: 2, startMs: 2800, endMs: 4500, text: '[雷声]', translatedText: '' }
      ],
      { episodeGlossary: '王林 -> វ៉ាង លីន\n雷仙殿 -> វិមានរន្ទះ' }
    );
    assert.strictEqual(qcClean.passed, true);
    assert.strictEqual(qcClean.checks.glossary.mismatchCount, 0);

    const qcBad = runFullQualityControl(
      [
        { index: 1, startMs: 0, endMs: 2000, text: '王林出手吧', translatedText: '' },
        { index: 2, startMs: 2100, endMs: 4000, text: '我不会认输的', translatedText: 'ខ្ញុំមិនចុះចាញ់ទេ' },
        { index: 3, startMs: 4200, endMs: 6000, text: '我不会认输的', translatedText: 'ខ្ញុំមិនចុះចាញ់ទេ' }
      ],
      {
        episodeGlossary: '王林 -> វ៉ាង លីន',
        voiceTimeline: { vadSegments: [{ startMs: 8000, endMs: 9500 }] }
      }
    );
    assert.strictEqual(qcBad.passed, false);
    assert.ok(qcBad.checks.translation.errorCount >= 1, 'Empty translation must be detected');
    assert.ok(qcBad.checks.dialogueIntegrity.duplicateCount >= 1, 'Duplicate dialogue must be detected');
    assert.ok(qcBad.checks.dialogueIntegrity.uncoveredVadCount >= 1, 'Missing dialogue burst must be detected');
    pass('Translation QA detects empty, duplicate, missing, CJK punctuation leak, and preserves allowed terms & SFX');

    // Donghua repeatable evaluation dataset verification
    const evalDataset = JSON.parse(
      fs.readFileSync(path.join(__dirname, 'fixtures', 'donghua_eval_dataset.json'), 'utf8')
    );
    const datasetQc = runFullQualityControl(evalDataset.validEpisodeCues, {
      episodeGlossary: evalDataset.episodeGlossary
    });
    assert.strictEqual(datasetQc.passed, true, `Eval dataset QC should pass: ${JSON.stringify(datasetQc.issues)}`);
    assert.strictEqual(datasetQc.checks.glossary.mismatchCount, 0);
    for (const cue of evalDataset.validEpisodeCues) {
      if (cue.isSfx) {
        assert.strictEqual(isSoundEffectCue(cue.text), true);
      } else {
        for (const term of cue.requiredTerms || []) {
          assert.ok(cue.translatedText.includes(term), `Missing required term ${term}`);
        }
      }
    }
    for (const neg of evalDataset.negativeCases) {
      const res = detectTranslationIssues(neg.source, neg.translated, 'km');
      assert.strictEqual(res.ok, false, `Negative case ${neg.name} must fail`);
      assert.ok(
        res.reasons.includes(neg.expectedReason),
        `Negative case ${neg.name} expected reason ${neg.expectedReason}, got ${res.reasons.join(',')}`
      );
    }
    pass('Donghua Chinese-to-Khmer evaluation dataset (positive + negative cases) passes');

    // Phase 4: Subtitle Parsing, Export & Validation Tests (SRT + VTT parity)
    console.log('\n[4/5] Running Phase 4 Subtitle Timing & SRT/VTT Validation Tests...');
    const sampleCues = [
      { startMs: 500, endMs: 2200, translatedText: 'សួស្តី អ្នកហាត់វិជ្ជា!' },
      { startMs: 2500, endMs: 4300, translatedText: 'តើអ្នកជាអ្នកណា?' }
    ];
    const rawSrt = formatCuesToSrt(sampleCues);
    const rawVtt = formatCuesToVtt(sampleCues);
    const validSrtCheck = validateSrtContent(rawSrt);
    const validVttCheck = validateVttContent(rawVtt);
    assert.strictEqual(validSrtCheck.valid, true);
    assert.strictEqual(validSrtCheck.cueCount, 2);
    assert.strictEqual(validVttCheck.valid, true);
    assert.strictEqual(validVttCheck.cueCount, 2);
    assert.strictEqual(validateVttContent(rawSrt).valid, false, 'VTT validator must reject missing WEBVTT header');

    // Verify inverted timestamps are clamped identically in both SRT and VTT exports
    const invertedCues = [{ startMs: 3000, endMs: 1000, translatedText: 'សួស្តី' }];
    assert.strictEqual(validateSrtContent(formatCuesToSrt(invertedCues)).valid, true);
    assert.strictEqual(validateVttContent(formatCuesToVtt(invertedCues)).valid, true);

    const brokenSrt = '1\n00:00:03,000 --> 00:00:02,000\nសួស្តី\n\n2\n00:00:01,500 --> 00:00:04,000\nជាន់គ្នា\n';
    const brokenSrtCheck = validateSrtContent(brokenSrt);
    assert.strictEqual(brokenSrtCheck.valid, false);
    assert.ok(brokenSrtCheck.errors.length >= 2, 'Inverted timestamp and overlap must be detected');

    const repaired = autoRepairCuesForExport(parseSubtitles(brokenSrt));
    const repairedSrtCheck = validateSrtContent(formatCuesToSrt(repaired.cues));
    assert.strictEqual(repairedSrtCheck.valid, true, 'autoRepairCuesForExport must produce valid non-overlapping SRT');

    // Workflow API: update-cues + quality-check
    const updateRes = await httpRequest(
      port,
      'POST',
      `/api/jobs/${jobId}/update-cues`,
      { ...authHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({
        cues: [
          { index: 1, startMs: 400, endMs: 1800, startTime: '00:00:00,400', endTime: '00:00:01,800', text: '王林小心', translatedText: 'វ៉ាង លីន ប្រយ័ត្នផង!' }
        ]
      })
    );
    assert.strictEqual(updateRes.status, 201);
    const qcApiRes = await httpRequest(
      port,
      'POST',
      `/api/jobs/${jobId}/quality-check`,
      { ...authHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({ autoFix: true })
    );
    assert.strictEqual(qcApiRes.status, 201);
    const qcBody = JSON.parse(qcApiRes.body.toString());
    assert.strictEqual(qcBody.report?.passed ?? qcBody.passed, true);
    pass('SRT parse/export/validate, overlap repair, update-cues, and quality-check API all pass');

    // Phase 5: Audio Validation Tests
    console.log('\n[5/5] Running Phase 5 Audio & Voiceover Validation Tests...');
    const goodWav = analyzeWavClipping(sampleWavPath);
    assert.strictEqual(goodWav.checked, true);
    assert.strictEqual(goodWav.readable, true);
    assert.strictEqual(goodWav.passed, true);

    const badWav = analyzeWavClipping(corruptWavPath);
    assert.strictEqual(badWav.readable, false);
    assert.strictEqual(badWav.passed, false);

    const segBad = validateAudioSegments(
      [
        { index: 1, startMs: 0, endMs: 1500, translatedText: 'សួស្តី' },
        { index: 2, startMs: 2000, endMs: 3500, translatedText: 'តោះទៅ!' }
      ],
      [
        { cueIndex: 0, placedStartMs: 0, placedEndMs: 1600, driftMs: 50, speedRatio: 1.9 }
        // cueIndex 1 is missing!
      ]
    );
    assert.strictEqual(segBad.passed, false);
    assert.strictEqual(segBad.missingCount, 1);
    assert.ok(segBad.issues.some((it: any) => it.category === 'audio_quality' && it.message.includes('speed-up')));

    const segGood = validateAudioSegments(
      [
        { index: 1, startMs: 0, endMs: 1500, translatedText: 'សួស្តី' },
        { index: 2, startMs: 2000, endMs: 3500, translatedText: 'តោះទៅ!' }
      ],
      [
        { cueIndex: 0, placedStartMs: 0, placedEndMs: 1450, driftMs: 20, speedRatio: 1.05 },
        { cueIndex: 1, placedStartMs: 2020, placedEndMs: 3400, driftMs: 20, speedRatio: 1.0 }
      ]
    );
    assert.strictEqual(segGood.passed, true);
    assert.strictEqual(segGood.missingCount, 0);
    pass('Audio WAV readability/clipping and dubbed segment alignment/missing/speed validation pass');

    // Phase 6/7: Real Export & Upload Workflows (MKV mux + download + upload-video-only + cancel)
    console.log('\n[6/6] Running Phase 7 Workflow Regression Tests (Upload, MKV Mux, Download, Cancel)...');
    const upRes = await httpRequest(
      port,
      'POST',
      `/api/jobs/upload-video-only?fileName=${encodeURIComponent(`${fixtureId}_up.mp4`)}`,
      { ...authHeaders, 'Content-Type': 'application/octet-stream' },
      videoBytes
    );
    assert.strictEqual(upRes.status, 201, `upload-video-only failed: ${upRes.body.toString()}`);
    const uploadedInfo = JSON.parse(upRes.body.toString());
    assert.ok(uploadedInfo.ok && uploadedInfo.filePath && fs.existsSync(uploadedInfo.filePath));
    try { fs.unlinkSync(uploadedInfo.filePath); } catch (_) {}

    const muxRes = await httpRequest(
      port,
      'POST',
      `/api/jobs/${jobId}/mux-video`,
      { ...authHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({ format: 'mkv', burnSubtitles: false, voiceover: false })
    );
    assert.strictEqual(muxRes.status, 201, `mux-video failed: ${muxRes.body.toString()}`);
    const muxBody = JSON.parse(muxRes.body.toString());
    assert.ok(muxBody.downloadUrl || muxBody.url);

    const dlPath = muxBody.downloadUrl || `/api/jobs/${jobId}/download-video`;
    const dlUnauth = await httpRequest(port, 'GET', dlPath);
    assert.strictEqual(dlUnauth.status, 401, 'Unauthorized download-video must be rejected (401)');
    const dlAuthed = await httpRequest(port, 'GET', dlPath, authHeaders);
    assert.strictEqual(dlAuthed.status, 200);
    assert.ok(dlAuthed.body.length > 1024, 'Downloaded MKV must be non-empty');

    const cancelRes = await httpRequest(port, 'POST', `/api/jobs/${jobId}/cancel`, authHeaders);
    assert.strictEqual(cancelRes.status, 201);
    assert.strictEqual(JSON.parse(cancelRes.body.toString()).status, 'cancelled');
    pass('Upload video, MKV subtitle mux, authenticated download, and job cancel workflows pass');

    // Clean up exported MKV fixture file if created
    for (const f of [
      path.join(outputsDir, `${fixtureId}.km.mkv`),
      path.join(outputsDir, `${fixtureId}.km.softsub.mkv`)
    ]) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
    }

    // Clean up in-memory test jobs
    ts.clearJobs();

    console.log(`\n✅ ALL ${passedCount} AUTOMATED SECURITY, STREAMING, TRANSLATION, SUBTITLE & AUDIO QA CHECKS PASSED!\n`);
  } finally {
    await app.close();
    for (const f of [
      sampleVideoPath,
      emptyVideoPath,
      sampleWavPath,
      corruptWavPath,
      sampleSrtOutPath,
      symlinkEscapePath
    ]) {
      try {
        if (fs.existsSync(f) || fs.lstatSync(f)) fs.unlinkSync(f);
      } catch (_) {}
    }
  }
}

runAllTests().catch((err) => {
  console.error('\n❌ QA TEST SUITE FAILED:', err);
  process.exit(1);
});
