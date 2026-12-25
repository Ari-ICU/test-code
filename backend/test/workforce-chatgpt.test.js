require('./assert-isolated');
const fs = require('fs');
const os = require('os');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
require('ts-node').register({
  transpileOnly: true,
  project: path.join(__dirname, '..', 'tsconfig.json')
});

const { ChatGPTBrowserController, classifyChatGptDomSignals } = require('../src/engine/chatgptBrowser');
const {
  isLikelyOcrNoiseSegment,
  detectTranslationIssues,
  extractGlossaryAllowedTerms
} = require('../src/engine/khmerUtils');
const {
  extractJsonPayload,
  validateStructuredReviewOutput,
  validateStructuredReviewPayload,
  ensureCueProtectionFields,
  ensureStableCueIdentity,
  findCueByStableId,
  getStableCueId,
  recordAgentSuggestion,
  applyHumanApproval,
  revertCueToOriginal,
  evaluateExportSafety
} = require('../src/workforce/review-validator');
const { validateTimestampProposal } = require('../src/workforce/timestamp-validator');
const { normalizePoolAccounts } = require('../src/accounts/accounts.service');
const { WorkforceService } = require('../src/workforce/workforce.service');
const { TranslationService } = require('../src/translation/translation.service');
const { autoRepairCuesForExport } = require('../src/engine/qualityControl');
const { parseSubtitles, formatCuesToSrt, formatCuesToVtt, validateSrtContent, validateVttContent } = require('../src/engine/subtitleParser');

test('ChatGPT DOM detection: never fabricates plan or verified=true when signals are absent', () => {
  const unknownRes = classifyChatGptDomSignals({
    signedIn: true,
    bodySnippet: 'Hello world',
    upgradeText: '',
    planBadge: '',
    modelButtonText: ''
  });
  assert.equal(unknownRes.signedIn, true);
  assert.equal(unknownRes.plan, 'UNKNOWN');
  assert.equal(unknownRes.planVerified, false);
  assert.equal(unknownRes.selectedModel, null);
  assert.equal(unknownRes.modelVerified, false);
});

test('ChatGPT DOM detection: detects Free, Plus, Pro, Challenge, and Rate Limit accurately', () => {
  const freeRes = classifyChatGptDomSignals({
    signedIn: true,
    bodySnippet: "You're using the free version of ChatGPT.",
    upgradeText: 'Upgrade plan',
    planBadge: '',
    modelButtonText: 'ChatGPT 4o mini'
  });
  assert.equal(freeRes.plan, 'FREE');
  assert.equal(freeRes.planVerified, true);
  assert.equal(freeRes.selectedModel, 'ChatGPT 4o mini');
  assert.equal(freeRes.modelVerified, true);
  assert.equal(freeRes.sessionHealth, 'healthy');

  const proRes = classifyChatGptDomSignals({
    signedIn: true,
    bodySnippet: 'ChatGPT Pro',
    upgradeText: '',
    planBadge: 'Pro',
    modelButtonText: 'o3-pro'
  });
  assert.equal(proRes.plan, 'PRO');
  assert.equal(proRes.planVerified, true);

  const challengeRes = classifyChatGptDomSignals({
    signedIn: false,
    isChallenge: true
  });
  assert.equal(challengeRes.signedIn, false);
  assert.equal(challengeRes.sessionHealth, 'challenge_required');
  assert.equal(challengeRes.plan, 'UNKNOWN');

  const rateLimitRes = classifyChatGptDomSignals({
    signedIn: true,
    bodySnippet: 'You have reached our limit of messages. Please try again later.'
  });
  assert.equal(rateLimitRes.sessionHealth, 'rate_limited');
});

test('ChatGPTBrowserController blocks media uploads and duplicate in-flight prompts', async () => {
  const ctrl = new ChatGPTBrowserController({ debugPort: 9999 });
  await assert.rejects(
    () => ctrl._executePromptInternal('Review batch', { filePath: '/tmp/audio_chunk_000.mp3' }),
    /text-only Reviewer QA/i
  );

  const crypto = require('crypto');
  const prompt = 'Duplicate guard prompt payload';
  const hash = crypto.createHash('sha1').update(prompt).digest('hex');
  ctrl.inFlightPromptHashes.add(hash);
  await assert.rejects(
    () => ctrl._executePromptInternal(prompt, {}),
    /Duplicate ChatGPT prompt submission blocked/i
  );
  ctrl.inFlightPromptHashes.delete(hash);
});

test('Structured Review JSON validator: extracts Markdown fences and rejects malformed/duplicate/unknown IDs', () => {
  const validFenced = '```json\n{"reviews":[{"id":101,"approved":false,"correctedKhmer":"ឃ្លាខ្មែរដែលបានកែតម្រូវ","reason":"កែសម្រួលវេយ្យាករណ៍"},{"id":102,"approved":true}]}\n```';
  const resOk = validateStructuredReviewOutput(validFenced, [101, 102]);
  assert.equal(resOk.ok, true);
  assert.equal(resOk.reviewsById.size, 2);
  assert.equal(resOk.missingIds.length, 0);
  assert.equal(resOk.reviewsById.get(101).correctedKhmer, 'ឃ្លាខ្មែរដែលបានកែតម្រូវ');

  const resMalformed = validateStructuredReviewOutput('{"reviews": [broken', [101]);
  assert.equal(resMalformed.ok, false);
  assert.equal(resMalformed.error, 'malformed_json');

  const resDuplicate = validateStructuredReviewOutput(
    '{"reviews":[{"id":101,"approved":true},{"id":101,"approved":false}]}',
    [101, 102]
  );
  assert.equal(resDuplicate.ok, false);
  assert.equal(resDuplicate.error, 'duplicate_id');
  assert.deepEqual(resDuplicate.duplicateIds, [101]);

  const resUnknown = validateStructuredReviewOutput(
    '{"reviews":[{"id":101,"approved":true},{"id":999,"approved":true}]}',
    [101, 102]
  );
  assert.equal(resUnknown.ok, false);
  assert.equal(resUnknown.error, 'unknown_id');
  assert.deepEqual(resUnknown.unknownIds, [999]);

  const resMissing = validateStructuredReviewOutput(
    '{"reviews":[{"id":101,"approved":true}]}',
    [101, 102]
  );
  assert.equal(resMissing.ok, true);
  assert.deepEqual(resMissing.missingIds, [102]);

  assert.equal(extractJsonPayload('no json here'), null);
});

test('Translation Data Protection: preserves separate agent fields, locks human approvals, and supports revert', () => {
  const cue = {
    index: 1,
    startMs: 1000,
    endMs: 2500,
    text: '李兄近来可好',
    translatedText: 'បងលីសុខសប្បាយជាទេ?'
  };

  ensureCueProtectionFields(cue);
  assert.equal(cue.originalChinese, '李兄近来可好');
  assert.equal(cue.originalTranslation, 'បងលីសុខសប្បាយជាទេ?');

  // Agent 2 (Gemini Pro) suggests improvement
  const r1 = recordAgentSuggestion(cue, {
    agent: 'gemini_pro_reviewer',
    suggestedKhmer: 'មិនដឹងថាបងលីសុខសប្បាយជាទេ?',
    reason: 'More natural Donghua greeting',
    autoApply: true
  });
  assert.equal(r1.applied, true);
  assert.equal(cue.geminiSuggestion, 'មិនដឹងថាបងលីសុខសប្បាយជាទេ?');
  assert.equal(cue.originalTranslation, 'បងលីសុខសប្បាយជាទេ?');

  // Human approves & locks
  applyHumanApproval(cue, 'មិនដឹងថាបងលីយួនសុខសប្បាយជាទេ?');
  assert.equal(cue.humanApproved, true);
  assert.equal(cue.approvedCorrection, 'មិនដឹងថាបងលីយួនសុខសប្បាយជាទេ?');

  // Agent 3 (ChatGPT) tries to auto-apply — MUST be recorded in chatgptSuggestion but blocked from overwriting human approval!
  const r2 = recordAgentSuggestion(cue, {
    agent: 'chatgpt_reviewer',
    suggestedKhmer: 'បងលីសុខសប្បាយទេពេលថ្មីៗនេះ?',
    reason: 'Alternative phrasing',
    autoApply: true
  });
  assert.equal(r2.applied, false);
  assert.equal(r2.blockedByHumanApproval, true);
  assert.equal(cue.chatgptSuggestion, 'បងលីសុខសប្បាយទេពេលថ្មីៗនេះ?');
  assert.equal(cue.finalTranslation, 'មិនដឹងថាបងលីយួនសុខសប្បាយជាទេ?');
  assert.equal(cue.startMs, 1000);
  assert.equal(cue.endMs, 2500);

  // Revert back to original draft
  const restored = revertCueToOriginal(cue);
  assert.equal(restored, 'បងលីសុខសប្បាយជាទេ?');
  assert.equal(cue.finalTranslation, 'បងលីសុខសប្បាយជាទេ?');
  assert.ok(cue.revisionHistory.length >= 4);
});

test('Khmer QA & OCR noise guards detect mixed Chinese leftovers and VFX/end-credit sparks', () => {
  assert.equal(isLikelyOcrNoiseSegment('醬家 ★ゃ'), true);
  assert.equal(isLikelyOcrNoiseSegment('音滨员 ※ 孙 超'), true);
  assert.equal(isLikelyOcrNoiseSegment('1徐 晓琦'), true);
  assert.equal(isLikelyOcrNoiseSegment('李兄近来可好'), false);

  const mixed = detectTranslationIssues('李兄近来可好', 'បងលី 近来可好', 'km');
  assert.equal(mixed.ok, false);

  const clean = detectTranslationIssues('李兄近来可好', 'មិនដឹងថាបងលីសុខសប្បាយជាទេ?', 'km');
  assert.equal(clean.ok, true);
});

test('Timestamp validator rejects missing evidence and overlapping adjustments while preserving valid cues', () => {
  const cues = [
    { startMs: 1000, endMs: 2500, text: 'A', translatedText: 'ក' },
    { startMs: 3000, endMs: 4500, text: 'B', translatedText: 'ខ' }
  ];

  const noEvidence = validateTimestampProposal(cues, 0, 1100, 2600, { reason: '', evidence: '' });
  assert.equal(noEvidence.valid, false);

  const overlap = validateTimestampProposal(cues, 0, 1000, 3500, {
    reason: 'extend',
    evidence: 'VAD speech ended at 3500ms'
  });
  assert.equal(overlap.valid, false);

  const valid = validateTimestampProposal(cues, 0, 1100, 2700, {
    reason: 'align to speech onset',
    evidence: 'Silero VAD onset 1100ms, offset 2700ms'
  });
  assert.equal(valid.valid, true);
});

test('Provider profile & debug port isolation: ChatGPT never shares Chrome profile or port with Gemini or another ChatGPT account', () => {
  const legacyAccounts = [
    {
      id: 'acc_primary',
      provider: 'gemini',
      email: 'primary@gmail.com',
      debugPort: 9223,
      profileDir: '/tmp/chrome-profile'
    },
    {
      id: 'acc_free_1',
      provider: 'gemini',
      email: 'free1@gmail.com',
      debugPort: 9223,
      profileDir: '/tmp/chrome-profile'
    },
    {
      id: 'acc_chatgpt_1',
      provider: 'chatgpt',
      email: 'gpt1@gmail.com',
      debugPort: 9223,
      profileDir: '/tmp/chrome-profile',
      sharedChrome: true
    },
    {
      id: 'acc_chatgpt_2',
      provider: 'chatgpt',
      email: 'gpt2@gmail.com',
      debugPort: 9226,
      profileDir: '/tmp/chrome-profile',
      sharedChrome: true
    }
  ];

  const { accounts: normalized, changed } = normalizePoolAccounts(legacyAccounts, '/tmp/profiles-root');
  assert.equal(changed, true);
  const gemini1 = normalized.find((a) => a.id === 'acc_primary');
  const gpt1 = normalized.find((a) => a.id === 'acc_chatgpt_1');
  const gpt2 = normalized.find((a) => a.id === 'acc_chatgpt_2');

  assert.equal(gemini1.debugPort, 9223);
  assert.notEqual(gpt1.debugPort, gemini1.debugPort);
  assert.notEqual(gpt2.debugPort, gemini1.debugPort);
  assert.notEqual(gpt1.debugPort, gpt2.debugPort);
  assert.ok(gpt1.debugPort >= 9226);
  assert.ok(gpt2.debugPort >= 9226);

  assert.notEqual(gpt1.profileDir, gemini1.profileDir);
  assert.notEqual(gpt2.profileDir, gemini1.profileDir);
  assert.notEqual(gpt1.profileDir, gpt2.profileDir);
  assert.equal(gpt1.sharedChrome, false);
  assert.equal(gpt2.sharedChrome, false);
});

test('ChatGPT DOM detection: generic "ChatGPT" label is NOT proof of a specific model, and session expiry / disconnect are separated', () => {
  const genericLabelRes = classifyChatGptDomSignals({
    signedIn: true,
    bodySnippet: 'Welcome to ChatGPT',
    upgradeText: '',
    planBadge: '',
    modelButtonText: 'ChatGPT'
  });
  assert.equal(genericLabelRes.signedIn, true);
  assert.equal(genericLabelRes.selectedModelLabel, 'ChatGPT');
  assert.equal(genericLabelRes.selectedModel, null);
  assert.equal(genericLabelRes.modelVerified, false);
  assert.equal(genericLabelRes.modelDetectionStatus, 'WEB_SESSION_DEFAULT');

  const expiredRes = classifyChatGptDomSignals({
    signedIn: false,
    isAuthUrl: true,
    hasLoginButton: true
  });
  assert.equal(expiredRes.signedIn, false);
  assert.equal(expiredRes.sessionHealth, 'login_required');
  assert.equal(expiredRes.modelVerified, false);

  const disconnectedRes = classifyChatGptDomSignals({
    signedIn: false,
    isAuthUrl: false,
    hasLoginButton: false,
    isChallenge: false
  });
  assert.equal(disconnectedRes.signedIn, false);
  assert.equal(disconnectedRes.sessionHealth, 'disconnected');
});

test('Khmer QA allows intentional English technical & glossary terms while catching broken Khmer Unicode and foreign leaks', () => {
  const allowedDefault = detectTranslationIssues('使用API和VIP权限', 'ប្រើប្រាស់ប្រព័ន្ធAPI និងកម្រិតVIP នេះ', 'km');
  assert.equal(allowedDefault.ok, true);

  const allowedCustom = detectTranslationIssues(
    '开启HyperDrive',
    'បើកដំណើរការHyperDrive ឥឡូវនេះ',
    'km',
    { allowedEnglishTerms: ['HyperDrive'] }
  );
  assert.equal(allowedCustom.ok, true);

  const accidentalTypo = detectTranslationIssues('快走', 'គាត់បានxទៅហើយ', 'km');
  assert.equal(accidentalTypo.ok, false);
  assert.ok(accidentalTypo.reasons.includes('mixed_latin_typo'));

  const orphanCoeng = detectTranslationIssues('剑气', 'ថាមពលដាវ\u17D2', 'km');
  assert.equal(orphanCoeng.ok, false);
  assert.ok(orphanCoeng.reasons.includes('orphan_coeng'));

  const thaiLeak = detectTranslationIssues('你好', 'សួស្តី สวัสดี', 'km');
  assert.equal(thaiLeak.ok, false);
  assert.ok(thaiLeak.reasons.includes('foreign_script_leak'));
});

test('WorkforceService separates Stage 2 (gemini_pro_reviewer) and Stage 3 (chatgpt_reviewer) independent employee states', () => {
  process.env.STUDIO_DISABLE_AUTO_MONITOR = 'true';
  const mockBrowser = {
    onBrowserReadyListeners: [],
    isAccountBusy: () => false,
    getController: () => null,
    getReadyWorkers: () => []
  };
  const mockWs = { broadcast: () => {} };
  const mockTranslation = {
    onJobProgressListeners: [],
    onJobsClearedListeners: [],
    getJob: () => null
  };
  const mockDetection = {};

  const svc = new WorkforceService(mockBrowser, mockWs, mockTranslation, mockDetection);
  const snap = svc.getSnapshot();

  assert.ok(snap.employees.gemini_translator);
  assert.ok(snap.employees.gemini_pro_reviewer);
  assert.ok(snap.employees.chatgpt_reviewer);
  assert.equal(snap.employees.gemini_pro_reviewer.workerId, 'gemini_pro_reviewer');
  assert.equal(snap.employees.chatgpt_reviewer.workerId, 'chatgpt_reviewer');
  assert.notEqual(snap.employees.chatgpt_reviewer.name, snap.employees.gemini_pro_reviewer.name);
});

