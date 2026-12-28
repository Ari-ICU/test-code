import './assert-isolated';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {speechCoverage, gapId} from '../src/engine/masterTimeline';
import {autoMissingDialogue} from '../src/engine/autoMissingDialogue';
import {autoFixTimestamps, audioEvidenceForCue} from '../src/engine/speechSync';
import {autoDuplicates} from '../src/engine/autoDuplicates';
import {buildLiveQualityMetrics} from '../src/engine/qualityDashboard';
import {captureTimeline} from '../src/engine/masterTimeline';
import {translateSubtitleCuesViaBrowser, selectTranslatorWorkersForModel} from '../src/engine/videoPipeline';
import {TranslationService} from '../src/translation/translation.service';

function baseCues() {
  return [
    {
      index: 10,
      originalId: 10,
      subtitleId: 10,
      startMs: 10200,
      endMs: 11000,
      startTime: '00:00:10,200',
      endTime: '00:00:11,000',
      text: '快走',
      translatedText: 'ឆាប់ទៅ!',
      humanApproved: true
    },
    {
      index: 11,
      originalId: 11,
      subtitleId: 11,
      startMs: 12800,
      endMs: 13600,
      startTime: '00:00:12,800',
      endTime: '00:00:13,600',
      text: '等等我',
      translatedText: 'ចាំខ្ញុំផង!'
    }
  ];
}

test('V7 short-speech detection separates 150-299ms utterances by default and includes them with minGapMs=150', () => {
  const cues = baseCues();
  const vad = [
    {startMs: 10200, endMs: 11000},
    {startMs: 11300, endMs: 12100}, // 800ms standard missing speech
    {startMs: 12300, endMs: 12500}, // 200ms short exclamation (< 300ms)
    {startMs: 12800, endMs: 13600}
  ];
  const defaultCov = speechCoverage(cues, vad, 15);
  assert.deepEqual(defaultCov.gaps, [{startMs: 11300, endMs: 12100}]);
  assert.deepEqual(defaultCov.shortGaps, [{startMs: 12300, endMs: 12500}]);

  const v7Cov = speechCoverage(cues, vad, 15, {minGapMs: 150});
  assert.deepEqual(v7Cov.gaps, [
    {startMs: 11300, endMs: 12100},
    {startMs: 12300, endMs: 12500}
  ]);
  assert.deepEqual(v7Cov.shortGaps, []);
});

test('V7 automatic missing dialogue recovery inserts verified standard and short utterances chronologically', async () => {
  const cues = baseCues();
  const vad = [
    {startMs: 10200, endMs: 11000},
    {startMs: 11300, endMs: 12100},
    {startMs: 12300, endMs: 12500},
    {startMs: 12800, endMs: 13600}
  ];
  const gap1 = gapId({startMs: 11300, endMs: 12100});
  const gap2 = gapId({startMs: 12300, endMs: 12500});
  const job: any = {id: 'job_v7_1', targetLanguage: 'km', cuesVersion: 2, highestCueId: 11};

  const result = await autoMissingDialogue({
    job,
    cues,
    vad,
    durationSec: 15,
    signal: new AbortController().signal,
    scanGap: async (gap) => {
      if (gap.id === gap1) {
        return {asr: '小心', ocr: '小心', words: [{word: '小心', startMs: 11320, endMs: 12050, probability: 0.96}]};
      }
      if (gap.id === gap2) {
        return {asr: '走！', ocr: '', words: [{word: '走', startMs: 12310, endMs: 12490, probability: 0.92}]};
      }
      return null;
    },
    context: () => 'Use natural spoken Khmer.',
    send: async () =>
      JSON.stringify([
        {gapId: gap1, action: 'insert', source: '小心', translation: 'ប្រយ័ត្ន!', confidence: 0.96},
        {gapId: gap2, action: 'insert', source: '走！', translation: 'ទៅ!', confidence: 0.94}
      ])
  });

  assert.equal(result.scanned, 2);
  assert.equal(result.recovered.length, 2);
  assert.equal(result.skipped, 0);
  assert.equal(result.unavailable, false);
  assert.deepEqual(
    result.cues.map((c) => ({id: c.index, text: c.text, km: c.translatedText})),
    [
      {id: 10, text: '快走', km: 'ឆាប់ទៅ!'},
      {id: 12, text: '小心', km: 'ប្រយ័ត្ន!'},
      {id: 13, text: '走！', km: 'ទៅ!'},
      {id: 11, text: '等等我', km: 'ចាំខ្ញុំផង!'}
    ]
  );
  assert.equal(result.cues[0].humanApproved, true);
  assert.equal(result.cues[1].recovered, true);
  assert.equal(result.cues[1].recoverySource, 'whisper+ocr');
  assert.equal(result.cues[2].recovered, true);
  assert.equal(result.cues[2].recoverySource, 'whisper');
});

