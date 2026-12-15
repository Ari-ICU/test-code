import 'reflect-metadata';
import * as assert from 'assert';
import { WsHubService } from '../src/events/ws-hub.service';
import {
  DetectionProbe,
  GeminiAccountDetectionService
} from '../src/workforce/gemini-account-detection.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { classifyAccountPlanFromDom, maskEmailAddress } = require('../src/engine/geminiBrowser');

function makeProbe(overrides: Partial<DetectionProbe>): DetectionProbe {
  return {
    getAccountSubscriptionInfo: async (accountId = 'acc_primary') => ({
      accountId,
      signedIn: true,
      sessionExpired: false,
      emailMasked: 'u***@gmail.com',
      accountKey: 'user@gmail.com',
      plan: 'UNKNOWN',
      planVerified: false,
      verificationSource: 'none',
      visibleEvidence: 'No visible subscription indicator',
      lastCheckedAt: new Date().toISOString()
    }),
    getAvailableModels: async () => ({
      models: [{ value: 'auto', name: 'Auto', label: 'Auto', availability: 'AVAILABLE', locked: false }],
      allModels: [{ value: 'auto', name: 'Auto', label: 'Auto', availability: 'AVAILABLE', locked: false }],
      currentModel: 'auto',
      source: 'live',
      verifiedAt: new Date().toISOString()
    }),
    switchModel: async (m) => ({
      success: true,
      verified: true,
      model: m,
      observedModel: m,
      observedLabel: m
    }),
    ...overrides
  };
}