// ============================================================================
// Helper: Create an isolated WorkforceService harness for 3-stage pipeline tests
// ============================================================================
function createWorkforceHarness({
  cues,
  episodeGlossary = '',
  allowedEnglishTerms = [],
  chatgptWorkers = [{ id: 'acc_chatgpt_1', provider: 'chatgpt', debugPort: 9226, controller: { observedModel: 'GPT-4o' } }],
  chatgptController = { observedModel: 'GPT-4o', sessionHealth: 'healthy' }
}) {
  process.env.STUDIO_DISABLE_AUTO_MONITOR = 'true';
  const jobId = `cg_test_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const job = {
    id: jobId,
    fileName: `${jobId}.mp4`,
    status: 'completed',
    episodeGlossary,
    allowedEnglishTerms,
    cues: cues.map((c, idx) => ({
      index: idx + 1,
      startMs: c.startMs ?? (idx + 1) * 1000,
      endMs: c.endMs ?? (idx + 1) * 1000 + 800,
      text: c.text,
      translatedText: c.translatedText ?? '',
      ...c
    }))
  };

  const mockBrowser = {
    onBrowserReadyListeners: [],
    isAccountBusy: () => false,
    getController: (id) => (id === 'acc_chatgpt_1' ? chatgptController : null),
    getReadyWorkers: () => chatgptWorkers
  };
  const events = [];
  const mockWs = {
    broadcast: (type, payload) => events.push({ type, payload })
  };
  const mockTranslation = {
    onJobProgressListeners: [],
    onJobsClearedListeners: [],
    getJob: (id) => (id === jobId ? job : null),
    updateCues: (id, updated) => {
      if (id === jobId) job.cues = updated;
    }
  };
  const mockDetection = {};

  const svc = new WorkforceService(mockBrowser, mockWs, mockTranslation, mockDetection);
  // Prevent test runs from writing temp workforce_state.json or mutating backend/data/workforce_config.json
  const tmpJobsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-cg-test-'));
  svc.jobsDataDir = tmpJobsDir;
  svc.configPath = path.join(tmpJobsDir, 'workforce_config.json');
  svc.updateModelConfig({
    translatorModel: '4-hydrogen',
    reviewerModel: 'gemini-pro-live',
    explicitFallbackModel: null
  });

  const cleanup = () => {
    try {
      fs.rmSync(tmpJobsDir, { recursive: true, force: true });
    } catch (_) {}
  };

  return { svc, job, jobId, events, cleanup };
}

function createThreeStageExecutor({ translatorReply, proReply, chatgptHandler }) {
  let currentModel = '4-hydrogen';
  const calls = [];
  return {
    calls,
    executor: {
      getAvailableModels: async () => ({
        models: [
          { value: '4-hydrogen', name: '4 Hydrogen', label: '4 Hydrogen', badge: 'STANDARD' },
          { value: 'gemini-pro-live', name: 'Gemini Pro Live', label: 'Gemini Pro Live', badge: 'PRO' }
        ],
        currentModel,
        source: 'live'
      }),
      switchModel: async (m) => {
        currentModel = m;
        return { success: true, verified: true, model: m, requestedModel: m, observedModel: m, observedLabel: m };
      },
      getSelectedModel: async () => ({
        found: true,
        rawText: currentModel,
        normalizedValue: currentModel
      }),
      enqueuePrompt: async (prompt, opts = {}) => {
        calls.push({ prompt, opts });
        if (opts.accountId === 'acc_chatgpt_1') {
          return await chatgptHandler(prompt, opts);
        }
        if (opts.model === 'gemini-pro-live') {
          return typeof proReply === 'function' ? await proReply(prompt, opts) : proReply;
        }
        return typeof translatorReply === 'function' ? await translatorReply(prompt, opts) : translatorReply;
      }
    }
  };
}

test('Priority 1 (1): ChatGPT approved: true counts as approved ONLY when no correction is required', async () => {
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { text: '快走', translatedText: 'ឆាប់ទៅ!' }
    ]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({
        reviews: [
          { id: 1, approved: true },
          { id: 2, approved: true }
        ]
      }),
      chatgptHandler: async () =>
        JSON.stringify({
          reviews: [
            { id: 1, approved: true },
            {
              id: 2,
              approved: true,
              correctedKhmer: 'ប្រញាប់ចាកចេញទៅ!',
              reason: 'More dramatic Donghua phrasing'
            }
          ]
        })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    const snap = svc.getSnapshot();
    // Cue 1 had approved: true with NO correction -> approvedLines = 1
    // Cue 2 had approved: true WITH correction -> correctedLines = 1, NOT counted in approvedLines!
    assert.equal(snap.employees.chatgpt_reviewer.approvedLines, 1);
    assert.equal(snap.employees.chatgpt_reviewer.correctedLines, 1);
    assert.equal(snap.employees.chatgpt_reviewer.rejectedLines, 0);
    assert.equal(job.cues[0].translatedText, 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!');
    assert.equal(job.cues[1].originalTranslation, 'ឆាប់ទៅ!');
    assert.equal(job.cues[1].translatedText, 'ប្រញាប់ចាកចេញទៅ!');
    assert.equal(job.cues[1].chatgptSuggestion, 'ប្រញាប់ចាកចេញទៅ!');
    assert.ok(job.cues[1].revisionHistory.some((r) => r.agent === 'chatgpt_reviewer'));
    assert.equal(job.cues[1].startMs, 2000);
    assert.equal(job.cues[1].endMs, 2800);
    assert.equal(state.stageStates.chatgpt_reviewer.status, 'COMPLETED');
  } finally {
    cleanup();
  }
});

test('Priority 1 (2): ChatGPT approved: false creates QA finding, preserves rejection reason, and counts as rejected', async () => {
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { text: '受死吧', translatedText: 'ស្លាប់ទៅ!' }
    ]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({
        reviews: [
          { id: 1, approved: true },
          { id: 2, approved: true }
        ]
      }),
      chatgptHandler: async () =>
        JSON.stringify({
          reviews: [
            { id: 1, approved: true },
            { id: 2, approved: false, reason: 'Too blunt — loses archaic cultivation tone' }
          ]
        })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    const snap = svc.getSnapshot();
    assert.equal(snap.employees.chatgpt_reviewer.approvedLines, 1);
    assert.equal(snap.employees.chatgpt_reviewer.rejectedLines, 1);
    const rejFinding = state.translationFindings.find(
      (f) => f.agent === 'chatgpt_reviewer' && f.cueIndex === 1
    );
    assert.ok(rejFinding, 'approved: false MUST create a QA finding');
    assert.equal(rejFinding.category, 'reviewer_rejected');
    assert.equal(rejFinding.applied, false);
    assert.match(rejFinding.message, /Too blunt — loses archaic cultivation tone/);
    assert.equal(state.batches[0].stage, 'changes_requested');
    assert.equal(state.stageStates.human_approval.status, 'WAITING_FOR_APPROVAL');
    assert.equal(state.workflowStage, 'WAITING_FOR_APPROVAL');
    assert.equal(state.approvalStatus, 'changes_requested');
    assert.equal(job.cues[1].translatedText, 'ស្លាប់ទៅ!');
  } finally {
    cleanup();
  }
});

test('Priority 1 (3): Missing ChatGPT review IDs are NOT auto-approved and set ChatGPT stage PARTIAL + WAITING_FOR_APPROVAL', async () => {
  const { svc, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { text: '快走', translatedText: 'ឆាប់ទៅ!' }
    ]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({
        reviews: [
          { id: 1, approved: true },
          { id: 2, approved: true }
        ]
      }),
      // Intentionally omit ID 2!
      chatgptHandler: async () => JSON.stringify({ reviews: [{ id: 1, approved: true }] })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    const snap = svc.getSnapshot();
    assert.equal(snap.employees.chatgpt_reviewer.approvedLines, 1, 'Omitted cue MUST NOT count as approved');
    assert.equal(snap.employees.chatgpt_reviewer.missingLines, 1);
    assert.equal(state.stageStates.chatgpt_reviewer.status, 'PARTIAL');
    assert.equal(snap.employees.chatgpt_reviewer.status, 'PARTIAL');
    const missingFinding = state.translationFindings.find(
      (f) => f.agent === 'chatgpt_reviewer' && f.category === 'missing_review' && f.cueIndex === 1
    );
    assert.ok(missingFinding, 'Missing review ID must create a missing_review QA finding');
    assert.equal(state.stageStates.human_approval.status, 'WAITING_FOR_APPROVAL');
    assert.equal(state.workflowStage, 'WAITING_FOR_APPROVAL');
  } finally {
    cleanup();
  }
});

test('Priority 1 (4): Duplicate, unknown IDs, and malformed JSON from ChatGPT are rejected safely without mutating cues', async () => {
  for (const [label, badPayload] of [
    ['duplicate_id', JSON.stringify({ reviews: [{ id: 1, approved: true }, { id: 1, approved: false }] })],
    ['unknown_id', JSON.stringify({ reviews: [{ id: 1, approved: true }, { id: 999, approved: false, correctedKhmer: 'ខុស' }] })],
    ['malformed_json', '{ "reviews": [ { "id": 1, broken']
  ]) {
    const { svc, job, jobId, cleanup } = createWorkforceHarness({
      cues: [{ text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' }]
    });

    try {
      const { executor } = createThreeStageExecutor({
        proReply: JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
        chatgptHandler: async () => badPayload
      });

      const state = await svc.runWorkforcePipeline(jobId, {
        skipTranslationIfPresent: true,
        enableChatGptQa: true,
        executorOverride: executor
      });

      const snap = svc.getSnapshot();
      assert.equal(job.cues[0].translatedText, 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!', `${label}: cue must remain untouched`);
      assert.equal(state.stageStates.chatgpt_reviewer.status, 'FAILED', `${label}: ChatGPT stage must be FAILED`);
      assert.equal(snap.employees.chatgpt_reviewer.status, 'ERROR', `${label}: employee must NOT claim COMPLETED`);
      assert.equal(state.workflowStage, 'PARTIAL', `${label}: Gemini-only completion must report PARTIAL`);
      assert.ok(state.warnings.length > 0, `${label}: must record warning`);
    } finally {
      cleanup();
    }
  }
});

test('Priority 1 (5): Invalid Khmer correction from ChatGPT is blocked by deterministic validation and recorded in revisionHistory', async () => {
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [{ text: '李兄近来可好', translatedText: 'បងលីសុខសប្បាយជាទេ?' }]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
      chatgptHandler: async () =>
        JSON.stringify({
          reviews: [
            {
              id: 1,
              approved: false,
              correctedKhmer: 'បងលី 近来可好 สวัสดี',
              reason: 'Broken mixed-script suggestion'
            }
          ]
        })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    const snap = svc.getSnapshot();
    assert.equal(job.cues[0].translatedText, 'បងលីសុខសប្បាយជាទេ?', 'Invalid Khmer MUST NOT overwrite translation');
    assert.equal(job.cues[0].originalTranslation, 'បងលីសុខសប្បាយជាទេ?');
    assert.ok(job.cues[0].revisionHistory.some((r) => r.agent === 'chatgpt_reviewer'));
    assert.equal(snap.employees.chatgpt_reviewer.correctedLines, 0);
    assert.equal(snap.employees.chatgpt_reviewer.rejectedLines, 1);
    const finding = state.translationFindings.find((f) => f.agent === 'chatgpt_reviewer');
    assert.ok(finding);
    assert.equal(finding.applied, false);
    assert.equal(finding.severity, 'error');
    assert.equal(finding.category, 'invalid_correction');
    assert.equal(state.workflowStage, 'WAITING_FOR_APPROVAL');
  } finally {
    cleanup();
  }
});

test('Priority 4 (6): Glossary allowlist flows into deterministic QA in khmerUtils and WorkforceService while flagging mixed-script typos', async () => {
  const glossary = 'SERIES: Star Cultivation\n超光速引擎 -> HyperDrive\n灵核 -> QiCore\n王林 -> វ៉ាង លីន';
  const extracted = extractGlossaryAllowedTerms(glossary);
  assert.ok(extracted.allowedEnglishTerms.includes('HyperDrive'));
  assert.ok(extracted.allowedEnglishTerms.includes('QiCore'));

  // Configured glossary English term passes deterministic QA directly
  const okGlossary = detectTranslationIssues(
    '王林启动了超光速引擎和灵核',
    'វ៉ាង លីន បានបើកHyperDrive និងQiCore ភ្លាម!',
    'km',
    { episodeGlossary: glossary }
  );
  assert.equal(okGlossary.ok, true);

  // Genuine mixed-script typo (including lowercase 2-char "ai"!) MUST still be flagged
  const badTypo = detectTranslationIssues('王林快走', 'វ៉ាង លីន បានaiទៅហើយ', 'km', { episodeGlossary: glossary });
  assert.equal(badTypo.ok, false);
  assert.ok(badTypo.reasons.includes('mixed_latin_typo'));

  // End-to-end inside WorkforceService: ChatGPT correction containing glossary term HyperDrive is accepted!
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    episodeGlossary: glossary,
    allowedEnglishTerms: ['StarGate'],
    cues: [{ text: '王林启动超光速引擎', translatedText: 'វ៉ាង លីន បើកម៉ាស៊ីនលឿន' }]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
      chatgptHandler: async () =>
        JSON.stringify({
          reviews: [
            {
              id: 1,
              approved: false,
              correctedKhmer: 'វ៉ាង លីន បានបើកHyperDrive ឆ្លងកាត់StarGate!',
              reason: 'Use approved glossary terms HyperDrive and StarGate'
            }
          ]
        })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    assert.equal(job.cues[0].translatedText, 'វ៉ាង លីន បានបើកHyperDrive ឆ្លងកាត់StarGate!');
    assert.equal(state.stageStates.deterministic_qa.status, 'COMPLETED');
  } finally {
    cleanup();
  }
});

test('Priority 1 (7): Human-approved subtitles are NEVER overwritten by Gemini Pro or ChatGPT Final QA', async () => {
  const cue = { text: '李兄近来可好', translatedText: 'បងលីសុខសប្បាយជាទេ?' };
  applyHumanApproval(cue, 'បងលី តើសុខសប្បាយជាទេ?', 'Human locked preferred Khmer line');

  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [cue]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({
        reviews: [
          { id: 1, approved: false, correctedKhmer: 'តើបងលីសុខសប្បាយទេ?', reason: 'Pro alt phrasing' }
        ]
      }),
      chatgptHandler: async () =>
        JSON.stringify({
          reviews: [
            { id: 1, approved: false, correctedKhmer: 'បងលីសុខសប្បាយឬទេ?', reason: 'ChatGPT alt phrasing' }
          ]
        })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    assert.equal(job.cues[0].translatedText, 'បងលី តើសុខសប្បាយជាទេ?');
    assert.equal(job.cues[0].finalTranslation, 'បងលី តើសុខសប្បាយជាទេ?');
    assert.equal(job.cues[0].chatgptSuggestion, 'បងលីសុខសប្បាយឬទេ?');
    assert.ok(job.cues[0].revisionHistory.some((r) => r.agent === 'chatgpt_reviewer'));
    const cgFinding = state.translationFindings.find((f) => f.agent === 'chatgpt_reviewer');
    assert.ok(cgFinding);
    assert.equal(cgFinding.applied, false);
    assert.match(cgFinding.message, /human-approved line preserved/i);
  } finally {
    cleanup();
  }
});

test('Priority 2 (8): ChatGPT unavailable sets UNAVAILABLE/SKIPPED and reports PARTIAL Gemini-only completion with warning', async () => {
  const { svc, jobId, cleanup } = createWorkforceHarness({
    chatgptWorkers: [],
    cues: [{ text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' }]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
      chatgptHandler: async () => {
        throw new Error('Should never be called when ChatGPT is unavailable');
      }
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    const snap = svc.getSnapshot();
    assert.equal(snap.employees.chatgpt_reviewer.status, 'UNAVAILABLE');
    assert.equal(state.stageStates.chatgpt_reviewer.status, 'SKIPPED');
    assert.equal(state.stageStates.gemini_pro_reviewer.status, 'COMPLETED');
    assert.equal(state.stageStates.deterministic_qa.status, 'COMPLETED');
    assert.equal(state.workflowStage, 'PARTIAL');
    assert.ok(state.warnings.some((w) => /ChatGPT Final QA/i.test(w)));
  } finally {
    cleanup();
  }
});

test('Priority 5 (9): ChatGPT browser disconnection & partial streaming responses are reported accurately and never treated as completed', async () => {
  // Part A: ChatGPTBrowserController._waitForChatGptResponse rejects mid-wait disconnect
  const ctrl = new ChatGPTBrowserController({ debugPort: 9998 });
  let evalCall = 0;
  ctrl.page = {
    isClosed: () => evalCall >= 1,
    waitForTimeout: async () => {},
    evaluate: async () => {
      evalCall++;
      throw new Error('WebSocket is not open: target closed');
    }
  };
  await assert.rejects(
    () => ctrl._waitForChatGptResponse(0, 5000, { initialDelayMs: 0, pollIntervalMs: 1 }),
    /ChatGPT Chrome browser disconnected/i
  );
  assert.equal(ctrl.sessionHealth, 'disconnected');
  assert.equal(ctrl.status, 'disconnected');

  // Part B: Partial streaming response (stop button still visible) MUST NEVER be treated as complete on timeout
  const ctrlPartial = new ChatGPTBrowserController({ debugPort: 9997 });
  ctrlPartial.page = {
    isClosed: () => false,
    waitForTimeout: async () => new Promise((r) => setTimeout(r, 5)),
    evaluate: async () => ({
      totalMessages: 1,
      isStopVisible: true,
      extractedText: '{"reviews":[{"id":1,"approved":tr'
    })
  };
  await assert.rejects(
    () =>
      ctrlPartial._waitForChatGptResponse(0, 30, {
        initialDelayMs: 0,
        pollIntervalMs: 5,
        maxStalledStreamingTicks: 3
      }),
    /partial\/incomplete/i
  );

  // Part C: WorkforceService handles browser disconnection without retrying or falsely marking COMPLETED
  const { svc, jobId, cleanup } = createWorkforceHarness({
    cues: [{ text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' }]
  });

  try {
    let chatGptCalls = 0;
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
      chatgptHandler: async () => {
        chatGptCalls++;
        throw new Error('ChatGPT Chrome browser disconnected while waiting for response');
      }
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    const snap = svc.getSnapshot();
    assert.equal(chatGptCalls, 1, 'Disconnected browser must NOT trigger duplicate retries');
    assert.equal(state.stageStates.chatgpt_reviewer.status, 'FAILED');
    assert.equal(snap.employees.chatgpt_reviewer.status, 'ERROR');
    assert.equal(snap.employees.chatgpt_reviewer.connectionStatus, 'disconnected');
    assert.equal(snap.employees.chatgpt_reviewer.sessionHealth, 'disconnected');
    assert.equal(state.workflowStage, 'PARTIAL');
  } finally {
    cleanup();
  }
});

test('Priority 3 (10): Legacy account migration isolates ChatGPT from primary & secondary Gemini profiles, preserves valid paths, and never deletes dirs', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-iso-test-'));
  const existingValidDir = path.join(tmpRoot, 'custom_valid_gpt_profile');
  const secondaryGeminiDir = path.join(tmpRoot, 'acc_gemini_secondary');
  fs.mkdirSync(existingValidDir, { recursive: true });
  fs.mkdirSync(secondaryGeminiDir, { recursive: true });
  const sentinelFile = path.join(existingValidDir, 'Cookies');
  fs.writeFileSync(sentinelFile, 'session-data', 'utf8');

  try {
    const legacy = [
      {
        id: 'acc_primary',
        provider: 'gemini',
        email: 'primary@gmail.com',
        isPrimary: true,
        debugPort: 9223,
        profileDir: path.join(tmpRoot, 'acc_primary')
      },
      {
        id: 'acc_gemini_2',
        provider: 'gemini',
        email: 'second@gmail.com',
        debugPort: 9224,
        profileDir: secondaryGeminiDir
      },
      // Collides with SECONDARY Gemini profile (even with trailing slash!) and port 9224
      {
        id: 'acc_chatgpt_collide_secondary',
        provider: 'chatgpt',
        email: 'gpt-sec@gmail.com',
        debugPort: 9224,
        profileDir: `${secondaryGeminiDir}${path.sep}`,
        sharedChrome: true,
        googleAccountIndex: 2
      },
      // Already has valid, non-colliding custom profile & unique port -> MUST be preserved!
      {
        id: 'acc_chatgpt_valid',
        provider: 'chatgpt',
        email: 'gpt-valid@gmail.com',
        debugPort: 9240,
        profileDir: existingValidDir,
        sharedChrome: false
      },
      // Collides with acc_chatgpt_valid profile & port
      {
        id: 'acc_chatgpt_collide_other_gpt',
        provider: 'chatgpt',
        email: 'gpt-dup@gmail.com',
        debugPort: 9240,
        profileDir: path.join(tmpRoot, '.', 'custom_valid_gpt_profile')
      }
    ];

    const { accounts, changed } = normalizePoolAccounts(legacy, tmpRoot);
    assert.equal(changed, true);

    const g1 = accounts.find((a) => a.id === 'acc_primary');
    const g2 = accounts.find((a) => a.id === 'acc_gemini_2');
    const cg1 = accounts.find((a) => a.id === 'acc_chatgpt_collide_secondary');
    const cgValid = accounts.find((a) => a.id === 'acc_chatgpt_valid');
    const cgDup = accounts.find((a) => a.id === 'acc_chatgpt_collide_other_gpt');

    // Valid existing path & port preserved untouched
    assert.equal(cgValid.profileDir, existingValidDir);
    assert.equal(cgValid.debugPort, 9240);
    assert.equal(fs.existsSync(sentinelFile), true, 'Never delete profile directories or session data');

    // No profile collision with primary Gemini, secondary Gemini, or another ChatGPT account
    const geminiProfiles = new Set([path.resolve(g1.profileDir), path.resolve(g2.profileDir)]);
    const chatgptProfiles = [cg1, cgValid, cgDup].map((a) => path.resolve(a.profileDir));
    for (const p of chatgptProfiles) {
      assert.equal(geminiProfiles.has(p), false, `ChatGPT profile ${p} must not collide with any Gemini profile`);
    }
    assert.equal(new Set(chatgptProfiles).size, 3, 'Every ChatGPT account must have a unique persistent profile');

    // Unique CDP ports across all ChatGPT & Gemini accounts
    const allPorts = [g1.debugPort, g2.debugPort, cg1.debugPort, cgValid.debugPort, cgDup.debugPort];
    assert.equal(new Set(allPorts).size, allPorts.length, 'Every ChatGPT port must be unique and non-colliding');
    assert.equal(cg1.sharedChrome, false);
    assert.equal(cg1.googleAccountIndex, undefined);

    // Re-running normalization on already-clean accounts reports changed: false
    const secondPass = normalizePoolAccounts(accounts, tmpRoot);
    assert.equal(secondPass.changed, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Priority 5 (11): Retry and duplicate prompt prevention in ChatGPTBrowserController and WorkforceService', async () => {
  // Part A: enqueuePrompt blocks concurrent queued/in-flight duplicate prompts & reused idempotencyKey
  const ctrl = new ChatGPTBrowserController({ debugPort: 9996 });
  let releaseFirst;
  const firstGate = new Promise((r) => {
    releaseFirst = r;
  });
  let execCalls = 0;
  ctrl._executePromptInternal = async (_prompt, opts) => {
    execCalls++;
    await firstGate;
    if (opts?.idempotencyKey) {
      ctrl.completedIdempotencyKeys.add(`key:${opts.idempotencyKey}`);
    }
    return '{"reviews":[]}';
  };
  ctrl.refreshAuthStatus = async () => true;

  const p1 = ctrl.enqueuePrompt('Review batch #1', { idempotencyKey: 'job1:batch:0' });
  await assert.rejects(
    () => ctrl.enqueuePrompt('Review batch #1', { idempotencyKey: 'job1:batch:0' }),
    /Duplicate ChatGPT prompt submission blocked/i
  );
  releaseFirst();
  await p1;
  assert.equal(execCalls, 1);

  // Re-submitting same idempotencyKey without allowRetry is also blocked
  await assert.rejects(
    () => ctrl.enqueuePrompt('Review batch #1', { idempotencyKey: 'job1:batch:0' }),
    /Duplicate ChatGPT prompt submission blocked/i
  );

  // Part B: WorkforceService retries pre-submission transient errors once, but NEVER retries post-submission errors
  const { svc, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { text: '快走', translatedText: 'ឆាប់ទៅ!' }
    ]
  });

  try {
    let batch0Calls = 0;
    let batch1Calls = 0;
    const { executor } = createThreeStageExecutor({
      proReply: async (_p, opts) => {
        const isFirst = String(opts.statusLabel).includes('1/2');
        return JSON.stringify({ reviews: [{ id: isFirst ? 1 : 2, approved: true }] });
      },
      chatgptHandler: async (_p, opts) => {
        if (String(opts.idempotencyKey).endsWith(':0')) {
          batch0Calls++;
          if (batch0Calls === 1) {
            // Pre-submission transient error (promptSubmitted NOT set) -> safe to retry once
            throw new Error('Failed to submit Reviewer QA prompt in ChatGPT Web (message remained unsent)');
          }
          return JSON.stringify({ reviews: [{ id: 1, approved: true }] });
        }
        batch1Calls++;
        // Post-submission timeout (promptSubmitted = true) -> MUST NOT retry / duplicate submission!
        const err = new Error('Timed out with partial/incomplete ChatGPT Web response (rejected)');
        err.promptSubmitted = true;
        throw err;
      }
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      batchSize: 1,
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    assert.equal(batch0Calls, 2, 'Pre-submission failure should retry once cleanly');
    assert.equal(batch1Calls, 1, 'Post-submission failure MUST NOT re-submit duplicate prompt');
    assert.equal(state.stageStates.chatgpt_reviewer.status, 'PARTIAL');
  } finally {
    cleanup();
  }
});

test('Priority 2 (12): End-to-end 3-stage workflow statuses (COMPLETED, WAITING_FOR_APPROVAL -> COMPLETED, and FAILED when Gemini-only disallowed)', async () => {
  // Scenario A: Clean 3-stage completion -> COMPLETED across all AI + deterministic stages
  const h1 = createWorkforceHarness({
    cues: [{ text: '前辈小心', translatedText: '' }]
  });
  try {
    const { executor } = createThreeStageExecutor({
      translatorReply: '[1] ព្រឹទ្ធាចារ្យប្រយ័ត្ន!',
      proReply: JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
      chatgptHandler: async () => JSON.stringify({ reviews: [{ id: 1, approved: true }] })
    });

    const state = await h1.svc.runWorkforcePipeline(h1.jobId, {
      enableChatGptQa: true,
      executorOverride: executor
    });

    assert.equal(state.stageStates.gemini_translator.status, 'COMPLETED');
    assert.equal(state.stageStates.gemini_pro_reviewer.status, 'COMPLETED');
    assert.equal(state.stageStates.chatgpt_reviewer.status, 'COMPLETED');
    assert.equal(state.stageStates.deterministic_qa.status, 'COMPLETED');
    assert.equal(state.stageStates.human_approval.status, 'SKIPPED');
    assert.equal(state.workflowStage, 'COMPLETED');
    assert.equal(state.approvalStatus, 'approved');
  } finally {
    h1.cleanup();
  }

  // Scenario B: ChatGPT rejects without fix -> WAITING_FOR_APPROVAL, then human approves -> COMPLETED
  const h2 = createWorkforceHarness({
    cues: [{ text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' }]
  });
  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
      chatgptHandler: async () =>
        JSON.stringify({ reviews: [{ id: 1, approved: false, reason: 'Check pronoun register' }] })
    });

    const state = await h2.svc.runWorkforcePipeline(h2.jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    assert.equal(state.stageStates.gemini_translator.status, 'SKIPPED');
    assert.equal(state.stageStates.gemini_pro_reviewer.status, 'COMPLETED');
    assert.equal(state.stageStates.chatgpt_reviewer.status, 'COMPLETED');
    assert.equal(state.stageStates.human_approval.status, 'WAITING_FOR_APPROVAL');
    assert.equal(state.workflowStage, 'WAITING_FOR_APPROVAL');

    const finding = state.translationFindings[0];
    h2.svc.approveTranslationFinding(h2.jobId, finding.id);
    const updated = h2.svc.getSnapshot().jobs[h2.jobId];
    assert.equal(updated.stageStates.human_approval.status, 'COMPLETED');
    assert.equal(updated.workflowStage, 'COMPLETED');
    assert.equal(updated.approvalStatus, 'approved');
  } finally {
    h2.cleanup();
  }

  // Scenario C: ChatGPT fails when allowGeminiOnlyCompletion is false -> FAILED (never silently COMPLETED)
  const h3 = createWorkforceHarness({
    cues: [{ text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' }]
  });
  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
      chatgptHandler: async () => {
        throw new Error('Human verification / Cloudflare challenge required in ChatGPT Chrome window');
      }
    });

    const state = await h3.svc.runWorkforcePipeline(h3.jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      allowGeminiOnlyCompletion: false,
      executorOverride: executor
    });

    assert.equal(state.stageStates.chatgpt_reviewer.status, 'FAILED');
    assert.equal(state.workflowStage, 'FAILED');
    assert.equal(state.approvalStatus, 'failed');
  } finally {
    h3.cleanup();
  }
});

// ============================================================================
// Hardening Tests: Gemini Pro Strict JSON Validation, ChatGPT Rejection Semantics,
// Partial Batch Failures, and Pre-Export Safety Gate
// ============================================================================

test('Hardening (1): Gemini Pro malformed JSON fails batch cleanly without modifying original translations', async () => {
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { text: '快走', translatedText: 'ឆាប់ទៅ!' }
    ]
  });

  try {
    let chatGptCalled = false;
    const { executor } = createThreeStageExecutor({
      proReply: '{"reviews":[{"id":1,"approved":true,"correctedKhmer":"កែខុស"',
      chatgptHandler: async () => {
        chatGptCalled = true;
        return JSON.stringify({ reviews: [] });
      }
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    assert.equal(chatGptCalled, false, 'ChatGPT Pass 2 must NOT run on a failed Gemini Pro batch');
    assert.equal(job.cues[0].translatedText, 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!');
    assert.equal(job.cues[1].translatedText, 'ឆាប់ទៅ!');
    assert.equal(state.batches[0].stage, 'failed');
    assert.match(state.batches[0].lastError || '', /malformed_json/i);
    assert.ok(state.warnings.some((w) => /malformed_json/i.test(w)));
    assert.equal(state.stageStates.gemini_pro_reviewer.status, 'FAILED');
    assert.equal(state.stageStates.chatgpt_reviewer.status, 'SKIPPED');
    assert.equal(state.workflowStage, 'FAILED');
    assert.equal(state.approvalStatus, 'failed');
  } finally {
    cleanup();
  }
});

test('Hardening (2): Gemini Pro duplicate subtitle IDs reject entire batch and leave original translations unchanged', async () => {
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { text: '快走', translatedText: 'ឆាប់ទៅ!' }
    ]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({
        reviews: [
          { id: 1, approved: true, correctedKhmer: 'ការកែទី១' },
          { id: 1, approved: false, correctedKhmer: 'ការកែទី២' },
          { id: 2, approved: true }
        ]
      }),
      chatgptHandler: async () => JSON.stringify({ reviews: [] })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    assert.equal(job.cues[0].translatedText, 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!', 'Must NOT apply partial changes on duplicate IDs');
    assert.equal(job.cues[1].translatedText, 'ឆាប់ទៅ!');
    assert.equal(state.batches[0].stage, 'failed');
    assert.match(state.batches[0].lastError || '', /duplicate_id/i);
    assert.ok(state.warnings.some((w) => /duplicate_id/i.test(w)));
    assert.equal(state.stageStates.gemini_pro_reviewer.status, 'FAILED');
    assert.equal(state.workflowStage, 'FAILED');
  } finally {
    cleanup();
  }
});

test('Hardening (3): Gemini Pro unknown subtitle IDs reject entire batch without applying valid sibling items', async () => {
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { text: '快走', translatedText: 'ឆាប់ទៅ!' }
    ]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({
        reviews: [
          { id: 1, approved: true, correctedKhmer: 'មិនគួរត្រូវបានអនុវត្តទេ!' },
          { id: 2, approved: true },
          { id: 999, approved: false, correctedKhmer: 'INVENTED' }
        ]
      }),
      chatgptHandler: async () => JSON.stringify({ reviews: [] })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    assert.equal(job.cues[0].translatedText, 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!', 'Must NOT apply sibling cue #1 when batch has unknown ID 999');
    assert.equal(job.cues[1].translatedText, 'ឆាប់ទៅ!');
    assert.equal(state.batches[0].stage, 'failed');
    assert.match(state.batches[0].lastError || '', /unknown_id/i);
    assert.ok(state.warnings.some((w) => /unknown_id/i.test(w)));
    assert.equal(state.stageStates.gemini_pro_reviewer.status, 'FAILED');
    assert.equal(state.workflowStage, 'FAILED');
  } finally {
    cleanup();
  }
});

test('Hardening (4): Gemini Pro missing subtitle IDs are NOT auto-approved and require human review', async () => {
  const { svc, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { text: '快走', translatedText: 'ឆាប់ទៅ!' }
    ]
  });

  try {
    const { executor } = createThreeStageExecutor({
      // Intentionally omits ID 2
      proReply: JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
      chatgptHandler: async () =>
        JSON.stringify({
          reviews: [
            { id: 1, approved: true },
            { id: 2, approved: true }
          ]
        })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: false,
      executorOverride: executor
    });

    const snap = svc.getSnapshot();
    assert.equal(snap.employees.gemini_pro_reviewer.approvedLines, 1, 'Missing cue #2 must NOT count as approved');
    assert.equal(snap.employees.gemini_pro_reviewer.missingLines, 1);
    assert.equal(state.batches[0].stage, 'changes_requested');
    assert.equal(state.stageStates.gemini_pro_reviewer.status, 'PARTIAL');
    assert.equal(state.stageStates.human_approval.status, 'WAITING_FOR_APPROVAL');
    assert.equal(state.workflowStage, 'WAITING_FOR_APPROVAL');
    const missingFinding = state.translationFindings.find(
      (f) => f.agent === 'gemini_pro_reviewer' && f.category === 'missing_review' && f.cueIndex === 1
    );
    assert.ok(missingFinding);
    assert.equal(missingFinding.applied, false);
  } finally {
    cleanup();
  }
});

test('Hardening (6): ChatGPT approved: false WITH a valid correction remains rejected/revision-required and NOT human-approved', async () => {
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [{ text: '李兄近来可好', translatedText: 'បងលីសុខសប្បាយជាទេ?' }]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
      chatgptHandler: async () =>
        JSON.stringify({
          reviews: [
            {
              id: 1,
              approved: false,
              correctedKhmer: 'មិនដឹងថាបងលីសុខសប្បាយជាទេ?',
              reason: 'Needs polite Donghua greeting'
            }
          ]
        })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    const snap = svc.getSnapshot();
    // Valid suggestion applied as candidate & recorded in history, original preserved, NOT humanApproved!
    assert.equal(job.cues[0].originalTranslation, 'បងលីសុខសប្បាយជាទេ?');
    assert.equal(job.cues[0].translatedText, 'មិនដឹងថាបងលីសុខសប្បាយជាទេ?');
    assert.equal(job.cues[0].chatgptSuggestion, 'មិនដឹងថាបងលីសុខសប្បាយជាទេ?');
    assert.notEqual(job.cues[0].humanApproved, true, 'Valid AI correction MUST NOT silently become human-approved');
    assert.ok(job.cues[0].revisionHistory.some((r) => r.agent === 'chatgpt_reviewer'));

    // Remains rejected / revision-required awaiting human approval
    assert.equal(snap.employees.chatgpt_reviewer.approvedLines, 0);
    assert.equal(snap.employees.chatgpt_reviewer.rejectedLines, 1);
    assert.equal(snap.employees.chatgpt_reviewer.correctedLines, 1);
    assert.equal(state.batches[0].stage, 'changes_requested');
    assert.equal(state.stageStates.human_approval.status, 'WAITING_FOR_APPROVAL');
    assert.equal(state.workflowStage, 'WAITING_FOR_APPROVAL');
    assert.equal(state.approvalStatus, 'changes_requested');

    // Export MUST be blocked until human approves or reverts!
    const gateBefore = evaluateExportSafety({ workforceState: state });
    assert.equal(gateBefore.allowed, false);
    assert.ok(gateBefore.pendingHumanApprovalCount >= 1);

    // Once human explicitly approves the finding, cue becomes humanApproved & export is allowed
    const finding = state.translationFindings.find((f) => f.agent === 'chatgpt_reviewer');
    assert.ok(finding);
    svc.approveTranslationFinding(jobId, finding.id);
    assert.equal(job.cues[0].humanApproved, true);
    const updatedState = svc.getSnapshot().jobs[jobId];
    assert.equal(updatedState.stageStates.human_approval.status, 'COMPLETED');
    assert.equal(updatedState.workflowStage, 'COMPLETED');
    assert.equal(updatedState.approvalStatus, 'approved');
    const gateAfter = evaluateExportSafety({ workforceState: updatedState });
    assert.equal(gateAfter.allowed, true);
  } finally {
    cleanup();
  }
});

test('Hardening (9): Partial ChatGPT batch failure reports PARTIAL cleanly and distinguishes non-blocking warning from blocking errors', async () => {
  const { svc, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { text: '快走', translatedText: 'ឆាប់ទៅ!' }
    ]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: async (_p, opts) => {
        const isFirst = String(opts.statusLabel).includes('1/2');
        return JSON.stringify({ reviews: [{ id: isFirst ? 1 : 2, approved: true }] });
      },
      chatgptHandler: async (_p, opts) => {
        if (String(opts.idempotencyKey).endsWith(':0')) {
          return JSON.stringify({ reviews: [{ id: 1, approved: true }] });
        }
        // Batch 2 returns malformed JSON -> fails Batch 2 while Batch 1 succeeded
        return '{ broken json';
      }
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      batchSize: 1,
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    const snap = svc.getSnapshot();
    assert.equal(state.stageStates.gemini_pro_reviewer.status, 'COMPLETED');
    assert.equal(state.stageStates.chatgpt_reviewer.status, 'PARTIAL');
    assert.equal(snap.employees.chatgpt_reviewer.status, 'PARTIAL');
    assert.equal(snap.employees.chatgpt_reviewer.completedCount, 1);
    assert.equal(snap.employees.chatgpt_reviewer.failedCount, 1);
    assert.equal(state.workflowStage, 'PARTIAL');
    assert.ok(state.warnings.length > 0);

    // Because Gemini-only completion was permitted and 0 blocking errors / 0 pending approvals exist,
    // exportGate allows export while preserving warnings distinctly from blocking errors.
    const gate = evaluateExportSafety({
      qualityReport: { passed: true, errorCount: 0, warningCount: 0, issues: [] },
      workforceState: state
    });
    assert.equal(gate.allowed, true);
    assert.equal(gate.blockingErrorCount, 0);
    assert.ok(gate.warningCount >= 1);
    assert.ok(gate.warnings.length >= 1);
  } finally {
    cleanup();
  }
});

test('Hardening (10): Export is blocked by unresolved critical QA findings, failed batches, or pending human approval, and unblocked once resolved', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'export-gate-test-'));
  const dummyVideo = path.join(tmpDir, 'ep1.mp4');
  fs.writeFileSync(dummyVideo, Buffer.alloc(2048));

  const mockBrowser = { getPoolRouter: () => ({}) };
  const mockWs = { broadcast: () => {}, addLog: () => {} };
  const ts = new TranslationService(mockBrowser, mockWs);
  const jobId = `exp_gate_${Date.now()}`;

  try {
    // 1. Deterministic QC blocking error (untranslated CJK) blocks muxVideo!
    ts.activeJobs.set(jobId, {
      id: jobId,
      inputType: 'video',
      fileName: 'ep1.mp4',
      filePath: dummyVideo,
      status: 'completed',
      targetLanguage: 'km',
      cues: [{ index: 1, startMs: 500, endMs: 2500, text: '王林出手了', translatedText: 'វ៉ាង លីន 出手了' }]
    });

    await assert.rejects(
      () => ts.muxVideo(jobId, 'mp4', { burnSubtitles: true }),
      /Export blocked by unresolved QA\/approval gate/i
    );

    // 2. Clean cues, but Workforce has an unresolved blocking rejection finding -> MUST block export!
    ts.activeJobs.set(jobId, {
      id: jobId,
      inputType: 'video',
      fileName: 'ep1.mp4',
      filePath: dummyVideo,
      status: 'completed',
      targetLanguage: 'km',
      cues: [{ index: 1, startMs: 500, endMs: 2500, text: '王林出手了', translatedText: 'វ៉ាង លីន បានចេញដៃហើយ!' }]
    });
    let activeWfState = {
      jobId,
      workflowStage: 'WAITING_FOR_APPROVAL',
      approvalStatus: 'changes_requested',
      stageStates: {
        gemini_pro_reviewer: { status: 'COMPLETED' },
        chatgpt_reviewer: { status: 'COMPLETED' },
        deterministic_qa: { status: 'COMPLETED' },
        human_approval: { status: 'WAITING_FOR_APPROVAL', reason: '1 unresolved QA finding' }
      },
      batches: [{ batchIndex: 0, stage: 'changes_requested', lastError: null }],
      translationFindings: [
        {
          id: 'f1',
          cueIndex: 0,
          severity: 'error',
          category: 'reviewer_rejected',
          agent: 'chatgpt_reviewer',
          message: '[ChatGPT Final QA] Tone needs adjustment',
          applied: false,
          humanApproved: false
        }
      ],
      timestampProposals: [],
      warnings: []
    };
    ts.workforceStateProvider = (id) => (id === jobId ? activeWfState : null);

    const qcCheckBlocked = ts.runJobQualityCheck(jobId, false);
    assert.equal(qcCheckBlocked.report.passed, true, 'Deterministic QC alone passed');
    assert.equal(qcCheckBlocked.exportGate.allowed, false, 'Export gate MUST still block on unresolved workforce rejection');
    assert.ok(qcCheckBlocked.exportGate.blockingReasons.length > 0);

    await assert.rejects(
      () => ts.muxVideo(jobId, 'mkv', { burnSubtitles: false }),
      /Export blocked by unresolved QA\/approval gate/i
    );
    await assert.rejects(
      () => ts.exportReel(jobId, { startTime: 0, durationSec: 30 }),
      /Export blocked by unresolved QA\/approval gate/i
    );

    // 3. Once human approves the finding & only a non-blocking warning remains -> exportGate.allowed === true!
    activeWfState = {
      ...activeWfState,
      workflowStage: 'PARTIAL',
      approvalStatus: 'approved',
      stageStates: {
        ...activeWfState.stageStates,
        chatgpt_reviewer: { status: 'SKIPPED', reason: 'ChatGPT unavailable' },
        human_approval: { status: 'COMPLETED', reason: 'Approved by human' }
      },
      batches: [{ batchIndex: 0, stage: 'approved', lastError: null }],
      translationFindings: [{ ...activeWfState.translationFindings[0], applied: true, humanApproved: true }],
      warnings: ['ChatGPT Final QA was unavailable; workflow proceeded with Gemini-only review.']
    };

    const qcCheckAllowed = ts.runJobQualityCheck(jobId, false);
    assert.equal(qcCheckAllowed.exportGate.allowed, true, 'Resolved findings with only non-blocking warnings should allow export');
    assert.equal(qcCheckAllowed.exportGate.blockingErrorCount, 0);
    assert.ok(qcCheckAllowed.exportGate.warningCount >= 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Subtitle ID Stability, Revision Lineage, Missing-ID Visibility & Fresh Export Gate
// ============================================================================

test('Subtitle ID stability: parseSubtitles, sorting, and autoRepairCuesForExport preserve original IDs and separate displayOrder', () => {
  const nonSequentialSrt = [
    '30',
    '00:00:05,000 --> 00:00:07,000',
    'សួស្តីទីបី',
    '',
    '10',
    '00:00:01,000 --> 00:00:03,000',
    'សួស្តីទីមួយ',
    '',
    '20',
    '00:00:02,800 --> 00:00:04,500',
    'សួស្តីទីពីរ'
  ].join('\n');

  const parsed = parseSubtitles(nonSequentialSrt);
  assert.deepEqual(
    parsed.map((c) => c.index),
    [30, 10, 20],
    'parseSubtitles must preserve original SRT cue IDs'
  );
  assert.deepEqual(
    parsed.map((c) => c.subtitleId),
    [30, 10, 20]
  );

  // Auto-repair sorts chronologically and fixes overlap WITHOUT renumbering original IDs
  const repaired = autoRepairCuesForExport(parsed, { targetLanguage: 'km' });
  assert.deepEqual(
    repaired.cues.map((c) => c.index),
    [10, 20, 30],
    'Sorting & repair must preserve original IDs [10, 20, 30] instead of renumbering to [1, 2, 3]'
  );
  assert.deepEqual(
    repaired.cues.map((c) => c.originalId),
    [10, 20, 30]
  );
  assert.deepEqual(
    repaired.cues.map((c) => c.displayOrder),
    [1, 2, 3],
    'Chronological displayOrder must be tracked separately from stable identity'
  );
  assert.ok(repaired.cues[0].endMs <= repaired.cues[1].startMs, 'Overlap between #10 and #20 resolved');
});

test('Subtitle ID stability: duplicate detection never silently destroys protected IDs and preserves explicit idMap when raw duplicates merge', () => {
  // Case A: Protected cues (with revisionHistory / humanApproved) must NOT be silently merged or deleted
  const protectedDupes = [
    {
      index: 10,
      startMs: 1000,
      endMs: 2500,
      text: '王林来了',
      translatedText: 'វ៉ាងលីនមកដល់ហើយ',
      humanApproved: true,
      revisionHistory: [{ agent: 'human', subtitleId: 10, text: 'វ៉ាងលីនមកដល់ហើយ', timestamp: new Date().toISOString() }]
    },
    {
      index: 20,
      startMs: 2300,
      endMs: 3500,
      text: '王林来了',
      translatedText: 'វ៉ាងលីនមកដល់ហើយ'
    },
    {
      index: 30,
      startMs: 4000,
      endMs: 5500,
      text: '快走',
      translatedText: 'ឆាប់ទៅ!'
    }
  ];

  const preservedRes = autoRepairCuesForExport(protectedDupes, { targetLanguage: 'km' });
  assert.equal(preservedRes.cues.length, 3, 'Must NOT silently delete/merge duplicate when workflow references exist');
  assert.deepEqual(
    preservedRes.cues.map((c) => c.subtitleId),
    [10, 20, 30]
  );
  assert.ok(preservedRes.fixesApplied.some((f) => f.type === 'duplicate_cue_preserved' && f.subtitleId === 20));

  // Case B: Raw unreviewed duplicates (no revision/approval refs) retain explicit idMap & mergedFromIds and NEVER renumber #30
  const rawDupes = [
    { index: 10, startMs: 1000, endMs: 2500, text: '王林来了', translatedText: 'វ៉ាងលីនមកដល់ហើយ' },
    { index: 20, startMs: 2300, endMs: 3500, text: '王林来了', translatedText: 'វ៉ាងលីនមកដល់ហើយ' },
    { index: 30, startMs: 4000, endMs: 5500, text: '快走', translatedText: 'ឆាប់ទៅ!' }
  ];
  const mergedRes = autoRepairCuesForExport(rawDupes, { targetLanguage: 'km' });
  assert.equal(mergedRes.cues.length, 2);
  assert.deepEqual(
    mergedRes.cues.map((c) => c.subtitleId),
    [10, 30],
    'Cue #30 must keep original ID 30 (never renumbered to 2)'
  );
  assert.deepEqual(mergedRes.cues[0].mergedFromIds, [10, 20]);
  assert.deepEqual(mergedRes.idMap, { 10: 10, 20: 10, 30: 30 });
  // findCueByStableId still resolves merged original ID 20 to cue #10!
  const foundMerged = findCueByStableId(mergedRes.cues, 20);
  assert.ok(foundMerged && foundMerged.cue.subtitleId === 10);
});

test('Subtitle ID stability: export ordering (SRT/VTT) produces chronological output without mutating internal IDs or array order', () => {
  const internalCues = [
    { index: 205, subtitleId: 205, originalId: 205, startMs: 4000, endMs: 5500, text: '快走', translatedText: 'ឆាប់ទៅ!' },
    { index: 101, subtitleId: 101, originalId: 101, startMs: 1000, endMs: 2500, text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' }
  ];

  const srt = formatCuesToSrt(internalCues, { useTranslated: true });
  const vtt = formatCuesToVtt(internalCues, { useTranslated: true });

  assert.equal(validateSrtContent(srt).valid, true, 'Exported SRT must be valid & chronologically ordered');
  assert.equal(validateVttContent(vtt).valid, true, 'Exported VTT must be valid & chronologically ordered');
  assert.ok(srt.indexOf('ព្រឹទ្ធាចារ្យប្រយ័ត្ន!') < srt.indexOf('ឆាប់ទៅ!'), 'Earlier cue must appear first in SRT');
  assert.ok(vtt.indexOf('ព្រឹទ្ធាចារ្យប្រយ័ត្ន!') < vtt.indexOf('ឆាប់ទៅ!'), 'Earlier cue must appear first in VTT');

  // Internal array order and IDs remain completely untouched!
  assert.deepEqual(
    internalCues.map((c) => c.index),
    [205, 101]
  );
  assert.deepEqual(
    internalCues.map((c) => c.subtitleId),
    [205, 101]
  );
});

test('Subtitle ID stability: revision history & human approval remain attached to the exact original ID even after cues are re-sorted', async () => {
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { index: 205, subtitleId: 205, originalId: 205, startMs: 4000, endMs: 5500, text: '快走', translatedText: 'ឆាប់ទៅ!' },
      { index: 101, subtitleId: 101, originalId: 101, startMs: 1000, endMs: 2500, text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' }
    ]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({
        reviews: [
          { id: 205, approved: true },
          { id: 101, approved: true }
        ]
      }),
      chatgptHandler: async () =>
        JSON.stringify({
          reviews: [
            { id: 205, approved: false, correctedKhmer: 'ប្រញាប់ចាកចេញភ្លាម!', reason: 'Stronger urgency' },
            { id: 101, approved: true }
          ]
        })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    const finding205 = state.translationFindings.find((f) => f.subtitleId === 205);
    assert.ok(finding205, 'QA finding must retain original stable subtitleId 205');
    assert.ok(
      job.cues[0].revisionHistory.every((r) => r.subtitleId === 205),
      'Every revisionHistory entry must retain original subtitleId 205'
    );

    // Re-sort job.cues chronologically so cue #205 moves from array index 0 -> array index 1!
    job.cues = autoRepairCuesForExport(job.cues, { targetLanguage: 'km' }).cues;
    assert.equal(job.cues[0].subtitleId, 101);
    assert.equal(job.cues[1].subtitleId, 205);

    // Human approves finding for #205 -> MUST attach human approval to cue #205 (index 1), NOT cue #101 (index 0)!
    svc.approveTranslationFinding(jobId, finding205.id);
    assert.equal(job.cues[1].humanApproved, true, 'Human approval must apply to stable subtitle ID 205');
    assert.equal(job.cues[1].finalTranslation, 'ប្រញាប់ចាកចេញភ្លាម!');
    assert.notEqual(job.cues[0].humanApproved, true, 'Cue #101 must NOT be mistakenly modified');
    assert.equal(job.cues[0].translatedText, 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!');
    assert.ok(job.cues[1].revisionHistory.some((r) => r.agent === 'human' && r.subtitleId === 205));
  } finally {
    cleanup();
  }
});

test('Subtitle ID stability: backward compatibility for legacy persisted jobs without subtitleId fields', () => {
  const legacyCues = [
    { index: 5, startMs: 1000, endMs: 2500, text: '你好', translatedText: 'សួស្តី' },
    { index: 8, startMs: 3000, endMs: 4500, text: '快走', translatedText: 'ឆាប់ទៅ' }
  ];
  assert.equal(getStableCueId(legacyCues[0], 1), 5);
  assert.equal(ensureStableCueIdentity(legacyCues[1], 2), 8);
  assert.equal(legacyCues[1].subtitleId, 8);
  assert.equal(legacyCues[1].originalId, 8);

  // Legacy finding without subtitleId falls back safely to cueIndex
  const legacyFound = findCueByStableId(legacyCues, undefined, 0);
  assert.ok(legacyFound && legacyFound.cue.index === 5);
});

test('Missing review IDs: exposed in workforce state (counts + affected IDs) for both Gemini Pro and ChatGPT and block export until resolved', async () => {
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { index: 101, subtitleId: 101, originalId: 101, startMs: 1000, endMs: 2500, text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
      { index: 205, subtitleId: 205, originalId: 205, startMs: 3000, endMs: 4500, text: '快走', translatedText: 'ឆាប់ទៅ!' }
    ]
  });

  try {
    // Gemini Pro omits 205, ChatGPT omits 101
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({ reviews: [{ id: 101, approved: true }] }),
      chatgptHandler: async () => JSON.stringify({ reviews: [{ id: 205, approved: true }] })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    const snap = svc.getSnapshot();
    assert.deepEqual(snap.employees.gemini_pro_reviewer.missingReviewIds, [205]);
    assert.deepEqual(snap.employees.chatgpt_reviewer.missingReviewIds, [101]);
    assert.equal(state.missingReviewSummary.count, 2);
    assert.deepEqual(state.missingReviewSummary.subtitleIds.sort((a, b) => a - b), [101, 205]);
    assert.deepEqual(state.missingReviewSummary.byAgent.gemini_pro_reviewer, [205]);
    assert.deepEqual(state.missingReviewSummary.byAgent.chatgpt_reviewer, [101]);
    assert.deepEqual(state.batches[0].missingReviewIds.sort((a, b) => a - b), [101, 205]);
    assert.equal(state.batches[0].missingReviewCount, 2);

    // Export MUST be blocked while missing review IDs remain unresolved
    const blockedGate = evaluateExportSafety({
      qualityReport: { passed: true, errorCount: 0, warningCount: 0, issues: [] },
      workforceState: state
    });
    assert.equal(blockedGate.allowed, false);

    // Resolve both missing_review findings explicitly via human approval -> missingReviewSummary clears & export allowed
    const missingFindings = state.translationFindings.filter((f) => f.category === 'missing_review');
    assert.equal(missingFindings.length, 2);
    for (const f of missingFindings) {
      svc.approveTranslationFinding(jobId, f.id);
    }
    const resolvedState = svc.getSnapshot().jobs[jobId];
    assert.equal(resolvedState.missingReviewSummary.count, 0);
    assert.deepEqual(resolvedState.missingReviewSummary.subtitleIds, []);
    const allowedGate = evaluateExportSafety({
      qualityReport: { passed: true, errorCount: 0, warningCount: 0, issues: [] },
      workforceState: resolvedState
    });
    assert.equal(allowedGate.allowed, true);
  } finally {
    cleanup();
  }
});

test('Export safety: export gate always evaluates CURRENT cue data and CURRENT workforce state, ignoring stale cached qualityReport', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-export-gate-'));
  const dummyVideo = path.join(tmpDir, 'ep2.mp4');
  fs.writeFileSync(dummyVideo, Buffer.alloc(2048));

  const mockBrowser = { getPoolRouter: () => ({}) };
  const mockWs = { broadcast: () => {}, addLog: () => {} };
  const ts = new TranslationService(mockBrowser, mockWs);
  const jobId = `fresh_gate_${Date.now()}`;

  try {
    // Job has a STALE cached passing qualityReport, but CURRENT cues contain untranslated CJK!
    ts.activeJobs.set(jobId, {
      id: jobId,
      inputType: 'video',
      fileName: 'ep2.mp4',
      filePath: dummyVideo,
      status: 'completed',
      targetLanguage: 'km',
      qualityReport: { passed: true, score: 100, errorCount: 0, warningCount: 0, issues: [] },
      cues: [{ index: 10, subtitleId: 10, originalId: 10, startMs: 500, endMs: 2500, text: '快撤', translatedText: '快撤' }]
    });

    await assert.rejects(
      () => ts.muxVideo(jobId, 'mp4', { burnSubtitles: true }),
      /Export blocked by unresolved QA\/approval gate/i,
      'Must re-evaluate current cues instead of trusting stale qualityReport'
    );

    // Fix cues via updateCues — verify original ID 10 is preserved (NOT renumbered to 1!)
    ts.updateCues(jobId, [
      { index: 10, subtitleId: 10, originalId: 10, startMs: 500, endMs: 2500, text: '快撤', translatedText: 'ឆាប់ដកថយ!' }
    ]);
    assert.equal(ts.getJob(jobId).cues[0].index, 10);
    assert.equal(ts.getJob(jobId).cues[0].subtitleId, 10);

    // Now attach live workforce state with a missing required review ID -> MUST block export!
    ts.workforceStateProvider = (id) =>
      id === jobId
        ? {
            jobId,
            workflowStage: 'WAITING_FOR_APPROVAL',
            approvalStatus: 'changes_requested',
            missingReviewSummary: { count: 1, subtitleIds: [10], byAgent: { gemini_pro_reviewer: [10], chatgpt_reviewer: [] } },
            stageStates: { human_approval: { status: 'WAITING_FOR_APPROVAL' } },
            batches: [{ batchIndex: 0, stage: 'changes_requested', missingReviewCount: 1, missingReviewIds: [10] }],
            translationFindings: [],
            timestampProposals: [],
            warnings: []
          }
        : null;

    await assert.rejects(
      () => ts.muxVideo(jobId, 'mkv', { burnSubtitles: false }),
      /missing.*10/i,
      'Missing required review ID must block export with affected ID reported'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Strict Review JSON Field-Type Validation, Both Reviewer Pipelines & SRT Gate
// ============================================================================

test('Strict Review JSON (1): accepts valid review JSON with all documented optional fields', () => {
  const payload = JSON.stringify({
    reviews: [
      {
        id: 101,
        approved: false,
        correctedKhmer: 'ព្រឹទ្ធាចារ្យ សូមប្រយ័ត្នផង!',
        reason: 'Natural Donghua phrasing',
        proposedStartMs: 1000,
        proposedEndMs: 2500,
        timestampEvidence: 'Silero VAD onset 1000ms, offset 2500ms'
      },
      {
        id: 102,
        approved: true
      }
    ]
  });

  const res = validateStructuredReviewOutput(payload, [101, 102]);
  assert.equal(res.ok, true);
  assert.equal(res.validationErrors.length, 0);
  assert.equal(res.reviewsById.size, 2);
  assert.deepEqual(res.missingIds, []);
  assert.deepEqual(res.duplicateIds, []);
  assert.deepEqual(res.unknownIds, []);
  const item101 = res.reviewsById.get(101);
  assert.equal(item101.id, 101);
  assert.equal(item101.approved, false);
  assert.equal(item101.correctedKhmer, 'ព្រឹទ្ធាចារ្យ សូមប្រយ័ត្នផង!');
  assert.equal(item101.reason, 'Natural Donghua phrasing');
  assert.equal(item101.proposedStartMs, 1000);
  assert.equal(item101.proposedEndMs, 2500);
  assert.equal(item101.timestampEvidence, 'Silero VAD onset 1000ms, offset 2500ms');
});

test('Strict Review JSON (2-4): rejects numeric string ID, missing ID, and decimal ID without Number() coercion', () => {
  // 2. Numeric string ID "101"
  const stringId = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: '101', approved: true }] }),
    [101]
  );
  assert.equal(stringId.ok, false);
  assert.equal(stringId.error, 'invalid_schema');
  assert.equal(stringId.reviewsById.size, 0);
  assert.ok(stringId.validationErrors.some((e) => e.field === 'id' && e.code === 'invalid_type'));

  // 3. Missing ID
  const missingId = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ approved: true }] }),
    [101]
  );
  assert.equal(missingId.ok, false);
  assert.equal(missingId.error, 'invalid_schema');
  assert.equal(missingId.reviewsById.size, 0);
  assert.ok(missingId.validationErrors.some((e) => e.field === 'id' && e.code === 'missing_field'));

  // 4. Decimal ID
  const decimalId = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: 101.5, approved: true }] }),
    [101]
  );
  assert.equal(decimalId.ok, false);
  assert.equal(decimalId.error, 'invalid_schema');
  assert.equal(decimalId.reviewsById.size, 0);
  assert.ok(decimalId.validationErrors.some((e) => e.field === 'id' && e.code === 'invalid_value'));
});

test('Strict Review JSON (5-8): rejects string/missing approved, numeric correctedKhmer, and non-string reason/timestampEvidence', () => {
  // 5. String approved ("true" / "false") and numeric approved (1)
  for (const badApproved of ['true', 'false', 1, 0, null]) {
    const res = validateStructuredReviewOutput(
      JSON.stringify({ reviews: [{ id: 101, approved: badApproved }] }),
      [101]
    );
    assert.equal(res.ok, false, `approved=${JSON.stringify(badApproved)} must be rejected`);
    assert.equal(res.error, 'invalid_schema');
    assert.equal(res.reviewsById.size, 0);
    assert.ok(
      res.validationErrors.some((e) => e.field === 'approved' && e.subtitleId === 101 && e.code === 'invalid_type')
    );
  }

  // 6. Missing approved
  const missingApproved = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: 101, correctedKhmer: 'សួស្តី' }] }),
    [101]
  );
  assert.equal(missingApproved.ok, false);
  assert.equal(missingApproved.error, 'invalid_schema');
  assert.equal(missingApproved.reviewsById.size, 0);
  assert.ok(
    missingApproved.validationErrors.some(
      (e) => e.field === 'approved' && e.subtitleId === 101 && e.code === 'missing_field'
    )
  );

  // 7. Numeric correctedKhmer (and null)
  for (const badKhmer of [12345, null, true, ['សួស្តី']]) {
    const res = validateStructuredReviewOutput(
      JSON.stringify({ reviews: [{ id: 101, approved: false, correctedKhmer: badKhmer }] }),
      [101]
    );
    assert.equal(res.ok, false, `correctedKhmer=${JSON.stringify(badKhmer)} must be rejected`);
    assert.equal(res.error, 'invalid_schema');
    assert.equal(res.reviewsById.size, 0);
    assert.ok(
      res.validationErrors.some((e) => e.field === 'correctedKhmer' && e.subtitleId === 101 && e.code === 'invalid_type')
    );
  }

  // 8. Non-string reason & non-string timestampEvidence
  for (const badReason of [404, false, null, { text: 'bad' }]) {
    const res = validateStructuredReviewOutput(
      JSON.stringify({ reviews: [{ id: 101, approved: false, reason: badReason }] }),
      [101]
    );
    assert.equal(res.ok, false);
    assert.equal(res.error, 'invalid_schema');
    assert.ok(
      res.validationErrors.some((e) => e.field === 'reason' && e.subtitleId === 101 && e.code === 'invalid_type')
    );
  }

  const badEvidence = validateStructuredReviewOutput(
    JSON.stringify({
      reviews: [{ id: 101, approved: true, proposedStartMs: 1000, proposedEndMs: 2000, timestampEvidence: 999 }]
    }),
    [101]
  );
  assert.equal(badEvidence.ok, false);
  assert.equal(badEvidence.error, 'invalid_schema');
  assert.ok(
    badEvidence.validationErrors.some(
      (e) => e.field === 'timestampEvidence' && e.subtitleId === 101 && e.code === 'invalid_type'
    )
  );
});

test('Strict Review JSON (9-12): rejects invalid/single/NaN/Infinity/negative and inverted timestamps', () => {
  // 9. Invalid proposedStartMs (string, null, negative, and single-field without proposedEndMs)
  const strStart = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: 101, approved: true, proposedStartMs: '1000', proposedEndMs: 2000 }] }),
    [101]
  );
  assert.equal(strStart.ok, false);
  assert.equal(strStart.error, 'invalid_schema');
  assert.ok(strStart.validationErrors.some((e) => e.field === 'proposedStartMs' && e.subtitleId === 101));

  const negStart = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: 101, approved: true, proposedStartMs: -50, proposedEndMs: 2000 }] }),
    [101]
  );
  assert.equal(negStart.ok, false);
  assert.equal(negStart.error, 'invalid_schema');
  assert.ok(negStart.validationErrors.some((e) => e.field === 'proposedStartMs' && e.code === 'invalid_timestamp'));

  const onlyStart = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: 101, approved: true, proposedStartMs: 1000 }] }),
    [101]
  );
  assert.equal(onlyStart.ok, false);
  assert.equal(onlyStart.error, 'invalid_schema');
  assert.ok(onlyStart.validationErrors.some((e) => e.field === 'proposedEndMs' && e.code === 'invalid_timestamp'));

  // 10. Invalid proposedEndMs (string, null, negative, and single-field without proposedStartMs)
  const strEnd = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: 101, approved: true, proposedStartMs: 1000, proposedEndMs: '2000' }] }),
    [101]
  );
  assert.equal(strEnd.ok, false);
  assert.equal(strEnd.error, 'invalid_schema');
  assert.ok(strEnd.validationErrors.some((e) => e.field === 'proposedEndMs' && e.subtitleId === 101));

  const onlyEnd = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: 101, approved: true, proposedEndMs: 2000 }] }),
    [101]
  );
  assert.equal(onlyEnd.ok, false);
  assert.equal(onlyEnd.error, 'invalid_schema');
  assert.ok(onlyEnd.validationErrors.some((e) => e.field === 'proposedStartMs' && e.code === 'invalid_timestamp'));

  // 11. NaN / Infinity / -Infinity timestamp values (via JSON overflow 1e309, raw NaN, and parsed payload)
  const jsonOverflowInf = validateStructuredReviewOutput(
    '{"reviews":[{"id":101,"approved":true,"proposedStartMs":1000,"proposedEndMs":1e309}]}',
    [101]
  );
  assert.equal(jsonOverflowInf.ok, false);
  assert.equal(jsonOverflowInf.error, 'invalid_schema');
  assert.ok(
    jsonOverflowInf.validationErrors.some((e) => e.field === 'proposedEndMs' && e.code === 'invalid_value')
  );

  const rawJsonNan = validateStructuredReviewOutput(
    '{"reviews":[{"id":101,"approved":true,"proposedStartMs":NaN,"proposedEndMs":2000}]}',
    [101]
  );
  assert.equal(rawJsonNan.ok, false);
  assert.equal(rawJsonNan.error, 'malformed_json');

  const directNan = validateStructuredReviewPayload(
    { reviews: [{ id: 101, approved: true, proposedStartMs: Number.NaN, proposedEndMs: 2000 }] },
    [101]
  );
  assert.equal(directNan.ok, false);
  assert.equal(directNan.error, 'invalid_schema');
  assert.ok(directNan.validationErrors.some((e) => e.field === 'proposedStartMs' && e.code === 'invalid_value'));

  const directInf = validateStructuredReviewPayload(
    { reviews: [{ id: 101, approved: true, proposedStartMs: 1000, proposedEndMs: Number.POSITIVE_INFINITY }] },
    [101]
  );
  assert.equal(directInf.ok, false);
  assert.equal(directInf.error, 'invalid_schema');
  assert.ok(directInf.validationErrors.some((e) => e.field === 'proposedEndMs' && e.code === 'invalid_value'));

  const directNegInf = validateStructuredReviewPayload(
    { reviews: [{ id: 101, approved: true, proposedStartMs: Number.NEGATIVE_INFINITY, proposedEndMs: 2000 }] },
    [101]
  );
  assert.equal(directNegInf.ok, false);
  assert.equal(directNegInf.error, 'invalid_schema');
  assert.ok(directNegInf.validationErrors.some((e) => e.field === 'proposedStartMs' && e.code === 'invalid_value'));

  // 12. End timestamp <= start timestamp
  const equalTs = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: 101, approved: true, proposedStartMs: 2000, proposedEndMs: 2000 }] }),
    [101]
  );
  assert.equal(equalTs.ok, false);
  assert.equal(equalTs.error, 'invalid_schema');
  assert.ok(
    equalTs.validationErrors.some(
      (e) => e.field === 'proposedEndMs' && e.subtitleId === 101 && e.code === 'invalid_timestamp'
    )
  );

  const invertedTs = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: 101, approved: true, proposedStartMs: 3000, proposedEndMs: 2000 }] }),
    [101]
  );
  assert.equal(invertedTs.ok, false);
  assert.equal(invertedTs.error, 'invalid_schema');
  assert.ok(
    invertedTs.validationErrors.some(
      (e) => e.field === 'proposedEndMs' && e.subtitleId === 101 && e.code === 'invalid_timestamp'
    )
  );
});

test('Strict Review JSON (13-18): rejects duplicates, unknowns, null/array entries, unexpected fields, and mixed valid+invalid responses while preserving missingIds', () => {
  // 13. Duplicate subtitle IDs
  const dupRes = validateStructuredReviewOutput(
    JSON.stringify({
      reviews: [
        { id: 101, approved: true },
        { id: 101, approved: false, reason: 'duplicate' }
      ]
    }),
    [101, 102]
  );
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.error, 'duplicate_id');
  assert.deepEqual(dupRes.duplicateIds, [101]);
  assert.equal(dupRes.reviewsById.size, 0, 'Must not expose partial reviews on duplicate_id failure');
  assert.ok(dupRes.validationErrors.some((e) => e.code === 'duplicate_id' && e.subtitleId === 101));

  // 14. Unknown / invented subtitle IDs
  const unkRes = validateStructuredReviewOutput(
    JSON.stringify({
      reviews: [
        { id: 101, approved: true },
        { id: 999, approved: true }
      ]
    }),
    [101, 102]
  );
  assert.equal(unkRes.ok, false);
  assert.equal(unkRes.error, 'unknown_id');
  assert.deepEqual(unkRes.unknownIds, [999]);
  assert.equal(unkRes.reviewsById.size, 0, 'Must not expose partial reviews on unknown_id failure');
  assert.ok(unkRes.validationErrors.some((e) => e.code === 'unknown_id' && e.subtitleId === 999));

  // 15. Missing subtitle IDs (valid schema, incomplete coverage -> ok: true + missingIds tracked)
  const missRes = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [{ id: 101, approved: true }] }),
    [101, 102, 103]
  );
  assert.equal(missRes.ok, true);
  assert.equal(missRes.reviewsById.size, 1);
  assert.equal(missRes.reviewsById.has(102), false);
  assert.deepEqual(missRes.missingIds, [102, 103]);

  // 16. Null and array review entries
  const nullEntry = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [null] }),
    [101]
  );
  assert.equal(nullEntry.ok, false);
  assert.equal(nullEntry.error, 'invalid_schema');
  assert.equal(nullEntry.reviewsById.size, 0);
  assert.ok(nullEntry.validationErrors.some((e) => e.field === 'reviews[0]' && e.code === 'invalid_schema'));

  const arrayEntry = validateStructuredReviewOutput(
    JSON.stringify({ reviews: [[101, true]] }),
    [101]
  );
  assert.equal(arrayEntry.ok, false);
  assert.equal(arrayEntry.error, 'invalid_schema');
  assert.equal(arrayEntry.reviewsById.size, 0);
  assert.ok(arrayEntry.validationErrors.some((e) => e.field === 'reviews[0]' && e.code === 'invalid_schema'));

  // 17. Unexpected review fields (item-level and top-level)
  const extraItemField = validateStructuredReviewOutput(
    JSON.stringify({
      reviews: [{ id: 101, approved: true, humanApproved: true }]
    }),
    [101]
  );
  assert.equal(extraItemField.ok, false);
  assert.equal(extraItemField.error, 'invalid_schema');
  assert.equal(extraItemField.reviewsById.size, 0);
  assert.ok(
    extraItemField.validationErrors.some(
      (e) => e.field === 'humanApproved' && e.subtitleId === 101 && e.code === 'unexpected_field'
    )
  );

  const extraTopField = validateStructuredReviewOutput(
    JSON.stringify({
      reviews: [{ id: 101, approved: true }],
      autoApproveAll: true
    }),
    [101]
  );
  assert.equal(extraTopField.ok, false);
  assert.equal(extraTopField.error, 'invalid_schema');
  assert.equal(extraTopField.reviewsById.size, 0);
  assert.ok(extraTopField.validationErrors.some((e) => e.field === 'autoApproveAll' && e.code === 'unexpected_field'));

  // 18. Mixed response containing valid AND invalid entries must NOT return or apply ANY entries
  const mixedRes = validateStructuredReviewOutput(
    JSON.stringify({
      reviews: [
        { id: 101, approved: true, correctedKhmer: 'មិនគួរត្រូវបានអនុវត្តទេ!' },
        { id: 102, approved: 'true' }
      ]
    }),
    [101, 102]
  );
  assert.equal(mixedRes.ok, false);
  assert.equal(mixedRes.error, 'invalid_schema');
  assert.equal(mixedRes.reviewsById.size, 0, 'Mixed valid+invalid response must discard ALL entries');
  assert.ok(
    mixedRes.validationErrors.some((e) => e.field === 'approved' && e.subtitleId === 102 && e.code === 'invalid_type')
  );
});

test('Strict Review JSON (19): Invalid Gemini Pro mixed/typed responses must NOT modify translations or invoke ChatGPT Pass 2', async () => {
  const invalidPayloads = [
    [
      'mixed_string_approved',
      JSON.stringify({
        reviews: [
          { id: 1, approved: true, correctedKhmer: 'មិនគួរអនុវត្តទេ!' },
          { id: 2, approved: 'false' }
        ]
      })
    ],
    [
      'string_id',
      JSON.stringify({
        reviews: [
          { id: '1', approved: false, correctedKhmer: 'មិនគួរអនុវត្តទេ!' },
          { id: 2, approved: true }
        ]
      })
    ],
    [
      'incomplete_timestamp',
      JSON.stringify({
        reviews: [
          { id: 1, approved: true, proposedStartMs: 1200 },
          { id: 2, approved: true }
        ]
      })
    ],
    [
      'unexpected_field',
      JSON.stringify({
        reviews: [
          { id: 1, approved: true, correctedKhmer: 'មិនគួរអនុវត្តទេ!', injected: true },
          { id: 2, approved: true }
        ]
      })
    ]
  ];

  for (const [label, proBadJson] of invalidPayloads) {
    const { svc, job, jobId, cleanup } = createWorkforceHarness({
      cues: [
        { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
        { text: '快走', translatedText: 'ឆាប់ទៅ!' }
      ]
    });

    try {
      let chatGptCalls = 0;
      const { executor } = createThreeStageExecutor({
        proReply: proBadJson,
        chatgptHandler: async () => {
          chatGptCalls++;
          return JSON.stringify({ reviews: [] });
        }
      });

      const state = await svc.runWorkforcePipeline(jobId, {
        skipTranslationIfPresent: true,
        enableChatGptQa: true,
        executorOverride: executor
      });

      assert.equal(chatGptCalls, 0, `${label}: ChatGPT Pass 2 must not run on invalid Gemini Pro batch`);
      assert.equal(job.cues[0].translatedText, 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!', `${label}: cue #1 must stay untouched`);
      assert.equal(job.cues[1].translatedText, 'ឆាប់ទៅ!', `${label}: cue #2 must stay untouched`);
      assert.equal(state.batches[0].stage, 'failed', `${label}: batch must fail`);
      assert.match(state.batches[0].lastError || '', /invalid_schema/i, `${label}: batch error must report invalid_schema`);
      assert.equal(state.stageStates.gemini_pro_reviewer.status, 'FAILED');
      assert.match(state.stageStates.gemini_pro_reviewer.reason || '', /invalid_schema/i);
      assert.ok(state.warnings.some((w) => /invalid_schema/i.test(w)));
      assert.equal(state.workflowStage, 'FAILED');
    } finally {
      cleanup();
    }
  }
});