test('V7 recovery filters Whisper boilerplate hallucinations, weak short utterances, ungrounded text and bad Khmer', async () => {
  const cues = baseCues();
  const vad = [
    {startMs: 10200, endMs: 11000},
    {startMs: 11200, endMs: 11600}, // Whisper hallucination boilerplate
    {startMs: 11700, endMs: 11900}, // Weak short utterance (<0.75 prob, no OCR)
    {startMs: 12000, endMs: 12500}, // Real OCR/ASR but Gemini hallucinates unrelated Chinese / bad Khmer
    {startMs: 12800, endMs: 13600}
  ];
  const gap1 = gapId({startMs: 11200, endMs: 11600});
  const gap2 = gapId({startMs: 11700, endMs: 11900});
  const gap3 = gapId({startMs: 12000, endMs: 12500});
  let sendCalls = 0;

  const result = await autoMissingDialogue({
    job: {id: 'job_v7_guard', targetLanguage: 'km', cuesVersion: 1},
    cues,
    vad,
    durationSec: 15,
    signal: new AbortController().signal,
    scanGap: async (gap) => {
      if (gap.id === gap1) return {asr: '字幕志愿者 杨茜茜', ocr: ''};
      if (gap.id === gap2) return {asr: '啊', ocr: '', words: [{word: '啊', startMs: 11710, endMs: 11880, probability: 0.4}]};
      if (gap.id === gap3) return {asr: '别动', ocr: '别动'};
      return null;
    },
    context: () => '',
    send: async () => {
      sendCalls++;
      // Ungrounded source ('完全无关') must be rejected
      return JSON.stringify([
        {gapId: gap3, action: 'insert', source: '完全无关', translation: 'កុំកម្រើក!', confidence: 0.99}
      ]);
    }
  });

  assert.equal(result.scanned, 3);
  assert.equal(sendCalls, 1); // Boilerplate & weak short utterance never sent to Gemini
  assert.equal(result.recovered.length, 0);
  assert.equal(result.cues, cues);
});

test('V7 recovery handles provider failure, abort signal, and stale draft snapshots safely', async () => {
  const cues = baseCues();
  const vad = [
    {startMs: 10200, endMs: 11000},
    {startMs: 11300, endMs: 12100},
    {startMs: 12800, endMs: 13600}
  ];
  const gap1 = gapId({startMs: 11300, endMs: 12100});
  const baseOptions = {
    job: {id: 'job_v7_safe', targetLanguage: 'km', cuesVersion: 1},
    cues,
    vad,
    durationSec: 15,
    scanGap: async () => ({asr: '小心', ocr: '小心'}),
    context: () => ''
  };

  // Provider unavailable
  const failed = await autoMissingDialogue({
    ...baseOptions,
    signal: new AbortController().signal,
    send: async () => {
      throw new Error('Gemini unavailable');
    }
  });
  assert.equal(failed.unavailable, true);
  assert.equal(failed.cues, cues);

  // Abort signal
  const controller = new AbortController();
  await assert.rejects(
    autoMissingDialogue({
      ...baseOptions,
      signal: controller.signal,
      send: async () => {
        controller.abort();
        return '[]';
      }
    }),
    /AbortError/
  );

  // Stale snapshot (job cuesVersion changed while verifying)
  const staleJob: any = {id: 'job_v7_stale', targetLanguage: 'km', cuesVersion: 1};
  const stale = await autoMissingDialogue({
    ...baseOptions,
    job: staleJob,
    signal: new AbortController().signal,
    send: async () => {
      staleJob.cuesVersion = 2;
      return JSON.stringify([
        {gapId: gap1, action: 'insert', source: '小心', translation: 'ប្រយ័ត្ន!', confidence: 0.96}
      ]);
    }
  });
  assert.equal(stale.recovered.length, 0);
  assert.equal(stale.cues, cues);
});

