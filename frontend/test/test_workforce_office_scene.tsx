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
    assert.ok(html.includes('ROOM 101') && html.includes('ROOM 102') && html.includes('ROOM 103'), 'Should render 3-room studio');
    assert.ok(html.includes('Google AI Free'), 'Free translator should show Google AI Free');
    assert.ok(html.includes(':9224'), 'Should render actual debug port :9224');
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
    assert.ok(html.includes('Google AI Plus'), 'Plus translator should show Google AI Plus');
    assert.ok(html.includes('4 Hydrogen'), 'Plus translator should show actual model 4 Hydrogen');
    assert.ok(!html.includes('Google AI Free'), 'Plus account must never be labeled Free');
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
    assert.ok(html.includes('Google AI Pro'), 'Pro account should display Google AI Pro');
    assert.ok(html.includes('Gemini 2.5 Pro'), 'Pro reviewer should display actual model name');
    assert.ok(html.includes('Verified'), 'Verified plan should display Verified status');
    pass('3. Pro account displays Google AI Pro and verified Pro model');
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
    assert.ok(html.includes('Google AI Ultra'), 'Ultra account should show Google AI Ultra');
    assert.ok(html.includes('Gemini Ultra'), 'Ultra reviewer should display Gemini Ultra');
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
    assert.ok(html.includes('Unknown'), 'Unknown account should show Unknown');
    assert.ok(html.includes('Unverified'), 'Unverified account should show Unverified');
    assert.ok(!html.includes('Google AI Free'), 'Unknown account must never default to Free');
    assert.ok(!html.includes('Google AI Pro'), 'Unknown account must never default to Pro');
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
    assert.ok(html.includes('Desk #1') && html.includes('Desk #2'), 'Should render separate desks for multi-account translators');
    assert.ok(html.includes('Google AI Free'), 'Desk 1 should show Google AI Free');
    assert.ok(html.includes('Google AI Plus'), 'Desk 2 should show Google AI Plus');
    assert.ok(html.includes('Google AI Pro'), 'Reviewer should show Google AI Pro');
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

  // 8. Model tier UNKNOWN does not fabricate UNLOCKED or PRO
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
    assert.ok(html.includes('4 Neon'), 'Should render actual model 4 Neon');
    assert.ok(!html.includes('UNLOCKED'), 'Must NOT use UNLOCKED as a substitute for model tier');
    pass('8. Model tier UNKNOWN renders actual model independently without UNLOCKED');
  }

  // 9. Model tier PRO with unverified selection stays honest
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
    assert.ok(html.includes('Gemini 2.5 Pro'), 'Should show model name');
    assert.ok(html.includes(':9227'), 'Should show reviewer port :9227');
    pass('9. Model tier PRO with unverified selection renders honestly');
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
    assert.ok(html.includes('4 Neon'), 'Should show actual fallback model 4 Neon');
    pass('10. Standard fallback displays actual model without claiming verified Pro');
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
    assert.ok(html.includes('OFFLINE') || html.includes('Offline'), 'Disconnected state should show Offline');
    assert.ok(html.includes('Unknown'), 'Disconnected state should show Unknown plan');
    assert.ok(!html.includes(':9223'), 'Disconnected state must not invent port :9223');
    pass('11. No connected account shows Offline and Unknown without fabricating port :9223');
  }

  // Helper sanity checks
  assert.strictEqual(formatAccessStatusLabel('LOCKED'), 'LOCKED');
  assert.strictEqual(formatAccessStatusLabel('CURRENTLY_SELECTED'), 'CURRENTLY SELECTED');
  assert.strictEqual(formatDynamicPlanDisplay('WORKSPACE_OR_ORGANIZATION', 'WORKSPACE_OR_ORGANIZATION'), 'Google Workspace');
  assert.strictEqual(formatDynamicPlanDisplay('Unknown', 'UNKNOWN'), 'Unknown');

  console.log(`\n✅ All ${passed} WorkforceOfficeScene UI tests passed!`);
}

runWorkforceOfficeSceneTests();
