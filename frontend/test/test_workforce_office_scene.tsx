import assert from 'assert';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  WorkforceOfficeScene,
  formatAccessStatusLabel,
  formatDynamicPlanDisplay
} from '../src/components/studio/WorkforceOfficeScene';
import {
  EmployeeCardData,
  TranslatorPoolMemberData
} from '../src/components/studio/StudioWorkforcePanel';

function makeEmployee(overrides?: Partial<EmployeeCardData>): EmployeeCardData {
  return {
    workerId: 'gemini_translator',
    name: 'Gemini Translator',
    role: 'Translator',
    configuredModel: 'auto',
    actualModel: 'auto',
    actualModelName: 'Auto',
    modelTier: 'STANDARD',
    verificationSource: 'LIVE',
    verifiedAt: '2026-12-15T06:00:00.000Z',
    isExplicitFallback: false,
    connectionStatus: 'connected',
    status: 'IDLE',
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
    unavailableReason: null,
    ...overrides
  };
}

function makePoolMember(overrides?: Partial<TranslatorPoolMemberData>): TranslatorPoolMemberData {
  return {
    accountId: 'acc_1',
    workerName: 'Gemini Translator #1',
    emailMasked: 'fr***@gmail.com',
    debugPort: 9224,
    plan: 'FREE',
    planLabel: 'Free',
    planVerified: true,
    actualModel: 'auto',
    actualModelName: 'Auto',
    modelTier: 'STANDARD',
    verificationSource: 'LIVE',
    connectionStatus: 'connected',
    status: 'IDLE',
    currentTask: null,
    currentBatchIndex: null,
    totalBatches: 0,
    progress: 0,
    completedCount: 0,
    failedCount: 0,
    lastActivity: '2026-12-15T06:00:00.000Z',
    lastError: null,
    ...overrides
  };
}