test('TranslationService.recoverMissingDialogue records recovery telemetry and guards concurrent edits', async () => {
  const cues = baseCues();
  const vad = [
    {startMs: 10200, endMs: 11000},
    {startMs: 11300, endMs: 12100},
    {startMs: 12800, endMs: 13600}
  ];
  const gap1 = gapId({startMs: 11300, endMs: 12100});
  const service = new TranslationService(
    {} as any,
    {broadcast() {}, addLog() {}} as any
  );
  service.scanSpeechGapMedia = async () => ({
    asr: '小心',
    ocr: '小心',
    words: [{word: '小心', startMs: 11320, endMs: 12050, probability: 0.95}]
  });

  const job: any = {
    id: 'job_v7_svc',
    filePath: '/tmp/fake.mp4',
    status: 'running',
    targetLanguage: 'km',
    cuesVersion: 1,
    cues,
    syncEvidence: {vad, durationSec: 15}
  };
  service.activeJobs.set(job.id, job);

  const router = {
    enqueuePrompt: async () =>
      JSON.stringify([
        {gapId: gap1, action: 'insert', source: '小心', translation: 'ប្រយ័ត្ន!', confidence: 0.95}
      ])
  };

  const updated = await service.recoverMissingDialogue(job, cues, router, new AbortController().signal);
  assert.equal(updated.length, 3);
  assert.equal(job.missingDialogueRecovery.scanned, 1);
  assert.equal(job.missingDialogueRecovery.recovered.length, 1);
  assert.equal(job.missingDialogueRecovery.recovered[0].text, '小心');
  assert.equal(job.missingDialogueRecovery.recovered[0].translatedText, 'ប្រយ័ត្ន!');
});

test('V7 autoFixTimestamps corrects unambiguous Whisper+VAD drift and protects locked/human-approved cues', () => {
  const cues: any[] = [
    {
      index: 1,
      subtitleId: 1,
      startMs: 1000,
      endMs: 1900,
      startTime: '00:00:01,000',
      endTime: '00:00:01,900',
      text: '快走',
      translatedText: 'ឆាប់ទៅ!'
    },
    {
      index: 2,
      subtitleId: 2,
      startMs: 3000,
      endMs: 3900,
      startTime: '00:00:03,000',
      endTime: '00:00:03,900',
      text: '小心',
      translatedText: 'ប្រយ័ត្ន!',
      humanApproved: true
    }
  ];
  const timeline = {
    vadSegments: [
      {startMs: 1180, endMs: 2120},
      {startMs: 3200, endMs: 4100}
    ],
    cues: [
      {startMs: 1200, endMs: 2100, text: '快走', words: [{word: '快走', startMs: 1200, endMs: 2100, probability: 0.98}]},
      {startMs: 3200, endMs: 4100, text: '小心', words: [{word: '小心', startMs: 3200, endMs: 4100, probability: 0.98}]}
    ],
    hardsubSegments: [{startMs: 1190, endMs: 2090, text: '快走'}]
  };

  const fixed = autoFixTimestamps(cues, timeline, 5);
  assert.equal(fixed.appliedChanges.length, 1);
  assert.equal(fixed.cues[0].startMs, 1200);
  assert.equal(fixed.cues[0].endMs, 2100);
  // Human-approved cue #2 must NOT be moved
  assert.equal(fixed.cues[1].startMs, 3000);
  assert.equal(fixed.cues[1].endMs, 3900);
  assert.equal(fixed.metrics.within, 1);

  const ev = audioEvidenceForCue(fixed.cues[0], timeline);
  assert.deepEqual(ev, {asr: '快走', ocr: '快走'});
  assert.equal(audioEvidenceForCue({startMs: 4500, endMs: 4900}, timeline), null);
});

