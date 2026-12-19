import assert from 'assert';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  StudioWorkforcePanel,
  WorkforceSnapshotData,
  getStatusBadgeClasses,
  getTierBadgeClasses,
  getVerificationBadgeClasses
} from '../src/components/studio/StudioWorkforcePanel';

function noop() {}

function makeSnapshot(overrides?: Partial<WorkforceSnapshotData>): WorkforceSnapshotData {
  return {
    employees: {
      gemini_translator: {
        workerId: 'gemini_translator',
        name: 'Gemini Translator',
        role: 'Translator',
        configuredModel: '4-hydrogen',
        actualModel: '4-hydrogen',
        actualModelName: '4 Hydrogen',
        modelTier: 'STANDARD',
        verificationSource: 'LIVE',
        verifiedAt: '2026-12-15T06:00:00.000Z',
        isExplicitFallback: false,
        requestedModel: '4-hydrogen',
        observedModel: '4-hydrogen',
        configWarning: null,
        connectionStatus: 'connected',
        status: 'IDLE',
        currentTask: null,
        currentJobId: null,
        currentBatchIndex: null,
        totalBatches: 0,
        progress: 0,
        completedCount: 12,
        failedCount: 0,
        approvedLines: 0,
        rejectedLines: 0,
        correctedLines: 0,
        timestampIssuesFound: 0,
        lastActivity: '2026-12-15T06:00:00.000Z',
        lastError: null,
        unavailableReason: null
      },
      gemini_pro_reviewer: {
        workerId: 'gemini_pro_reviewer',
        name: 'Gemini Pro Reviewer',
        role: 'Senior QA Reviewer',
        configuredModel: '4-carbon',
        actualModel: null,
        actualModelName: null,
        modelTier: 'UNKNOWN',
        verificationSource: 'LIVE',
        verifiedAt: '2026-12-15T06:00:00.000Z',
        isExplicitFallback: false,
        requestedModel: null,
        observedModel: null,
        configWarning: 'Saved reviewer model "4-carbon" is no longer available in the live Gemini session.',
        connectionStatus: 'unavailable',
        status: 'UNAVAILABLE',
        currentTask: null,
        currentJobId: null,
        currentBatchIndex: null,
        totalBatches: 0,
        progress: 0,
        completedCount: 0,
        failedCount: 0,
        approvedLines: 0,
        rejectedLines: 0,
        correctedLines: 0,
        timestampIssuesFound: 0,
        lastActivity: '2026-12-15T06:00:00.000Z',
        lastError: null,
        unavailableReason: 'No verified Gemini Pro model is available in the connected session.'
      }
    },
    modelConfig: {
      translatorModel: '4-hydrogen',
      reviewerModel: '4-carbon',
      explicitFallbackModel: null
    },
    discoveredModels: [
      {
        value: '4-hydrogen',
        name: '4 Hydrogen',
        label: '4 Hydrogen (Everyday help)',
        tier: 'STANDARD',
        isPro: false,
        verificationSource: 'LIVE'
      },
      {
        value: '4-neon',
        name: '4 Neon',
        label: '4 Neon (Deeper analysis)',
        badge: 'NEW',
        tier: 'UNKNOWN',
        isPro: false,
        verificationSource: 'LIVE'
      }
    ],
    fallbackSuggestions: [],
    modelDiscoverySource: 'live',
    lastVerifiedAt: '2026-12-15T06:00:00.000Z',
    configWarnings: ['Saved reviewer model "4-carbon" is no longer available in the live Gemini session.'],
    activeJobId: null,
    jobs: {},
    activityLog: [],
    ...overrides
  };
}