test('Strict Review JSON (20): Invalid ChatGPT Pass 2 responses must NOT modify translations or submit duplicate prompts', async () => {
  const invalidPayloads = [
    [
      'mixed_numeric_correctedKhmer',
      JSON.stringify({
        reviews: [
          { id: 1, approved: true, correctedKhmer: 'មិនគួរអនុវត្តទេ!' },
          { id: 2, approved: false, correctedKhmer: 12345 }
        ]
      })
    ],
    [
      'missing_approved',
      JSON.stringify({
        reviews: [
          { id: 1, approved: true, correctedKhmer: 'មិនគួរអនុវត្តទេ!' },
          { id: 2 }
        ]
      })
    ],
    [
      'unexpected_field',
      JSON.stringify({
        reviews: [
          { id: 1, approved: true, correctedKhmer: 'មិនគួរអនុវត្តទេ!', unexpectedKey: 'nope' },
          { id: 2, approved: true }
        ]
      })
    ],
    [
      'array_entry',
      JSON.stringify({
        reviews: [{ id: 1, approved: true, correctedKhmer: 'មិនគួរអនុវត្តទេ!' }, []]
      })
    ]
  ];

  for (const [label, cgBadJson] of invalidPayloads) {
    const { svc, job, jobId, cleanup } = createWorkforceHarness({
      cues: [
        { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' },
        { text: '快走', translatedText: 'ឆាប់ទៅ!' }
      ]
    });

    try {
      let chatGptCalls = 0;
      const { executor } = createThreeStageExecutor({
        proReply: JSON.stringify({
          reviews: [
            { id: 1, approved: true },
            { id: 2, approved: true }
          ]
        }),
        chatgptHandler: async () => {
          chatGptCalls++;
          return cgBadJson;
        }
      });

      const state = await svc.runWorkforcePipeline(jobId, {
        skipTranslationIfPresent: true,
        enableChatGptQa: true,
        executorOverride: executor
      });

      const snap = svc.getSnapshot();
      assert.equal(chatGptCalls, 1, `${label}: invalid schema must NOT re-submit duplicate ChatGPT prompt`);
      assert.equal(job.cues[0].translatedText, 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!', `${label}: cue #1 must stay untouched`);
      assert.equal(job.cues[1].translatedText, 'ឆាប់ទៅ!', `${label}: cue #2 must stay untouched`);
      assert.equal(state.stageStates.chatgpt_reviewer.status, 'FAILED');
      assert.match(state.stageStates.chatgpt_reviewer.reason || '', /invalid_schema/i);
      assert.equal(snap.employees.chatgpt_reviewer.status, 'ERROR');
      assert.ok(state.warnings.some((w) => /invalid_schema/i.test(w)));
      assert.equal(state.workflowStage, 'PARTIAL');
    } finally {
      cleanup();
    }
  }
});

test('Strict Review JSON (21-22): Human-approved lines stay locked and revision history + undo/revert work end-to-end', async () => {
  const lockedCue = { text: '李兄近来可好', translatedText: 'បងលីសុខសប្បាយជាទេ?' };
  applyHumanApproval(lockedCue, 'បងលី តើសុខសប្បាយឬទេ?', 'Human approved locked line');

  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: [
      lockedCue,
      { text: '快走', translatedText: 'ឆាប់ទៅ!' }
    ]
  });

  try {
    const { executor } = createThreeStageExecutor({
      proReply: JSON.stringify({
        reviews: [
          { id: 1, approved: false, correctedKhmer: 'បងលីសុខសប្បាយអត់?', reason: 'Pro alt' },
          { id: 2, approved: false, correctedKhmer: 'ប្រញាប់ចាកចេញទៅ!', reason: 'More dramatic' }
        ]
      }),
      chatgptHandler: async () =>
        JSON.stringify({
          reviews: [
            { id: 1, approved: false, correctedKhmer: 'សួស្តីបងលី', reason: 'ChatGPT alt' },
            { id: 2, approved: true }
          ]
        })
    });

    const state = await svc.runWorkforcePipeline(jobId, {
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });

    // Cue #1 remained locked to human approval
    assert.equal(job.cues[0].translatedText, 'បងលី តើសុខសប្បាយឬទេ?');
    assert.equal(job.cues[0].finalTranslation, 'បងលី តើសុខសប្បាយឬទេ?');
    assert.equal(job.cues[0].humanApproved, true);
    assert.ok(job.cues[0].revisionHistory.some((r) => r.agent === 'gemini_pro_reviewer'));
    assert.ok(job.cues[0].revisionHistory.some((r) => r.agent === 'chatgpt_reviewer'));

    // Cue #2 got Gemini Pro candidate suggestion, preserved originalTranslation, and awaits human approval
    assert.equal(job.cues[1].originalTranslation, 'ឆាប់ទៅ!');
    assert.equal(job.cues[1].translatedText, 'ប្រញាប់ចាកចេញទៅ!');
    assert.notEqual(job.cues[1].humanApproved, true);

    const cue2Finding = state.translationFindings.find((f) => f.subtitleId === 2 && f.agent === 'gemini_pro_reviewer');
    assert.ok(cue2Finding);

    // Human reverts cue #2 back to original draft via revertTranslationFinding
    const revertRes = svc.revertTranslationFinding(jobId, cue2Finding.id);
    assert.equal(revertRes.ok, true);
    assert.equal(revertRes.restoredKhmer, 'ឆាប់ទៅ!');
    assert.equal(job.cues[1].translatedText, 'ឆាប់ទៅ!');
    assert.equal(job.cues[1].finalTranslation, 'ឆាប់ទៅ!');
    assert.equal(job.cues[1].humanApproved, true);
    assert.ok(job.cues[1].revisionHistory.some((r) => r.agent === 'human' && r.text === 'ឆាប់ទៅ!'));
    const updatedState = svc.getSnapshot().jobs[jobId];
    assert.equal(updatedState.workflowStage, 'COMPLETED');
    assert.equal(updatedState.approvalStatus, 'approved');
  } finally {
    cleanup();
  }
});