test('V7 Smart Batch passes 5 prev/next context lines and retries down to 1-line final pass', async () => {
  const cues = Array.from({length: 12}, (_, i) => ({
    index: i + 1,
    startMs: i * 1500,
    endMs: i * 1500 + 1000,
    text: '快走',
    translatedText: i < 5 ? 'ឆាប់ទៅ!' : ''
  }));
  // Mark first 5 as humanApproved so batch starts at index 6 and has 5 previous cues
  for (let i = 0; i < 5; i++) (cues[i] as any).humanApproved = true;

  const payloads: any[] = [];
  let attempt = 0;
  await translateSubtitleCuesViaBrowser(
    cues,
    {
      enqueuePrompt: async (prompt: string) => {
        attempt++;
        const jsonLine = prompt.split('\n').at(-1)!;
        const parsed = JSON.parse(jsonLine);
        payloads.push(parsed);
        // Simulate partial replies across pass 0 (batch), pass 1 (10), pass 2 (5) -> force pass 3 (1-line retry)
        if (attempt === 1) return '[6] ឆាប់ទៅ!\n[7] ឆាប់ទៅ!';
        if (attempt === 2) return '[8] ឆាប់ទៅ!\n[9] ឆាប់ទៅ!';
        if (attempt === 3) return '[10] ឆាប់ទៅ!\n[11] ឆាប់ទៅ!';
        return `[${parsed.items[0].id}] ឆាប់ទៅ!`;
      }
    },
    {batchSize: 25, autoGlossary: false}
  );

  assert.equal(payloads[0].context.previous.length, 5);
  assert.equal(attempt, 4);
  assert.deepEqual(payloads[3].items, [{id: 12, source: '快走'}]);
  assert.ok(cues.every((c) => c.translatedText === 'ឆាប់ទៅ!'));
});

test('V7 autoDuplicates supports audio-grounded independent verification and tracks unresolved conflicts', async () => {
  const cues: any[] = [
    {index: 1, startMs: 1000, endMs: 2000, text: '快走', translatedText: 'ឆាប់ទៅ!', speakerId: 'A'},
    {index: 2, startMs: 3000, endMs: 4000, text: '小心', translatedText: 'ឆាប់ទៅ។', speakerId: 'B'},
    {index: 3, startMs: 5000, endMs: 6000, text: '别动', translatedText: 'ឆាប់ទៅ', speakerId: 'C'}
  ];
  let sawAudioEvidence = false;
  const result = await autoDuplicates({
    job: {id: 'job_v7_dup', targetLanguage: 'km', cuesVersion: 1},
    cues,
    signal: new AbortController().signal,
    audioEvidence: (c) => ({asr: c.text, ocr: c.text}),
    context: () => '',
    send: async (prompt) => {
      if (prompt.includes('"audioEvidence"')) sawAudioEvidence = true;
      return JSON.stringify([
        {id: 1, source: '快走', action: 'keep'},
        {id: 2, source: '小心', action: 'fix', translation: 'ប្រយ័ត្ន!', confidence: 0.98},
        {id: 3, source: '别动', action: 'fix', translation: 'កុំកម្រើក!', confidence: 0.97}
      ]);
    },
    verify: async () =>
      JSON.stringify([
        {id: 2, action: 'approve'},
        {id: 3, action: 'reject'}
      ])
  });

  assert.equal(sawAudioEvidence, true);
  assert.deepEqual(result.fixed, [2]);
  assert.deepEqual(result.unresolvedConflicts, [3]);
  assert.equal(result.cues[1].translatedText, 'ប្រយ័ត្ន!');
  assert.equal(result.cues[2].translatedText, 'ឆាប់ទៅ'); // Rejected fix preserved original
  assert.ok(
    result.cues[1].revisionHistory.some((r: any) => r.reason.includes('independently verified'))
  );
});

test('V7 buildLiveQualityMetrics computes real-time coverage, recovery, sync, and verification status', () => {
  const cues: any[] = [
    {index: 1, startMs: 0, endMs: 1000, text: '快走', translatedText: 'ឆាប់ទៅ!'},
    {index: 2, startMs: 1200, endMs: 2000, text: '小心', translatedText: 'ប្រយ័ត្ន!', recovered: true},
    {index: 3, startMs: 2200, endMs: 3000, text: '[雷声]', translatedText: ''}
  ];
  const job: any = {
    id: 'job_v7_metrics',
    status: 'completed',
    targetLanguage: 'km',
    autoMode: true,
    cues,
    syncEvidence: {durationSec: 3, vad: [{startMs: 0, endMs: 1000}, {startMs: 1200, endMs: 2000}]},
    missingDialogueRecovery: {scanned: 1, recovered: [{id: 2}], skipped: 0, unavailable: false},
    duplicateCheck: {checked: 2, fixed: [1], unresolvedConflicts: [], unavailable: false},
    autoTimestampSync: {applied: 1, matched: 2, within: 2, meanDrift: 38, coverage: 100, early: 0, late: 0},
    qualityReport: {passed: true, errorCount: 0, warningCount: 0}
  };

  const live = buildLiveQualityMetrics(job, {
    exportGate: {allowed: true, blockingReasons: []}
  });
  assert.equal(live.detectedDialogue, 2);
  assert.equal(live.translatedLines, 2);
  assert.equal(live.missingIds, 0);
  assert.equal(live.recoveredDialogue, 1);
  assert.equal(live.duplicateFixed, 1);
  assert.equal(live.unresolvedConflicts, 0);
  assert.equal(live.translationCoveragePct, 100);
  assert.equal(live.speechCoveragePct, 100);
  assert.equal(live.matchedWithin100msPct, 100);
  assert.equal(live.averageTimingDriftMs, 38);
  assert.equal(live.aiVerification, 'PASSED');
  assert.equal(live.exportStatus, 'READY');
  assert.equal(live.autoMode, true);
});

