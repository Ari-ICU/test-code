import './assert-isolated';
import 'reflect-metadata';
import * as assert from 'assert';
import { WsHubService } from '../src/events/ws-hub.service';
import { createHash } from 'crypto';
import { runInNewContext } from 'node:vm';
import { BrowserService, matchingSavedPlan } from '../src/browser/browser.service';
import { AccountsService } from '../src/accounts/accounts.service';
import {
  DetectionProbe,
  GeminiAccountDetectionService
} from '../src/workforce/gemini-account-detection.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { classifyAccountPlanFromDom, maskEmailAddress } = require('../src/engine/geminiBrowser');

function makeProbe(overrides: Partial<DetectionProbe>): DetectionProbe {
  return {
    getAccountSubscriptionInfo: async (accountId: string) => ({
      accountId,
      signedIn: true,
      sessionExpired: false,
      emailMasked: 'u***@gmail.com',
      accountKey: 'hash_default',
      plan: 'UNKNOWN',
      planVerified: false,
      verificationSource: 'none',
      visibleEvidence: 'No visible subscription indicator',
      lastCheckedAt: new Date().toISOString()
    }),
    getAvailableModels: async (_accountId: string) => ({
      models: [{ value: 'auto', name: 'Auto', label: 'Auto', availability: 'AVAILABLE', locked: false }],
      allModels: [{ value: 'auto', name: 'Auto', label: 'Auto', availability: 'AVAILABLE', locked: false }],
      currentModel: 'auto',
      source: 'live',
      verifiedAt: new Date().toISOString()
    }),
    switchModel: async (_accountId: string, model: string) => ({
      success: true,
      verified: true,
      model,
      observedModel: model,
      observedLabel: model
    }),
    getSelectedModel: async (_accountId: string) => ({
      found: true,
      rawText: 'Auto',
      normalizedValue: 'auto'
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

  const browser = new BrowserService(wsHub);
  const accountsService = new AccountsService(browser);
  const service = new GeminiAccountDetectionService(browser, wsHub);

  let passed = 0;
  const pass = (msg: string) => {
    passed++;
    console.log(`  ✔ [${passed}/20] ${msg}`);
  };

  console.log('\n[Production Hardening QA] Running 20 Account Isolation, Classification & Routing Tests...');

  // 1. Free account
  const freeDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: true,
    upgradeButtonText: 'Upgrade',
    tierLabel: 'Free'
  });
  assert.strictEqual(freeDom.plan, 'FREE');
  assert.strictEqual(freeDom.planVerified, true);
  assert.strictEqual(accountsService.mapPlanToShortTier('FREE'), 'FREE');
  assert.strictEqual(maskEmailAddress('user.one@gmail.com'), 'us***@gmail.com');
  pass('Free account remains FREE');

  // 2. Plus account (NEVER mapped to PRO)
  const plusDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: false,
    tierLabel: 'Google AI Plus'
  });
  assert.strictEqual(plusDom.plan, 'GOOGLE_AI_PLUS');
  assert.strictEqual(plusDom.planVerified, true);
  assert.strictEqual(accountsService.mapPlanToShortTier('GOOGLE_AI_PLUS'), 'PLUS');
  assert.notStrictEqual(accountsService.mapPlanToShortTier('GOOGLE_AI_PLUS'), 'PRO');
  pass('Plus account remains GOOGLE_AI_PLUS / PLUS and is never mapped to PRO');

  // 3. Pro account
  const proDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: false,
    tierLabel: 'Pro'
  });
  assert.strictEqual(proDom.plan, 'GOOGLE_AI_PRO');
  assert.strictEqual(proDom.planVerified, true);
  assert.strictEqual(accountsService.mapPlanToShortTier('GOOGLE_AI_PRO'), 'PRO');
  pass('Pro account remains GOOGLE_AI_PRO / PRO');

  // 4. Ultra account
  const ultraDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: false,
    tierLabel: 'Google AI Ultra'
  });
  assert.strictEqual(ultraDom.plan, 'GOOGLE_AI_ULTRA');
  assert.strictEqual(ultraDom.planVerified, true);
  assert.strictEqual(accountsService.mapPlanToShortTier('GOOGLE_AI_ULTRA'), 'ULTRA');
  pass('Ultra account remains GOOGLE_AI_ULTRA / ULTRA');

  // 5. Workspace account (NEVER mapped to PRO)
  const wsDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: false,
    tierLabel: 'Workspace',
    workspaceLabel: 'Google Workspace'
  });
  assert.strictEqual(wsDom.plan, 'WORKSPACE_OR_ORGANIZATION');
  assert.strictEqual(wsDom.planVerified, true);
  assert.strictEqual(accountsService.mapPlanToShortTier('WORKSPACE_OR_ORGANIZATION'), 'WORKSPACE');
  assert.notStrictEqual(accountsService.mapPlanToShortTier('WORKSPACE_OR_ORGANIZATION'), 'PRO');
  pass('Workspace account remains WORKSPACE_OR_ORGANIZATION / WORKSPACE and is never mapped to PRO');

  // 6. Unknown account
  const unknownDom = classifyAccountPlanFromDom({
    signedIn: true,
    hasUpgradeBtn: false,
    tierLabel: ''
  });
  assert.strictEqual(unknownDom.plan, 'UNKNOWN');
  assert.strictEqual(unknownDom.planVerified, false);
  assert.strictEqual(accountsService.mapPlanToShortTier('UNKNOWN'), 'UNKNOWN');
  pass('Unknown account remains UNKNOWN when evidence is insufficient');

  assert.strictEqual(classifyAccountPlanFromDom({signedIn:true,hasUpgradeBtn:true}).planVerified,false);
  assert.strictEqual(classifyAccountPlanFromDom({signedIn:true,tierLabel:'Upgrade to Google AI Ultra'}).plan,'UNKNOWN');
  assert.strictEqual(classifyAccountPlanFromDom({signedIn:true,hasUpgradeBtn:true,tierLabel:'Current plan: Google AI Pro'}).plan,'GOOGLE_AI_PRO');
  const {GeminiBrowserController}=require('../src/engine/geminiBrowser');
  const ctrl=new GeminiBrowserController({googleAccountIndex:0,debugPort:9223});
  let reads=0;
  const email='example@test.invalid';
  ctrl.page={isClosed:()=>false,getUrl:async()=>'https://gemini.google.com/app',waitForTimeout:async()=>{},
    evaluate:async()=>({signedIn:true,email,tierLabel:++reads===2?'Google AI Pro':''})};
  const delayed=await ctrl.getAccountSubscriptionInfo();
  assert.strictEqual(delayed.plan,'GOOGLE_AI_PRO');
  // Exercise the actual serialized DOM probe against a hidden badge, an upsell and a visible plan.
  const badge = (title: string, width=100, offer=false) => ({
    getBoundingClientRect: () => ({width, height:20}),
    getAttribute: (key:string) => key==='title'?title:null,
    closest: (selector:string) => selector==='button, a' && offer ? {innerText:'Upgrade'} : null
  });
  const fakeDocument = {
    querySelector: (selector:string) => selector.includes('Google Account') ? { getAttribute:()=>email } : null,
    querySelectorAll: (selector:string) => selector.includes('tier-label')
      ? [badge('Google AI Ultra', 0), badge('Google AI Ultra', 80, true), badge('Google AI Pro')] : []
  };
  ctrl.page.evaluate=async(fn:Function)=>runInNewContext('('+fn.toString()+')()',{
    document:fakeDocument,getComputedStyle:()=>({visibility:'visible'})
  });
  assert.strictEqual((await ctrl.getAccountSubscriptionInfo()).plan,'GOOGLE_AI_PRO');
  fakeDocument.querySelectorAll = (selector:string) =>
    selector.includes('a[gem-open-account-menu]') && selector.includes('span + div:last-child > span:only-child')
      ? [{ ...badge(''), innerText: 'Pro' }] : [];
  const sidebar = await ctrl.getAccountSubscriptionInfo();
  assert.strictEqual(sidebar.plan, 'GOOGLE_AI_PRO');
  assert.strictEqual(sidebar.planVerified, true);
  fakeDocument.querySelectorAll = () => [];
  assert.strictEqual((await ctrl.getAccountSubscriptionInfo()).plan, 'UNKNOWN');
  ctrl.page.getUrl=async()=>'https://gemini.google.com/u/1/app';
  assert.strictEqual((await ctrl.getAccountSubscriptionInfo()).signedIn,false);
  const rows=[{id:'acc_primary',email,planVerified:true,plan:'GOOGLE_AI_PRO'}];
  const live={...delayed,accountKey:createHash('sha256').update(email).digest('hex').slice(0,16),plan:'UNKNOWN',planVerified:false};
  assert.strictEqual(matchingSavedPlan(rows,'acc_primary',live),'GOOGLE_AI_PRO');
  assert.strictEqual(matchingSavedPlan(rows,'acc_other',live),undefined);
  assert.strictEqual(matchingSavedPlan(rows,'acc_primary',{...live,accountKey:'other'}),undefined);
  assert.strictEqual(matchingSavedPlan(rows,'acc_primary',{...live,sessionExpired:true}),undefined);
  const cached=await service.detect({accountId:'acc_primary',probeOverride:makeProbe({
    getAccountSubscriptionInfo:async()=>({...live,accountId:'acc_primary',savedPlan:'GOOGLE_AI_PRO',verificationSource:'none'})
  })});
  assert.strictEqual(cached.account.savedPlanLabel,'Google AI Pro');
  assert.strictEqual(cached.account.planVerified,false);
  assert.strictEqual(cached.capabilities.advancedReview,false);

  // 7. Plus account with an advanced-looking model (must NOT auto-promote to PRO!)
  const plusWithNeon = await service.detect({
    accountId: 'acc_plus',
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async (accountId) => ({
        accountId,
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'pl***@gmail.com',
        accountKey: 'hash_plus',
        plan: 'GOOGLE_AI_PLUS',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      }),
      getAvailableModels: async () => ({
        models: [
          { value: 'auto', name: 'Auto', locked: false },
          { value: '4-neon', name: '4 Neon', description: 'Deeper analysis', locked: false }
        ],
        currentModel: 'auto',
        source: 'live'
      })
    })
  });
  assert.strictEqual(plusWithNeon.account.plan, 'GOOGLE_AI_PLUS');
  assert.strictEqual(plusWithNeon.models.proReviewerCandidates.length, 0);
  assert.strictEqual(plusWithNeon.recommended.reviewerMode, 'UNAVAILABLE');
  assert.strictEqual(plusWithNeon.models.discovered.find((m) => m.value === '4-neon')?.tier, 'UNKNOWN');
  assert.strictEqual(plusWithNeon.models.discovered.find((m) => m.value === '4-neon')?.reviewerEligible, false);
  pass('Plus account with advanced-looking model is NOT promoted to PRO');

  // 8. Pro account with only standard model access
  const proStandardOnly = await service.detect({
    accountId: 'acc_pro_std',
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async (accountId) => ({
        accountId,
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'pr***@gmail.com',
        accountKey: 'hash_pro_std',
        plan: 'GOOGLE_AI_PRO',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      }),
      getAvailableModels: async () => ({
        models: [
          { value: 'auto', name: 'Auto', badge: 'STANDARD', locked: false },
          { value: '4-hydrogen', name: '4 Hydrogen', badge: 'STANDARD', locked: false }
        ],
        currentModel: 'auto',
        source: 'live'
      })
    })
  });
  assert.strictEqual(proStandardOnly.account.plan, 'GOOGLE_AI_PRO');
  assert.strictEqual(proStandardOnly.capabilities.advancedReview, false);
  assert.strictEqual(proStandardOnly.recommended.reviewerMode, 'UNAVAILABLE');
  pass('Pro account with only standard model access reports Reviewer UNAVAILABLE');

  // 9. Model picker with Hydrogen, Neon, and Carbon (explicit PRO badge recognized; locked Carbon stays LOCKED)
  const pickerHNC = await service.detect({
    accountId: 'acc_hnc',
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async (accountId) => ({
        accountId,
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'hn***@gmail.com',
        accountKey: 'hash_hnc',
        plan: 'GOOGLE_AI_PRO',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      }),
      getAvailableModels: async () => ({
        models: [
          { value: 'auto', name: 'Auto', locked: false },
          { value: '4-hydrogen', name: '4 Hydrogen', locked: false },
          { value: '4-neon', name: '4 Neon', badge: 'PRO', locked: false, selected: true }
        ],
        allModels: [
          { value: 'auto', name: 'Auto', locked: false },
          { value: '4-hydrogen', name: '4 Hydrogen', locked: false },
          { value: '4-neon', name: '4 Neon', badge: 'PRO', locked: false, selected: true },
          { value: '4-carbon', name: '4 Carbon', locked: true }
        ],
        currentModel: '4-neon',
        source: 'live'
      })
    })
  });
  assert.strictEqual(pickerHNC.status, 'READY');
  assert.strictEqual(pickerHNC.models.discovered.find((m) => m.value === '4-carbon')?.verificationState, 'LOCKED');
  assert.strictEqual(pickerHNC.models.discovered.find((m) => m.value === '4-neon')?.verificationState, 'CURRENTLY_SELECTED');
  assert.strictEqual(pickerHNC.recommended.reviewerModel, '4-neon');
  assert.strictEqual(pickerHNC.recommended.reviewerMode, 'VERIFIED_ADVANCED');
  pass('Model picker with Hydrogen, Neon (explicit PRO badge), and locked Carbon separates states cleanly');

  // 10. Model name without explicit reliable badge -> UNKNOWN & not reviewerEligible
  const noBadge = await service.detect({
    accountId: 'acc_nobadge',
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async (accountId) => ({
        accountId,
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'nb***@gmail.com',
        accountKey: 'hash_nb',
        plan: 'GOOGLE_AI_PRO',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      }),
      getAvailableModels: async () => ({
        models: [
          { value: 'auto', name: 'Auto', locked: false },
          { value: '4-carbon-pro-ultra', name: '4 Carbon Pro Ultra', locked: false }
        ],
        currentModel: 'auto',
        source: 'live'
      })
    })
  });
  const carbonItem = noBadge.models.discovered.find((m) => m.value === '4-carbon-pro-ultra');
  assert.strictEqual(carbonItem?.tier, 'UNKNOWN');
  assert.strictEqual(carbonItem?.reviewerEligible, false);
  assert.strictEqual(noBadge.recommended.reviewerMode, 'UNAVAILABLE');
  pass('Model name without explicit reliable badge stays UNKNOWN even on a Pro account');

  // 11. Selection failure
  const selFail = await service.detect({
    accountId: 'acc_selfail',
    verifySelection: true,
    probeOverride: makeProbe({
      getAvailableModels: async () => ({
        models: [
          { value: 'auto', name: 'Auto', locked: false, selected: true },
          { value: 'gemini-pro', name: 'Gemini Pro', badge: 'PRO', locked: false, selected: false }
        ],
        currentModel: 'auto',
        source: 'live'
      }),
      switchModel: async () => ({
        success: false,
        verified: false,
        model: 'gemini-pro',
        observedModel: 'auto',
        error: 'Picker rejected switch'
      })
    })
  });
  assert.strictEqual(selFail.recommended.reviewerMode, 'UNAVAILABLE');
  assert.strictEqual(selFail.models.discovered.find((m) => m.value === 'gemini-pro')?.verificationState, 'UNAVAILABLE');
  pass('Selection failure marks candidate UNAVAILABLE and emits MODEL_SELECTION_FAILED');

  // 12. Incorrect selected model (switch claims success, read-back observes wrong model)
  const wrongSelected = await service.detect({
    accountId: 'acc_wrongsel',
    verifySelection: true,
    probeOverride: makeProbe({
      getAvailableModels: async () => ({
        models: [
          { value: 'auto', name: 'Auto', locked: false, selected: true },
          { value: 'gemini-pro', name: 'Gemini Pro', badge: 'PRO', locked: false, selected: false }
        ],
        currentModel: 'auto',
        source: 'live'
      }),
      switchModel: async (_acc, m) => ({
        success: true,
        verified: true,
        model: m,
        observedModel: m
      }),
      getSelectedModel: async () => ({
        found: true,
        rawText: 'Auto',
        normalizedValue: 'auto'
      })
    })
  });
  assert.strictEqual(wrongSelected.recommended.reviewerMode, 'UNAVAILABLE');
  assert.strictEqual(wrongSelected.capabilities.advancedReview, false);
  pass('Incorrect observed selected model after switch rejects candidate cleanly');

  // 13. Two accounts with different model lists stay strictly isolated
  const isolatedProbe = makeProbe({
    getAccountSubscriptionInfo: async (accountId) => ({
      accountId,
      signedIn: true,
      sessionExpired: false,
      emailMasked: accountId === 'acc_a' ? 'aa***@gmail.com' : 'bb***@gmail.com',
      accountKey: accountId === 'acc_a' ? 'hash_a' : 'hash_b',
      plan: accountId === 'acc_a' ? 'GOOGLE_AI_PRO' : 'FREE',
      planVerified: true,
      verificationSource: 'visible_account_subscription',
      lastCheckedAt: new Date().toISOString()
    }),
    getAvailableModels: async (accountId) =>
      accountId === 'acc_a'
        ? {
            models: [
              { value: 'auto', name: 'Auto', locked: false },
              { value: 'gemini-pro-a', name: 'Gemini Pro A', badge: 'PRO', locked: false, selected: true }
            ],
            currentModel: 'gemini-pro-a',
            source: 'live'
          }
        : {
            models: [{ value: 'auto', name: 'Auto', locked: false, selected: true }],
            currentModel: 'auto',
            source: 'live'
          }
  });
  const resA = await service.detect({ accountId: 'acc_a', probeOverride: isolatedProbe });
  const resB = await service.detect({ accountId: 'acc_b', probeOverride: isolatedProbe });
  assert.strictEqual(resA.models.verifiedSelectable.length, 2);
  assert.strictEqual(resB.models.verifiedSelectable.length, 1);
  assert.strictEqual(resA.recommended.reviewerModel, 'gemini-pro-a');
  assert.strictEqual(resB.recommended.reviewerModel, null);
  pass('Two accounts with different model lists remain strictly isolated');

  // 14. Switching between accounts triggers state change
  assert.strictEqual(service.hasStateChanged(resA, resB), true);
  assert.strictEqual(service.hasStateChanged(resA, resA), false);
  pass('Switching between accounts is detected cleanly via hasStateChanged');

  // 15. Expired browser session
  const expiredRes = await service.detect({
    accountId: 'acc_exp',
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async (accountId) => ({
        accountId,
        signedIn: false,
        sessionExpired: true,
        emailMasked: null,
        accountKey: null,
        plan: 'UNKNOWN',
        planVerified: false,
        verificationSource: 'none',
        visibleEvidence: 'Redirected to sign-in',
        lastCheckedAt: new Date().toISOString()
      })
    })
  });
  assert.strictEqual(expiredRes.status, 'UNAVAILABLE');
  assert.strictEqual(expiredRes.account.sessionExpired, true);
  assert.ok(service.getDiagnosticEvents().some((e) => e.type === 'ACCOUNT_SESSION_EXPIRED' && e.accountId === 'acc_exp'));
  pass('Expired browser session sets UNAVAILABLE and emits ACCOUNT_SESSION_EXPIRED');

  // 16. Account-specific cache invalidation
  (browser as any).accountModelCaches.set('acc_cache_a', {
    accountId: 'acc_cache_a',
    accountKey: 'hash_a',
    plan: 'GOOGLE_AI_PRO',
    models: [{ value: 'gemini-pro-a', name: 'Gemini Pro A', label: 'Gemini Pro A', tier: 'PRO', isPro: true, verificationSource: 'LIVE', verifiedAt: new Date().toISOString() }],
    allModels: [],
    selectedModel: 'gemini-pro-a',
    source: 'live',
    lastVerifiedAt: new Date().toISOString()
  });
  (browser as any).accountModelCaches.set('acc_cache_b', {
    accountId: 'acc_cache_b',
    accountKey: 'hash_b',
    plan: 'FREE',
    models: [{ value: 'auto', name: 'Auto', label: 'Auto', tier: 'STANDARD', isPro: false, verificationSource: 'LIVE', verifiedAt: new Date().toISOString() }],
    allModels: [],
    selectedModel: 'auto',
    source: 'live',
    lastVerifiedAt: new Date().toISOString()
  });
  browser.invalidateAccountCache('acc_cache_a', 'test invalidation');
  assert.strictEqual(browser.getAccountCache('acc_cache_a'), null);
  assert.ok(browser.getAccountCache('acc_cache_b') !== null, 'Invalidating Account A must NOT clear Account B cache');
  browser.invalidateAccountCache('acc_cache_b');
  pass('Account-specific cache invalidates only the target account');

  // 17. Missing primary account (never fabricates a hardcoded email or PRO plan)
  const missingRes = await service.detect({
    accountId: 'acc_missing_primary',
    probeOverride: makeProbe({
      getAccountSubscriptionInfo: async (accountId) => ({
        accountId,
        signedIn: false,
        sessionExpired: false,
        emailMasked: null,
        accountKey: null,
        plan: 'UNKNOWN',
        planVerified: false,
        verificationSource: 'none',
        visibleEvidence: 'Primary browser not connected',
        lastCheckedAt: new Date().toISOString()
      })
    })
  });
  assert.strictEqual(missingRes.account.emailMasked, null);
  assert.strictEqual(missingRes.account.plan, 'UNKNOWN');
  assert.strictEqual(missingRes.status, 'UNAVAILABLE');
  pass('Missing primary account reports UNKNOWN / UNAVAILABLE without fabricating identity');

  // 18. No connected accounts -> pool router throws clear error
  const emptyBrowser = new BrowserService(wsHub);
  emptyBrowser.loadAllAccountsFromDisk = () => {};
  (emptyBrowser as any).controllers.clear();
  let emptyErr = '';
  try {
    await emptyBrowser.getPoolRouter().enqueuePrompt('hello', { model: 'auto' });
  } catch (err: any) {
    emptyErr = err?.message || '';
  }
  assert.ok(emptyErr.includes('No ready Google accounts'), 'Must reject clearly when 0 accounts connected');
  pass('No connected accounts throws clear error instead of fabricating a Pro worker');

  // 19. Worker routing restrictions (Free account never receives unverified paid model request)
  const restrictedBrowser = new BrowserService(wsHub);
  restrictedBrowser.loadAllAccountsFromDisk = () => {};
  (restrictedBrowser as any).controllers.clear();
  const mockFreeCtrl = { queue: [], enqueuePrompt: async () => 'should-not-run' };
  (restrictedBrowser as any).controllers.set('acc_free_only', mockFreeCtrl);
  (restrictedBrowser as any).accountModelCaches.set('acc_free_only', {
    accountId: 'acc_free_only',
    accountKey: 'hash_free',
    plan: 'FREE',
    models: [{ value: 'auto', name: 'Auto', label: 'Auto', tier: 'STANDARD', isPro: false, verificationSource: 'LIVE', verifiedAt: new Date().toISOString() }],
    allModels: [],
    selectedModel: 'auto',
    source: 'live',
    lastVerifiedAt: new Date().toISOString()
  });
  let routingErr = '';
  try {
    await restrictedBrowser.getPoolRouter().enqueuePrompt('review this', { model: '4-neon' });
  } catch (err: any) {
    routingErr = err?.message || '';
  }
  assert.ok(routingErr.includes('verified access'), 'Must refuse to route unverified model to Free account');
  pass('Worker routing blocks dispatching unverified models to Free accounts');

  // 20. Reviewer unavailable with Translator still working + P2 diagnostic events verified
  assert.strictEqual(resB.capabilities.standardTranslation, true);
  assert.strictEqual(resB.capabilities.advancedReview, false);
  assert.strictEqual(resB.status, 'PARTIALLY_READY');
  assert.strictEqual(resB.recommended.translatorModel, 'auto');
  const diagTypes = new Set(service.getDiagnosticEvents(250).map((e) => e.type));
  for (const reqType of [
    'ACCOUNT_DETECTED',
    'SUBSCRIPTION_VERIFIED',
    'SUBSCRIPTION_UNKNOWN',
    'MODEL_DISCOVERY_STARTED',
    'MODEL_DISCOVERY_COMPLETED',
    'MODEL_SELECTION_STARTED',
    'MODEL_SELECTION_FAILED',
    'WORKER_ASSIGNED',
    'WORKER_UNAVAILABLE',
    'ACCOUNT_SESSION_EXPIRED'
  ] as const) {
    assert.ok(diagTypes.has(reqType), `Missing P2 diagnostic event: ${reqType}`);
  }
  pass('Reviewer unavailable keeps Translator operational (PARTIALLY_READY) and emits structured P2 diagnostics');

  console.log(`\n✅ ALL ${passed}/20 PRODUCTION HARDENING TESTS PASSED!\n`);
}

runAccountDetectionTests().catch((err) => {
  console.error('\n❌ PRODUCTION HARDENING TEST SUITE FAILED:', err);
  process.exit(1);
});