test('Export & QA compatibility: draft SRT export is not blocked while final SRT export enforces approval/QC safety gate', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srt-export-gate-'));
  const mockBrowser = { getPoolRouter: () => ({}) };
  const mockWs = { broadcast: () => {}, addLog: () => {} };
  const ts = new TranslationService(mockBrowser, mockWs);
  ts.outputsDir = tmpDir;
  const jobId = `srt_gate_${Date.now()}`;

  try {
    ts.activeJobs.set(jobId, {
      id: jobId,
      inputType: 'video',
      fileName: 'ep10.mp4',
      status: 'completed',
      targetLanguage: 'km',
      cues: [{ index: 1, subtitleId: 1, originalId: 1, startMs: 500, endMs: 2500, text: '快走', translatedText: 'ឆាប់ទៅ!' }]
    });

    let wfState = {
      jobId,
      workflowStage: 'WAITING_FOR_APPROVAL',
      approvalStatus: 'changes_requested',
      stageStates: {
        gemini_pro_reviewer: { status: 'COMPLETED' },
        chatgpt_reviewer: { status: 'COMPLETED' },
        deterministic_qa: { status: 'COMPLETED' },
        human_approval: { status: 'WAITING_FOR_APPROVAL', reason: '1 unresolved QA finding' }
      },
      batches: [{ batchIndex: 0, stage: 'changes_requested', lastError: null }],
      translationFindings: [
        {
          id: 'f_srt_1',
          cueIndex: 0,
          subtitleId: 1,
          severity: 'error',
          category: 'reviewer_rejected',
          agent: 'chatgpt_reviewer',
          message: '[ChatGPT Final QA] Needs tone confirmation',
          applied: false,
          humanApproved: false
        }
      ],
      timestampProposals: [],
      warnings: []
    };
    ts.workforceStateProvider = (id) => (id === jobId ? wfState : null);

    // 1. Draft SRT generation MUST NOT be unexpectedly blocked, and clearly indicates draft/unapproved status
    const draftRes = ts.exportSrt(jobId, { mode: 'draft' });
    assert.equal(draftRes.ok, true);
    assert.equal(draftRes.mode, 'draft');
    assert.equal(draftRes.approved, false);
    assert.equal(draftRes.exportGate.allowed, false);
    assert.ok(draftRes.content.includes('ឆាប់ទៅ!'));

    // 2. Final SRT export MUST enforce the exact approval/QC gate and refuse while unresolved findings remain
    assert.throws(
      () => ts.exportSrt(jobId, { mode: 'final' }),
      /Export blocked by unresolved QA\/approval gate/i
    );

    // 3. Once resolved & human-approved, final SRT export succeeds and marks srtStage as approved
    wfState = {
      ...wfState,
      workflowStage: 'COMPLETED',
      approvalStatus: 'approved',
      stageStates: {
        ...wfState.stageStates,
        human_approval: { status: 'COMPLETED', reason: 'All items approved' }
      },
      batches: [{ batchIndex: 0, stage: 'approved', lastError: null }],
      translationFindings: [{ ...wfState.translationFindings[0], applied: true, humanApproved: true }]
    };

    const finalRes = ts.exportSrt(jobId, { mode: 'final' });
    assert.equal(finalRes.ok, true);
    assert.equal(finalRes.mode, 'final');
    assert.equal(finalRes.approved, true);
    assert.equal(finalRes.exportGate.allowed, true);
    assert.match(finalRes.fileName, /\.final\.srt$/);
    assert.equal(ts.getJob(jobId).outputs.srtStage, 'approved');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Regression: re-running QA on same jobId generates a fresh reviewRunId so ChatGPT does not false-block valid rechecks', async () => {
  const { svc, jobId, cleanup } = createWorkforceHarness({
    cues: [
      { text: '前辈小心', translatedText: 'ព្រឹទ្ធាចារ្យប្រយ័ត្ន!' }
    ]
  });

  const realCtrl = new ChatGPTBrowserController({ debugPort: 9994 });
  const seenKeys = [];
  realCtrl.refreshAuthStatus = async () => true;
  realCtrl._executePromptInternal = async (_prompt, opts) => {
    const dedupKey = `key:${opts.idempotencyKey}`;
    if (realCtrl.completedIdempotencyKeys.has(dedupKey) && !opts.allowRetry) {
      throw new Error('Duplicate ChatGPT prompt submission blocked (prompt already submitted for this batch)');
    }
    realCtrl.completedIdempotencyKeys.add(dedupKey);
    seenKeys.push(opts.idempotencyKey);
    // Run 1 rejects (putting batch into changes_requested); Run 2 approves cleanly
    if (seenKeys.length === 1) {
      return JSON.stringify({
        reviews: [{ id: 1, approved: false, reason: 'Needs slight tone tweak' }]
      });
    }
    return JSON.stringify({
      reviews: [{ id: 1, approved: true }]
    });
  };

  try {
    const { executor } = createThreeStageExecutor({
      proReply: async () => JSON.stringify({ reviews: [{ id: 1, approved: true }] }),
      chatgptHandler: async (prompt, opts) => realCtrl.enqueuePrompt(prompt, opts)
    });

    // Run 1: batch enters changes_requested
    const state1 = await svc.runWorkforcePipeline(jobId, {
      batchSize: 1,
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });
    assert.equal(state1.stageStates.chatgpt_reviewer.status, 'COMPLETED');
    assert.equal(state1.batches[0].stage, 'changes_requested');
    assert.equal(seenKeys.length, 1);

    // Run 2 (recheck on SAME jobId & batchIndex 0): MUST NOT hit "Duplicate ChatGPT prompt submission blocked"
    const state2 = await svc.runWorkforcePipeline(jobId, {
      batchSize: 1,
      skipTranslationIfPresent: true,
      enableChatGptQa: true,
      executorOverride: executor
    });
    assert.equal(state2.stageStates.chatgpt_reviewer.status, 'COMPLETED');
    assert.equal(seenKeys.length, 2);
    assert.notEqual(seenKeys[0], seenKeys[1], 'Each review run must use a distinct reviewRunId');
    assert.ok(seenKeys[0].endsWith(':batch:0') && seenKeys[1].endsWith(':batch:0'));

    // Re-submitting an identical key from Run 1 directly STILL blocks duplicate submission
    await assert.rejects(
      () => realCtrl.enqueuePrompt('same batch prompt', { idempotencyKey: seenKeys[0] }),
      /Duplicate ChatGPT prompt submission blocked/i
    );
  } finally {
    cleanup();
  }
});