test('V7 Fully Automatic Mode allows release only when QC passes with zero unresolved conflicts', () => {
  const cues: any[] = [
    {index: 1, subtitleId: 1, startMs: 0, endMs: 1000, text: '快走', translatedText: 'ឆាប់ទៅ!'},
    {index: 2, subtitleId: 2, startMs: 1200, endMs: 2200, text: '小心', translatedText: 'ប្រយ័ត្ន!'}
  ];
  const service = new TranslationService({} as any, {broadcast() {}, addLog() {}} as any);
  const job: any = {
    id: 'job_v7_auto',
    status: 'completed',
    targetLanguage: 'km',
    sourceVersion: 'v1',
    cuesVersion: 1,
    autoMode: false,
    cues,
    masterTimeline: captureTimeline(cues)
  };
  service.activeJobs.set(job.id, job);

  // Default manual mode requires human approval
  const manual = service.evaluateJobExportSafety(job.id);
  assert.equal(manual.exportGate.allowed, false);
  assert.ok(manual.exportGate.blockingReasons.some((r) => r.includes('Approve every spoken subtitle')));

  // Opt-in Fully Automatic Mode allows export when clean
  job.autoMode = true;
  const autoClean = service.evaluateJobExportSafety(job.id);
  assert.equal(autoClean.exportGate.allowed, true);
  assert.equal(service.getJobLiveQuality(job).exportStatus, 'READY');

  // Unresolved duplicate conflict STILL blocks export even in Fully Automatic Mode
  job.duplicateCheck = {checked: 2, fixed: [], unresolvedConflicts: [2], unavailable: false};
  const autoBlocked = service.evaluateJobExportSafety(job.id);
  assert.equal(autoBlocked.exportGate.allowed, false);
  assert.ok(autoBlocked.exportGate.blockingReasons.some((r) => r.includes('duplicate translation conflict')));
  assert.equal(service.getJobLiveQuality(job).exportStatus, 'BLOCKED');
});

test('V7 selectTranslatorWorkersForModel prefers Free workers for auto and falls back to acc_primary for Pro-only models', () => {
  const router = {
    getReadyWorkers: () => [
      {id: 'acc_primary', provider: 'gemini', availableModels: ['Neon']},
      {id: 'acc_free_1', provider: 'gemini', availableModels: ['Auto']},
      {id: 'acc_free_2', provider: 'gemini', availableModels: ['Auto']},
      {id: 'acc_chatgpt', provider: 'chatgpt', availableModels: ['Neon']}
    ]
  };
  // Default / auto prefers Free Gemini translators and reserves acc_primary
  assert.deepEqual(
    selectTranslatorWorkersForModel(router, 'auto').map((w: any) => w.id),
    ['acc_free_1', 'acc_free_2']
  );
  // Requesting a Pro-only model (case-insensitive) falls back to acc_primary and never routes ChatGPT
  assert.deepEqual(
    selectTranslatorWorkersForModel(router, 'neon').map((w: any) => w.id),
    ['acc_primary']
  );
  // Unavailable model returns empty array
  assert.deepEqual(selectTranslatorWorkersForModel(router, 'nonexistent-model'), []);
});

