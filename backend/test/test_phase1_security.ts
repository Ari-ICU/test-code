import './assert-isolated';
import 'reflect-metadata';
import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { configureApp, configureServerTimeouts, getHttpTimeoutConfig } from '../src/main';
import { TranslationService } from '../src/translation/translation.service';
import {
  createSignedSessionValue,
  getSessionStateHealth,
  resetCachedAuthConfig,
  revokeAllSessions,
  revokeSessionValue,
  SessionPersistenceError,
  verifySignedSessionValue
} from '../src/security/security.config';
import { resetRateLimitsForTest } from '../src/security/security.middleware';
import { assertSafePath, isPathInsideRoots } from '../src/security/path-safety';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  getActiveUploadCount,
  resetUploadLimiterForTest,
  findMatchingLocalFile
} = require('../src/engine/httpUtils');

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

async function runPhase1Tests() {
  const TEST_TOKEN = 'phase1-security-token-abcdef1234567890';
  process.env.STUDIO_AUTH_TOKEN = TEST_TOKEN;
  process.env.STUDIO_REQUIRE_AUTH_LOCAL = 'true';
  process.env.STUDIO_DISABLE_RATE_LIMIT = 'true';
  process.env.STUDIO_PERSIST_SESSIONS = 'false';
  resetCachedAuthConfig();
  resetRateLimitsForTest();
  resetUploadLimiterForTest();

  const rootDir = path.resolve(__dirname, '..', '..');
  const uploadsDir = path.join(rootDir, 'data', 'uploads');
  const tempTestDir = path.join(rootDir, 'data', 'temp', `phase1_${Date.now()}`);
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(tempTestDir, { recursive: true });

  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error'] });
  configureApp(app);
  const httpServer = app.getHttpServer();
  const timeoutCfg = configureServerTimeouts(httpServer);
  await app.listen(0, '127.0.0.1');
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  assert.ok(port > 0, 'Test server must bind');

  const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };
  const remoteHeaders = {
    ...authHeaders,
    'CF-Connecting-IP': '198.51.100.42',
    'CF-Ray': 'phase1-test-SIN'
  };

  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  ✔ ${msg}`);
  };

  const cleanupPaths: string[] = [tempTestDir];

  try {
    console.log('\n[Phase 1 Security Tests: H-01, H-02, H-03, M-06]');

    // =========================================================================
    // H-03 / Phase 2: Safe HTTP Timeouts & Large Upload Timeout Compatibility
    // =========================================================================
    assert.ok(httpServer.headersTimeout > 0, 'headersTimeout must be non-zero');
    assert.ok(httpServer.requestTimeout > 0, 'requestTimeout must be non-zero');
    assert.ok(
      httpServer.requestTimeout >= timeoutCfg.uploadTimeoutMs,
      'Server requestTimeout must accommodate configured uploadTimeoutMs'
    );
    assert.ok(httpServer.keepAliveTimeout > 0, 'keepAliveTimeout must be non-zero');
    assert.ok(
      httpServer.headersTimeout > httpServer.keepAliveTimeout,
      'headersTimeout must exceed keepAliveTimeout'
    );
    assert.strictEqual(timeoutCfg.headersTimeout, httpServer.headersTimeout);
    process.env.HTTP_REQUEST_TIMEOUT_MS = '120000';
    assert.strictEqual(getHttpTimeoutConfig().requestTimeout, 120000);
    delete process.env.HTTP_REQUEST_TIMEOUT_MS;

    // Verify large active upload outlives standard requestTimeout while stalled upload times out and cleans up
    process.env.HTTP_REQUEST_TIMEOUT_MS = '600';
    process.env.HTTP_UPLOAD_IDLE_TIMEOUT_MS = '450';
    process.env.HTTP_UPLOAD_TIMEOUT_MS = '5000';
    configureServerTimeouts(httpServer);

    // 1. Valid active multi-chunk upload lasting > HTTP_REQUEST_TIMEOUT_MS (600ms) succeeds!
    const activeUploadRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/jobs/upload-video-only?fileName=active_long_upload.mp4',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/octet-stream',
            'Transfer-Encoding': 'chunked'
          }
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
          res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
        }
      );
      req.on('error', reject);
      let sent = 0;
      const iv = setInterval(() => {
        sent++;
        req.write(Buffer.alloc(512, 0x55));
        if (sent >= 5) {
          clearInterval(iv);
          req.end();
        }
      }, 170); // ~850ms total > 600ms standard requestTimeout, each gap < 450ms idle timeout
    });
    assert.strictEqual(
      activeUploadRes.status,
      201,
      `Active large upload exceeding standard requestTimeout must succeed, got ${activeUploadRes.status}: ${activeUploadRes.body}`
    );
    cleanupPaths.push(JSON.parse(activeUploadRes.body).filePath);

    // 2. Stalled/inactive upload exceeding uploadIdleTimeoutMs fails with 408 and cleans up .part file
    const filesBeforeStall = new Set(fs.readdirSync(uploadsDir));
    const stalledUploadStatus = await new Promise<number>((resolve) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/jobs/upload-video-only?fileName=stalled_upload.mp4',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/octet-stream',
            'Content-Length': '50000'
          }
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode || 0));
        }
      );
      req.on('error', () => resolve(408));
      req.write(Buffer.alloc(1024, 0x66));
      // Intentionally stall without sending remaining bytes
    });
    assert.strictEqual(stalledUploadStatus, 408, `Stalled upload must time out with 408, got ${stalledUploadStatus}`);
    const stallDeadline = Date.now() + 1500;
    while (
      Date.now() < stallDeadline &&
      (getActiveUploadCount() > 0 || fs.readdirSync(uploadsDir).some((f) => !filesBeforeStall.has(f)))
    ) {
      await new Promise((r) => setTimeout(r, 30));
    }
    const leftoverStall = fs.readdirSync(uploadsDir).filter((f) => !filesBeforeStall.has(f));
    assert.strictEqual(leftoverStall.length, 0, `Timed-out stalled upload must clean up .part file, found: ${leftoverStall.join(', ')}`);
    assert.strictEqual(getActiveUploadCount(), 0, 'Active upload count must return to 0 after upload timeout');

    // 3. Standard non-upload API request retains wall-clock HTTP_REQUEST_TIMEOUT_MS protection
    const slowNormalStatus = await new Promise<number>((resolve) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/jobs/find-existing-srt',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
            'Content-Length': '200'
          }
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode || 0));
        }
      );
      req.on('error', () => resolve(408));
      req.write('{"fileName":"slow'); // incomplete body held open past 600ms requestTimeout
    });
    assert.strictEqual(slowNormalStatus, 408, `Slow non-upload API request must be rejected with 408, got ${slowNormalStatus}`);

    delete process.env.HTTP_REQUEST_TIMEOUT_MS;
    delete process.env.HTTP_UPLOAD_IDLE_TIMEOUT_MS;
    delete process.env.HTTP_UPLOAD_TIMEOUT_MS;
    configureServerTimeouts(httpServer);
    pass('H-03 / Phase 2: Bounded timeouts allow active large uploads, drop stalled uploads with cleanup, and protect standard API routes');

    // =========================================================================
    // M-06: Session Revocation & Secure Cookies
    // =========================================================================
    // 1. Valid session
    const loginRes = await httpRequest(
      port,
      'POST',
      '/api/auth/login',
      { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
      JSON.stringify({ token: TEST_TOKEN })
    );
    assert.strictEqual(loginRes.status, 200);
    const setCookieHeader = loginRes.headers['set-cookie']?.[0] || '';
    assert.ok(setCookieHeader.includes('HttpOnly'), 'Cookie must be HttpOnly');
    assert.ok(setCookieHeader.includes('Secure'), 'Cookie must include Secure when HTTPS');
    assert.ok(setCookieHeader.includes('SameSite=Lax'), 'Cookie must include SameSite=Lax');
    const sessionCookie = setCookieHeader.split(';')[0];

    const validSessRes = await httpRequest(port, 'GET', '/api/jobs', { Cookie: sessionCookie });
    assert.strictEqual(validSessRes.status, 200, 'Valid session cookie must authenticate');
    pass('M-06: Valid session cookie authenticates and sets HttpOnly + Secure on HTTPS');

    // 2. Expired session
    const expiredVal = createSignedSessionValue(-5000);
    assert.strictEqual(verifySignedSessionValue(expiredVal), false, 'Expired session must fail verification');
    const expiredRes = await httpRequest(port, 'GET', '/api/jobs', {
      Cookie: `studio_session=${encodeURIComponent(expiredVal)}`
    });
    assert.strictEqual(expiredRes.status, 401, 'Expired session cookie must return 401');
    pass('M-06: Expired session cookies are rejected (401)');

    // 3. Logout & reuse of old cookie after logout
    const logoutRes = await httpRequest(port, 'POST', '/api/auth/logout', {
      Cookie: sessionCookie,
      'X-Forwarded-Proto': 'https'
    });
    assert.strictEqual(logoutRes.status, 200);
    const logoutCookie = logoutRes.headers['set-cookie']?.[0] || '';
    assert.ok(logoutCookie.includes('Max-Age=0'), 'Logout must clear cookie');
    assert.ok(logoutCookie.includes('HttpOnly') && logoutCookie.includes('Secure'), 'Logout must preserve HttpOnly + Secure');

    const reusedAfterLogout = await httpRequest(port, 'GET', '/api/jobs', { Cookie: sessionCookie });
    assert.strictEqual(
      reusedAfterLogout.status,
      401,
      'Reusing an old session cookie after logout MUST be rejected with 401'
    );
    pass('M-06: Logout revokes session on server and rejects cookie replay (401)');

    // 4. Global session version revocation
    const freshLogin = await httpRequest(
      port,
      'POST',
      '/api/auth/login',
      { 'Content-Type': 'application/json' },
      JSON.stringify({ token: TEST_TOKEN })
    );
    const freshCookie = (freshLogin.headers['set-cookie']?.[0] || '').split(';')[0];
    assert.strictEqual((await httpRequest(port, 'GET', '/api/jobs', { Cookie: freshCookie })).status, 200);
    revokeAllSessions();
    assert.strictEqual(
      (await httpRequest(port, 'GET', '/api/jobs', { Cookie: freshCookie })).status,
      401,
      'Session version bump must invalidate previously active sessions'
    );
    pass('M-06: Session version revocation invalidates all prior sessions');

    // 5. Phase 3: Durable Session Revocation Persistence, Fail-Closed Corrupt State & Safe Logging
    {
      const stateFile = path.join(tempTestDir, '.session_state_persist_test.json');
      const capturedLogs: string[] = [];
      const origConsoleErr = console.error;
      console.error = (...args: any[]) => {
        capturedLogs.push(args.map((a) => String(a)).join(' '));
      };

      try {
        // 5a. Missing initial state file starts healthy
        delete process.env.STUDIO_PERSIST_SESSIONS;
        process.env.STUDIO_SESSION_STATE_PATH = stateFile;
        resetCachedAuthConfig({ reloadFromDisk: true });
        assert.strictEqual(getSessionStateHealth().healthy, true, 'Missing initial state file must be healthy');

        const s1 = createSignedSessionValue();
        const s2 = createSignedSessionValue();
        assert.strictEqual(verifySignedSessionValue(s1), true);
        assert.strictEqual(verifySignedSessionValue(s2), true);

        // 5b. Revoked session persists across simulated server restart while valid session remains valid
        assert.strictEqual(revokeSessionValue(s1), true);
        assert.ok(fs.existsSync(stateFile), 'Session revocation state file must be persisted atomically');

        resetCachedAuthConfig({ reloadFromDisk: true });
        assert.strictEqual(getSessionStateHealth().healthy, true, 'Valid persisted state file must reload cleanly');
        assert.strictEqual(verifySignedSessionValue(s1), false, 'Revoked session MUST remain revoked after restart');
        assert.strictEqual(verifySignedSessionValue(s2), true, 'Unrevoked valid session must continue to work after restart');

        // 5c. Persistence failure must NOT silently report success (throws SessionPersistenceError & logout returns 500)
        const blockerFile = path.join(tempTestDir, 'not_a_directory_blocker');
        fs.writeFileSync(blockerFile, 'file-not-dir', 'utf8');
        process.env.STUDIO_SESSION_STATE_PATH = path.join(blockerFile, 'nested', '.session_state.json');
        resetCachedAuthConfig({ reloadFromDisk: false });
        const s3 = createSignedSessionValue();
        assert.throws(
          () => revokeSessionValue(s3),
          (err: any) => err instanceof SessionPersistenceError && err.code === 'SESSION_PERSISTENCE_FAILED',
          'Persistence failure must throw SessionPersistenceError instead of silently succeeding'
        );
        // Even on persistence failure, in-memory revocation still immediately blocks the token
        assert.strictEqual(verifySignedSessionValue(s3), false);

        // HTTP /api/auth/logout must NOT silently report 200 when persistence fails (and still clears cookie)
        const s4 = createSignedSessionValue();
        const failedLogoutRes = await httpRequest(port, 'POST', '/api/auth/logout', {
          Cookie: `studio_session=${encodeURIComponent(s4)}`
        });
        assert.strictEqual(failedLogoutRes.status, 500, 'Logout must return 500 when revocation persistence fails');
        assert.ok(
          (failedLogoutRes.headers['set-cookie']?.[0] || '').includes('Max-Age=0'),
          'Logout must still clear browser cookie even when persistence fails'
        );

        // 5d. Corrupted session-state file fails CLOSED (rejects session tokens & refuses to issue unverified sessions)
        const corruptStateFile = path.join(tempTestDir, '.session_state_corrupt.json');
        fs.writeFileSync(corruptStateFile, '{corrupt json!!!', 'utf8');
        process.env.STUDIO_SESSION_STATE_PATH = corruptStateFile;
        resetCachedAuthConfig({ reloadFromDisk: true });
        assert.strictEqual(getSessionStateHealth().healthy, false, 'Corrupt state file must be marked unhealthy');
        assert.strictEqual(
          verifySignedSessionValue(s2),
          false,
          'Corrupted session state must fail closed and reject session cookies'
        );
        assert.throws(
          () => createSignedSessionValue(),
          (err: any) => err instanceof SessionPersistenceError,
          'Issuing new sessions must fail closed while persisted revocation state is corrupted'
        );

        // 5e. Logs must NEVER expose actual access token or session cookie values
        const combinedLogs = capturedLogs.join('\n');
        assert.ok(combinedLogs.length > 0, 'Failure events must emit structured error logs');
        assert.ok(!combinedLogs.includes(TEST_TOKEN), 'Logs must NEVER expose studio access token');
        assert.ok(!combinedLogs.includes(s1), 'Logs must NEVER expose revoked session token');
        assert.ok(!combinedLogs.includes(s3), 'Logs must NEVER expose session cookie value');
        assert.ok(!combinedLogs.includes(tempTestDir), 'Logs must NEVER expose host filesystem paths');
      } finally {
        console.error = origConsoleErr;
        delete process.env.STUDIO_SESSION_STATE_PATH;
        process.env.STUDIO_PERSIST_SESSIONS = 'false';
        resetCachedAuthConfig();
      }
      pass('Phase 3: Session revocation persists across restart, surfaces write failures, fails closed on corruption, and never leaks tokens in logs');
    }

    // =========================================================================
    // H-01: Restrict Local Filesystem Access
    // =========================================================================
    const approvedSamplePath = path.join(uploadsDir, `h01_approved_${Date.now()}.srt`);
    fs.writeFileSync(approvedSamplePath, '1\n00:00:00,500 --> 00:00:02,000\nសួស្តី\n', 'utf8');
    cleanupPaths.push(approvedSamplePath);

    // 1. Remote client blocked from find-local
    const remoteFindLocal = await httpRequest(
      port,
      'POST',
      '/api/jobs/find-local',
      { ...remoteHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({ fileName: path.basename(approvedSamplePath) })
    );
    assert.strictEqual(remoteFindLocal.status, 403, 'Remote find-local must be forbidden (403)');

    // 2. Remote client blocked from local-path
    const remoteLocalPath = await httpRequest(
      port,
      'POST',
      '/api/jobs/local-path',
      { ...remoteHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({ filePath: approvedSamplePath })
    );
    assert.strictEqual(remoteLocalPath.status, 403, 'Remote local-path must be forbidden (403)');
    assert.ok(!remoteLocalPath.body.toString().includes('/Users/'), 'Must not expose host paths');
    pass('H-01: Unauthorized remote find-local and local-path requests are blocked (403)');

    // 3. Approved local directory access works for trusted local client
    const localFind = await httpRequest(
      port,
      'POST',
      '/api/jobs/find-local',
      { ...authHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({ fileName: path.basename(approvedSamplePath) })
    );
    assert.strictEqual(localFind.status, 201, `Local find-local should succeed, got ${localFind.status}`);
    const localFindJson = JSON.parse(localFind.body.toString());
    assert.strictEqual(localFindJson.foundPath, fs.realpathSync(approvedSamplePath));
    pass('H-01: Approved local directory discovery works for trusted local clients');

    // 4. Path traversal & symlink escape (existing + dangling symlink)
    const traversalRes = await httpRequest(
      port,
      'POST',
      '/api/jobs/local-path',
      { ...authHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({ filePath: path.join(uploadsDir, '..', '..', '..', '..', '..', '..', 'etc', 'passwd') })
    );
    assert.strictEqual(traversalRes.status, 403, 'Path traversal must be blocked (403)');

    const existingSymlink = path.join(tempTestDir, 'escape_hosts.txt');
    const danglingSymlink = path.join(tempTestDir, 'dangling_escape.txt');
    fs.symlinkSync('/etc/hosts', existingSymlink);
    fs.symlinkSync('/etc/nonexistent_phase1_target_xyz', danglingSymlink);
    assert.strictEqual(isPathInsideRoots(existingSymlink, [tempTestDir]), false, 'Existing symlink escape must fail');
    assert.strictEqual(isPathInsideRoots(danglingSymlink, [tempTestDir]), false, 'Dangling symlink escape must fail');
    assert.throws(() => assertSafePath(existingSymlink, [tempTestDir]));
    assert.throws(() => assertSafePath(danglingSymlink, [tempTestDir]));
    assert.strictEqual(
      findMatchingLocalFile('escape_hosts.txt', undefined, [tempTestDir]),
      null,
      'findMatchingLocalFile must never return symlink escaping approved root'
    );
    pass('H-01: Path traversal, existing symlink escape, and dangling symlink escape are blocked');

    // 5. Valid remote upload works without exposing host paths + load-with-srt accepts uploadRef
    const remoteUpload = await httpRequest(
      port,
      'POST',
      '/api/jobs/upload-video-only?fileName=remote_clip.mp4',
      { ...remoteHeaders, 'Content-Type': 'application/octet-stream' },
      Buffer.from('FAKE_MP4_DATA_REMOTE_UPLOAD_1234567890')
    );
    assert.strictEqual(remoteUpload.status, 201, `Remote upload failed: ${remoteUpload.body.toString()}`);
    const remoteUpJson = JSON.parse(remoteUpload.body.toString());
    assert.ok(remoteUpJson.uploadRef?.startsWith('upload:'), 'Remote upload must return opaque uploadRef');
    assert.strictEqual(remoteUpJson.filePath, remoteUpJson.uploadRef, 'Remote filePath must be opaque ref, not host path');
    assert.ok(!remoteUpload.body.toString().includes('/Users/'), 'Remote upload response must not leak host path');

    const savedRemotePath = path.join(uploadsDir, remoteUpJson.uploadRef.slice('upload:'.length));
    cleanupPaths.push(savedRemotePath);

    // Remote load-with-srt with raw host path -> 403
    const remoteRawLoad = await httpRequest(
      port,
      'POST',
      '/api/jobs/load-with-srt',
      { ...remoteHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({
        filePath: savedRemotePath,
        srtContent: '1\n00:00:00,500 --> 00:00:02,000\nសួស្តី\n'
      })
    );
    assert.strictEqual(remoteRawLoad.status, 403, 'Remote load-with-srt with raw host filePath must be forbidden');

    // Remote load-with-srt with uploadRef -> 201 and sanitized outputs
    const remoteRefLoad = await httpRequest(
      port,
      'POST',
      '/api/jobs/load-with-srt',
      { ...remoteHeaders, 'Content-Type': 'application/json' },
      JSON.stringify({
        filePath: remoteUpJson.uploadRef,
        fileName: 'remote_clip.mp4',
        srtContent: '1\n00:00:00,500 --> 00:00:02,000\nសួស្តី\n'
      })
    );
    assert.strictEqual(remoteRefLoad.status, 201, `Remote load-with-srt via uploadRef failed: ${remoteRefLoad.body.toString()}`);
    const remoteJobJson = JSON.parse(remoteRefLoad.body.toString());
    assert.strictEqual(remoteJobJson.outputs?.srtPath, undefined, 'load-with-srt must not expose raw srtPath');
    pass('H-01: Valid remote uploads work with opaque uploadRef and zero host path disclosure');

    // =========================================================================
    // H-02: Upload Size Limits, Concurrency, Cleanup, Collisions & Disk Protection
    // =========================================================================
    // 1. Oversized Content-Length -> 413
    process.env.MAX_UPLOAD_BYTES = '1024';
    const oversizedDeclared = await httpRequest(
      port,
      'POST',
      '/api/jobs/upload-video-only?fileName=too_big.mp4',
      {
        ...authHeaders,
        'Content-Type': 'application/octet-stream',
        'Content-Length': '2048'
      },
      Buffer.alloc(2048, 0x41)
    );
    assert.strictEqual(oversizedDeclared.status, 413, `Expected 413 for oversized Content-Length, got ${oversizedDeclared.status}`);
    pass('H-02: Oversized Content-Length upload rejected with 413');

    // 2. Oversized chunked stream (NO Content-Length header) -> 413 & partial file cleaned up
    const filesBeforeChunked = new Set(fs.readdirSync(uploadsDir));
    const oversizedChunkedStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/jobs/upload-video-only?fileName=chunked_oversize.mp4',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/octet-stream',
            'Transfer-Encoding': 'chunked'
          }
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode || 0));
        }
      );
      req.on('error', (err: any) => {
        // EPIPE / ECONNRESET can happen if server replies 413 and closes while writing
        if (err.code === 'EPIPE' || err.code === 'ECONNRESET') return;
        reject(err);
      });
      req.write(Buffer.alloc(600, 0x42));
      setTimeout(() => {
        if (!req.destroyed) {
          req.write(Buffer.alloc(700, 0x43));
          req.end();
        }
      }, 20);
    });
    assert.strictEqual(oversizedChunkedStatus, 413, `Expected 413 for oversized chunked upload, got ${oversizedChunkedStatus}`);
    await new Promise((r) => setTimeout(r, 50));
    const leftoverChunked = fs.readdirSync(uploadsDir).filter((f) => !filesBeforeChunked.has(f));
    assert.strictEqual(leftoverChunked.length, 0, `Oversized chunked upload must leave no partial files, found: ${leftoverChunked.join(', ')}`);
    assert.strictEqual(getActiveUploadCount(), 0, 'Active upload count must return to 0 after failure');
    pass('H-02: Chunked stream exceeding MAX_UPLOAD_BYTES rejected with 413 and partial temp file cleaned');

    // 3. Aborted mid-stream upload cleans up temp file
    process.env.MAX_UPLOAD_BYTES = '1048576';
    const filesBeforeAbort = new Set(fs.readdirSync(uploadsDir));
    await new Promise<void>((resolve) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/jobs/upload-video-only?fileName=aborted_upload.mp4',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/octet-stream',
          'Content-Length': '50000'
        }
      });
      req.on('error', () => resolve());
      req.write(Buffer.alloc(4096, 0x44));
      setTimeout(() => {
        req.destroy();
        setTimeout(resolve, 60);
      }, 40);
    });
    // Wait briefly for server socket close handler to settle under high CPU load
    const waitDeadline = Date.now() + 2000;
    while (
      Date.now() < waitDeadline &&
      (getActiveUploadCount() > 0 || fs.readdirSync(uploadsDir).some((f) => !filesBeforeAbort.has(f)))
    ) {
      await new Promise((r) => setTimeout(r, 30));
    }
    const leftoverAbort = fs.readdirSync(uploadsDir).filter((f) => !filesBeforeAbort.has(f));
    assert.strictEqual(leftoverAbort.length, 0, `Aborted upload must leave no partial files, found: ${leftoverAbort.join(', ')}`);
    assert.strictEqual(getActiveUploadCount(), 0, 'Active upload count must return to 0 after abort');
    pass('H-02: Aborted mid-stream upload cleans up partial .part file cleanly');

    // 4. Concurrent upload limit (MAX_CONCURRENT_UPLOADS=1)
    process.env.MAX_CONCURRENT_UPLOADS = '1';
    const slowUploadPromise = new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/api/jobs/upload-video-only?fileName=collision_same.mp4',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/octet-stream',
            'Content-Length': '20'
          }
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString() }));
        }
      );
      req.on('error', reject);
      req.write(Buffer.from('0123456789'));
      setTimeout(() => {
        req.write(Buffer.from('abcdefghij'));
        req.end();
      }, 150);
    });
    await new Promise((r) => setTimeout(r, 40));
    const rejectedConcurrent = await httpRequest(
      port,
      'POST',
      '/api/jobs/upload-video-only?fileName=collision_same.mp4',
      { ...authHeaders, 'Content-Type': 'application/octet-stream' },
      Buffer.from('second_concurrent_upload')
    );
    assert.strictEqual(rejectedConcurrent.status, 429, `Expected 429 for excess concurrent upload, got ${rejectedConcurrent.status}`);
    const slowRes = await slowUploadPromise;
    assert.strictEqual(slowRes.status, 201);
    const slowJson = JSON.parse(slowRes.body);
    cleanupPaths.push(slowJson.filePath);

    // 5. Filename collision prevention on sequential/same-name uploads
    const secondSameName = await httpRequest(
      port,
      'POST',
      '/api/jobs/upload-video-only?fileName=collision_same.mp4',
      { ...authHeaders, 'Content-Type': 'application/octet-stream' },
      Buffer.from('another_file_same_name')
    );
    assert.strictEqual(secondSameName.status, 201);
    const secondJson = JSON.parse(secondSameName.body.toString());
    cleanupPaths.push(secondJson.filePath);
    assert.notStrictEqual(slowJson.filePath, secondJson.filePath, 'Repeated uploads with identical name must not collide');
    assert.ok(!path.basename(secondJson.filePath).endsWith('.part'), 'Final file must be atomically renamed from .part');
    pass('H-02: Concurrent upload limit (429) and collision-free atomic uploads work');

    // 6. Configurable disk space check -> 507
    process.env.MIN_FREE_DISK_BYTES = String(Number.MAX_SAFE_INTEGER);
    const lowDiskRes = await httpRequest(
      port,
      'POST',
      '/api/jobs/upload-video-only?fileName=disk_full.mp4',
      { ...authHeaders, 'Content-Type': 'application/octet-stream' },
      Buffer.from('tiny')
    );
    assert.strictEqual(lowDiskRes.status, 507, `Expected 507 for insufficient disk space, got ${lowDiskRes.status}`);
    delete process.env.MIN_FREE_DISK_BYTES;
    delete process.env.MAX_UPLOAD_BYTES;
    delete process.env.MAX_CONCURRENT_UPLOADS;
    pass('H-02: Configurable disk space check rejects uploads with 507 when free space is below threshold');

    console.log(`\n✅ ALL ${passed} PHASE 1 SECURITY TESTS PASSED!\n`);
  } finally {
    delete process.env.MIN_FREE_DISK_BYTES;
    delete process.env.MAX_UPLOAD_BYTES;
    delete process.env.MAX_CONCURRENT_UPLOADS;
    try {
      const ts = app.get(TranslationService);
      ts.clearJobs();
    } catch (_) {}
    await app.close();
    for (const p of cleanupPaths) {
      try {
        if (p && fs.existsSync(p)) {
          fs.rmSync(p, { recursive: true, force: true });
        }
      } catch (_) {}
    }
  }
}

runPhase1Tests().catch((err) => {
  console.error('\n❌ PHASE 1 SECURITY TESTS FAILED:', err);
  process.exit(1);
});