const reviewIds = prompt => JSON.parse(prompt.split('Batch:\n').pop()).map(row => row.id);
const approvals = ids => JSON.stringify({reviews: ids.map(id => ({id, approved: true}))});

test('Invalid scores and malformed JSON split independently with fresh submission keys', async () => {
  const { svc, jobId, cleanup } = createWorkforceHarness({
    cues: Array.from({length: 4}, () => ({text: '快走', translatedText: 'ឆាប់ទៅ!'}))
  });
  try {
    const { executor, calls } = createThreeStageExecutor({
      proReply: p => reviewIds(p).length === 4
        ? '{"reviews":[{"id":1,"approved":true,"scores":{"meaning":9}}]}' : approvals(reviewIds(p)),
      chatgptHandler: p => reviewIds(p).length === 4 ? '{broken' : approvals(reviewIds(p))
    });
    const state = await svc.runWorkforcePipeline(jobId, {
      executorOverride: executor, enableChatGptQa: true, skipTranslationIfPresent: true
    });
    const groups = [[1,2,3,4],[1,2],[3,4]];
    assert.deepEqual(calls.map(c => reviewIds(c.prompt)), [...groups, ...groups]);
    assert.equal(new Set(calls.map(c => c.opts.idempotencyKey)).size, 6);
    for (const review of [state.batches[0].geminiReview, state.batches[0].chatgptReview]) {
      assert.equal(review.status, 'completed');
      assert.equal(review.approved, 4);
      assert.equal(review.retries, 2);
    }
  } finally { cleanup(); }
});