test('V7 stalled Gemini Web stream retries automatically in a fresh chat instead of aborting', async () => {
  const cues = [
    {index: 1, startMs: 0, endMs: 1000, text: '快走', translatedText: ''},
    {index: 2, startMs: 1200, endMs: 2200, text: '小心', translatedText: ''}
  ];
  let attempts = 0;
  const seenNewChat: boolean[] = [];
  await translateSubtitleCuesViaBrowser(
    cues,
    {
      getReadyWorkers: () => [{id: 'acc_primary', provider: 'gemini', availableModels: ['Auto']}],
      enqueuePrompt: async (_prompt: string, opts: any) => {
        attempts++;
        seenNewChat.push(Boolean(opts?.newChat));
        if (attempts === 1) {
          throw Object.assign(
            new Error('Gemini Web stream stalled (generating, 45s, 9 chars, unchanged 44s)'),
            {stalled: true, retryable: true}
          );
        }
        return '[1] ឆាប់ទៅ!\n[2] ប្រយ័ត្ន!';
      }
    },
    {batchSize: 25, autoGlossary: false}
  );
  assert.equal(attempts, 2);
  assert.equal(seenNewChat[1], true);
  assert.equal(cues[0].translatedText, 'ឆាប់ទៅ!');
  assert.equal(cues[1].translatedText, 'ប្រយ័ត្ន!');
});

test('V7 completed translation reflects failed review, current speech gaps and timing sample', () => {
  const job = {
    status: 'completed', cuesVersion: 10, qualityReport: {passed: true},
    cues: [{index: 1, startMs: 0, endMs: 1000, text: '快走', translatedText: 'ឆាប់ទៅ!'}],
    syncEvidence: {durationSec: 2, vad: [{startMs: 0, endMs: 2000}]},
    autoTimestampSync: {matched: 33, within: 30, coverage: 100}
  };
  const workforceState = {workflowStage: 'FAILED', approvalStatus: 'failed', cuesVersion: 10};
  const live = buildLiveQualityMetrics(job, {workforceState});
  assert.equal(live.aiVerification, 'FAILED');
  assert.equal(live.exportStatus, 'BLOCKED');
  assert.equal(live.speechGaps, 1);
  assert.equal(live.speechCoveragePct, 50);
  assert.equal(live.matchedLines, 33);
  assert.equal(live.withinLines, 30);
  const stale = buildLiveQualityMetrics(job, {workforceState: {cuesVersion: 9, approvalStatus: 'approved'}});
  assert.equal(stale.aiVerification, 'NEEDS_REVIEW');
  assert.equal(stale.exportStatus, 'NEEDS_REVIEW');
});

test('V7 scans beyond gap 40 and covers the end of long speech intervals', async () => {
  const vad = Array.from({length: 41}, (_, i) => ({startMs: i * 1000, endMs: i * 1000 + 500}));
  vad.push({startMs: 42000, endMs: 54100});
  const ids: string[] = [];
  const result = await autoMissingDialogue({
    job: {}, cues: [], vad, durationSec: 55, signal: new AbortController().signal,
    scanGap: async gap => { ids.push(gap.id); return null; },
    context: () => '', send: async () => '[]'
  });
  assert.equal(result.scanned, 43);
  assert.deepEqual(ids.slice(-3), ['40000-40500', '42000-48050', '48050-54100']);
});

test('Reuse an episode glossary only for matching standalone video settings', async () => {
  const {extractEpisodeGlossaryViaBrowser} = require('../src/engine/videoPipeline');
  const service = new TranslationService({} as any, {broadcast() {}, addLog() {}} as any);
  const job = {id:'next', inputType:'video', fileName:'171.mp4', filePath:'/media/171.mp4',
    sourceVersion:'v1', model:'neon', targetLanguage:'km', movieContext:'original'};
  const glossary = '王林 -> វ៉ាង លីន';
  service.activeJobs.set('prior',{...job, id:'prior',status:'error',episodeGlossary:glossary});
  const saved = (options: any) => (service as any).savedEpisodeGlossary(options);
  assert.equal(saved(job),glossary);
  for (const change of [{seriesId:'other'}, {movieContext:'other'}, {model:'auto'}, {filePath:'/other/171.mp4'},
      {sourceVersion:'v2'}, {targetLanguage:'en'}]) {
    assert.equal(saved({...job,...change}),undefined);
  }
  let calls = 0;
  const result = await extractEpisodeGlossaryViaBrowser(['王林来了','快点走吧','我们回家'],
    {enqueuePrompt:async () => { calls++; return ''; }}, {savedEpisodeGlossary:saved(job)});
  assert.equal(result,glossary);
  assert.equal(calls,0);
});