function runFrontendTests() {
  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  ✔ ${msg}`);
  };

  console.log('\n[Frontend UI] Running StudioWorkforcePanel Tests...');

  // 1. Visual state helper colors
  assert.ok(getStatusBadgeClasses('IDLE', { isConnectedAndVerified: true }).pill.includes('emerald'), 'Green for connected & verified');
  assert.ok(getStatusBadgeClasses('WORKING').pill.includes('blue'), 'Blue for working');
  assert.ok(getStatusBadgeClasses('REVIEWING', { isVerifiedPro: true }).pill.includes('purple'), 'Purple for verified Pro reviewer');
  assert.ok(getStatusBadgeClasses('IDLE', { isFallbackOrUnverified: true }).pill.includes('amber'), 'Amber for fallback/unverified');
  assert.ok(getStatusBadgeClasses('UNAVAILABLE').pill.includes('red'), 'Red for unavailable');
  assert.ok(getStatusBadgeClasses('ERROR').pill.includes('red'), 'Red for error');
  assert.ok(getStatusBadgeClasses('IDLE').pill.includes('zinc'), 'Gray for idle');
  assert.ok(getTierBadgeClasses('PRO').includes('purple'));
  assert.ok(getTierBadgeClasses('UNKNOWN').includes('amber'));
  assert.ok(getVerificationBadgeClasses('LIVE').includes('emerald'));
  assert.ok(getVerificationBadgeClasses('CACHE').includes('blue'));
  assert.ok(getVerificationBadgeClasses('UNVERIFIED').includes('amber'));
  pass('Visual state helpers map Green/Blue/Purple/Amber/Red/Gray correctly');

  // 2. Render panel with Hydrogen (STANDARD/LIVE) and Reviewer UNAVAILABLE + stale 4-carbon warning
  const htmlUnavail = renderToStaticMarkup(
    React.createElement(StudioWorkforcePanel, {
      snapshot: makeSnapshot(),
      currentJobId: null,
      cuesCount: 0,
      jobRunning: false,
      busy: false,
      onClose: noop,
      onVerifyModels: noop,
      onUpdateConfig: noop,
      onStartPipeline: noop,
      onStartVideoTranslate: noop,
      onRunReviewerOnly: noop,
      onRetryFailed: noop,
      onCancelPipeline: noop,
      onFinding: noop, onApproveProposal: noop,
      onRejectProposal: noop
    })
  );

  for (const room of ['101','102','103']) assert.ok(htmlUnavail.includes('Room '+room));
  assert.ok(htmlUnavail.includes('4 Hydrogen'), 'Translator card must display actual model name 4 Hydrogen');
  assert.ok(htmlUnavail.includes('STANDARD'), 'Translator card must display STANDARD tier');
  assert.ok(htmlUnavail.includes('LIVE'), 'Cards must display LIVE verification source');
  assert.ok(htmlUnavail.includes('UNAVAILABLE'), 'Reviewer card must display UNAVAILABLE when Pro is missing');
  assert.ok(htmlUnavail.includes('4-carbon'), 'Stale reviewer config warning must be visible');
  assert.ok(htmlUnavail.includes('Verify Models'), 'Verify Models button must be rendered');
  assert.ok(htmlUnavail.includes('Model Configuration'), 'Optional Model Configuration header must be rendered');
  assert.ok(!htmlUnavail.includes('data-testid="reviewer-fallback-badge"'), 'Must not show active STANDARD FALLBACK badge when disabled');
  pass('UI displays actual model, tier, verification source, stale warning, and optional configuration controls');

  // 3. Render panel with Explicit Standard Fallback (4 Neon)
  const snapFallback = makeSnapshot();
  snapFallback.employees.gemini_pro_reviewer = {
    ...snapFallback.employees.gemini_pro_reviewer,
    status: 'IDLE',
    connectionStatus: 'connected',
    actualModel: '4-neon',
    actualModelName: '4 Neon',
    modelTier: 'UNKNOWN',
    isExplicitFallback: true,
    unavailableReason: 'STANDARD FALLBACK: No verified Gemini Pro model is exposed. Using user-selected fallback "4 Neon" (tier: UNKNOWN).'
  };
  snapFallback.modelConfig.explicitFallbackModel = '4-neon';

  const htmlFallback = renderToStaticMarkup(
    React.createElement(StudioWorkforcePanel, {
      snapshot: snapFallback,
      currentJobId: null,
      cuesCount: 0,
      jobRunning: false,
      busy: false,
      onClose: noop,
      onVerifyModels: noop,
      onUpdateConfig: noop,
      onStartPipeline: noop,
      onStartVideoTranslate: noop,
      onRunReviewerOnly: noop,
      onRetryFailed: noop,
      onCancelPipeline: noop,
      onFinding: noop, onApproveProposal: noop,
      onRejectProposal: noop
    })
  );

  assert.ok(htmlFallback.includes('STANDARD FALLBACK'), 'Explicit fallback must prominently display STANDARD FALLBACK');
  assert.ok(htmlFallback.includes('4 Neon'), 'Explicit fallback must display actual model name 4 Neon');
  assert.ok(htmlFallback.includes('not verified Gemini Pro'), 'Explicit fallback must clarify it is not verified Gemini Pro');
  pass('UI prominently marks explicit fallback as STANDARD FALLBACK with actual model name');

  // 4. Render panel with Verified Pro Reviewer
  const snapPro = makeSnapshot();
  snapPro.employees.gemini_pro_reviewer = {
    ...snapPro.employees.gemini_pro_reviewer,
    status: 'REVIEWING',
    connectionStatus: 'connected',
    actualModel: 'gemini-pro-live',
    actualModelName: 'Gemini Pro Live',
    modelTier: 'PRO',
    verificationSource: 'LIVE',
    isExplicitFallback: false,
    unavailableReason: null,
    configWarning: null
  };
  const htmlPro = renderToStaticMarkup(
    React.createElement(StudioWorkforcePanel, {
      snapshot: snapPro,
      currentJobId: null,
      cuesCount: 5,
      jobRunning: false,
      busy: false,
      onClose: noop,
      onVerifyModels: noop,
      onUpdateConfig: noop,
      onStartPipeline: noop,
      onStartVideoTranslate: noop,
      onRunReviewerOnly: noop,
      onRetryFailed: noop,
      onCancelPipeline: noop,
      onFinding: noop, onApproveProposal: noop,
      onRejectProposal: noop
    })
  );
  assert.ok(htmlPro.includes('Gemini Pro Live'), 'Verified Pro reviewer displays actual model name');
  assert.ok(htmlPro.includes('border-purple-500/45'), 'Verified Pro reviewer uses purple visual state');
  pass('UI displays verified Pro reviewer with purple visual state and PRO tier');

  console.log(`\n✅ ALL ${passed} FRONTEND WORKFORCE UI TESTS PASSED!\n`);
}

runFrontendTests();

import { batchStatus, BatchReviewResults, getBatchBadge } from '../src/components/studio/BatchReviewResults';

const correctedBatch = {
  stage: 'approved', correctedCount: 1,
  geminiReview: {status: 'completed', approved: 3, corrected: 1, retries: 2},
  chatgptReview: {status: 'failed', retries: 1, error: 'Invalid scores'}
} as const;
assert.equal(getBatchBadge(batchStatus(correctedBatch)).label, 'Failed');
assert.equal(getBatchBadge(batchStatus({...correctedBatch, chatgptReview: undefined})).label, 'AI Corrected');
assert.equal(getBatchBadge(batchStatus({stage: 'changes_requested', correctedCount: 1})).label, 'Needs Human Review');
const reviewMarkup = renderToStaticMarkup(<BatchReviewResults batch={correctedBatch} />);
assert.match(reviewMarkup, /Gemini.*3 approved · 1 corrected.*2 retry requests/);
assert.match(reviewMarkup, /ChatGPT.*Failed.*Invalid scores/);

const failedMarkup = renderToStaticMarkup(<BatchReviewResults batch={{
  stage:'failed', correctedCount:0, geminiReview:{status:'failed', retries:0},
  lastError:'Strict JSON validation rejected Gemini Pro batch 18 (invalid_schema: Unexpected review field "correction" on subtitle #283)'
}}/>);
assert.match(failedMarkup, /Batch #18.*unsupported correction format.*Resume unfinished/);
assert.match(failedMarkup, /<details.*subtitle #283.*<\/details>/);


import {canResumeBatch,canResumeReview} from '../src/components/studio/BatchReviewResults';
import {ChangedText} from '../src/components/studio/ReviewChanges';
assert.equal(canResumeBatch({...correctedBatch,chatgptReview:{status:'running',retries:0}}),true);
assert.equal(canResumeBatch({stage:'translation_completed',correctedCount:0}),true);
assert.equal(canResumeBatch({stage:'changes_requested',correctedCount:0}),false);
assert.equal(canResumeBatch({stage:'approved',correctedCount:1}),false);
const interrupted = {approvalStatus:'pending',workflowStage:'PARTIAL',
  batches:[{stage:'approved',correctedCount:0,geminiReview:{status:'completed' as const,retries:0}}]};
assert.equal(canResumeReview(interrupted),true);
assert.equal(canResumeReview({...interrupted,approvalStatus:'approved'}),false);
const delta=renderToStaticMarkup(<ChangedText draft="សួស្តី បង" text="សួស្តី ប្អូន"/>);
assert.match(delta, /សួស្តី .*<mark[^>]*>ប្អូន<\/mark>/);