test('Retry skips human review and completed passes, preserving translations on split failure', async () => {
  const { svc, jobId, job, cleanup } = createWorkforceHarness({
    cues: Array.from({length: 6}, () => ({text: '快走', translatedText: 'ឆាប់ទៅ!'}))
  });
  try {
    let retry = false;
    const { executor, calls } = createThreeStageExecutor({
      proReply: p => {
        const ids = reviewIds(p);
        if (ids[0] === 1) return '{"reviews":[{"id":1,"approved":false},{"id":2,"approved":true}]}';
        if (!retry && ids[0] >= 5) return ids.length === 1 && ids[0] === 5
          ? '{"reviews":[{"id":5,"approved":true,"correctedKhmer":"ទៅលឿន!"}]}' : '{broken';
        return approvals(ids);
      },
      chatgptHandler: p => !retry && reviewIds(p)[0] === 3 ? '{broken' : approvals(reviewIds(p))
    });
    const options = {executorOverride: executor, enableChatGptQa: true, skipTranslationIfPresent: true, batchSize: 2};
    const state = await svc.runWorkforcePipeline(jobId, options);
    assert.equal(state.batches[0].stage, 'changes_requested');
    assert.equal(state.batches[1].chatgptReview.status, 'failed');
    assert.equal(state.batches[2].geminiReview.status, 'failed');
    assert.equal(job.cues[4].translatedText, 'ឆាប់ទៅ!');
    retry = true;
    calls.length = 0;
    await svc.runWorkforcePipeline(jobId, {...options, retryOnlyFailed: true});
    await svc.runWorkforcePipeline(jobId, {...options, retryOnlyFailed: true});
    assert.deepEqual(calls.map(c => c.opts.accountId + ':' + reviewIds(c.prompt)).sort(),
      ['acc_chatgpt_1:3,4','acc_chatgpt_1:5,6','acc_primary:5,6']);
  } finally { cleanup(); }
});

test('ChatGPT-only retry can finish with Gemini offline and skips verification on a no-op', async () => {
  const { svc, jobId, cleanup } = createWorkforceHarness({
    cues: [{text: '快走', translatedText: 'ឆាប់ទៅ!'}]
  });
  try {
    let online = false;
    const { executor, calls } = createThreeStageExecutor({
      proReply: approvals([1]),
      chatgptHandler: () => online ? approvals([1]) : '{invalid'
    });
    const options = {executorOverride: executor, enableChatGptQa: true, skipTranslationIfPresent: true};
    const first = await svc.runWorkforcePipeline(jobId, options);
    assert.equal(first.batches[0].chatgptReview.status, 'failed');
    svc.verifyModels = async () => assert.fail('Gemini was already finished');
    online = true;
    calls.length = 0;
    const state = await svc.runWorkforcePipeline(jobId, {...options, retryOnlyFailed: true});
    assert.equal(state.batches[0].chatgptReview.status, 'completed');
    assert.equal(state.stageStates.gemini_pro_reviewer.status, 'COMPLETED');
    await svc.runWorkforcePipeline(jobId, {...options, retryOnlyFailed: true});
    assert.deepEqual(calls.map(c => c.opts.accountId), ['acc_chatgpt_1']);
  } finally { cleanup(); }
});

test('Episode split recovery verifies the draft and reviews only changed or failed batches', async () => {
  const { svc, job, jobId, cleanup } = createWorkforceHarness({
    cues: Array.from({length: 6}, () => ({text: '快走', translatedText: 'ឆាប់ទៅ!'}))
  });
  try {
    job.cuesVersion = 16;
    let broken = true;
    const { executor, calls } = createThreeStageExecutor({
      proReply: p => broken && reviewIds(p)[0] >= 5 ? '{broken' : approvals(reviewIds(p)),
      chatgptHandler: p => approvals(reviewIds(p))
    });
    const options = {executorOverride: executor, enableChatGptQa: true, skipTranslationIfPresent: true, batchSize: 2};
    const state = await svc.runWorkforcePipeline(jobId, options);
    assert.equal(state.batches[2].stage, 'failed');
    const old = structuredClone(job);
    job.cuesVersion = 20;
    job.cues[0].translatedText = 'ទៅលឿន!';
    svc.translationService.evaluateJobExportSafety = () => ({exportGate: {allowed:false, blockingReasons:['Failed']}});
    svc.translationService.reviewedDraft = () => null;
    const retry = {...options, retryOnlyFailed:true, recoverVersion:20};
    calls.length = 0;
    await assert.rejects(svc.runWorkforcePipeline(jobId, retry), /cannot be matched/);
    svc.translationService.reviewedDraft = () => old;
    await assert.rejects(svc.runWorkforcePipeline(jobId, {...retry,recoverVersion:19}), /Draft changed/);
    assert.deepEqual(svc.exportCheck(jobId).changed, [1]);
    assert.deepEqual(svc.exportCheck(jobId).failed, [3]);
    assert.equal(calls.length, 0);
    broken = false;
    const result = await svc.runWorkforcePipeline(jobId, retry);
    assert.deepEqual(calls.map(c => reviewIds(c.prompt).join()).sort(), ['1,2','1,2','5,6','5,6']);
    assert.equal(job.cues[0].translatedText, 'ទៅលឿន!');
    assert.deepEqual(result.batches[1], state.batches[1]);
    assert.deepEqual(svc.exportCheck(jobId).failed, []);
  } finally { cleanup(); }
});

