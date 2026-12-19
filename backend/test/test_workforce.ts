import './assert-isolated';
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
import { classifyModel, classifyModels, modelsMatch } from '../src/workforce/model-classifier';
import { auditCuesTimestampQa, validateTimestampProposal } from '../src/workforce/timestamp-validator';
import { resetCachedAuthConfig } from '../src/security/security.config';
import { resetRateLimitsForTest } from '../src/security/security.middleware';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { GeminiBrowserController, parsePickerMenuItems } = require('../src/engine/geminiBrowser');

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

  const rootDir = path.resolve(__dirname, '..', '..');
  const configPath = path.join(rootDir, 'backend', 'data', 'workforce_config.json');
  const originalConfigRaw = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;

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

  const jobId = `wf_test_${Date.now()}`;
  const sampleSrtPath = path.join(rootDir, 'data', 'outputs', `${jobId}.km.srt`);
  const uploadsDir = path.join(rootDir, 'data', 'uploads');
  const dummyVideoPath = path.join(uploadsDir, `${jobId}.mp4`);
  fs.mkdirSync(uploadsDir, { recursive: true });
  require('node:child_process').execFileSync('ffmpeg', [
    '-v','error','-f','lavfi','-i','color=black:s=160x90:r=2:d=12','-c:v','libx264',dummyVideoPath
  ]);

  try {
    console.log('\n[Workforce QA] Running Model Detection, Classification & AI Workforce Tests...');

    // =========================================================================
    // 1. Picker Menu Item Parsing Tests (geminiBrowser.js)
    // =========================================================================
    const parsedMenu = parsePickerMenuItems([
      { lines: ['Auto', 'Adapts to your needs'], explicitBadges: [], selected: false, locked: false },
      { lines: ['Everyday help', '4 Hydrogen'], explicitBadges: [], selected: true, locked: false },
      { lines: ['Deeper analysis', '4 Neon', 'NEW'], explicitBadges: ['NEW'], selected: false, locked: false },
      { lines: ['Code & complex work', '4 Carbon'], explicitBadges: [], selected: false, locked: true },
      { lines: ['Thinking level'], explicitBadges: [], selected: false },
      { lines: ['Low'], explicitBadges: [], selected: false },
      { lines: ['Medium'], explicitBadges: [], selected: false },
      { lines: ['High'], explicitBadges: [], selected: false },
      { lines: ['Low', 'Fast responses'], explicitBadges: [], inThinkingGroup: true }
    ]);
    assert.strictEqual(parsedMenu.length, 3, 'Must exclude locked models and thinking-level options (Low, Medium, High)');
    assert.strictEqual(parsedMenu[0].value, 'auto');
    assert.strictEqual(parsedMenu[0].name, 'Auto');
    assert.strictEqual(parsedMenu[0].description, 'Adapts to your needs');
    assert.strictEqual(parsedMenu[0].badge, undefined, 'Must not fabricate badge when none displayed');
    assert.strictEqual(parsedMenu[1].value, '4-hydrogen');
    assert.strictEqual(parsedMenu[1].name, '4 Hydrogen');
    assert.strictEqual(parsedMenu[1].description, 'Everyday help');
    assert.strictEqual(parsedMenu[1].badge, undefined, 'Must not assume last line is a badge');
    assert.strictEqual(parsedMenu[2].value, '4-neon');
    assert.strictEqual(parsedMenu[2].name, '4 Neon');
    assert.strictEqual(parsedMenu[2].description, 'Deeper analysis');
    assert.strictEqual(parsedMenu[2].badge, 'NEW');
    pass('Picker menu parser preserves exact names/descriptions, captures badges separately, and excludes Low/Medium/High thinking levels');

    const picker = new GeminiBrowserController();
    const auto = { found: true, rawText: 'Auto keyboard_arrow_down' };
    const flash = { found: true, rawText: 'Flash keyboard_arrow_down' };
    const replies: unknown[] = [auto];
    picker.page = {
      isClosed: () => false,
      pressEscape: async () => {},
      waitForTimeout: async () => {},
      evaluate: async () => replies.shift()
    };
    const alreadySelected = await picker.switchModel('auto');
    assert.strictEqual(alreadySelected.verified, true);
    assert.strictEqual(alreadySelected.observedLabel, 'Auto');
    for (const after of [auto, flash]) {
      // Two initial reads, open picker, list options, click, then verify the result.
      replies.push(flash, flash, { found: true }, [{ idx: 0, lines: ['Auto', 'keyboard_arrow_down'] }], true, after);
      const result = await picker.switchModel('auto');
      assert.strictEqual(result.verified, after === auto);
      assert.strictEqual(result.observedModel, after === auto ? 'auto' : 'flash');
    }
    replies.push({ found: true, rawText: 'keyboard_arrow_down' });
    assert.strictEqual((await picker.getSelectedModel()).found, false);
    assert.strictEqual(modelsMatch('auto', null, auto.rawText), true);
    assert.strictEqual(modelsMatch('4-neon', 'Neon High\nkeyboard_arrow_down'), true);
    assert.strictEqual(modelsMatch('4-neon', '3 Neon keyboard_arrow_down'), false);
    assert.strictEqual(modelsMatch('auto', 'Auto Preview keyboard_arrow_down'), false);
    pass('Gemini picker ignores dropdown icons while requiring the selected model to match');

    // =========================================================================
    // 2. Centralized Model Classification Tests
    // =========================================================================
    const hydrogen = classifyModel(
      { value: '4-hydrogen', name: '4 Hydrogen', description: 'Everyday help' },
      { source: 'live' }
    );
    assert.notStrictEqual(hydrogen.tier, 'PRO', 'Hydrogen must NOT be classified as PRO');
    assert.strictEqual(hydrogen.isPro, false);
    assert.strictEqual(hydrogen.tier, 'UNKNOWN', 'Missing badge must result in UNKNOWN');
    assert.strictEqual(hydrogen.verificationSource, 'LIVE');

    const neon = classifyModel(
      { value: '4-neon', name: '4 Neon', description: 'Deeper analysis for pro workflows', badge: 'NEW' },
      { source: 'live' }
    );
    assert.notStrictEqual(neon.tier, 'PRO', 'Neon must NOT be classified as PRO');
    assert.strictEqual(neon.isPro, false);
    assert.strictEqual(neon.tier, 'UNKNOWN', 'Ambiguous NEW badge must result in UNKNOWN');

    const carbonByNameOnly = classifyModel(
      { value: '4-carbon', name: '4 Carbon', description: 'Code & complex work' },
      { source: 'live' }
    );
    assert.notStrictEqual(carbonByNameOnly.tier, 'PRO', 'Carbon must NOT be classified as PRO based on name alone');
    assert.strictEqual(carbonByNameOnly.isPro, false);
    assert.strictEqual(carbonByNameOnly.tier, 'UNKNOWN');

    const thinkingByNameOnly = classifyModel(
      { value: '2.5-thinking', name: 'Gemini Thinking Pro Preview', description: 'Advanced pro reasoning', badge: 'BETA' },
      { source: 'live' }
    );
    assert.strictEqual(thinkingByNameOnly.tier, 'UNKNOWN', 'Keywords in name/description or BETA badge must result in UNKNOWN');

    const explicitLivePro = classifyModel(
      { value: 'gemini-pro-live', name: 'Gemini Advanced', description: 'Complex tasks', badge: 'PRO' },
      { source: 'live' }
    );
    assert.strictEqual(explicitLivePro.tier, 'PRO', 'Explicit live PRO badge must be recognized as PRO');
    assert.strictEqual(explicitLivePro.isPro, true);
    assert.strictEqual(explicitLivePro.verificationSource, 'LIVE');

    const fallbackProRejected = classifyModel(
      { value: '4-carbon', name: '4 Carbon', badge: 'PRO' },
      { source: 'fallback' }
    );
    assert.strictEqual(fallbackProRejected.tier, 'UNKNOWN', 'Fallback suggestions must NEVER be classified as verified PRO');
    assert.strictEqual(fallbackProRejected.verificationSource, 'UNVERIFIED');

    const standardExplicit = classifyModel(
      { value: '4-hydrogen', name: '4 Hydrogen', badge: 'STANDARD' },
      { source: 'live' }
    );
    assert.strictEqual(standardExplicit.tier, 'STANDARD');
    assert.strictEqual(modelsMatch('4-hydrogen', '4 Hydrogen'), true);
    assert.strictEqual(modelsMatch('4-carbon', '4-hydrogen'), false);
    pass('Centralized classifier: Hydrogen/Neon/Carbon are never auto-Pro; explicit live PRO badge works; missing/ambiguous badges -> UNKNOWN');

    // =========================================================================
    // 3. Deterministic Timestamp Validation Tests
    // =========================================================================
    const sampleCues = [
      { index: 1, startMs: 500, endMs: 2500, text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { index: 2, startMs: 3000, endMs: 5500, text: '王林快走', translatedText: 'វ៉ាង លីន ឆាប់ទៅ!' }
    ];
    assert.strictEqual(
      validateTimestampProposal(sampleCues, 0, -100, 2000, { reason: 'bad' }).valid,
      false
    );
    assert.strictEqual(
      validateTimestampProposal(sampleCues, 0, 2000, 1500, { reason: 'bad' }).valid,
      false
    );
    assert.strictEqual(
      validateTimestampProposal(sampleCues, 0, 500, 3500, { reason: 'overlap' }).valid,
      false
    );
    assert.strictEqual(
      validateTimestampProposal(sampleCues, 0, 600, 2600, {}).valid,
      false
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

    // Timestamp policy: duplicate segments and media-duration overruns must be
    // detected, while intentional simultaneous dialogue (same window, different
    // text) stays unflagged and timestamps remain integer milliseconds.
    const dupAudit = auditCuesTimestampQa(
      [
        { startMs: 1000, endMs: 3000, text: '你好', translatedText: 'សួស្តី' },
        { startMs: 1000, endMs: 3000, text: '你好', translatedText: 'សួស្តី' },
        { startMs: 1000, endMs: 3000, text: '再见', translatedText: 'លាហើយ' },
        { startMs: 4000, endMs: 900000, text: '太长', translatedText: 'យូរពេក' }
      ],
      { maxDurationSec: 10 }
    );
    assert.ok(
      dupAudit.issues.filter((i) => i.type === 'duplicate').length === 1,
      'Exactly the identical window+text cue is flagged as duplicate'
    );
    assert.ok(
      !dupAudit.issues.some((i) => i.type === 'duplicate' && i.cueIndex === 2),
      'Simultaneous dialogue with different text must not be flagged as duplicate'
    );
    assert.ok(
      dupAudit.issues.some((i) => i.type === 'exceeds_media_duration'),
      'Cue ending beyond probed media duration must be an error'
    );
    assert.ok(
      Number.isInteger(dupAudit.issues[0].startMs) && Number.isInteger(dupAudit.issues[0].endMs)
    );
    assert.strictEqual(
      validateTimestampProposal(sampleCues, 0, 600, 2600, {
        reason: 'Aligned to speech onset',
        evidence: 'VAD speech onset at 600ms',
        maxDurationSec: 2
      }).valid,
      false,
      'Proposals must never place a cue beyond the original media duration'
    );
    pass('Timestamp audit detects duplicate segments and media-duration overruns; simultaneous dialogue preserved');

    // =========================================================================
    // 4. Missing Pro model -> Reviewer UNAVAILABLE (Hydrogen + Neon live)
    // =========================================================================
    const hydrogenNeonExecutor: PromptExecutor = {
      getAvailableModels: async () => ({
        models: [
          { value: 'auto', name: 'Auto', label: 'Auto' },
          { value: '4-hydrogen', name: '4 Hydrogen', label: '4 Hydrogen (Everyday help)', description: 'Everyday help' },
          { value: '4-neon', name: '4 Neon', label: '4 Neon (Deeper analysis)', description: 'Deeper analysis', badge: 'NEW' }
        ],
        currentModel: '4-hydrogen',
        source: 'live'
      }),
      switchModel: async (m) => ({ success: true, verified: true, model: m, observedModel: m }),
      getSelectedModel: async () => ({ found: true, rawText: '4 Hydrogen', normalizedValue: '4-hydrogen' }),
      enqueuePrompt: async () => ''
    };

    // Stale config test: saved reviewerModel="4-carbon" must NOT silently become verified!
    wf.updateModelConfig({ translatorModel: '4-hydrogen', reviewerModel: '4-carbon', explicitFallbackModel: null });
    const verifyStale = await wf.verifyModels(true, hydrogenNeonExecutor);
    assert.strictEqual(verifyStale.translator.available, true);
    assert.strictEqual(verifyStale.translator.model, '4-hydrogen');
    assert.strictEqual(verifyStale.reviewer.available, false, 'Reviewer must be unavailable when no verified Pro exists');
    assert.strictEqual(verifyStale.reviewer.model, null);
    assert.ok(
      verifyStale.configWarnings.some((w) => w.includes('4-carbon')),
      'Must emit warning for stale saved reviewer model 4-carbon'
    );
    const snapStale = wf.getSnapshot();
    assert.strictEqual(snapStale.employees.gemini_pro_reviewer.status, 'UNAVAILABLE');
    assert.strictEqual(snapStale.employees.gemini_pro_reviewer.actualModel, null);
    assert.strictEqual(snapStale.employees.gemini_pro_reviewer.isExplicitFallback, false);
    assert.strictEqual(snapStale.modelConfig.reviewerModel, '4-carbon', 'Must not silently overwrite saved config');
    pass('Missing Pro model sets reviewer UNAVAILABLE and warns about stale 4-carbon config without reusing it');

    // =========================================================================
    // 5. Explicit fallback is clearly marked STANDARD FALLBACK
    // =========================================================================
    wf.updateModelConfig({ explicitFallbackModel: '4-neon' });
    const verifyFallback = await wf.verifyModels(true, hydrogenNeonExecutor);
    assert.strictEqual(verifyFallback.reviewer.available, true);
    assert.strictEqual(verifyFallback.reviewer.model, '4-neon');
    assert.strictEqual(verifyFallback.reviewer.isExplicitFallback, true);
    assert.notStrictEqual(verifyFallback.reviewer.tier, 'PRO', 'Fallback must never be marked PRO');
    const snapFb = wf.getSnapshot();
    assert.strictEqual(snapFb.employees.gemini_pro_reviewer.isExplicitFallback, true);
    assert.strictEqual(snapFb.employees.gemini_pro_reviewer.actualModel, '4-neon');
    assert.ok(
      (snapFb.employees.gemini_pro_reviewer.unavailableReason || '').includes('STANDARD FALLBACK'),
      'Explicit fallback must prominently indicate STANDARD FALLBACK'
    );
    assert.strictEqual(snapFb.modelConfig.explicitFallbackSelectedByUser, true);
    pass('Explicit standard-model fallback is clearly marked STANDARD FALLBACK and never verified Pro');

    // =========================================================================
    // 6. Failed model switch prevents prompt submission & records requested/observed
    // =========================================================================
    let promptSubmittedOnFailedSwitch = false;
    const failedSwitchExecutor: PromptExecutor = {
      getAvailableModels: async () => ({
        models: [
          { value: '4-hydrogen', name: '4 Hydrogen', badge: 'STANDARD' },
          { value: '4-neon', name: '4 Neon', badge: 'NEW' }
        ],
        currentModel: '4-hydrogen',
        source: 'live'
      }),
      // Simulate switchModel claiming success=true, but picker read-back shows WRONG model!
      switchModel: async (m) => ({
        success: true,
        verified: false,
        model: m,
        requestedModel: m,
        observedModel: '4-hydrogen',
        observedLabel: '4 Hydrogen'
      }),
      getSelectedModel: async () => ({
        found: true,
        rawText: '4 Hydrogen',
        normalizedValue: '4-hydrogen'
      }),
      enqueuePrompt: async () => {
        promptSubmittedOnFailedSwitch = true;
        return '[1] should never run';
      }
    };

    const switchFailRes = await wf.switchAndVerifyModel('gemini_pro_reviewer', '4-neon', failedSwitchExecutor);
    assert.strictEqual(switchFailRes.ok, false, 'Unverified/mismatched switch must fail');
    assert.strictEqual(promptSubmittedOnFailedSwitch, false, 'Prompt must NOT be submitted on failed switch');
    const snapSwitchFail = wf.getSnapshot();
    assert.strictEqual(snapSwitchFail.employees.gemini_pro_reviewer.status, 'UNAVAILABLE');
    assert.strictEqual(snapSwitchFail.employees.gemini_pro_reviewer.actualModel, null, 'Stale actualModel must be cleared');
    assert.strictEqual(snapSwitchFail.employees.gemini_pro_reviewer.requestedModel, '4-neon');
    assert.strictEqual(snapSwitchFail.employees.gemini_pro_reviewer.observedModel, '4-hydrogen');
    assert.ok(snapSwitchFail.employees.gemini_pro_reviewer.lastError);
    pass('Failed or unverified model switch blocks prompt submission, clears stale actualModel, and records requested vs observed');

    // =========================================================================
    // 7. Full Two-Employee Workflow with separate Translator & Verified Pro Reviewer models
    //    and post-switch selected-model verification
    // =========================================================================
    const loaded = ts.loadJobWithExistingSrt({
      filePath: dummyVideoPath,
      fileName: `${jobId}.mp4`,
      srtContent:
        '1\n00:00:00,500 --> 00:00:02,500\n前辈，雷仙殿的禁制已经松动了！\n\n' +
        '2\n00:00:03,000 --> 00:00:05,500\n王林，你也敢觊觎本宗法宝？\n',
      targetLanguage: 'km'
    });
    const activeJob = ts.getJob(loaded.jobId);
    // Structure changes must preserve stable IDs and the server's review metadata.
    {
      const version = activeJob.cuesVersion ?? 0;
      const remove = () => ts.editCueDeletion(loaded.jobId, 1, 'delete', version);
      assert.throws(() => ts.updateCues(loaded.jobId, activeJob.cues.slice(1)));
      for (const field of ['locked', 'humanApproved']) {
        const original = activeJob.cues[0][field];
        activeJob.cues[0][field] = true;
        assert.throws(remove, /Protected/);
        activeJob.cues[0][field] = original;
      }
      const first = structuredClone(activeJob.cues[0]);
      remove();
      assert.deepStrictEqual(activeJob.cues.map(c => c.index), [2]);
      assert.strictEqual(activeJob.cues[0].displayOrder, 1);
      assert.throws(remove, /changed/);
      assert.throws(() => ts.editCueDeletion(loaded.jobId, 2, 'undo', version + 1));
      assert.throws(() => ts.editCueDeletion(loaded.jobId, 1, 'undo', version));
      ts.editCueDeletion(loaded.jobId, 1, 'undo', version + 1);
      assert.deepStrictEqual(activeJob.cues[0], {...first, displayOrder:1});
      assert.throws(() => ts.editCueDeletion(loaded.jobId, 1, 'undo', version + 2));
    }
    activeJob.cues[0].translatedText = '';
    activeJob.cues[1].translatedText = '';

    let currentMockSelected = '4-hydrogen';
    let getSelectedCalls = 0;
    const promptModelsUsed: string[] = [];

    const fullProExecutor: PromptExecutor = {
      getAvailableModels: async () => ({
        models: [
          { value: '4-hydrogen', name: '4 Hydrogen', label: '4 Hydrogen', badge: 'STANDARD' },
          { value: 'gemini-pro-live', name: 'Gemini Pro Live', label: 'Gemini Pro Live', badge: 'PRO' }
        ],
        currentModel: currentMockSelected,
        source: 'live'
      }),
      switchModel: async (m) => {
        currentMockSelected = m;
        return {
          success: true,
          verified: true,
          model: m,
          requestedModel: m,
          observedModel: m,
          observedLabel: m === 'gemini-pro-live' ? 'Gemini Pro Live' : '4 Hydrogen'
        };
      },
      getSelectedModel: async () => {
        getSelectedCalls++;
        return {
          found: true,
          rawText: currentMockSelected === 'gemini-pro-live' ? 'Gemini Pro Live' : '4 Hydrogen',
          normalizedValue: currentMockSelected
        };
      },
      enqueuePrompt: async (_prompt, opts) => {
        promptModelsUsed.push(String(opts?.model));
        if (String(opts?.model) === '4-hydrogen') {
          return (
            '[1] ព្រឹទ្ធាចារ្យ វិមានរន្ទះរលុងហើយ!\n' +
            '[2] វ៉ាង លីន! ឯងហ៊ានប៉ងអាវុធទិព្វនិកាយយើងឬ?'
          );
        }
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
            }
          ]
        });
      }
    };

    wf.updateModelConfig({
      translatorModel: '4-hydrogen',
      reviewerModel: 'gemini-pro-live',
      explicitFallbackModel: null
    });

    capturedEvents.length = 0;
    const wfResult = await wf.runWorkforcePipeline(loaded.jobId, {
      batchSize: 10,
      executorOverride: fullProExecutor
    });

    assert.strictEqual(wfResult.approvalStatus, 'approved');
    assert.strictEqual(wfResult.batches.length, 1);
    assert.strictEqual(wfResult.batches[0].stage, 'approved');
    assert.strictEqual(wfResult.batches[0].correctedCount, 1);
    assert.deepStrictEqual(
      promptModelsUsed,
      ['4-hydrogen', 'gemini-pro-live'],
      'Translator and Reviewer must use their separately configured models'
    );
    assert.ok(getSelectedCalls >= 2, 'Each switch must be followed by selected-model verification');
    assert.strictEqual(
      activeJob.cues[0].translatedText,
      'ព្រឹទ្ធាចារ្យ! មន្តអាគមនៅវិមានរន្ទះចាប់ផ្តើមរលុងហើយ!'
    );
    assert.strictEqual(activeJob.cues.length, 2, 'Reviewer must never alter cue count or IDs');
    assert.strictEqual(wfResult.timestampProposals.length, 1);
    assert.strictEqual(wfResult.timestampProposals[0].status, 'proposed');
    pass('Full Translator -> Verified Pro Reviewer -> Timing Validation -> Approved workflow uses separate models with post-switch verification');

    // =========================================================================
    // 8. Verify required structured WebSocket events
    // =========================================================================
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
    pass('All structured real-time WebSocket workforce events emitted');

    // =========================================================================
    // 9. Approve timestamp proposal, persistence, cancellation, auth endpoint
    // =========================================================================
    const propId = wfResult.timestampProposals[0].id;
    const approveRes = await wf.approveTimestampProposal(loaded.jobId, propId);
    assert.strictEqual(approveRes.ok, true);
    assert.strictEqual(activeJob.cues[0].startMs, 550);
    assert.strictEqual(activeJob.cues[0].endMs, 2600);
    pass('Timestamp proposal approval validates and updates cue timestamps cleanly');

    const persistedPath = path.join(rootDir, 'backend', 'data', 'jobs', loaded.jobId, 'workforce_state.json');
    assert.ok(fs.existsSync(persistedPath), 'Workforce state must be persisted on disk');
    pass('Workforce state persists to disk');

    const draftVersion = activeJob.cuesVersion;
    let reviews = 0;
    const unchanged = await wf.runWorkforcePipeline(loaded.jobId, {
      batchSize: 1,
      skipTranslationIfPresent: true,
      executorOverride: {
        ...fullProExecutor,
        enqueuePrompt: async (_prompt, opts) => {
          assert.strictEqual(opts?.model, 'gemini-pro-live');
          return JSON.stringify({ reviews: [{ id: ++reviews, approved: true }] });
        }
      }
    });
    assert.strictEqual(unchanged.stageStates.gemini_translator.status, 'SKIPPED');
    assert.strictEqual(reviews, 2);
    assert.ok(unchanged.batches.every(batch => batch.stage === 'approved'));
    assert.strictEqual(activeJob.cuesVersion, draftVersion);
    pass('Reviewing pre-translated batches preserves the draft version when no corrections are made');

    const cancelRes = wf.cancelJobWorkforce(loaded.jobId);
    assert.strictEqual(cancelRes.status, 'cancelled');
    assert.strictEqual(wf.getSnapshot().jobs[loaded.jobId].approvalStatus, 'cancelled');
    pass('Workforce cancellation updates job & worker state cleanly');

    const unauthState = await httpReq(port, 'GET', '/api/workforce/state');
    assert.strictEqual(unauthState.status, 401);
    const authedState = await httpReq(port, 'GET', '/api/workforce/state', {
      Authorization: `Bearer ${TEST_TOKEN}`
    });
    assert.strictEqual(authedState.status, 200);
    const parsedState = JSON.parse(authedState.body);
    assert.ok(parsedState.employees?.gemini_translator && parsedState.employees?.gemini_pro_reviewer);
    assert.strictEqual(parsedState.employees.gemini_translator.modelTier, 'STANDARD');
    assert.strictEqual(parsedState.employees.gemini_pro_reviewer.modelTier, 'PRO');
    pass('GET /api/workforce/state enforces auth (401) and returns verified tier metadata (200)');

    // Clean up test job & files
    ts.clearJobs();
    try {
      fs.rmSync(path.dirname(persistedPath), { recursive: true, force: true });
    } catch (_) {}

    console.log(`\n✅ ALL ${passed} MODEL DETECTION & AI WORKFORCE TESTS PASSED!\n`);
  } finally {
    await app.close();
    // Restore original workforce_config.json so tests don't mutate repo state
    try {
      if (originalConfigRaw !== null) {
        fs.writeFileSync(configPath, originalConfigRaw, 'utf8');
      } else if (fs.existsSync(configPath)) {
        fs.unlinkSync(configPath);
      }
    } catch (_) {}
    for (const f of [sampleSrtPath, dummyVideoPath]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch (_) {}
    }
  }
}

runWorkforceTests().catch((err) => {
  console.error('\n❌ WORKFORCE TEST SUITE FAILED:', err);
  process.exit(1);
});
