import './assert-isolated';
import 'reflect-metadata';
import * as assert from 'assert';
import * as crypto from 'crypto';
import * as http from 'http';
import * as net from 'net';
import { EventEmitter } from 'events';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { BrowserService } from '../src/browser/browser.service';
import { attachClientDisconnectTracker } from '../src/router/router.controller';
import { WsHubService } from '../src/events/ws-hub.service';
import {
  validateWsUpgradeRequest,
  WS_CLOSE_CODE,
  WS_OPCODE,
  WsFrameParser
} from '../src/events/ws-protocol';
import { resetCachedAuthConfig } from '../src/security/security.config';
import { resetRateLimitsForTest } from '../src/security/security.middleware';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  ChatGPTBrowserController,
  classifyChatGptDomSignals,
  normalizeChatGptModelId,
  chatGptModelsMatch
} = require('../src/engine/chatgptBrowser');

function makeMaskedClientFrame(opcode: number, payload: Buffer, fin = true, mask = true): Buffer {
  const len = payload.length;
  const b0 = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  const maskBit = mask ? 0x80 : 0x00;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.from([b0, maskBit | len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = b0;
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = b0;
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  if (!mask) {
    return Buffer.concat([header, payload]);
  }
  const maskKey = crypto.randomBytes(4);
  const maskedPayload = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    maskedPayload[i] = payload[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskKey, maskedPayload]);
}

function openRawWsClient(
  port: number,
  extraHeaders: Record<string, string> = {},
  options: { wsVersion?: string | null } = {}
): Promise<{
  statusLine: string;
  headersRaw: string;
  socket: net.Socket;
  initialBody: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      const wsVersion = options.wsVersion === undefined ? '13' : options.wsVersion;
      const lines = [
        'GET / HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}`,
        ...(wsVersion !== null ? [`Sec-WebSocket-Version: ${wsVersion}`] : []),
        ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
        '',
        ''
      ];
      socket.write(lines.join('\r\n'));
    });

    let buf = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const sep = buf.indexOf('\r\n\r\n');
      if (sep !== -1) {
        socket.off('data', onData);
        const headerText = buf.subarray(0, sep).toString('utf8');
        const initialBody = buf.subarray(sep + 4);
        resolve({
          statusLine: headerText.split('\r\n')[0],
          headersRaw: headerText,
          socket,
          initialBody
        });
      }
    };
    socket.on('data', onData);
    socket.on('error', reject);
  });
}

function httpPost(
  port: number,
  reqPath: string,
  headers: Record<string, string>,
  payload: unknown
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(payload);
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: reqPath,
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(raw))
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );
    req.on('error', reject);
    req.write(raw);
    req.end();
  });
}