test('Repair an old OCR group at local cue 14 without renumbering, moving or overwriting other cues', async () => {
  const {ensureAllCuesTranslated} = require('../src/engine/videoPipeline');
  const cues = Array.from({length:14}, (_,i) => ({
    index:i+1, subtitleId:101+i, startMs:i*1000, endMs:i*1000+800, _anchorLocked:true,
    text:i===13?'4KQQ群：1234567890 唐家参战资格':'我们走',
    translatedText:i===13?'':'ពួកយើងទៅ'
  }));
  const before = structuredClone(cues);
  let calls = 0;
  const translation = 'សិទ្ធិចូលរួមប្រយុទ្ធរបស់ត្រកូលថាង';
  await ensureAllCuesTranslated(cues, {enqueuePrompt: async (prompt:string) => {
    calls++;
    assert.match(prompt,/\[14\] SRC: 唐家参战资格/);
    assert.doesNotMatch(prompt,/1234567890/);
    if (calls < 3) return '[1] ខុស';
    assert.match(prompt,/JSON array/);
    return JSON.stringify([{id:14,translation}]);
  }}, {targetLanguage:'km'});
  assert.equal(calls,3);
  assert.deepEqual(cues.slice(0,13),before.slice(0,13).map((c,i)=>({...c,
    startTime:new Date(i*1000).toISOString().slice(11,23).replace('.',','),
    endTime:new Date(i*1000+800).toISOString().slice(11,23).replace('.',',')})));
  assert.equal(cues[13].subtitleId,114);
  assert.equal(cues[13].startMs,13000);
  assert.equal(cues[13].endMs,13800);
  assert.equal(cues[13].translatedText,translation);
});

test('Confirmed submitted cleanup stalls split five rows without repeating successful repairs', async () => {
  const {ensureAllCuesTranslated} = require('../src/engine/videoPipeline');
  const cues = Array.from({length:5},(_,i)=>({index:i+1,text:'快走',translatedText:''}));
  const requests:number[][] = [];
  await ensureAllCuesTranslated(cues,{enqueuePrompt:async(prompt:string,opts:any)=>{
    assert.ok(opts.newChat && opts.expectSubtitleRows && opts.stallTimeoutMs===45000);
    const ids = Array.from(prompt.matchAll(/^\[(\d+)\] SRC:/gm),m=>Number(m[1]));
    requests.push(ids);
    if (requests.length===1) throw Object.assign(new Error('stalled'),{
      promptSubmitted:true,stalled:true,stopConfirmed:true,retryable:true
    });
    return ids.map(id=>'['+id+'] ឆាប់ទៅ!').join('\n');
  }});
  assert.deepEqual(requests,[[1,2,3,4,5],[1,2],[3,4],[5]]);
  assert.ok(cues.every(c=>c.translatedText==='ឆាប់ទៅ!'));
});

test('Only collapse the same visible and spoken line spanning a clip cut',()=>{
  const {sameBoundaryUtterance} = require('../src/engine/videoPipeline');
  const text = '在唐老前辈眼中';
  const left = {text,subtitleId:72,startMs:149220,endMs:150625,_anchorLocked:true,translatedText:'ក្នុងក្រសែភ្នែករៀមច្បង ថាង'};
  const right = {...left,subtitleId:1,startMs:150000,endMs:150910};
  const source = {hardsubSegments:[{text,startMs:149190,endMs:150625}],cues:[{text,startMs:149250,endMs:150910}]};
  assert.equal(sameBoundaryUtterance(left,right,150000,source),true);
  assert.equal(sameBoundaryUtterance(left,{...right,locked:true},150000,source),false);
  assert.equal(sameBoundaryUtterance(left,{...right,startMs:150626},150000,source),false);
  assert.equal(sameBoundaryUtterance(left,right,150000,{...source,cues:[left,right]}),false);
  assert.equal(sameBoundaryUtterance(left,right,150000,null),false);
});

test('cleanHardsubOcrText strips Vision edge brackets and trailing digit artifacts without harming quantities', () => {
  const {cleanHardsubOcrText} = require('../src/engine/khmerUtils');
  assert.equal(cleanHardsubOcrText('我申公虎）'), '我申公虎');
  assert.equal(cleanHardsubOcrText('12） 修为'), '修为');
  assert.equal(cleanHardsubOcrText('你方才说 2'), '你方才说');
  assert.equal(cleanHardsubOcrText('还有300人'), '还有300人');
  assert.equal(cleanHardsubOcrText('我申公虎（注）'), '我申公虎（注）');
});

