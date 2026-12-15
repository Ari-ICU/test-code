const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
require('ts-node').register({
  transpileOnly: true,
  project: path.join(__dirname, '..', 'tsconfig.json')
});

const { ChatGPTBrowserController, classifyChatGptDomSignals } = require('../src/engine/chatgptBrowser');
const { isLikelyOcrNoiseSegment, detectTranslationIssues } = require('../src/engine/khmerUtils');
const {
  extractJsonPayload,
  validateStructuredReviewOutput,
  ensureCueProtectionFields,
  recordAgentSuggestion,
  applyHumanApproval,
  revertCueToOriginal
} = require('../src/workforce/review-validator');
const { validateTimestampProposal } = require('../src/workforce/timestamp-validator');
const { normalizePoolAccounts } = require('../src/accounts/accounts.service');
const { WorkforceService } = require('../src/workforce/workforce.service');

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