test('Nested correction fields require fresh valid reviews before any changes can be used', async () => {
  const {recoverReview} = require('../src/workforce/review-recovery');
  const items = [{id:12}, {id:14}];
  for (const field of ['correction', 'corrections']) {
    const groups = [];
    const raw = JSON.stringify({reviews:items.map(({id}) => ({id,approved:false,[field]:[{correctedKhmer:'bad'}]}))});
    const result = await recoverReview(raw, items, true, () => {}, async group => {
      groups.push(group);
      return approvals(group.map(x=>x.id));
    });
    assert.deepEqual(groups, [[items[0]],[items[1]]]);
    assert.equal(result.ok, true);
    assert.equal(result.reviewsById.get(12).correctedKhmer, undefined);
    const invalid = await recoverReview(raw, items, true, () => {}, async () => raw);
    assert.equal(invalid.ok, false);
  }
});

test('Repeated formatting errors retry only the failing subgroup and preserve successful sibling reviews', async () => {
  const { svc, jobId, cleanup } = createWorkforceHarness({
    cues: Array.from({length: 6}, () => ({text: '快走', translatedText: 'ឆាប់ទៅ!'}))
  });
  try {
    const {executor, calls} = createThreeStageExecutor({
      proReply: p => {
        const ids = reviewIds(p);
        if (ids.length === 6) return JSON.stringify({reviews: [{id: 4, approved:false, corrections: []}]});
        if (ids[0] === 4 && ids.length === 3) return '{broken';
        return approvals(ids);
      },
      chatgptHandler: p => approvals(reviewIds(p))
    });
    const state = await svc.runWorkforcePipeline(jobId, {
      executorOverride: executor, enableChatGptQa: true, skipTranslationIfPresent: true
    });
    assert.deepEqual(calls.map(c => reviewIds(c.prompt)), [
      [1,2,3,4,5,6], [1,2,3], [4,5,6], [4,5], [6], [1,2,3,4,5,6]
    ]);
    assert.match(calls[1].prompt, /wrong fields.*exactly these IDs once each: 1, 2, 3/);
    assert.match(calls[3].prompt, /unreadable.*exactly these IDs once each: 4, 5/);
    assert.equal(new Set(calls.map(c => c.opts.idempotencyKey)).size, calls.length);
    assert.equal(state.batches[0].geminiReview.approved, 6);
    assert.equal(state.batches[0].geminiReview.retries, 4);
  } finally { cleanup(); }
});

test('Persistent invalid JSON stops at the second split without committing partial reviews', async () => {
  const {recoverReview} = require('../src/workforce/review-recovery');
  const items = Array.from({length: 20}, (_, i) => ({id:i+1}));
  const sizes = [];
  const result = await recoverReview('{broken', items, true, () => {}, async group => {
    sizes.push(group.length);
    return sizes.length === 1 ? approvals(group.map(row => row.id)) : '{broken';
  });
  assert.deepEqual(sizes, [10,10,5]);
  assert.equal(result.ok, false);
  assert.equal(result.reviewsById.size, 0);
});

const v5Cue = {text: '快走', translatedText: 'ឆាប់ទៅ!'};
function recoveryExecutor(translatorReply) {
  const approve = prompt => approvals(reviewIds(prompt));
  const {calls,executor} = createThreeStageExecutor({translatorReply,proReply:approve,chatgptHandler:approve});
  return {calls, options:{executorOverride:executor,enableChatGptQa:true,skipTranslationIfPresent:true,batchSize:1}};
}

test('Retry after a translation failure also reviews untouched sibling drafts', async t => {
  const {svc,jobId,cleanup} = createWorkforceHarness({cues:[v5Cue,{text:'快走'},v5Cue]});
  t.after(cleanup);
  let fail = true;
  const {calls,options} = recoveryExecutor(()=>fail?'invalid':'[2] ឆាប់ទៅ!');
  const initial = await svc.runWorkforcePipeline(jobId,options);
  assert.deepEqual(initial.batches.map(b=>b.stage),['translation_completed','failed','translation_completed']);
  fail = false;
  calls.length = 0;
  const state = await svc.runWorkforcePipeline(jobId,{...options,retryOnlyFailed:true});
  assert.equal(state.workflowStage,'COMPLETED');
  assert.ok(state.batches.every(b=>b.geminiReview.status==='completed' && b.chatgptReview.status==='completed'));
  assert.equal(calls.filter(c=>!c.opts.accountId).length,1);
});

test('Interrupted final review keeps Gemini work and resumes every pending batch', async t => {
  const {svc,jobId,cleanup} = createWorkforceHarness({cues:[v5Cue,v5Cue,v5Cue]});
  t.after(cleanup);
  const {calls,options} = recoveryExecutor();
  const state = await svc.runWorkforcePipeline(jobId,options);
  const [final,pro,draft] = state.batches;
  final.chatgptReview = {status:'running',retries:0};
  pro.stage = 'reviewing';
  pro.geminiReview = {status:'running',retries:0};
  delete pro.chatgptReview;
  draft.stage = 'translation_completed';
  delete draft.geminiReview;
  delete draft.chatgptReview;
  state.approvalStatus = 'in_progress';
  svc.persistJobState(state);
  svc.jobStates.clear();
  svc.loadPersistedJobStatesFromDisk();
  calls.length = 0;
  const saved = await svc.runWorkforcePipeline(jobId,{...options,retryOnlyFailed:true});
  assert.equal(saved.workflowStage,'COMPLETED');
  assert.deepEqual(calls.filter(c=>c.opts.accountId==='acc_primary').flatMap(c=>reviewIds(c.prompt)),[2,3]);
  assert.deepEqual(calls.filter(c=>c.opts.accountId==='acc_chatgpt_1').flatMap(c=>reviewIds(c.prompt)),[1,2,3]);
});

test('Timing approval refreshes the export gate and cannot be decided twice',async t=>{
  const {svc,jobId,cleanup} = createWorkforceHarness({cues:[v5Cue,{...v5Cue,startMs:1600,endMs:2600}]});
  t.after(cleanup);
  const state = await svc.runWorkforcePipeline(jobId,recoveryExecutor().options);
  assert.equal(state.stageStates.deterministic_qa.status,'FAILED');
  const id = state.timestampProposals[0].id;
  const decision = await svc.approveTimestampProposal(jobId,id);
  assert.equal(decision.remainingTimestampIssues,0);
  assert.equal(state.stageStates.deterministic_qa.status,'COMPLETED');
  assert.equal(evaluateExportSafety({workforceState:state}).allowed,true);
  await assert.rejects(svc.approveTimestampProposal(jobId,id));
  assert.throws(()=>svc.rejectTimestampProposal(jobId,id));
});

test('Resume keeps an explicit ChatGPT opt-out and can finish local QA without provider calls', async t => {
  const {svc, jobId, cleanup} = createWorkforceHarness({cues:[v5Cue]});
  t.after(cleanup);
  const {calls, options} = recoveryExecutor();
  const state = await svc.runWorkforcePipeline(jobId, {
    ...options, enableChatGptQa:false, allowGeminiOnlyCompletion:false
  });
  const batch = state.batches[0];
  batch.stage = 'translation_completed';
  delete batch.geminiReview;
  const retry = {retryOnlyFailed:true, executorOverride:options.executorOverride};
  const saved = await svc.runWorkforcePipeline(jobId, retry);
  assert.equal(saved.enableChatGptQa, false);
  assert.equal(saved.allowGeminiOnlyCompletion, false);
  assert.ok(!calls.some(c=>c.opts.accountId==='acc_chatgpt_1'));
  saved.approvalStatus = 'in_progress';
  saved.stageStates.deterministic_qa.status = 'PENDING';
  svc.persistJobState(saved);
  svc.jobStates.clear();
  svc.loadPersistedJobStatesFromDisk();
  calls.length = 0;
  const finished = await svc.runWorkforcePipeline(jobId, retry);
  assert.equal(finished.stageStates.deterministic_qa.status, 'COMPLETED');
  assert.equal(calls.length, 0);
});

test('Timing approval after restart checks the source duration before applying old proposals', async t => {
  const {svc, jobId, job, cleanup} = createWorkforceHarness({cues:[v5Cue]});
  t.after(cleanup);
  job.inputType = 'video';
  job.filePath = path.join(svc.jobsDataDir,'video.mp4');
  require('node:child_process').execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i',
    'color=black:s=160x90:r=2:d=3','-c:v','libx264',job.filePath]);
  const state = await svc.runWorkforcePipeline(jobId,recoveryExecutor().options);
  state.timestampProposals = [{
    id:'legacy',cueIndex:0,subtitleId:1,originalStartMs:1000,originalEndMs:1800,
    proposedStartMs:1000,proposedEndMs:3400,reason:'old',evidence:'old',status:'proposed'
  }];
  svc.persistJobState(state);
  svc.jobStates.clear();
  svc.mediaDurationSecByJob.clear();
  svc.loadPersistedJobStatesFromDisk();
  await assert.rejects(svc.approveTimestampProposal(jobId,'legacy'),/exceeds media duration/);
  assert.equal(job.cues[0].endMs,1800);
});

test('V8 runs two distinct Gemini accounts and preserves exact subtitle coverage through final QA', async () => {
  const workers = ['acc_primary','second','third'].map(id => ({
    id, provider:'gemini', availableModels:['gemini-pro-live'], controller:{}
  }));
  workers.push({id:'acc_chatgpt_1', provider:'chatgpt', controller:{}});
  const {svc, job, jobId, cleanup} = createWorkforceHarness({
    cues: Array.from({length:40}, () => ({text:'快走',translatedText:'ឆាប់ទៅ!'})), chatgptWorkers:workers
  });
  try {
    const active = new Set();
    let peak = 0;
    const {executor, calls} = createThreeStageExecutor({
      proReply: async (prompt, opts) => {
        assert.ok(!active.has(opts.accountId));
        active.add(opts.accountId);
        peak = Math.max(peak, active.size);
        await new Promise(done => setTimeout(done, opts.accountId === 'second' ? 2 : 15));
        active.delete(opts.accountId);
        return approvals(reviewIds(prompt));
      },
      chatgptHandler: async prompt => approvals(reviewIds(prompt))
    });
    const options = {executorOverride:executor, skipTranslationIfPresent:true, enableChatGptQa:true};
    const state = await svc.runWorkforcePipeline(jobId, options);
    assert.equal(peak,2);
    assert.ok(state.batches.every(b => b.reviewedByChatGpt && b.cueIds.length <= 15));
    for (const cg of [true,false]) {
      const ids = calls.filter(c => (c.opts.accountId === 'acc_chatgpt_1') === cg)
        .flatMap(c => reviewIds(c.prompt)).sort((a,b) => a-b);
      assert.deepEqual(ids, job.cues.map(c => c.index));
    }
    assert.ok(!calls.some(c => c.opts.accountId === 'third'));
    const total = calls.length;
    await svc.runWorkforcePipeline(jobId, options);
    assert.equal(calls.length, total);
    job.cues[0].translatedText = 'ទៅលឿន!';
    await svc.runWorkforcePipeline(jobId, options);
    assert.ok(calls.length > total);
  } finally { cleanup(); }
});

test('V8 compact score conversion and targeted repair reject ambiguous IDs', async () => {
  const {recoverCompactReview} = require('../src/workforce/review-recovery');
  const {semanticDimensions} = require('../src/workforce/review-validator');
  const items = [{id:3},{id:7},{id:9}];
  const submit = async group => {
    assert.deepEqual(group.map(i => i.id), [7,9]);
    return approvals([7,9]);
  };
  const good = {id:3,approved:true,scores:[5,4,3,2,1]};
  const run = rows => recoverCompactReview(JSON.stringify({reviews:rows}), items, true, () => {}, submit, semanticDimensions);
  const result = await run([good,{id:7,approved:'yes'}]);
  assert.ok(result.ok);
  assert.equal(result.reviewsById.get(3).scores.characters,4);
  assert.equal(result.reviewsById.size,3);
  assert.equal((await run([good,good])).ok,false);
  assert.equal((await run([good,{id:55, approved:true}])).ok,false);
});

test('V8 selects verified models on separate tabs and reduces batch size for longer dialogue', () => {
  const {reviewAccounts,reviewSize} = require('../src/workforce/adaptive-review');
  const tab = {};
  const workers = [
    {id:'acc_primary',availableModels:['fast']},
    {id:'review1',availableModels:['pro'],controller:{page:tab}},
    {id:'same-tab',availableModels:['pro'],controller:{page:tab}},
    {id:'final',provider:'chatgpt',availableModels:['pro']},
    {id:'closed',availableModels:['pro'],controller:{page:{isClosed:()=>true}}}
  ];
  assert.deepEqual(reviewAccounts(workers,'pro','acc_primary'), ['review1']);
  assert.deepEqual(reviewAccounts([...workers,{id:'review2',availableModels:['pro']}],'pro','acc_primary'), ['review1','review2']);
  assert.equal(reviewSize([{text:'你'}],25),15);
  assert.equal(reviewSize([{text:'你'.repeat(60)}],25),12);
  assert.equal(reviewSize([{text:'你'.repeat(91)}],25),10);
  assert.equal(reviewSize([{text:'你'}],3),3);
});

test('V8 live executor verifies each picker and requests only missing IDs before ChatGPT', async () => {
  const workers = ['acc_primary','second'].map(id => ({
    id, provider:'gemini', availableModels:['gemini-pro-live'], controller:{debugPort:9223}
  }));
  workers.push({id:'acc_chatgpt_1',provider:'chatgpt',controller:{}});
  const {svc, jobId, cleanup} = createWorkforceHarness({
    cues:Array.from({length:16}, () => ({text:'快走',translatedText:'ឆាប់ទៅ!'})), chatgptWorkers:workers
  });
  try {
    svc.verifyModels = async () => ({
      translator:{available:true,model:'4-hydrogen'},reviewer:{available:true,model:'gemini-pro-live'}
    });
    const selected = new Map();
    const requests = [];
    Object.assign(svc.browserService, {
      getController: id => workers.find(w => w.id === id)?.controller,
      switchModel: async (model,id) => {
        selected.set(id,model);
        return {success:true,verified:true,model,observedModel:model};
      },
      getSelectedModel: async id => ({found:true,normalizedValue:selected.get(id),rawText:selected.get(id)}),
      enqueuePrompt: async (prompt,opts) => {
        const ids = reviewIds(prompt);
        const final = opts.accountId === 'acc_chatgpt_1';
        if (!final) assert.equal(selected.get(opts.accountId),'gemini-pro-live');
        assert.match(prompt,/scores as an integer array/);
        requests.push({ids,final});
        const returned = !final && ids.length === 15 ? ids.slice(1) : ids;
        return JSON.stringify({reviews:returned.map(id => ({id,approved:true,scores:Array(final ? 4 : 5).fill(5)}))});
      }
    });
    const state = await svc.runWorkforcePipeline(jobId, {skipTranslationIfPresent:true});
    assert.equal(state.approvalStatus,'approved');
    assert.equal(selected.size,2);
    assert.deepEqual(requests.filter(r => !r.final && r.ids[0] === 1).map(r => r.ids.length), [15,1]);
    assert.equal(requests.filter(r => r.final).flatMap(r => r.ids).length,16);
  } finally { cleanup(); }
});

test('V8 hands off an unsent batch when a second picker fails verification', async () => {
  const workers = ['acc_primary','second'].map(id => ({id,availableModels:['gemini-pro-live']}));
  const {svc, jobId, cleanup} = createWorkforceHarness({
    cues:Array.from({length:32}, () => ({text:'快走',translatedText:'ឆាប់ទៅ!'})), chatgptWorkers:workers
  });
  try {
    svc.verifyModels = async () => ({
      translator:{available:true,model:'4-hydrogen'},reviewer:{available:true,model:'gemini-pro-live'}
    });
    const submitted = [];
    Object.assign(svc.browserService, {
      switchModel: async (model,id) => ({success:id==='acc_primary',verified:id==='acc_primary',model}),
      getSelectedModel: async () => ({found:true,normalizedValue:'gemini-pro-live'}),
      enqueuePrompt: async (prompt,opts) => {
        assert.equal(opts.accountId,'acc_primary');
        const ids = reviewIds(prompt);
        submitted.push(...ids);
        return approvals(ids);
      }
    });
    const state = await svc.runWorkforcePipeline(jobId, {skipTranslationIfPresent:true,enableChatGptQa:false});
    assert.ok(state.batches.every(b => b.geminiReview?.status === 'completed'));
    assert.deepEqual(submitted.sort((a,b)=>a-b),Array.from({length:32},(_,i)=>i+1));
  } finally { cleanup(); }
});

test('Review arrays use strict ID validation and report repair causes without dialogue', async () => {
  const {recoverCompactReview} = require('../src/workforce/review-recovery');
  const {semanticDimensions} = require('../src/workforce/review-validator');
  const rows = [7,11].map(id => ({id,approved:true,scores:[5,5,4,4,5]}));
  const logs = [];
  const attempts = [];
  const run = raw => recoverCompactReview(raw, rows, true, () => {}, async group => {
    attempts.push(group.map(r => r.id));
    return JSON.stringify(group);
  },semanticDimensions, reason => logs.push(reason));
  const success = await run('```json\n' + JSON.stringify(rows) + '\n```');
  assert.equal(success.ok,true);
  assert.equal(success.reviewsById.size,2);
  assert.equal((await run(JSON.stringify([rows[0],rows[0]]))).ok,false);
  assert.equal((await run(JSON.stringify([{id:5,approved:true}]))).ok,false);
  assert.equal(attempts.length,0);
  assert.equal((await run(JSON.stringify([rows[0]]))).ok,true);
  assert.equal((await run('[{"reviews":[{"id":7,"approved":true}]}')).ok,true);
  assert.deepEqual(attempts,[[11],[7,11]]);
  assert.ok(logs.includes('missing IDs: 1'));
  assert.ok(logs.some(m=>m.startsWith('malformed_json')));
});