test('autoDuplicates and autoMissingDialogue parse prose-wrapped JSON responses without failing', async () => {
  const cues = [
    {index: 1, startMs: 1000, endMs: 2500, text: '我没事', translatedText: 'ខ្ញុំមិនអីទេ'},
    {index: 2, startMs: 4000, endMs: 5500, text: '别过来', translatedText: 'ខ្ញុំមិនអីទេ'}
  ];
  const dupResult = await autoDuplicates({
    job: {id: 'j_prose', targetLanguage: 'km'},
    cues,
    signal: new AbortController().signal,
    context: () => '',
    send: async () =>
      'Here are the reviewed lines:\n```json\n' +
      JSON.stringify([
        {id: 1, source: '我没事', action: 'keep'},
        {id: 2, source: '别过来', action: 'fix', translation: 'កុំចូលមកជិត!', confidence: 0.98}
      ]) +
      '\n```\nDone.'
  });
  assert.equal(dupResult.unavailable, false);
  assert.deepEqual(dupResult.fixed, [2]);
  assert.equal(dupResult.cues[1].translatedText, 'កុំចូលមកជិត!');

  const missResult = await autoMissingDialogue({
    job: {id: 'j_prose_miss', targetLanguage: 'km'},
    cues: [{index: 1, startMs: 0, endMs: 1000, text: '快走', translatedText: 'ឆាប់ទៅ'}],
    vad: [{startMs: 2000, endMs: 3200}],
    durationSec: 5,
    signal: new AbortController().signal,
    scanGap: async () => ({ocr: '小心背后', asr: '小心背后'}),
    context: () => '',
    send: async () =>
      'Verified missing dialogue:\n```json\n' +
      JSON.stringify([
        {gapId: '2000-3200', action: 'insert', source: '小心背后', translation: 'ប្រយ័ត្នខាងក្រោយ!', confidence: 0.95}
      ]) +
      '\n```'
  });
  assert.equal(missResult.unavailable, false);
  assert.equal(missResult.recovered.length, 1);
  assert.equal(missResult.recovered[0].translatedText, 'ប្រយ័ត្នខាងក្រោយ!');
});

test('translateSubtitleCuesViaBrowser retries untranslated echoed Chinese lines automatically', async () => {
  const cues = [
    {index: 1, startMs: 0, endMs: 1500, text: '快走', translatedText: ''},
    {index: 2, startMs: 2000, endMs: 3500, text: '别回头', translatedText: ''}
  ];
  let calls = 0;
  await translateSubtitleCuesViaBrowser(
    cues,
    {
      enqueuePrompt: async () => {
        calls++;
        if (calls === 1) return '[1] ឆាប់ទៅ!\n[2] 别回头';
        return '[2] កុំងាកក្រោយ!';
      }
    },
    {targetLanguage: 'km', batchSize: 10}
  );
  assert.equal(calls, 2);
  assert.equal(cues[0].translatedText, 'ឆាប់ទៅ!');
  assert.equal(cues[1].translatedText, 'កុំងាកក្រោយ!');
});

test('Xianxia rules and provisionalTerm normalize 仙 away from ទេវតា/សៀន to អមតៈ unless glossary-approved', () => {
  const {rules, provisionalTerm} = require('../src/projects/rules');
  const ruleText = rules('natural', true);
  assert.match(ruleText, /Translate 仙 as អមតៈ/);
  assert.match(ruleText, /យ័នអ៊ីង/);
  assert.match(ruleText, /មិត្តរួមមាគ៌ា/);
  assert.equal(provisionalTerm('仙界', 'ពិភពទេវតា', 'km'), 'ពិភពអមតៈ');
  assert.equal(provisionalTerm('雷仙殿', 'ដំណាក់សៀនរន្ទះ', 'km'), 'ដំណាក់អមតៈរន្ទះ');
  assert.equal(provisionalTerm('封仙', 'តែងតាំងទេវតា', 'km'), 'តែងតាំងអមតៈ');
  assert.equal(provisionalTerm('仙', 'សៀន', 'km', '仙 -> សៀន'), 'សៀន');
});
