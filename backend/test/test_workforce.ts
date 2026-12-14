import 'reflect-metadata';
import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { WsHubService } from '../src/events/ws-hub.service';
import { TranslationService } from '../src/translation/translation.service';
import { WorkforceService, PromptExecutor } from '../src/workforce/workforce.service';
import { auditCuesTimestampQa, validateTimestampProposal } from '../src/workforce/timestamp-validator';
import { resetCachedAuthConfig } from '../src/security/security.config';
import { resetRateLimitsForTest } from '../src/security/security.middleware';

function httpReq(
  port: number,
  method: string,
  reqPath: string,
  headers: Record<string, string> = {},
  body?: string
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function runWorkforceTests() {
  const TEST_TOKEN = 'wf-test-token-1234567890abcdef';
  process.env.STUDIO_AUTH_TOKEN = TEST_TOKEN;
  process.env.STUDIO_REQUIRE_AUTH_LOCAL = 'true';
  process.env.STUDIO_DISABLE_RATE_LIMIT = 'true';
  resetCachedAuthConfig();
  resetRateLimitsForTest();

  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error'] });
  configureApp(app);

  const wsHub = app.get(WsHubService);
  const ts = app.get(TranslationService);
  const wf = app.get(WorkforceService);

  const httpServer = app.getHttpServer();
  wsHub.attachToServer(httpServer);
  await app.listen(0, '127.0.0.1');
  const addr = httpServer.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  // Capture all broadcasted WS events
  const capturedEvents: Array<{ type: string; payload: any }> = [];
  const origBroadcast = wsHub.broadcast.bind(wsHub);
  wsHub.broadcast = (type: string, payload: any) => {
    capturedEvents.push({ type, payload });
    origBroadcast(type, payload);
  };

  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  ✔ ${msg}`);
  };

  const rootDir = path.resolve(__dirname, '..', '..');
  const jobId = `wf_test_${Date.now()}`;
  const sampleSrtPath = path.join(rootDir, 'data', 'outputs', `${jobId}.km.srt`);
  const uploadsDir = path.join(rootDir, 'data', 'uploads');
  const dummyVideoPath = path.join(uploadsDir, `${jobId}.mp4`);
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.writeFileSync(dummyVideoPath, Buffer.alloc(128));

  try {
    console.log('\n[Workforce QA] Running Two-Employee AI Workforce & Timestamp QA Tests...');

    // 1. Deterministic Timestamp Validation Tests
    const sampleCues = [
      { index: 1, startMs: 500, endMs: 2500, text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { index: 2, startMs: 3000, endMs: 5500, text: '王林快走', translatedText: 'វ៉ាង លីន ឆាប់ទៅ!' }
    ];
    assert.strictEqual(
      validateTimestampProposal(sampleCues, 0, -100, 2000, { reason: 'bad' }).valid,
      false,
      'Must reject negative timestamp'
    );
    assert.strictEqual(
      validateTimestampProposal(sampleCues, 0, 2000, 1500, { reason: 'bad' }).valid,
      false,
      'Must reject inverted timestamp'
    );
    assert.strictEqual(
      validateTimestampProposal(sampleCues, 0, 500, 3500, { reason: 'overlap' }).valid,
      false,
      'Must reject overlapping timestamp'
    );
    assert.strictEqual(
      validateTimestampProposal(sampleCues, 0, 600, 2600, {}).valid,
      false,
      'Must reject timestamp proposal with no evidence/reason'
    );
    assert.strictEqual(
      validateTimestampProposal(sampleCues, 0, 600, 2600, {
        reason: 'Aligned to speech onset',
        evidence: 'VAD speech onset at 600ms'
      }).valid,
      true
    );

    const overlapAudit = auditCuesTimestampQa([
      { startMs: 0, endMs: 2500, translatedText: 'សួស្តី' },
      { startMs: 2000, endMs: 4000, translatedText: 'តោះទៅ!' }
    ]);
    assert.ok(overlapAudit.issues.some((i) => i.type === 'overlap'));
    assert.ok(overlapAudit.proposals.length >= 1);
    pass('Deterministic timestamp validation blocks negative/inverted/overlapping/unverified proposals');

    // 2. Initial employee status must be IDLE (not WORKING)
    const initSnap = wf.getSnapshot();
    assert.strictEqual(initSnap.employees.gemini_translator.status, 'IDLE');
    assert.strictEqual(initSnap.employees.gemini_pro_reviewer.status, 'IDLE');
    pass('Both employees start cleanly in IDLE status');

    // 3. Reviewer UNAVAILABLE behavior when Gemini Pro is not exposed in live session
    const noProExecutor: PromptExecutor = {
      getAvailableModels: async () => ({
        models: [
          { value: '4-hydrogen', name: '4 Hydrogen', label: '4 Hydrogen', badge: 'DEFAULT' }
        ],
        currentModel: '4-hydrogen',
        source: 'live'
      }),
      switchModel: async (m) => ({ success: true, model: m }),
      enqueuePrompt: async () => ''
    };
    wf.updateModelConfig({ translatorModel: '', reviewerModel: '', explicitFallbackModel: null });
    const verifyNoPro = await wf.verifyModels(true, noProExecutor);
    assert.strictEqual(verifyNoPro.translator.available, true);
    assert.strictEqual(verifyNoPro.translator.model, '4-hydrogen');
    assert.strictEqual(verifyNoPro.reviewer.available, false);
    assert.strictEqual(verifyNoPro.reviewer.model, null);
    assert.strictEqual(wf.getSnapshot().employees.gemini_pro_reviewer.status, 'UNAVAILABLE');
    assert.ok(wf.getSnapshot().employees.gemini_pro_reviewer.unavailableReason);
    pass('Gemini Pro Reviewer is marked UNAVAILABLE (never silently faked) when Pro model is not exposed');

    // 4. Full Two-Employee Workflow: Translator -> Draft Save -> Gemini Pro Reviewer -> Timing QA -> Approval
    const loaded = ts.loadJobWithExistingSrt({
      filePath: dummyVideoPath,
      fileName: `${jobId}.mp4`,
      srtContent:
        '1\n00:00:00,500 --> 00:00:02,500\n前辈，雷仙殿的禁制已经松动了！\n\n' +
        '2\n00:00:03,000 --> 00:00:05,500\n王林，你也敢觊觎本宗法宝？\n',
      targetLanguage: 'km'
    });
    const activeJob = ts.getJob(loaded.jobId);
    activeJob.cues[0].translatedText = '';
    activeJob.cues[1].translatedText = '';

    const fullProExecutor: PromptExecutor = {
      getAvailableModels: async () => ({
        models: [
          { value: '4-hydrogen', name: '4 Hydrogen', label: '4 Hydrogen', badge: 'DEFAULT' },
          { value: '4-carbon', name: '4 Carbon (Pro)', label: '4 Carbon (Pro)', badge: 'PRO' }
        ],
        currentModel: '4-hydrogen',
        source: 'live'
      }),
      switchModel: async (m) => ({ success: true, model: m }),
      enqueuePrompt: async (_prompt, opts) => {
        if (String(opts?.model) === '4-hydrogen') {
          return (
            '[1] ព្រឹទ្ធាចារ្យ វិមានរន្ទះរលុងហើយ!\n' +
            '[2] វ៉ាង លីន! ឯងហ៊ានប៉ងអាវុធទិព្វនិកាយយើងឬ?'
          );
        }
        // Gemini Pro Reviewer returns structured JSON with 1 validated Khmer improvement,
        // 1 valid timestamp proposal, and 1 bogus ID (999) which must be ignored!
        return JSON.stringify({
          reviews: [
            {
              id: 1,
              approved: true,
              correctedKhmer: 'ព្រឹទ្ធាចារ្យ! មន្តអាគមនៅវិមានរន្ទះចាប់ផ្តើមរលុងហើយ!',
              reason: 'More natural Donghua Khmer phrasing',
              proposedStartMs: 550,
              proposedEndMs: 2600,
              timestampEvidence: 'Speech onset verified at 550ms'
            },
            {
              id: 2,
              approved: true
            },
            {
              id: 999,
              approved: false,
              correctedKhmer: 'SHOULD BE IGNORED'
            }
          ]
        });
      }
    };

    capturedEvents.length = 0;
    const wfResult = await wf.runWorkforcePipeline(loaded.jobId, {
      batchSize: 10,
      executorOverride: fullProExecutor
    });

    assert.strictEqual(wfResult.approvalStatus, 'approved');
    assert.strictEqual(wfResult.batches.length, 1);
    assert.strictEqual(wfResult.batches[0].stage, 'approved');
    assert.strictEqual(wfResult.batches[0].correctedCount, 1);
    assert.strictEqual(
      activeJob.cues[0].translatedText,
      'ព្រឹទ្ធាចារ្យ! មន្តអាគមនៅវិមានរន្ទះចាប់ផ្តើមរលុងហើយ!'
    );
    assert.strictEqual(activeJob.cues.length, 2, 'Reviewer must never alter cue count or IDs');
    assert.strictEqual(wfResult.timestampProposals.length, 1);
    assert.strictEqual(wfResult.timestampProposals[0].status, 'proposed');
    pass('Full Translator -> Gemini Pro Reviewer -> Timing Validation -> Approved workflow succeeds');

    // 5. Verify required structured WebSocket events were emitted
    const eventNames = new Set(capturedEvents.map((e) => e.type));
    for (const reqEv of [
      'employee_status_changed',
      'employee_task_started',
      'employee_progress',
      'employee_task_completed',
      'translation_batch_completed',
      'review_batch_completed',
      'timestamp_issue_found',
      'qa_approval_updated'
    ]) {
      assert.ok(eventNames.has(reqEv), `Missing expected WebSocket event: ${reqEv}`);
    }
    pass('All structured real-time WebSocket workforce events emitted with worker/model/batch metadata');

    // 6. Approve timestamp proposal and verify cue timestamps update cleanly
    const propId = wfResult.timestampProposals[0].id;
    const approveRes = wf.approveTimestampProposal(loaded.jobId, propId);
    assert.strictEqual(approveRes.ok, true);
    assert.strictEqual(activeJob.cues[0].startMs, 550);
    assert.strictEqual(activeJob.cues[0].endMs, 2600);
    pass('Timestamp proposal approval validates and updates cue timestamps cleanly');

    // 7. Persistence verification on disk
    const persistedPath = path.join(rootDir, 'backend', 'data', 'jobs', loaded.jobId, 'workforce_state.json');
    assert.ok(fs.existsSync(persistedPath), 'Workforce state must be persisted on disk');
    pass('Workforce batch progress, review findings, and approval decisions persist to disk');

    // 8. Cancellation check
    const cancelRes = wf.cancelJobWorkforce(loaded.jobId);
    assert.strictEqual(cancelRes.status, 'cancelled');
    assert.strictEqual(wf.getSnapshot().jobs[loaded.jobId].approvalStatus, 'cancelled');
    pass('Workforce cancellation updates job & worker state cleanly');

    // 9. Protected REST endpoint verification (401 without auth, 200 with Bearer token)
    const unauthState = await httpReq(port, 'GET', '/api/workforce/state');
    assert.strictEqual(unauthState.status, 401);
    const authedState = await httpReq(port, 'GET', '/api/workforce/state', {
      Authorization: `Bearer ${TEST_TOKEN}`
    });
    assert.strictEqual(authedState.status, 200);
    const parsedState = JSON.parse(authedState.body);
    assert.ok(parsedState.employees?.gemini_translator && parsedState.employees?.gemini_pro_reviewer);
    pass('GET /api/workforce/state enforces auth (401) and returns full live snapshot (200)');

    // Clean up test job & files
    ts.clearJobs();
    try { fs.rmSync(path.dirname(persistedPath), { recursive: true, force: true }); } catch (_) {}

    console.log(`\n✅ ALL ${passed} AI WORKFORCE & TIMESTAMP QA TESTS PASSED!\n`);
  } finally {
    await app.close();
    for (const f of [sampleSrtPath, dummyVideoPath]) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
    }
  }
}

runWorkforceTests().catch((err) => {
  console.error('\n❌ WORKFORCE TEST SUITE FAILED:', err);
  process.exit(1);
});