test('V8 pauses a reviewer after two empty timeouts and counts unsubmitted IDs as unreviewed', async () => {
  const {svc,jobId,cleanup} = createWorkforceHarness({
    cues:Array.from({length:46},()=>({text:'快走',translatedText:'ឆាប់ទៅ!'})),
    chatgptWorkers:[{id:'acc_primary',availableModels:['gemini-pro-live']}]
  });
  try {
    svc.verifyModels = async () => ({
      translator:{available:true,model:'4-hydrogen'},reviewer:{available:true,model:'gemini-pro-live'}
    });
    let calls = 0;
    Object.assign(svc.browserService,{
      switchModel:async model=>({success:true,verified:true,model}),
      getSelectedModel:async()=>({found:true,normalizedValue:'gemini-pro-live'}),
      enqueuePrompt:async()=>{
        calls++;
        throw Object.assign(new Error('Timed out waiting for complete Gemini Web response (waiting for first review row, 300s, 9 chars, no response data yet)'),{promptSubmitted:true});
      }
    });
    const state = await svc.runWorkforcePipeline(jobId,{skipTranslationIfPresent:true,enableChatGptQa:false});
    assert.equal(calls,2);
    assert.ok(state.batches.length>2);
    assert.ok(state.batches.slice(2).every(b=>b.lastError.startsWith('Not submitted')));
    assert.equal(state.missingReviewSummary.count,46);
    assert.ok(state.batches.every(b=>b.missingReviewCount===b.cueIds.length));
    assert.equal(state.stageStates.gemini_pro_reviewer.status,'FAILED');
  } finally {cleanup();}
});

test('V8 a healthy reviewer drains remaining work without replaying timed out prompts',async()=>{
  const workers = ['acc_primary','second'].map(id=>({id,provider:'gemini',availableModels:['gemini-pro-live'],controller:{}}));
  const {svc,jobId,cleanup} = createWorkforceHarness({
    cues:Array.from({length:80},()=>({text:'快走',translatedText:'ឆាប់ទៅ!'})),chatgptWorkers:workers
  });
  try {
    const sent = [], timedOut = [];
    const {executor} = createThreeStageExecutor({proReply:async(prompt,opts)=>{
      const ids = reviewIds(prompt);
      sent.push(...ids);
      if (opts.accountId==='acc_primary') {
        timedOut.push(ids);
        throw Object.assign(new Error('Timed out waiting for complete Gemini Web response (waiting for first review row, 288s, 9 chars, no response data yet)'),{promptSubmitted:true});
      }
      await new Promise(resolve=>setTimeout(resolve,15));
      return approvals(ids);
    }});
    const state = await svc.runWorkforcePipeline(jobId,{skipTranslationIfPresent:true,enableChatGptQa:false,executorOverride:executor});
    assert.equal(timedOut.length,2);
    assert.deepEqual(sent.sort((a,b)=>a-b),Array.from({length:80},(_,i)=>i+1));
    assert.equal(state.stageStates.gemini_pro_reviewer.status,'PARTIAL');
    assert.deepEqual(state.missingReviewSummary.subtitleIds,timedOut.flat());
  } finally {cleanup();}
});

test('Gemini Pro retries transient error responses and repair sub-calls cleanly, and compact recovery strips null optionals', async () => {
  const {recoverCompactReview} = require('../src/workforce/review-recovery');
  const {semanticDimensions} = require('../src/workforce/review-validator');

  // 1. Compact review strips null optional fields from Gemini Pro without triggering repairs
  const nullOptionalRaw = JSON.stringify({
    reviews: [
      { id: 1, approved: true, correctedKhmer: null, reason: null, category: null, severity: null, confidence: null, scores: [5, 5, 5, 5, 5] },
      { id: 2, approved: true, correctedKhmer: '', scores: [5, 5, 5, 5, 5] }
    ]
  });
  let repairCalls = 0;
  const compactRes = await recoverCompactReview(
    nullOptionalRaw, [{ id: 1 }, { id: 2 }], true, () => {},
    async () => { repairCalls++; return ''; },
    semanticDimensions
  );
  assert.equal(compactRes.ok, true);
  assert.equal(compactRes.reviewsById.size, 2);
  assert.equal(repairCalls, 0);

  // 2. Workforce retries completed transient Gemini error responses with forceReload: true
  const {svc, jobId, cleanup} = createWorkforceHarness({
    cues: [{ text: '快走', translatedText: 'ឆាប់ទៅ!' }, { text: '别怕', translatedText: 'កុំខ្លាច!' }]
  });
  try {
    let proAttempts = 0;
    let sawForceReload = false;
    const {executor} = createThreeStageExecutor({
      proReply: async (prompt, opts) => {
        proAttempts++;
        if (opts.forceReload) sawForceReload = true;
        if (proAttempts === 1) {
          throw new Error('Gemini returned error response: "I seem to be encountering an error. Can I try something else for you?"');
        }
        return approvals(reviewIds(prompt));
      }
    });
    const state = await svc.runWorkforcePipeline(jobId, { skipTranslationIfPresent: true, enableChatGptQa: false, executorOverride: executor });
    assert.equal(proAttempts, 2);
    assert.equal(sawForceReload, true);
    assert.equal(state.stageStates.gemini_pro_reviewer.status, 'COMPLETED');
    assert.equal(state.approvalStatus, 'approved');
  } finally { cleanup(); }

  // 3. Translator auto-repairs a line with a CJK script leak instead of saving defective Khmer
  const h2 = createWorkforceHarness({
    cues: [{ text: '快走', translatedText: '' }, { text: '别怕', translatedText: '' }]
  });
  try {
    let transCalls = 0;
    const {executor} = createThreeStageExecutor({
      translatorReply: async (prompt) => {
        transCalls++;
        if (transCalls === 1) {
          return '[1] ឆាប់ទៅ!\n[2] 别怕 កុំខ្លាច!';
        }
        return '[2] កុំខ្លាច!';
      },
      proReply: async (prompt) => approvals(reviewIds(prompt))
    });
    const state = await h2.svc.runWorkforcePipeline(h2.jobId, { enableChatGptQa: false, executorOverride: executor });
    assert.equal(transCalls, 2);
    const job = h2.svc.translationService.getJob(h2.jobId);
    assert.equal(job.cues[0].translatedText, 'ឆាប់ទៅ!');
    assert.equal(job.cues[1].translatedText, 'កុំខ្លាច!');
    assert.equal(state.stageStates.gemini_translator.status, 'COMPLETED');
  } finally { h2.cleanup(); }
});

test('Compact review normalizes safe model quirks, sends actionable repair hints, and reports failure cause', async () => {
  const {recoverCompactReview, compactReviewFormat} = require('../src/workforce/review-recovery');
  const {semanticDimensions} = require('../src/workforce/review-validator');

  const promptFmt = compactReviewFormat(semanticDimensions);
  assert.match(promptFmt, /severity must be "error" or "warning"/);
  assert.match(promptFmt, /confidence must be a number 0\.0 to 1\.0/);

  // 1. Safe normalization: severity synonyms, percentage confidence, float scores, empty optionals on approved rows, correction alias
  const quirkyRaw = JSON.stringify({
    reviews: [
      { id: 1, approved: true, severity: '', category: '', reason: '', scores: [5, 4.6, 4, 5, 5] },
      { id: 2, approved: false, correction: 'ឆាប់ទៅ!', reason: 'More natural', category: 'naturalness', severity: 'minor', confidence: 90, scores: [4, 5, 5, 5, 4] },
      { id: 3, approved: false, correctedKhmer: 'កុំខ្លាច!', reason: 'Fix meaning', category: 'meaning', severity: 'CRITICAL', confidence: 0.95, scores: [2, 5, 5, 5, 5] }
    ]
  });
  let repairCalls = 0;
  const res = await recoverCompactReview(
    quirkyRaw, [{ id: 1 }, { id: 2 }, { id: 3 }], true, () => {},
    async () => { repairCalls++; return ''; },
    semanticDimensions
  );
  assert.equal(res.ok, true);
  assert.equal(repairCalls, 0);
  assert.equal(res.reviewsById.get(1).scores.characters, 5);
  assert.equal(res.reviewsById.get(2).severity, 'warning');
  assert.equal(res.reviewsById.get(2).confidence, 0.9);
  assert.equal(res.reviewsById.get(2).correctedKhmer, 'ឆាប់ទៅ!');
  assert.equal(res.reviewsById.get(3).severity, 'error');

  // 2. Actionable repair hint includes the exact validation error and final errorDetail preserves last cause
  const seenHints = [];
  const badRow = JSON.stringify({
    reviews: [{ id: 10, approved: false, correctedKhmer: 'សាកល្បង', reason: '', category: '', severity: 'bogus', confidence: 200, scores: [5, 5, 5, 5, 5] }]
  });
  const failed = await recoverCompactReview(
    badRow, [{ id: 10 }], true, () => {},
    async (_group, _part, hint) => { seenHints.push(hint); return badRow; },
    semanticDimensions
  );
  assert.equal(failed.ok, false);
  assert.ok(seenHints.length > 0);
  assert.match(seenHints[0], /Previous reply failed validation/);
  assert.match(failed.errorDetail, /Incomplete review after bounded repair \(1\/1 missing; last error:/);

  // 3. Prose with inline [1, 2] before {"reviews":[...]}, echoed input fields, top-level notes, and salvage when one row lacks id
  const proseWrapped = 'Here are reviews for IDs [1, 2]:\n' + JSON.stringify({
    notes: 'checked all lines',
    reviews: [
      { id: 1, approved: true, chinese: '快走', khmer: 'ឆាប់ទៅ!', startMs: 0, endMs: 1000, severity: 'none', scores: ['5', 5, 4.6, 5, 5] },
      { id: 2, approved: false, revisedKhmer: 'កុំខ្លាច!', explanation: 'Natural phrasing', category: 'naturalness', severity: 'warn', confidence: '90%', scores: [4, 5, 5, 5, 5] }
    ]
  });
  const proseRes = await recoverCompactReview(
    proseWrapped, [{ id: 1 }, { id: 2 }], true, () => {},
    async () => { throw new Error('should not need repair'); },
    semanticDimensions
  );
  assert.equal(proseRes.ok, true);
  assert.equal(proseRes.reviewsById.get(1).scores.terminology, 5);
  assert.equal(proseRes.reviewsById.get(2).correctedKhmer, 'កុំខ្លាច!');
  assert.equal(proseRes.reviewsById.get(2).reason, 'Natural phrasing');
  assert.equal(proseRes.reviewsById.get(2).severity, 'warning');
  assert.equal(proseRes.reviewsById.get(2).confidence, 0.9);

  // 4. Salvage valid sibling rows when one row is missing `id`, repairing only the missing ID
  const repairGroups = [];
  const missingIdRaw = JSON.stringify({
    reviews: [
      { id: 1, approved: true, scores: [5, 5, 5, 5, 5] },
      { approved: true, scores: [5, 5, 5, 5, 5] }
    ]
  });
  const salvagedRes = await recoverCompactReview(
    missingIdRaw, [{ id: 1 }, { id: 2 }], true, () => {},
    async (group) => {
      repairGroups.push(group.map(g => g.id));
      return JSON.stringify({ reviews: group.map(g => ({ id: g.id, approved: true, scores: [5, 5, 5, 5, 5] })) });
    },
    semanticDimensions
  );
  assert.equal(salvagedRes.ok, true);
  assert.deepEqual(repairGroups, [[2]]);
});

test('Chunk boundary hardsub anchors clamp endMs before next chunk first anchor to prevent overlaps', () => {
  const {getChunkVoiceAnchors} = require('../src/engine/whisperAligner');
  const {buildMasterChunkAnchors} = require('../src/engine/videoPipeline');

  const voiceTimeline = {
    hasHardsubs: true,
    hardsubSegments: [
      { startMs: 897815, endMs: 898875, text: '我谋事' },
      { startMs: 898815, endMs: 900250, text: '你领兵' },
      { startMs: 900190, endMs: 903750, text: '一文一武替他打下这江山' }
    ],
    cues: [],
    vadSegments: [
      { startMs: 897300, endMs: 903700 }
    ]
  };

  const chunk6 = getChunkVoiceAnchors(voiceTimeline, 750000, 150000);
  const chunk7 = getChunkVoiceAnchors(voiceTimeline, 900000, 150000);
  const anchors6 = buildMasterChunkAnchors(chunk6, 150000).map(a => ({ ...a, startMs: a.startMs + 750000, endMs: a.endMs + 750000 }));
  const anchors7 = buildMasterChunkAnchors(chunk7, 150000).map(a => ({ ...a, startMs: a.startMs + 900000, endMs: a.endMs + 900000 }));

  const lastChunk6 = anchors6[anchors6.length - 1];
  const firstChunk7 = anchors7[0];
  assert.equal(lastChunk6.text, '你领兵');
  assert.equal(firstChunk7.text, '一文一武替他打下这江山');
  assert.ok(lastChunk6.endMs < firstChunk7.startMs, `Expected no cross-chunk overlap, got ${lastChunk6.endMs} >= ${firstChunk7.startMs}`);

  // Also verify boundaryStart pushes the next chunk's first anchor past prevAnchorEndMs + 25
  // when the previous chunk's raw anchor extends into the next chunk.
  const tightPrevAnchors = buildMasterChunkAnchors({
    hasHardsubs: true,
    hardsubSegments: [{ startMs: 190, endMs: 3750, text: '一文一武替他打下这江山' }],
    whisperCues: [],
    vadSegments: [],
    prevAnchorEndMs: 250
  }, 150000);
  assert.ok(tightPrevAnchors[0].startMs >= 275, `Expected boundaryStart >= 275, got ${tightPrevAnchors[0].startMs}`);
});

test('Compact review parses bare JSON arrays with trailing prose, unclosed fences, and line comments', async () => {
  const {recoverCompactReview} = require('../src/workforce/review-recovery');
  const {semanticDimensions} = require('../src/workforce/review-validator');

  const arrayWithTrailingProse =
    '[\n  // reviewed line 1\n  {"id": 1, "approved": true, "scores": [5, 5, 5, 5, 5],}\n]\nAll lines look good.';
  const res1 = await recoverCompactReview(
    arrayWithTrailingProse, [{ id: 1 }], true, () => {},
    async () => { throw new Error('should not need repair'); },
    semanticDimensions
  );
  assert.equal(res1.ok, true);
  assert.equal(res1.reviewsById.get(1).approved, true);

  const unclosedFenceArray =
    '```json\n[{"id": 1, "approved": true, "scores": [5, 5, 5, 5, 5]}, {"id": 2, "approved": true, "scores": [4, 5, 5, 5, 5]}]';
  const res2 = await recoverCompactReview(
    unclosedFenceArray, [{ id: 1 }, { id: 2 }], true, () => {},
    async () => { throw new Error('should not need repair'); },
    semanticDimensions
  );
  assert.equal(res2.ok, true);
  assert.equal(res2.reviewsById.size, 2);
});

test('Anchor builder prevents split-echo duplicates, drops Kana/SKIP noise, and tightens VAD overshoot', () => {
  const {buildMasterChunkAnchors, parseAnchorLockedChunkResponse} = require('../src/engine/videoPipeline');

  assert.equal(isLikelyOcrNoiseSegment('パン'), true);
  assert.equal(isLikelyOcrNoiseSegment('ヘサミ％'), true);

  // Wrapped SKIP translated into Khmer "រំលង" on a VAD-only slot must be dropped
  const parsed = parseAnchorLockedChunkResponse(
    '[1] SRC: SKIP || KM: រំលង || EMO: neutral\n[2] SRC: 慢着 || KM: ឈប់សិន || EMO: serious',
    [
      { id: 1, startMs: 1000, endMs: 1400, startTime: '00:00:01,000', endTime: '00:00:01,400', text: '', source: 'vad' },
      { id: 2, startMs: 2000, endMs: 2800, startTime: '00:00:02,000', endTime: '00:00:02,800', text: '慢着', source: 'hardsub' }
    ],
    'km'
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].text, '慢着');

  // Single-sentence hardsub split into two Whisper breath halves must NOT duplicate
  const anchors = buildMasterChunkAnchors({
    hasHardsubs: true,
    hardsubSegments: [
      { startMs: 91815, endMs: 95750, text: '最后率铁骑踏破春秋四国' },
      { startMs: 95690, endMs: 99875, text: '人屠之名自此响彻天下' },
      { startMs: 100315, endMs: 103750, text: '加上东北防线的顾剑棠已经吃掉大半个东越' }
    ],
    whisperCues: [
      { startMs: 91160, endMs: 94770, text: '最后率铁骑踏破春秋四国', hasVad: true, confidence: 0.99 },
      { startMs: 94980, endMs: 96540, text: '人途致命', hasVad: true, confidence: 0.68 },
      { startMs: 96540, endMs: 98460, text: '自此响彻天下', hasVad: true, confidence: 0.95 },
      { startMs: 98460, endMs: 101980, text: '加上东北防线的顾剑堂', hasVad: true, confidence: 0.92 },
      { startMs: 101980, endMs: 103300, text: '已经吃掉大半个冬月', hasVad: true, confidence: 0.95 }
    ],
    vadSegments: [
      { startMs: 89490, endMs: 94770 },
      { startMs: 95730, endMs: 96650 },
      { startMs: 97140, endMs: 98670 },
      { startMs: 100430, endMs: 106130 }
    ]
  }, 150000);
  assert.deepEqual(anchors.map(a => a.text), [
    '最后率铁骑踏破春秋四国',
    '人屠之名自此响彻天下',
    '加上东北防线的顾剑棠已经吃掉大半个东越'
  ]);

  // Lingering hardsub endMs (>550ms past last overlapping VAD end) should tighten toward VAD end
  const tightened = buildMasterChunkAnchors({
    hasHardsubs: true,
    hardsubSegments: [
      { startMs: 1000, endMs: 4800, text: '她可是吴家剑冢的女子剑冠' }
    ],
    whisperCues: [],
    vadSegments: [
      { startMs: 1050, endMs: 3200 }
    ]
  }, 150000);
  assert.equal(tightened.length, 1);
  assert.ok(tightened[0].endMs <= 3500, `Expected endMs tightened near VAD end (3200+250), got ${tightened[0].endMs}`);
});