async function runAccountDetectionTests() {
  const wsHub = new WsHubService();
  const capturedEvents: Array<{ type: string; payload: any }> = [];
  const origBroadcast = wsHub.broadcast.bind(wsHub);
  wsHub.broadcast = (type: string, payload: any) => {
    capturedEvents.push({ type, payload });
    origBroadcast(type, payload);
  };

  // Pass a dummy BrowserService since every test injects a mocked DetectionProbe
  const service = new GeminiAccountDetectionService({} as any, wsHub);

  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  ✔ [${passed}/17] ${msg}`);
  };

  console.log('\n[Account Detection QA] Running 17 Automatic Gemini Account & Model Detection Tests...');

  // 1. Free account detection
  const freeDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: true,
    upgradeButtonText: 'Upgrade',
    tierLabel: ''
  });
  assert.strictEqual(freeDom.plan, 'FREE');
  assert.strictEqual(freeDom.planVerified, true);
  assert.strictEqual(maskEmailAddress('thoeurn.ratha@gmail.com'), 'th***@gmail.com');
  pass('Free account detection from visible Upgrade prompt');

  // 2. Google AI Plus detection
  const plusDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: false,
    tierLabel: 'Google AI Plus'
  });
  assert.strictEqual(plusDom.plan, 'GOOGLE_AI_PLUS');
  assert.strictEqual(plusDom.planVerified, true);
  pass('Google AI Plus detection from visible tier badge');

  // 3. Google AI Pro detection
  const proDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: false,
    tierLabel: 'Pro'
  });
  assert.strictEqual(proDom.plan, 'GOOGLE_AI_PRO');
  assert.strictEqual(proDom.planVerified, true);
  pass('Google AI Pro detection from visible Pro tier label');

  // 4. Google AI Ultra detection
  const ultraDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: false,
    tierLabel: 'Google AI Ultra'
  });
  assert.strictEqual(ultraDom.plan, 'GOOGLE_AI_ULTRA');
  assert.strictEqual(ultraDom.planVerified, true);
  pass('Google AI Ultra detection from visible Ultra tier label');

  // 5. Unknown subscription (no visible evidence)
  const unknownDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: false,
    tierLabel: ''
  });
  assert.strictEqual(unknownDom.plan, 'UNKNOWN');
  assert.strictEqual(unknownDom.planVerified, false);
  pass('Unknown subscription when visible plan evidence is missing');

  // 6. Multiple signed-in Google accounts distinguished cleanly
  const accA = await service.detect({
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async () => ({
        accountId: 'acc_primary',
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'pr***@gmail.com',
        accountKey: 'pro.user@gmail.com',
        plan: 'GOOGLE_AI_PRO',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      })
    })
  });
  const accB = await service.detect({
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async () => ({
        accountId: 'acc_secondary',
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'fr***@gmail.com',
        accountKey: 'free.user@gmail.com',
        plan: 'FREE',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      })
    })
  });
  assert.notStrictEqual(accA.account.emailMasked, accB.account.emailMasked);
  assert.strictEqual(accA.account.plan, 'GOOGLE_AI_PRO');
  assert.strictEqual(accB.account.plan, 'FREE');
  pass('Multiple signed-in Google accounts distinguished independently');

  // 7. Model picker with Hydrogen, Neon, and locked Carbon on Pro account
  const proHydrogenNeonCarbon = await service.detect({
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async () => ({
        accountId: 'acc_primary',
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'th***@gmail.com',
        accountKey: 'thoeurn.ratha.kh@gmail.com',
        plan: 'GOOGLE_AI_PRO',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      }),
      getAvailableModels: async () => ({
        models: [
          { value: 'auto', name: 'Auto', description: 'Adapts to your needs', locked: false },
          { value: '4-hydrogen', name: '4 Hydrogen', description: 'Everyday help', locked: false },
          { value: '4-neon', name: '4 Neon', description: 'Deeper analysis', locked: false }
        ],
        allModels: [
          { value: 'auto', name: 'Auto', description: 'Adapts to your needs', locked: false },
          { value: '4-hydrogen', name: '4 Hydrogen', description: 'Everyday help', locked: false },
          { value: '4-neon', name: '4 Neon', description: 'Deeper analysis', locked: false },
          { value: '4-carbon', name: '4 Carbon', description: 'Code & complex work', locked: true }
        ],
        currentModel: '4-neon',
        source: 'live'
      })
    })
  });
  assert.strictEqual(proHydrogenNeonCarbon.status, 'READY');
  assert.strictEqual(proHydrogenNeonCarbon.account.plan, 'GOOGLE_AI_PRO');
  assert.strictEqual(proHydrogenNeonCarbon.models.discovered.length, 4);
  assert.strictEqual(proHydrogenNeonCarbon.models.verifiedSelectable.length, 3);
  assert.strictEqual(proHydrogenNeonCarbon.recommended.translatorModel, 'auto');
  assert.strictEqual(proHydrogenNeonCarbon.recommended.reviewerModel, '4-neon');
  assert.strictEqual(proHydrogenNeonCarbon.recommended.reviewerMode, 'VERIFIED_ADVANCED');
  assert.strictEqual(proHydrogenNeonCarbon.account.plan, 'GOOGLE_AI_PRO', 'Must not promote account to Ultra');
  pass('Model picker with Hydrogen, Neon, and locked Carbon configures Pro account automatically');

  // 8. Different regional model availability (no Hydrogen/Neon/Carbon names)
  const regional = await service.detect({
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async () => ({
        accountId: 'acc_primary',
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'eu***@gmail.com',
        accountKey: 'eu@gmail.com',
        plan: 'GOOGLE_AI_PRO',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      }),
      getAvailableModels: async () => ({
        models: [
          { value: '2.5-flash', name: '2.5 Flash', description: 'Fast everyday help', locked: false },
          { value: '2.5-reasoning', name: '2.5 Reasoning', description: 'Complex tasks', locked: false }
        ],
        currentModel: '2.5-flash',
        source: 'live'
      })
    })
  });
  assert.strictEqual(regional.status, 'READY');
  assert.strictEqual(regional.recommended.translatorModel, '2.5-flash');
  assert.strictEqual(regional.recommended.reviewerModel, '2.5-reasoning');
  pass('Different regional model names detected and assigned without hardcoded name maps');

  // 9. Model name without reliable subscription badge on UNKNOWN plan -> NOT promoted to Pro
  const noBadgeUnknownPlan = await service.detect({
    probeOverride: makeProbe({
      getAvailableModels: async () => ({
        models: [
          { value: '4-hydrogen', name: '4 Hydrogen', locked: false },
          { value: '4-carbon-pro-ultra', name: '4 Carbon Pro Ultra', locked: false }
        ],
        currentModel: '4-hydrogen',
        source: 'live'
      })
    })
  });
  assert.strictEqual(noBadgeUnknownPlan.account.plan, 'UNKNOWN');
  assert.strictEqual(noBadgeUnknownPlan.models.proReviewerCandidates.length, 0);
  assert.strictEqual(noBadgeUnknownPlan.recommended.reviewerMode, 'UNAVAILABLE');
  pass('Model names containing Carbon/Pro/Ultra without reliable badge or plan are NOT promoted to Pro');

  // 10. Model selection failure excludes candidate and marks Reviewer unavailable
  const selectionFail = await service.detect({
    verifySelection: true,
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async () => ({
        accountId: 'acc_primary',
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'th***@gmail.com',
        accountKey: 'th@gmail.com',
        plan: 'GOOGLE_AI_PRO',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      }),
      getAvailableModels: async () => ({
        models: [
          { value: 'auto', name: 'Auto', locked: false, selected: true },
          { value: '4-neon', name: '4 Neon', locked: false, selected: false }
        ],
        currentModel: 'auto',
        source: 'live'
      }),
      switchModel: async () => ({
        success: false,
        verified: false,
        model: '4-neon',
        observedModel: 'auto',
        error: 'Usage limit reached'
      })
    })
  });
  assert.strictEqual(selectionFail.recommended.reviewerMode, 'UNAVAILABLE');
  assert.strictEqual(selectionFail.capabilities.advancedReview, false);
  assert.strictEqual(selectionFail.capabilities.standardTranslation, true);
  pass('Model selection failure safely excludes unselectable model and keeps Translator ready');

  // 11. Expired Gemini session -> UNAVAILABLE
  const expired = await service.detect({
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async () => ({
        accountId: 'acc_primary',
        signedIn: false,
        sessionExpired: true,
        emailMasked: null,
        accountKey: null,
        plan: 'UNKNOWN',
        planVerified: false,
        verificationSource: 'none',
        visibleEvidence: 'Redirected to Google sign-in page',
        lastCheckedAt: new Date().toISOString()
      })
    })
  });
  assert.strictEqual(expired.status, 'UNAVAILABLE');
  assert.strictEqual(expired.account.sessionExpired, true);
  assert.strictEqual(expired.capabilities.standardTranslation, false);
  pass('Expired Gemini session reports UNAVAILABLE cleanly');

  // 12. No advanced reviewer model (Free account with Auto only)
  const freeAutoOnly = await service.detect({
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async () => ({
        accountId: 'acc_free',
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'fr***@gmail.com',
        accountKey: 'free@gmail.com',
        plan: 'FREE',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      }),
      getAvailableModels: async () => ({
        models: [{ value: 'auto', name: 'Auto', locked: false }],
        allModels: [
          { value: 'auto', name: 'Auto', locked: false },
          { value: '4-hydrogen', name: '4 Hydrogen', locked: true },
          { value: '4-neon', name: '4 Neon', locked: true }
        ],
        currentModel: 'auto',
        source: 'live'
      })
    })
  });
  assert.strictEqual(freeAutoOnly.capabilities.advancedReview, false);
  assert.strictEqual(freeAutoOnly.recommended.reviewerMode, 'UNAVAILABLE');
  pass('Free account with no advanced reviewer model reports Reviewer UNAVAILABLE');

  // 13. Automatic standard review fallback labeled honestly as STANDARD_REVIEW_FALLBACK
  const stdFallback = await service.detect({
    autoStandardFallback: true,
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async () => ({
        accountId: 'acc_free',
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'fr***@gmail.com',
        accountKey: 'free@gmail.com',
        plan: 'FREE',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      })
    })
  });
  assert.strictEqual(stdFallback.recommended.reviewerMode, 'STANDARD_REVIEW_FALLBACK');
  assert.strictEqual(stdFallback.recommended.reviewerModel, 'auto');
  assert.ok((stdFallback.recommended.reviewerReason || '').includes('STANDARD REVIEW FALLBACK'));
  assert.strictEqual(stdFallback.capabilities.advancedReview, false);
  pass('Automatic standard review fallback labeled honestly as STANDARD REVIEW FALLBACK');

  // 14. Account changes after startup detected via hasStateChanged
  assert.strictEqual(service.hasStateChanged(freeAutoOnly, proHydrogenNeonCarbon), true);
  assert.strictEqual(service.hasStateChanged(proHydrogenNeonCarbon, proHydrogenNeonCarbon), false);
  pass('Account changes after startup trigger state-change detection');

  // 15. Model availability changes after startup detected via hasStateChanged
  const proReduced = await service.detect({
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async () => ({
        accountId: 'acc_primary',
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'th***@gmail.com',
        accountKey: 'thoeurn.ratha.kh@gmail.com',
        plan: 'GOOGLE_AI_PRO',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      }),
      getAvailableModels: async () => ({
        models: [{ value: 'auto', name: 'Auto', locked: false }],
        currentModel: 'auto',
        source: 'live'
      })
    })
  });
  assert.strictEqual(service.hasStateChanged(proHydrogenNeonCarbon, proReduced), true);
  assert.strictEqual(proReduced.recommended.reviewerMode, 'UNAVAILABLE');
  pass('Model availability changes after startup trigger automatic reconfiguration');

  // 16. Frontend updates from backend detection events (workforce_detection_updated)
  assert.ok(
    capturedEvents.some((e) => e.type === 'workforce_detection_updated' && e.payload?.account?.plan === 'GOOGLE_AI_PRO'),
    'Must publish workforce_detection_updated WebSocket events'
  );
  pass('Backend detection publishes structured workforce_detection_updated WebSocket events');

  // 17. Translator remains operational when Reviewer is unavailable
  assert.strictEqual(freeAutoOnly.capabilities.standardTranslation, true);
  assert.strictEqual(freeAutoOnly.recommended.translatorModel, 'auto');
  assert.strictEqual(freeAutoOnly.status, 'PARTIALLY_READY');
  assert.strictEqual(noBadgeUnknownPlan.capabilities.standardTranslation, true);
  assert.strictEqual(noBadgeUnknownPlan.status, 'PARTIALLY_READY');
  pass('Translator remains fully operational (PARTIALLY_READY) when Reviewer is unavailable or plan is UNKNOWN');

  console.log(`\n✅ ALL ${passed}/17 AUTOMATIC GEMINI ACCOUNT & MODEL DETECTION TESTS PASSED!\n`);
}

runAccountDetectionTests().catch((err) => {
  console.error('\n❌ ACCOUNT DETECTION TEST SUITE FAILED:', err);
  process.exit(1);
});
