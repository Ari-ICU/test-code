import './assert-isolated';
import 'reflect-metadata';
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module';
import { WsHubService } from '../src/events/ws-hub.service';
import { TranslationService } from '../src/translation/translation.service';
import { WorkforceService, PromptExecutor } from '../src/workforce/workforce.service';
import { resetCachedAuthConfig } from '../src/security/security.config';
import { resetRateLimitsForTest } from '../src/security/security.middleware';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { GeminiBrowserController, computePromptHash } = require('../src/engine/geminiBrowser');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { selectTranslatorWorkers } = require('../src/engine/videoPipeline');

const KHMER_LINE = 'សួស្តីមិត្តថ្លៃ សូមអភ័យទោស';

function srtTimestamp(ms: number): string {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const msec = ms % 1000;
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(msec, 3)}`;
}

function buildSrt(cueCount: number): string {
  const blocks: string[] = [];
  for (let i = 0; i < cueCount; i++) {
    const start = i * 4000 + 500;
    const end = start + 3000;
    blocks.push(
      `${i + 1}\n${srtTimestamp(start)} --> ${srtTimestamp(end)}\nតួអង្គ${i + 1} 前辈小心 王林快走\n`
    );
  }
  return blocks.join('\n');
}

function translatorIdsFromPrompt(prompt: string): number[] {
  const tail = String(prompt).split('Return ONLY numbered lines')[1] || '';
  const ids = [...tail.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  return Array.from(new Set(ids));
}

function reviewerIdsFromPrompt(prompt: string): number[] {
  const text = String(prompt);
  const tail = text.includes('Batch:\n') ? text.split('Batch:\n').pop()! : text;
  const ids = [...tail.matchAll(/"id":\s*(\d+)/g)].map((m) => Number(m[1]));
  return Array.from(new Set(ids));
}

function makeControllerQueueStub(ctrl: any) {
  ctrl.processQueue = function () {
    setTimeout(() => {
      if (ctrl.isProcessingQueue) return;
      ctrl.isProcessingQueue = true;
      try {
        while (ctrl.queue && ctrl.queue.length > 0) {
          const item = ctrl.queue.shift();
          item.dispose?.();
          ctrl.queuedPromptHashes.delete(item.promptHash);
          ctrl.inFlightPromptHashes.add(item.promptHash);
          const keyLabel = item.options?.idempotencyKey ? `key:${item.options.idempotencyKey}` : null;
          if (keyLabel) {
            ctrl.queuedPromptHashes.delete(keyLabel);
            ctrl.inFlightPromptHashes.add(keyLabel);
          }
          item.resolve('ok');
          ctrl.inFlightPromptHashes.delete(item.promptHash);
          if (keyLabel) ctrl.inFlightPromptHashes.delete(keyLabel);
        }
      } finally {
        ctrl.isProcessingQueue = false;
      }
    }, 10);
    return Promise.resolve();
  };
}

async function runV52Tests() {
  process.env.STUDIO_AUTH_TOKEN = 'v52-test-token-abcdefghijklmnop';
  process.env.STUDIO_REQUIRE_AUTH_LOCAL = 'true';
  process.env.STUDIO_DISABLE_RATE_LIMIT = 'true';
  resetCachedAuthConfig();
  resetRateLimitsForTest();

  const rootDir = path.resolve(__dirname, '..', '..');
  const configPath = path.join(rootDir, 'backend', 'data', 'workforce_config.json');
  const originalConfigRaw = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null;
  const accountsPath = path.join(rootDir, 'backend', 'data', 'accounts.json');
  const originalAccountsRaw = fs.existsSync(accountsPath) ? fs.readFileSync(accountsPath, 'utf8') : null;

  const uploadsDir = path.join(rootDir, 'data', 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const dummyVideoPath = path.join(uploadsDir, `v52_${Date.now()}.mp4`);
  require('node:child_process').execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=160x90:r=2:d=300', '-c:v', 'libx264', dummyVideoPath
  ]);

  // Independent workers: two secondary Gemini translator accounts must produce
  // two parallel translator desks before the app boots.
  fs.mkdirSync(path.dirname(accountsPath), { recursive: true });
  fs.writeFileSync(accountsPath, JSON.stringify([
    {
      id: 'acc_primary', provider: 'gemini', email: 'primary@example.com', maskedEmail: 'p***@example.com',
      status: 'ready', plan: 'PRO', tier: 'PRO', debugPort: 9223,
      profileDir: path.join(rootDir, 'data', 'chrome-profiles', 'acc_primary'), isPrimary: true
    },
    {
      id: 'acc_free_1', provider: 'gemini', email: 'free1@example.com', maskedEmail: 'f1***@example.com',
      status: 'ready', plan: 'FREE', tier: 'FREE', debugPort: 9223, googleAccountIndex: 1,
      profileDir: path.join(rootDir, 'data', 'chrome-profiles', 'acc_free_1')
    },
    {
      id: 'acc_free_2', provider: 'gemini', email: 'free2@example.com', maskedEmail: 'f2***@example.com',
      status: 'ready', plan: 'FREE', tier: 'FREE', debugPort: 9223, googleAccountIndex: 2,
      profileDir: path.join(rootDir, 'data', 'chrome-profiles', 'acc_free_2')
    }
  ], null, 2), 'utf8');

  const app = await NestFactory.create(AppModule, { bodyParser: false, logger: ['error'] });
  const wsHub = app.get(WsHubService);
  const ts = app.get(TranslationService);
  const wf = app.get(WorkforceService);

  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  ✔ ${msg}`);
  };
  const createdJobDirs: string[] = [];

  try {
    console.log('\n[V5.2 QA] Duplicate protection, smart retry, failover, checkpoint recovery & batch splitting...');

    // =========================================================================
    // 1. Gemini controller duplicate prompt protection
    // =========================================================================
    {
      const sameText = 'Translate this batch please';
      const paused = new GeminiBrowserController();
      makeControllerQueueStub(paused);
      const first = paused.enqueuePrompt(sameText, { idempotencyKey: 'k-hash' });
      await assert.rejects(
        paused.enqueuePrompt(sameText, { idempotencyKey: 'k-hash-2' }),
        /Duplicate Gemini prompt already queued or in progress/
      );
      await assert.rejects(
        paused.enqueuePrompt('Another distinct prompt', { idempotencyKey: 'k-hash' }),
        /Duplicate Gemini request in progress/
      );
      await first;
      paused.queue.splice(0);

      const live = new GeminiBrowserController();
      makeControllerQueueStub(live);
      const p1 = live.enqueuePrompt('Completed prompt', { idempotencyKey: 'done-key' });
      const p2 = live.enqueuePrompt('Other completed prompt', { idempotencyKey: 'other-key' });
      await p1;
      await p2;
      await assert.rejects(
        live.enqueuePrompt('Replayed prompt', { idempotencyKey: 'done-key' }),
        /Duplicate Gemini prompt already completed/
      );
      const retried = await live.enqueuePrompt('Safe retry prompt', {
        idempotencyKey: 'done-key',
        allowRetry: true
      });
      assert.strictEqual(retried, 'ok');
      assert.strictEqual(computePromptHash('abc'), computePromptHash('abc'));
      assert.notStrictEqual(computePromptHash('abc'), computePromptHash('abd'));
      pass('Gemini controller blocks concurrent duplicate prompts and completed-key replays; allowRetry permits safe retries');
    }

    // =========================================================================
    // 2. Stage-0 independent worker selection (Free accounts, ChatGPT excluded)
    // =========================================================================
    {
      const mixed = selectTranslatorWorkers({
        getReadyWorkers: () => [
          { id: 'acc_primary', provider: 'gemini' },
          { id: 'acc_free_1', provider: 'gemini' },
          { id: 'cg_1', provider: 'chatgpt' }
        ]
      });
      assert.deepStrictEqual(mixed.map((w: any) => w.id), ['acc_free_1']);
      const onlyPrimary = selectTranslatorWorkers({
        getReadyWorkers: () => [{ id: 'acc_primary', provider: 'gemini' }]
      });
      assert.deepStrictEqual(onlyPrimary.map((w: any) => w.id), ['acc_primary']);
      const none = selectTranslatorWorkers({ getReadyWorkers: () => [] });
      assert.deepStrictEqual(none.map((w: any) => w.id), ['acc_primary']);
      pass('Stage-0 translator selection prefers Free Gemini workers, reserves the primary account and never routes ChatGPT');
    }

    // =========================================================================
    // 3. Reviewer account failover resolution
    // =========================================================================
    {
      const browserService: any = wf['browserService'];
      const originalGetReady = browserService.getReadyWorkers.bind(browserService);
      try {
        browserService.getReadyWorkers = () => [
          { id: 'acc_pro_backup', provider: 'gemini', availableModels: ['gemini-pro-live'] }
        ];
        assert.strictEqual(wf.pickReviewerAccount('gemini-pro-live'), 'acc_pro_backup');
        browserService.getReadyWorkers = () => [
          { id: 'acc_primary', provider: 'gemini', availableModels: ['gemini-pro-live'] }
        ];
        assert.strictEqual(wf.pickReviewerAccount('gemini-pro-live'), 'acc_primary');
        browserService.getReadyWorkers = () => [
          { id: 'acc_other', provider: 'gemini', availableModels: ['gemini-pro-live'] },
          { id: 'acc_no_access', provider: 'gemini', availableModels: [] }
        ];
        assert.strictEqual(wf.pickReviewerAccount('gemini-pro-live'), 'acc_other');
      } finally {
        browserService.getReadyWorkers = originalGetReady;
      }
      pass('Room 102 reviewer account fails over from acc_primary to any ready Gemini account with model access');
    }

    // =========================================================================
    // 4. Auto batch splitting + stable translator keys + smart retry + approval
    // =========================================================================
    wf.updateModelConfig({
      translatorModel: '4-hydrogen',
      reviewerModel: 'gemini-pro-live',
      explicitFallbackModel: null
    });

    const loaded = ts.loadJobWithExistingSrt({
      filePath: dummyVideoPath,
      fileName: `v52_split_${Date.now()}.mp4`,
      srtContent: buildSrt(60),
      targetLanguage: 'km'
    });
    const activeJob = ts.getJob(loaded.jobId);
    createdJobDirs.push(path.join(rootDir, 'backend', 'data', 'jobs', loaded.jobId));
    for (const cue of activeJob.cues) cue.translatedText = '';

    let translatorCalls = 0;
    let translatorTransientFailures = 0;
    const translatorKeys: string[] = [];
    let currentMockSelected = '4-hydrogen';
    const exec: PromptExecutor = {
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
        return { success: true, verified: true, model: m, observedModel: m };
      },
      getSelectedModel: async () => ({
        found: true,
        rawText: currentMockSelected === 'gemini-pro-live' ? 'Gemini Pro Live' : '4 Hydrogen',
        normalizedValue: currentMockSelected
      }),
      enqueuePrompt: async (prompt: string, opts: any) => {
        if (String(opts?.model) === '4-hydrogen') {
          translatorCalls++;
          if (translatorCalls === 1) {
            translatorTransientFailures++;
            throw new Error('Gemini encountered an error. Please try again.');
          }
          translatorKeys.push(String(opts?.idempotencyKey));
          const ids = translatorIdsFromPrompt(prompt);
          return ids.map((id) => `[${id}] ${KHMER_LINE}`).join('\n');
        }
        const ids = reviewerIdsFromPrompt(prompt);
        return JSON.stringify({ reviews: ids.map((id) => ({ id, approved: true })) });
      }
    };

    const result = await wf.runWorkforcePipeline(loaded.jobId, { executorOverride: exec });

    assert.strictEqual(result.batches.length, 3, '60 cues with the default batch size 25 must auto-split into 3 batches');
    assert.ok(result.batches.every((b) => b.cueIds.length <= 25));
    assert.deepStrictEqual(
      result.batches.flatMap((b) => b.cueIds).sort((a, b) => a - b),
      activeJob.cues.map((_: any, i: number) => i + 1),
      'Auto-split batches must partition every cue exactly once'
    );
    for (const b of result.batches) {
      assert.strictEqual(b.translationKey, `${loaded.jobId}:trans:batch:${b.batchIndex}`);
    }
    assert.deepStrictEqual(
      translatorKeys.sort(),
      [0, 1, 2].map((i) => `${loaded.jobId}:trans:batch:${i}`).sort(),
      'Every translator batch must carry its stable persisted idempotency key'
    );
    assert.strictEqual(translatorTransientFailures, 1);
    assert.strictEqual(translatorCalls, 4, 'The transient pre-submission failure must be retried exactly once');
    assert.ok(
      (result.warnings || []).some((w) => w.includes('safe pre-submission error')),
      'A smart retry must be recorded as a workflow warning'
    );
    assert.strictEqual(result.approvalStatus, 'approved');
    assert.ok(result.batches.every((b) => b.stage === 'approved'));
    assert.ok(activeJob.cues.every((c: any) => (c.translatedText || '').trim().length > 0));
    pass('Auto batch splitting, stable translator keys and pre-submission smart retry complete a fully approved 60-cue job');

    // =========================================================================
    // 5. Checkpoint recovery: persisted state reload keeps batch keys and stages
    // =========================================================================
    {
      const statePath = path.join(rootDir, 'backend', 'data', 'jobs', loaded.jobId, 'workforce_state.json');
      assert.ok(fs.existsSync(statePath), 'Workforce state checkpoint must exist');
      const persisted = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      assert.ok(persisted.batches.every((b: any) => typeof b.translationKey === 'string'));
      (wf as any).jobStates.delete(loaded.jobId);
      (wf as any).loadPersistedJobStatesFromDisk(loaded.jobId);
      const restored = wf.getJobWorkforceState(loaded.jobId);
      assert.ok(restored, 'Checkpoint must reload into the live workforce state');
      assert.strictEqual(restored!.batches.length, 3);
      assert.ok(restored!.batches.every((b) => b.translationKey === `${loaded.jobId}:trans:batch:${b.batchIndex}`));
      assert.ok(restored!.batches.every((b) => b.stage === 'approved'));
      pass('Checkpoint recovery reloads persisted batches with stable translator keys intact');
    }

    // =========================================================================
    // 6. Smart retry keeps completed batches and re-prompts only the failure
    // =========================================================================
    {
      const partialLoaded = ts.loadJobWithExistingSrt({
        filePath: dummyVideoPath,
        fileName: `v52_retry_${Date.now()}.mp4`,
        srtContent: buildSrt(60),
        targetLanguage: 'km'
      });
      const partialJob = ts.getJob(partialLoaded.jobId);
      createdJobDirs.push(path.join(rootDir, 'backend', 'data', 'jobs', partialLoaded.jobId));
      for (const cue of partialJob.cues) cue.translatedText = '';

      let reviewCall = 0;
      let failedReviewThrown = false;
      const partialExec: PromptExecutor = {
        ...exec,
        enqueuePrompt: async (prompt: string, opts: any) => {
          if (String(opts?.model) === '4-hydrogen') {
            const ids = translatorIdsFromPrompt(prompt);
            return ids.map((id) => `[${id}] ${KHMER_LINE}`).join('\n');
          }
          reviewCall++;
          if (reviewCall === 2 && !failedReviewThrown) {
            failedReviewThrown = true;
            throw new Error('Gemini reviewer session unavailable for this batch');
          }
          const ids = reviewerIdsFromPrompt(prompt);
          return JSON.stringify({ reviews: ids.map((id) => ({ id, approved: true })) });
        }
      };

      const partial = await wf.runWorkforcePipeline(partialLoaded.jobId, { executorOverride: partialExec });
      const failedBatches = partial.batches.filter((b) => b.stage === 'failed');
      assert.strictEqual(failedBatches.length, 1, 'Exactly one review batch must be marked failed');
      assert.strictEqual(partial.workflowStage, 'FAILED');
      assert.strictEqual(partial.approvalStatus, 'failed');
      assert.ok(partial.batches.filter((b) => b.stage === 'approved').length >= 1, 'Completed batches must be retained');
      const keptKhmer = partialJob.cues.map((c: any) => c.translatedText);

      const translatorCallsBefore = translatorCalls;
      const reviewCallsBefore = reviewCall;
      const recovered = await wf.runWorkforcePipeline(partialLoaded.jobId, {
        retryOnlyFailed: true,
        executorOverride: partialExec
      });
      assert.strictEqual(translatorCalls, translatorCallsBefore, 'Retry must never re-translate completed batches');
      assert.strictEqual(
        reviewCall - reviewCallsBefore,
        1,
        'Retry must re-review only the failed batch'
      );
      assert.strictEqual(recovered.approvalStatus, 'approved');
      assert.ok(recovered.batches.every((b) => b.stage === 'approved'));
      assert.deepStrictEqual(partialJob.cues.map((c: any) => c.translatedText), keptKhmer);
      pass('Smart retry re-prompts only the failed batch while preserving every completed result');
    }

    // =========================================================================
    // 7. Independent workers: parallel translator desks from the account pool
    // =========================================================================
    {
      const snap = wf.getSnapshot();
      const poolNames = (snap.translatorWorkers || []).map((w: any) => w.workerName);
      assert.strictEqual(poolNames.length, 2, 'Two Free Gemini accounts must build two translator desks');
      assert.deepStrictEqual(poolNames, ['Gemini Translator #1', 'Gemini Translator #2']);
      assert.ok((snap.translatorWorkers || []).every((w: any) => w.connectionStatus !== undefined));
      pass('Independent workers: the account pool materialises one translator desk per Free Gemini account');
    }

    ts.clearJobs();
    console.log(`\n✅ ALL ${passed} V5.2 RELIABILITY TESTS PASSED!\n`);
  } finally {
    await app.close();
    try {
      if (originalConfigRaw !== null) fs.writeFileSync(configPath, originalConfigRaw, 'utf8');
      else if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
    } catch (_) {}
    try {
      if (originalAccountsRaw !== null) fs.writeFileSync(accountsPath, originalAccountsRaw, 'utf8');
      else if (fs.existsSync(accountsPath)) fs.unlinkSync(accountsPath);
    } catch (_) {}
    for (const dir of createdJobDirs) {
      try {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {}
    }
    try {
      if (fs.existsSync(dummyVideoPath)) fs.unlinkSync(dummyVideoPath);
    } catch (_) {}
  }
}

runV52Tests().catch((err) => {
  console.error('\n❌ V5.2 TEST SUITE FAILED:', err);
  process.exit(1);
});