async function runPhase4Tests() {
  const TEST_TOKEN = 'phase4-router-ws-chatgpt-token-123456';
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

  console.log('\n[Phase 4 Tests: M-03 Streaming, M-04 WebSocket, M-05 ChatGPT Matching]');

  // =========================================================================
  // M-05: ChatGPT Canonical Model Matching & Plan Separation
  // =========================================================================
  {
    // Exact & alias matching
    assert.strictEqual(normalizeChatGptModelId('GPT-4o'), 'gpt-4o');
    assert.strictEqual(normalizeChatGptModelId('4o'), 'gpt-4o');
    assert.strictEqual(normalizeChatGptModelId('ChatGPT 4o'), 'gpt-4o');
    assert.strictEqual(normalizeChatGptModelId('GPT-4o mini'), 'gpt-4o-mini');
    assert.strictEqual(normalizeChatGptModelId('4o-mini'), 'gpt-4o-mini');
    assert.strictEqual(normalizeChatGptModelId('openai-o3-mini'), 'o3-mini');
    assert.strictEqual(normalizeChatGptModelId('ChatGPT'), null);
    assert.strictEqual(normalizeChatGptModelId('Unknown'), null);

    assert.strictEqual(chatGptModelsMatch('gpt-4o', 'GPT-4o'), true);
    assert.strictEqual(chatGptModelsMatch('4o', 'ChatGPT 4o'), true);
    assert.strictEqual(chatGptModelsMatch('gpt-4o-mini', '4o mini'), true);
    assert.strictEqual(chatGptModelsMatch('o3-mini', 'openai-o3-mini'), true);

    // Similar model names must NEVER false-match via substring
    assert.strictEqual(chatGptModelsMatch('gpt-4o', 'GPT-4o mini'), false, 'gpt-4o must NOT match gpt-4o-mini');
    assert.strictEqual(chatGptModelsMatch('gpt-4', 'GPT-4o'), false, 'gpt-4 must NOT match gpt-4o');
    assert.strictEqual(chatGptModelsMatch('gpt-4.1', 'GPT-4.1 mini'), false, 'gpt-4.1 must NOT match gpt-4.1-mini');
    assert.strictEqual(chatGptModelsMatch('o3', 'o3-mini'), false, 'o3 must NOT match o3-mini');
    assert.strictEqual(chatGptModelsMatch('o3-mini', 'o3-mini-high'), false, 'o3-mini must NOT match o3-mini-high');
    assert.strictEqual(chatGptModelsMatch('gpt-5', 'GPT-5 Thinking'), false, 'gpt-5 must NOT match gpt-5-thinking');
    assert.strictEqual(chatGptModelsMatch('gpt-4o', 'ChatGPT'), false, 'generic label must NOT match specific model');
    pass('M-05: Canonical model ID matching & aliases reject similar-name substring false positives');

    // Subscription plan separation + verification failure / unknown states
    const plusCtrl = new ChatGPTBrowserController({ debugPort: 9299 });
    plusCtrl.inspectLiveDomSignals = async () => ({
      signedIn: true,
      planBadge: 'Plus',
      modelButtonText: 'GPT-4o mini',
      bodySnippet: 'ChatGPT Plus'
    });
    const plusModels = await plusCtrl.getAvailableModels();
    assert.strictEqual(plusModels.verified, true);
    assert.strictEqual(plusModels.currentModel, 'gpt-4o-mini');
    assert.strictEqual(plusModels.subscriptionPlan, 'PLUS');
    assert.strictEqual(plusModels.models[0].tier, 'UNKNOWN', 'PLUS subscription must NOT fabricate PRO model tier');

    // Requesting gpt-4o when DOM shows GPT-4o mini MUST fail verification explicitly
    const mismatchSwitch = await plusCtrl.switchModel('gpt-4o');
    assert.strictEqual(mismatchSwitch.success, false);
    assert.strictEqual(mismatchSwitch.verified, false);
    assert.strictEqual(mismatchSwitch.verificationStatus, 'VERIFICATION_FAILED');

    // Requesting exact alias 4o-mini succeeds and verifies
    const exactSwitch = await plusCtrl.switchModel('4o-mini');
    assert.strictEqual(exactSwitch.success, true);
    assert.strictEqual(exactSwitch.verified, true);
    assert.strictEqual(exactSwitch.verificationStatus, 'VERIFIED');
    assert.strictEqual(exactSwitch.observedCanonicalModel, 'gpt-4o-mini');

    // Pro account with generic "ChatGPT" DOM button -> plan=PRO, model=UNKNOWN (never fabricated)
    const proCtrl = new ChatGPTBrowserController({ debugPort: 9298 });
    proCtrl.inspectLiveDomSignals = async () => ({
      signedIn: true,
      planBadge: 'Pro',
      modelButtonText: 'ChatGPT',
      bodySnippet: 'ChatGPT Pro'
    });
    const proSwitch = await proCtrl.switchModel('gpt-5-pro');
    assert.strictEqual(proSwitch.success, false);
    assert.strictEqual(proSwitch.verified, false);
    assert.strictEqual(proSwitch.verificationStatus, 'UNKNOWN');
    assert.strictEqual(proSwitch.subscriptionPlan, 'PRO');

    const proDom = classifyChatGptDomSignals({ signedIn: true, planBadge: 'Pro', modelButtonText: 'ChatGPT', bodySnippet: 'ChatGPT Pro' });
    assert.strictEqual(proDom.plan, 'PRO');
    assert.strictEqual(proDom.modelVerified, false);
    pass('M-05: PLUS/PRO plan stays separate from model tier; unverified/mismatched switches return UNKNOWN / VERIFICATION_FAILED');
  }

  // =========================================================================
  // M-04: Unit tests on WsFrameParser (fragmentation, multi-frame, invalid frames)
  // =========================================================================
  {
    const parser = new WsFrameParser({ maxPayloadBytes: 256, requireMask: true });

    // 1. Multiple frames in one TCP chunk: PING + TEXT
    const pingFrame = makeMaskedClientFrame(WS_OPCODE.PING, Buffer.from('hi'), true, true);
    const textFrame = makeMaskedClientFrame(WS_OPCODE.TEXT, Buffer.from('hello world'), true, true);
    const multiEvents = parser.push(Buffer.concat([pingFrame, textFrame]));
    assert.strictEqual(multiEvents.length, 2);
    assert.strictEqual(multiEvents[0].type, 'ping');
    assert.strictEqual(multiEvents[0].data?.toString('utf8'), 'hi');
    assert.strictEqual(multiEvents[1].type, 'text');
    assert.strictEqual(multiEvents[1].text, 'hello world');

    // 2. Fragmented text frame with interleaved PING and split across odd TCP byte boundaries
    const frag1 = makeMaskedClientFrame(WS_OPCODE.TEXT, Buffer.from('Donghua '), false, true);
    const midPing = makeMaskedClientFrame(WS_OPCODE.PING, Buffer.from('mid'), true, true);
    const frag2 = makeMaskedClientFrame(WS_OPCODE.CONTINUATION, Buffer.from('Khmer '), false, true);
    const frag3 = makeMaskedClientFrame(WS_OPCODE.CONTINUATION, Buffer.from('Studio'), true, true);
    const combined = Buffer.concat([frag1, midPing, frag2, frag3]);
    const collected: any[] = [];
    for (let i = 0; i < combined.length; i += 3) {
      collected.push(...parser.push(combined.subarray(i, i + 3)));
    }
    assert.strictEqual(collected.length, 2);
    assert.strictEqual(collected[0].type, 'ping');
    assert.strictEqual(collected[0].data.toString('utf8'), 'mid');
    assert.strictEqual(collected[1].type, 'text');
    assert.strictEqual(collected[1].text, 'Donghua Khmer Studio');

    // 3. Unmasked client frame -> protocol error 1002
    const unmasked = makeMaskedClientFrame(WS_OPCODE.TEXT, Buffer.from('bad'), true, false);
    const unmaskedEv = parser.push(unmasked);
    assert.strictEqual(unmaskedEv[0].type, 'error');
    assert.strictEqual(unmaskedEv[0].closeCode, WS_CLOSE_CODE.PROTOCOL_ERROR);

    // 4. Oversized frame -> 1009 Message Too Big
    const tooBig = makeMaskedClientFrame(WS_OPCODE.TEXT, Buffer.alloc(300, 0x41), true, true);
    const bigEv = parser.push(tooBig);
    assert.strictEqual(bigEv[0].type, 'error');
    assert.strictEqual(bigEv[0].closeCode, WS_CLOSE_CODE.MESSAGE_TOO_BIG);

    // 5. Fragmented control frame -> 1002 Protocol Error
    const badPing = makeMaskedClientFrame(WS_OPCODE.PING, Buffer.from('x'), false, true);
    const badPingEv = parser.push(badPing);
    assert.strictEqual(badPingEv[0].type, 'error');
    assert.strictEqual(badPingEv[0].closeCode, WS_CLOSE_CODE.PROTOCOL_ERROR);

    pass('M-04: WsFrameParser handles multi-frame chunks, fragmented messages, interleaved ping, and invalid frames');
  }

  // =========================================================================
  // Phase 6: Strict WebSocket Version Validation (RFC 6455 version 13 required)
  // =========================================================================
  {
    const validKey = crypto.randomBytes(16).toString('base64');
    const makeMockReq = (headers: Record<string, string>) => ({ headers } as any);

    const ok13 = validateWsUpgradeRequest(
      makeMockReq({
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-version': '13',
        'sec-websocket-key': validKey
      })
    );
    assert.strictEqual(ok13.ok, true, 'Sec-WebSocket-Version: 13 must be accepted');

    const missingVer = validateWsUpgradeRequest(
      makeMockReq({
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': validKey
      })
    );
    assert.strictEqual(missingVer.ok, false, 'Missing Sec-WebSocket-Version must be rejected');
    assert.strictEqual(missingVer.statusCode, 400);

    const unsupportedVer = validateWsUpgradeRequest(
      makeMockReq({
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-version': '8',
        'sec-websocket-key': validKey
      })
    );
    assert.strictEqual(unsupportedVer.ok, false, 'Unsupported Sec-WebSocket-Version must be rejected');
    assert.strictEqual(unsupportedVer.statusCode, 426);
    pass('Phase 6: validateWsUpgradeRequest requires exact Sec-WebSocket-Version: 13 and rejects missing/unsupported versions');
  }

  // =========================================================================
  // Phase 1: Router Client Disconnect Lifecycle Unit Tests
  // =========================================================================
  {
    // 1. Normal request body completion (req 'end' + req 'close') must NOT abort ongoing AI response
    const req1 = new EventEmitter() as any;
    const sock1 = new EventEmitter() as any;
    const res1 = new EventEmitter() as any;
    res1.socket = sock1;
    res1.writableEnded = false;
    res1.writableFinished = false;
    req1.socket = sock1;

    const ac1 = new AbortController();
    let abortCount1 = 0;
    ac1.signal.addEventListener('abort', () => abortCount1++);
    const tracker1 = attachClientDisconnectTracker(req1, res1, ac1);

    req1.complete = true;
    req1.emit('end');
    req1.emit('close');
    assert.strictEqual(tracker1.isDisconnected(), false, 'Normal req close after body read must NOT mark disconnected');
    assert.strictEqual(ac1.signal.aborted, false, 'Normal req close must NOT abort ongoing AI operation');
    assert.strictEqual(abortCount1, 0);

    // Completed response (res 'finish' then 'close' + socket 'close') must NOT abort
    res1.writableEnded = true;
    res1.writableFinished = true;
    res1.emit('finish');
    res1.emit('close');
    sock1.emit('close');
    assert.strictEqual(tracker1.isDisconnected(), false, 'Completed response must NOT be marked disconnected');
    assert.strictEqual(ac1.signal.aborted, false, 'Completed response must NOT be aborted');
    assert.strictEqual(req1.listenerCount('aborted'), 0);
    assert.strictEqual(res1.listenerCount('close'), 0);
    assert.strictEqual(res1.listenerCount('finish'), 0);
    assert.strictEqual(sock1.listenerCount('close'), 0);

    // 2. Genuine client disconnect with multiple events aborts exactly ONCE and cleans up all listeners
    const req2 = new EventEmitter() as any;
    const sock2 = new EventEmitter() as any;
    const res2 = new EventEmitter() as any;
    res2.socket = sock2;
    res2.writableEnded = false;
    res2.writableFinished = false;
    req2.socket = sock2;

    const ac2 = new AbortController();
    let abortCount2 = 0;
    ac2.signal.addEventListener('abort', () => abortCount2++);
    const tracker2 = attachClientDisconnectTracker(req2, res2, ac2);

    res2.emit('close');
    sock2.emit('close');
    req2.emit('aborted');
    res2.emit('error', new Error('EPIPE'));
    tracker2.cleanup();
    tracker2.cleanup();
    assert.strictEqual(tracker2.isDisconnected(), true);
    assert.strictEqual(ac2.signal.aborted, true);
    assert.strictEqual(abortCount2, 1, 'Multiple disconnect events must trigger abort only once');
    assert.strictEqual(req2.listenerCount('aborted'), 0);
    assert.strictEqual(res2.listenerCount('close'), 0);
    assert.strictEqual(res2.listenerCount('error'), 0);
    assert.strictEqual(sock2.listenerCount('close'), 0);

    pass('Phase 1: Client disconnect tracker ignores normal req.close, handles real disconnects once, and cleans up all listeners');
  }

  // =========================================================================
  // Live NestJS Server Tests for M-03 (Streaming Router) & M-04 (Live WebSocket)
  // =========================================================================
  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error'] });
  configureApp(app);
  const wsHub = app.get(WsHubService);
  const browserService = app.get(BrowserService);
  const httpServer = app.getHttpServer();
  wsHub.attachToServer(httpServer);
  await app.listen(0, '127.0.0.1');
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const authHeaders = { Authorization: `Bearer ${TEST_TOKEN}` };

  try {
    // --- M-04 Live WebSocket tests ---
    // Unauthorized upgrade rejected (401)
    const unauthWs = await openRawWsClient(port);
    assert.ok(unauthWs.statusLine.includes('401'), `Expected 401, got ${unauthWs.statusLine}`);
    unauthWs.socket.destroy();

    // Missing Sec-WebSocket-Version rejected (400) with Sec-WebSocket-Version: 13 hint
    const missingVerWs = await openRawWsClient(port, authHeaders, { wsVersion: null });
    assert.ok(missingVerWs.statusLine.includes('400'), `Expected 400 for missing WS version, got ${missingVerWs.statusLine}`);
    assert.ok(missingVerWs.headersRaw.includes('Sec-WebSocket-Version: 13'));
    missingVerWs.socket.destroy();

    // Unsupported Sec-WebSocket-Version rejected (426) with Sec-WebSocket-Version: 13 hint
    const badVerWs = await openRawWsClient(port, authHeaders, { wsVersion: '12' });
    assert.ok(badVerWs.statusLine.includes('426'), `Expected 426 for unsupported WS version, got ${badVerWs.statusLine}`);
    assert.ok(badVerWs.headersRaw.includes('Sec-WebSocket-Version: 13'));
    badVerWs.socket.destroy();
    pass('Phase 6: Live WebSocket server rejects missing (400) and unsupported (426) Sec-WebSocket-Version while accepting version 13');

    // Authenticated upgrade connects, handles ping -> pong, fragmented message, and clean close
    const receivedMessages: string[] = [];
    wsHub.onClientMessage = (_sock, msg) => receivedMessages.push(msg);

    const authedWs = await openRawWsClient(port, authHeaders);
    assert.ok(authedWs.statusLine.includes('101'), `Expected 101, got ${authedWs.statusLine}`);
    assert.strictEqual(wsHub.getClientCount(), 1);

    const serverFrameParser = new WsFrameParser({ requireMask: false });
    const serverEvents: any[] = [];
    if (authedWs.initialBody.length > 0) {
      serverEvents.push(...serverFrameParser.push(authedWs.initialBody));
    }
    authedWs.socket.on('data', (chunk) => {
      serverEvents.push(...serverFrameParser.push(chunk));
    });

    // Send PING + fragmented text in one write
    const clientBurst = Buffer.concat([
      makeMaskedClientFrame(WS_OPCODE.PING, Buffer.from('ping-42'), true, true),
      makeMaskedClientFrame(WS_OPCODE.TEXT, Buffer.from('part-1-'), false, true),
      makeMaskedClientFrame(WS_OPCODE.CONTINUATION, Buffer.from('part-2'), true, true)
    ]);
    authedWs.socket.write(clientBurst);
    await new Promise((r) => setTimeout(r, 80));

    assert.ok(
      serverEvents.some((e) => e.type === 'text' && JSON.parse(e.text).type === 'init'),
      'Connected client must receive init event'
    );
    assert.ok(
      serverEvents.some((e) => e.type === 'pong' && e.data?.toString('utf8') === 'ping-42'),
      'Server must reply to PING with matching PONG payload'
    );
    assert.deepStrictEqual(receivedMessages, ['part-1-part-2']);

    // Send clean close frame -> server removes client
    const closePayload = Buffer.alloc(2);
    closePayload.writeUInt16BE(WS_CLOSE_CODE.NORMAL, 0);
    authedWs.socket.write(makeMaskedClientFrame(WS_OPCODE.CLOSE, closePayload, true, true));
    await new Promise((r) => setTimeout(r, 60));
    assert.strictEqual(wsHub.getClientCount(), 0, 'Client must be removed after close frame');
    authedWs.socket.destroy();

    // Invalid unmasked frame disconnects client with RFC close code 1002
    const badFrameWs = await openRawWsClient(port, authHeaders);
    assert.ok(badFrameWs.statusLine.includes('101'));
    const badServerParser = new WsFrameParser({ requireMask: false });
    const badServerEvents: any[] = [];
    if (badFrameWs.initialBody.length > 0) badServerEvents.push(...badServerParser.push(badFrameWs.initialBody));
    badFrameWs.socket.on('data', (c) => badServerEvents.push(...badServerParser.push(c)));
    badFrameWs.socket.write(makeMaskedClientFrame(WS_OPCODE.TEXT, Buffer.from('unmasked'), true, false));
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(
      badServerEvents.some((e) => e.type === 'close' && e.closeCode === WS_CLOSE_CODE.PROTOCOL_ERROR),
      'Unmasked client frame must trigger 1002 close frame'
    );
    assert.strictEqual(wsHub.getClientCount(), 0);
    badFrameWs.socket.destroy();
    pass('M-04: Live WebSocket enforces auth, init event, ping/pong, fragmentation, clean close, and invalid frame rejection');

    // --- M-03 OpenAI-Compatible Router Streaming & Content Validation ---
    const origEnqueue = browserService.enqueuePrompt.bind(browserService);

    // 1. Reject unsupported image_url content explicitly with 400
    const imgRes = await httpPost(port, '/v1/chat/completions', authHeaders, {
      model: 'gemini-web-auto',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Describe this image' },
            { type: 'image_url', image_url: { url: 'https://example.com/a.png' } }
          ]
        }
      ]
    });
    assert.strictEqual(imgRes.status, 400, `Expected 400 for image_url content, got ${imgRes.status}`);
    assert.ok(imgRes.body.includes('unsupported_content_type'));

    const v1betaImg = await httpPost(port, '/v1beta/models/gemini-pro:generateContent', authHeaders, {
      contents: [{ parts: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }] }]
    });
    assert.strictEqual(v1betaImg.status, 400);
    pass('M-03: Unsupported image/multimodal content parts are explicitly rejected (400)');

    // 2. Genuine incremental SSE streaming via onStreamUpdate (must NOT abort after request body finishes)
    let normalStreamAborted = false;
    (browserService as any).enqueuePrompt = async (_prompt: string, opts: any) => {
      opts?.signal?.addEventListener('abort', () => {
        normalStreamAborted = true;
      });
      await new Promise((r) => setTimeout(r, 25));
      assert.strictEqual(opts?.signal?.aborted, false, 'Normal POST body completion must NOT abort ongoing AI stream');
      opts?.onStreamUpdate?.('Hello');
      await new Promise((r) => setTimeout(r, 25));
      opts?.onStreamUpdate?.('Hello Khmer');
      await new Promise((r) => setTimeout(r, 25));
      opts?.onStreamUpdate?.('Hello Khmer Studio!');
      return 'Hello Khmer Studio!';
    };

    const sseRes = await httpPost(port, '/v1/chat/completions', authHeaders, {
      model: 'gemini-web-auto',
      stream: true,
      messages: [{ role: 'user', content: 'Say hi' }]
    });
    assert.strictEqual(sseRes.status, 200);
    assert.strictEqual(normalStreamAborted, false, 'Completed streaming response must never trigger abort');
    assert.ok(String(sseRes.headers['content-type']).includes('text/event-stream'));
    const dataLines = sseRes.body
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => l.slice(6));
    assert.strictEqual(dataLines[dataLines.length - 1], '[DONE]');
    const parsedChunks = dataLines.slice(0, -1).map((l) => JSON.parse(l));
    const contentDeltas = parsedChunks
      .map((c) => c.choices?.[0]?.delta?.content)
      .filter((v) => typeof v === 'string' && v.length > 0);
    assert.deepStrictEqual(contentDeltas, ['Hello', ' Khmer', ' Studio!'], 'Must emit genuine incremental deltas');
    assert.strictEqual(parsedChunks[parsedChunks.length - 1].choices[0].finish_reason, 'stop');
    pass('M-03: Genuine incremental SSE streaming emits progressive deltas, stop event, and [DONE]');

    // 3. Mid-stream error emits structured SSE error event + [DONE]
    (browserService as any).enqueuePrompt = async (_prompt: string, opts: any) => {
      opts?.onStreamUpdate?.('Partial...');
      throw new Error('Browser tab crashed');
    };
    const errSseRes = await httpPost(port, '/v1/chat/completions', authHeaders, {
      model: 'gemini-web-auto',
      stream: true,
      messages: [{ role: 'user', content: 'Trigger error' }]
    });
    assert.strictEqual(errSseRes.status, 200);
    assert.ok(errSseRes.body.includes('event: error'), 'Mid-stream error must emit SSE error event');
    assert.ok(errSseRes.body.includes('data: [DONE]'), 'SSE stream must terminate cleanly with [DONE]');
    pass('M-03: Mid-stream errors emit SSE error event and terminate cleanly');

    // 4. Client disconnect triggers AbortSignal cleanly
    let abortObserved = false;
    (browserService as any).enqueuePrompt = async (_prompt: string, opts: any) => {
      return new Promise<string>((resolve) => {
        opts?.signal?.addEventListener('abort', () => {
          abortObserved = true;
          resolve('');
        });
        setTimeout(() => resolve('late'), 2000);
      });
    };
    await new Promise<void>((resolve) => {
      const raw = JSON.stringify({
        model: 'gemini-web-auto',
        stream: true,
        messages: [{ role: 'user', content: 'Cancel me' }]
      });
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/v1/chat/completions',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
            'Content-Length': String(Buffer.byteLength(raw))
          }
        },
        (res) => {
          res.once('data', () => {
            req.destroy();
            setTimeout(resolve, 80);
          });
        }
      );
      req.on('error', () => resolve());
      req.write(raw);
      req.end();
    });
    assert.strictEqual(abortObserved, true, 'Client disconnect must abort underlying browser prompt signal');
    (browserService as any).enqueuePrompt = origEnqueue;
    pass('M-03: Client disconnect cleanly aborts underlying streaming request');

    console.log(`\n✅ ALL ${passed} PHASE 4 ROUTER, WEBSOCKET & CHATGPT TESTS PASSED!\n`);
  } finally {
    await app.close();
  }
}

runPhase4Tests().catch((err) => {
  console.error('\n❌ PHASE 4 TESTS FAILED:', err);
  process.exit(1);
});