function runWorkforceOfficeSceneTests() {
  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  ✔ ${msg}`);
  };

  console.log('\n[WorkforceOfficeScene UI Tests]');

  // 1. Free account
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee({ modelTier: 'STANDARD', verificationSource: 'LIVE' }),
        translatorWorkers: [makePoolMember({ plan: 'FREE', planLabel: 'Free', debugPort: 9224 })],
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: null,
          actualModelName: null,
          modelTier: 'UNKNOWN',
          connectionStatus: 'unavailable',
          status: 'UNAVAILABLE'
        }),
        reviewerEmail: 'fr***@gmail.com',
        reviewerDebugPort: 9224,
        reviewerPlanLabel: 'Free',
        reviewerPlanVerified: true,
        reviewerModelAccessStatus: 'UNAVAILABLE'
      })
    );
    assert.ok(html.includes('Translator · Google AI Free'), 'Free translator should show Google AI Free');
    assert.ok(html.includes('Plan: Google AI Free'), 'Free account should display Plan: Google AI Free');
    assert.ok(!html.includes('Free · Auto'), 'Should not render legacy hardcoded Free · Auto string');
    pass('1. Free account displays Google AI Free without hardcoded Free · Auto');
  }

  // 2. Plus account
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee({ actualModel: '4-hydrogen', actualModelName: '4 Hydrogen' }),
        translatorWorkers: [
          makePoolMember({
            accountId: 'acc_plus',
            emailMasked: 'pl***@gmail.com',
            debugPort: 9226,
            plan: 'GOOGLE_AI_PLUS',
            planLabel: 'Google AI Plus',
            actualModel: '4-hydrogen',
            actualModelName: '4 Hydrogen'
          })
        ],
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: null,
          actualModelName: null,
          modelTier: 'UNKNOWN',
          status: 'UNAVAILABLE',
          connectionStatus: 'unavailable'
        }),
        reviewerEmail: 'pl***@gmail.com',
        reviewerDebugPort: 9226,
        reviewerPlanLabel: 'Google AI Plus',
        reviewerPlanVerified: true,
        reviewerModelAccessStatus: 'UNAVAILABLE'
      })
    );
    assert.ok(html.includes('Translator · Google AI Plus'), 'Plus translator should show Google AI Plus');
    assert.ok(html.includes('Plan: Google AI Plus'), 'Plus account should show Plan: Google AI Plus');
    assert.ok(!html.includes('Translator · Google AI Free'), 'Plus account must never be labeled Free');
    pass('2. Plus account displays Google AI Plus independently');
  }

  // 3. Pro account
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee(),
        translatorWorkers: [
          makePoolMember({
            plan: 'GOOGLE_AI_PRO',
            planLabel: 'Google AI Pro',
            debugPort: 9228,
            emailMasked: 'pr***@gmail.com'
          })
        ],
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: 'gemini-2.5-pro',
          actualModelName: 'Gemini 2.5 Pro',
          modelTier: 'PRO',
          verificationSource: 'LIVE',
          connectionStatus: 'connected',
          status: 'IDLE'
        }),
        reviewerEmail: 'pr***@gmail.com',
        reviewerDebugPort: 9228,
        reviewerPlanLabel: 'Google AI Pro',
        reviewerPlanVerified: true,
        reviewerModelAccessStatus: 'CURRENTLY_SELECTED'
      })
    );
    assert.ok(html.includes('Translator · Google AI Pro'), 'Pro translator should display Google AI Pro');
    assert.ok(html.includes('Plan: Google AI Pro'), 'Pro account should display Plan: Google AI Pro');
    assert.ok(html.includes('Tier: PRO'), 'Verified Pro model should show Tier: PRO');
    assert.ok(html.includes('Access: CURRENTLY SELECTED'), 'Should display Access: CURRENTLY SELECTED');
    pass('3. Pro account displays Google AI Pro, Tier: PRO, and Access: CURRENTLY SELECTED');
  }

  // 4. Ultra account
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee(),
        translatorWorkers: [
          makePoolMember({
            plan: 'GOOGLE_AI_ULTRA',
            planLabel: 'Google AI Ultra',
            debugPort: 9230,
            emailMasked: 'ul***@gmail.com'
          })
        ],
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: 'gemini-ultra',
          actualModelName: 'Gemini Ultra',
          modelTier: 'PRO',
          verificationSource: 'LIVE',
          connectionStatus: 'connected',
          status: 'IDLE'
        }),
        reviewerEmail: 'ul***@gmail.com',
        reviewerDebugPort: 9230,
        reviewerPlanLabel: 'Google AI Ultra',
        reviewerPlanVerified: true,
        reviewerModelAccessStatus: 'SELECTION_VERIFIED'
      })
    );
    assert.ok(html.includes('Translator · Google AI Ultra'), 'Ultra translator should show Google AI Ultra');
    assert.ok(html.includes('Plan: Google AI Ultra'), 'Ultra account should show Plan: Google AI Ultra');
    assert.ok(html.includes('Access: SELECTION VERIFIED'), 'Should display Access: SELECTION VERIFIED');
    pass('4. Ultra account displays Google AI Ultra');
  }

  // 5. Unknown account
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee({ modelTier: 'UNKNOWN', verificationSource: 'UNVERIFIED' }),
        translatorWorkers: [
          makePoolMember({
            plan: 'UNKNOWN',
            planLabel: 'Unknown',
            planVerified: false,
            modelTier: 'UNKNOWN',
            verificationSource: 'UNVERIFIED',
            debugPort: 9231,
            emailMasked: 'un***@gmail.com'
          })
        ],
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: null,
          actualModelName: null,
          modelTier: 'UNKNOWN',
          verificationSource: 'UNVERIFIED',
          connectionStatus: 'unavailable',
          status: 'UNAVAILABLE'
        }),
        reviewerEmail: 'un***@gmail.com',
        reviewerDebugPort: 9231,
        reviewerPlanLabel: 'Unknown',
        reviewerPlanVerified: false,
        reviewerModelAccessStatus: 'UNAVAILABLE'
      })
    );
    assert.ok(html.includes('Translator · Unknown'), 'Unknown account translator should show Translator · Unknown');
    assert.ok(html.includes('Plan: Unknown'), 'Unknown account should show Plan: Unknown');
    assert.ok(html.includes('Tier: UNKNOWN'), 'Unknown model tier must render Tier: UNKNOWN');
    assert.ok(!html.includes('Google AI Free'), 'Unknown account must never default to Free');
    pass('5. Unknown account remains Unknown and never defaults to Free or Pro');
  }

  // 6. Multiple accounts with different plans
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee(),
        translatorWorkers: [
          makePoolMember({
            accountId: 'acc_free',
            workerName: 'Gemini Translator #1',
            emailMasked: 'a***@gmail.com',
            debugPort: 9224,
            plan: 'FREE',
            planLabel: 'Free'
          }),
          makePoolMember({
            accountId: 'acc_plus',
            workerName: 'Gemini Translator #2',
            emailMasked: 'b***@gmail.com',
            debugPort: 9229,
            plan: 'GOOGLE_AI_PLUS',
            planLabel: 'Google AI Plus'
          })
        ],
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: '4-neon',
          actualModelName: '4 Neon',
          modelTier: 'UNKNOWN',
          verificationSource: 'LIVE',
          connectionStatus: 'connected',
          status: 'IDLE'
        }),
        reviewerEmail: 'pro***@gmail.com',
        reviewerDebugPort: 9240,
        reviewerPlanLabel: 'Google AI Pro',
        reviewerPlanVerified: true,
        reviewerModelAccessStatus: 'AVAILABLE'
      })
    );
    assert.ok(
      html.includes('2 Translators (Google AI Free + Google AI Plus)'),
      'Multi-account strip should summarize each distinct connected translator plan'
    );
    assert.ok(html.includes('Translator · Google AI Free'), 'Card 1 should show Google AI Free');
    assert.ok(html.includes('Translator · Google AI Plus'), 'Card 2 should show Google AI Plus');
    assert.ok(html.includes(':9224') && html.includes(':9229') && html.includes(':9240'), 'Each account should display its own debugPort');
    assert.ok(!html.includes('Free · Auto'), 'Must not hardcode Free · Auto');
    pass('6. Multiple accounts with different plans display each account plan and port independently');
  }

  // 7. Reviewer account with a different debug port (NOT 9223)
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee(),
        translatorWorkers: [makePoolMember({ debugPort: 9301, emailMasked: 'tr***@gmail.com' })],
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: '4-neon',
          actualModelName: '4 Neon',
          modelTier: 'UNKNOWN',
          verificationSource: 'LIVE',
          connectionStatus: 'connected',
          status: 'IDLE'
        }),
        reviewerEmail: 'rev***@gmail.com',
        reviewerDebugPort: 9331,
        reviewerPlanLabel: 'Google AI Pro',
        reviewerPlanVerified: true,
        reviewerModelAccessStatus: 'SELECTION_VERIFIED'
      })
    );
    assert.ok(html.includes(':9331'), 'Reviewer card must render actual account debugPort :9331');
    assert.ok(!html.includes(':9223'), 'Reviewer card must NOT contain hardcoded :9223');
    assert.ok(html.includes('rev***@gmail.com'), 'Reviewer card must display reviewer account email');
    pass('7. Reviewer account with custom debugPort :9331 renders actual port without :9223');
  }

  // 8. Model tier UNKNOWN but access AVAILABLE (must not use UNLOCKED)
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee(),
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: '4-neon',
          actualModelName: '4 Neon',
          modelTier: 'UNKNOWN',
          verificationSource: 'LIVE',
          connectionStatus: 'connected',
          status: 'IDLE'
        }),
        reviewerEmail: 'rev***@gmail.com',
        reviewerDebugPort: 9223,
        reviewerPlanLabel: 'Google AI Pro',
        reviewerPlanVerified: true,
        reviewerModelAccessStatus: 'AVAILABLE'
      })
    );
    assert.ok(html.includes('Tier: UNKNOWN'), 'Should render Tier: UNKNOWN independently');
    assert.ok(html.includes('Access: AVAILABLE'), 'Should render Access: AVAILABLE independently');
    assert.ok(!html.includes('UNLOCKED'), 'Must NOT use UNLOCKED as a substitute for model tier');
    assert.ok(html.includes('2. Reviewer (4 Neon)'), 'Unverified reviewer model must not be labeled Pro Reviewer in pipeline strip');
    pass('8. Model tier UNKNOWN with access AVAILABLE renders independently without UNLOCKED');
  }

  // 9. Model tier PRO with selection not verified
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee(),
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: 'gemini-2.5-pro',
          actualModelName: 'Gemini 2.5 Pro',
          modelTier: 'PRO',
          verificationSource: 'UNVERIFIED',
          connectionStatus: 'connected',
          status: 'IDLE'
        }),
        reviewerEmail: 'rev***@gmail.com',
        reviewerDebugPort: 9227,
        reviewerPlanLabel: 'Google AI Pro',
        reviewerPlanVerified: true,
        reviewerModelAccessStatus: 'AVAILABLE'
      })
    );
    assert.ok(html.includes('Tier: PRO'), 'Should show Tier: PRO');
    assert.ok(html.includes('Access: AVAILABLE'), 'Unverified selection should show Access: AVAILABLE');
    assert.ok(html.includes('UNVERIFIED'), 'Should show UNVERIFIED badge');
    assert.ok(!html.includes('2. Pro Reviewer (Gemini 2.5 Pro)'), 'Unverified PRO selection must not claim verified Pro Reviewer in strip');
    pass('9. Model tier PRO with unverified selection shows Access: AVAILABLE and UNVERIFIED');
  }

  // 10. Standard fallback
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee(),
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: '4-neon',
          actualModelName: '4 Neon',
          modelTier: 'UNKNOWN',
          verificationSource: 'LIVE',
          isExplicitFallback: true,
          connectionStatus: 'connected',
          status: 'IDLE'
        }),
        reviewerEmail: 'rev***@gmail.com',
        reviewerDebugPort: 9223,
        reviewerPlanLabel: 'Google AI Pro',
        reviewerPlanVerified: true,
        reviewerModelAccessStatus: 'SELECTION_VERIFIED'
      })
    );
    assert.ok(html.includes('STANDARD FALLBACK'), 'Should show STANDARD FALLBACK badge prominently');
    assert.ok(html.includes('2. Reviewer (Standard Fallback) (4 Neon)'), 'Pipeline strip should label fallback honestly');
    assert.ok(html.includes('Tier: UNKNOWN'), 'Fallback must not be promoted to Tier: PRO');
    pass('10. Standard fallback is clearly labeled STANDARD FALLBACK without claiming Pro');
  }

  // 11. No connected account
  {
    const html = renderToStaticMarkup(
      React.createElement(WorkforceOfficeScene, {
        translator: makeEmployee({
          actualModel: null,
          actualModelName: null,
          modelTier: 'UNKNOWN',
          verificationSource: 'UNVERIFIED',
          connectionStatus: 'disconnected',
          status: 'IDLE'
        }),
        translatorWorkers: [],
        reviewer: makeEmployee({
          workerId: 'gemini_pro_reviewer',
          name: 'Gemini Pro Reviewer',
          role: 'Senior QA Reviewer',
          actualModel: null,
          actualModelName: null,
          modelTier: 'UNKNOWN',
          verificationSource: 'UNVERIFIED',
          connectionStatus: 'unavailable',
          status: 'UNAVAILABLE'
        }),
        reviewerEmail: null,
        reviewerDebugPort: null,
        reviewerPlanLabel: null,
        reviewerPlanVerified: false,
        reviewerModelAccessStatus: 'UNAVAILABLE'
      })
    );
    assert.ok(html.includes('No account connected'), 'Disconnected state should show No account connected');
    assert.ok(html.includes('Translator · No Account'), 'Strip should show Translator · No Account');
    assert.ok(html.includes('Plan: Unknown'), 'Disconnected state should show Plan: Unknown');
    assert.ok(html.includes('Access: UNAVAILABLE'), 'Disconnected state should show Access: UNAVAILABLE');
    assert.ok(!html.includes(':9223'), 'Disconnected state must not invent port :9223');
    pass('11. No connected account shows No account connected, Plan: Unknown, and Access: UNAVAILABLE');
  }

  // Helper sanity checks
  assert.strictEqual(formatAccessStatusLabel('LOCKED'), 'LOCKED');
  assert.strictEqual(formatAccessStatusLabel('CURRENTLY_SELECTED'), 'CURRENTLY SELECTED');
  assert.strictEqual(formatDynamicPlanDisplay('WORKSPACE_OR_ORGANIZATION', 'WORKSPACE_OR_ORGANIZATION'), 'Google Workspace / Org');

  console.log(`\n✅ All ${passed} WorkforceOfficeScene UI tests passed!`);
}

runWorkforceOfficeSceneTests();
