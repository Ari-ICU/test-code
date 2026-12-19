require('./assert-isolated');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
require('ts-node').register({
  transpileOnly: true,
  project: path.join(__dirname, '..', 'tsconfig.json')
});

const {
  AccountStatusStore,
  applyAccountAuthUpdate,
  applyBrowserLifecycleUpdate,
  applyModelVerificationUpdate,
  createInitialAccountRuntimeStatus,
  deriveEmployeeStatus
} = require('../src/workforce/status-sync');
const { GeminiAccountDetectionService } = require('../src/workforce/gemini-account-detection.service');
const { WorkforceService } = require('../src/workforce/workforce.service');
const { BrowserService } = require('../src/browser/browser.service');
const { GeminiBrowserController } = require('../src/engine/geminiBrowser');
const { ChatGPTBrowserController } = require('../src/engine/chatgptBrowser');

function createSyncHarness() {
  process.env.STUDIO_DISABLE_AUTO_MONITOR = 'true';
  const tmpJobsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-sync-test-'));
  const events = [];
  const logs = [];

  const mockWs = {
    broadcast: (type, payload) => events.push({ type, payload }),
    addLog: (source, level, message, details) => logs.push({ source, level, message, details }),
    sendToSocket: (socket, obj) => socket.sent.push(obj)
  };

  const controllers = new Map();
  const mockBrowser = {
    onBrowserReadyListeners: [],
    onBrowserLifecycleListeners: [],
    onAccountDetectedListeners: [],
    isAccountBusy: () => false,
    isBrowserConnected: (id) => Boolean(controllers.get(id)?.connected),
    isBrowserStarting: (id) => Boolean(controllers.get(id)?.starting),
    waitForBrowserInitialization: async (id) => Boolean(controllers.get(id)?.connected),
    getController: (id) => controllers.get(id) || null,
    getReadyWorkers: () => [],
    getAccountSubscriptionInfo: async (id) =>
      controllers.get(id)?.subscription || {
        accountId: id,
        signedIn: false,
        sessionExpired: false,
        emailMasked: null,
        accountKey: null,
        plan: 'UNKNOWN',
        planVerified: false,
        verificationSource: 'none',
        visibleEvidence: 'Not connected',
        lastCheckedAt: new Date().toISOString()
      }
  };

  const mockTranslation = {
    onJobProgressListeners: [],
    onJobsClearedListeners: [],
    getJob: () => null,
    getAllJobs: () => [],
    getLanguages: () => []
  };

  const detectionSvc = new GeminiAccountDetectionService(mockBrowser, mockWs);
  const wf = new WorkforceService(mockBrowser, mockWs, mockTranslation, detectionSvc);
  wf.jobsDataDir = tmpJobsDir;
  wf.rootDir = tmpJobsDir; // Isolate from host backend/data/accounts.json
  wf.configPath = path.join(tmpJobsDir, 'workforce_config.json');
  wf.modelConfig = {
    translatorModel: '',
    reviewerModel: '',
    explicitFallbackModel: null,
    explicitFallbackSelectedByUser: false,
    explicitFallbackSelectedAt: null
  };

  const cleanup = () => {
    wf.onModuleDestroy();
    try {
      fs.rmSync(tmpJobsDir, { recursive: true, force: true });
    } catch (_) {}
  };

  return { wf, detectionSvc, mockBrowser, mockWs, controllers, events, logs, cleanup };
}

test('Status derivation truth table: matches exact Section 3D matrix across all status dimensions', () => {
  assert.equal(
    deriveEmployeeStatus({ browserStatus: 'STARTING', authStatus: 'UNKNOWN', modelAvailability: 'UNKNOWN' }).status,
    'INITIALIZING'
  );
  assert.equal(
    deriveEmployeeStatus({ browserStatus: 'CONNECTED', authStatus: 'SIGNED_OUT', modelAvailability: 'UNKNOWN' }).status,
    'WAITING_FOR_SIGN_IN'
  );
  assert.equal(
    deriveEmployeeStatus({ browserStatus: 'CONNECTED', authStatus: 'SIGNED_IN', modelAvailability: 'UNAVAILABLE' }).status,
    'WAITING_FOR_MODEL'
  );
  assert.equal(
    deriveEmployeeStatus({ browserStatus: 'CONNECTED', authStatus: 'SIGNED_IN', modelAvailability: 'AVAILABLE' }).status,
    'READY'
  );
  assert.equal(
    deriveEmployeeStatus({ browserStatus: 'DISCONNECTED', authStatus: 'SIGNED_IN', modelAvailability: 'AVAILABLE' }).status,
    'OFFLINE'
  );
  assert.equal(
    deriveEmployeeStatus({ browserStatus: 'CONNECTED', authStatus: 'ERROR', modelAvailability: 'UNKNOWN' }).status,
    'ERROR'
  );
});

test('1 & 2: Browser connected but Google account signed out -> WAITING_FOR_SIGN_IN; signed in + model available -> READY', async () => {
  const { wf, controllers, cleanup } = createSyncHarness();
  try {
    controllers.set('acc_primary', { connected: true, debugPort: 9223 });

    // 1. Browser connected, Google signed out
    wf.handleBrowserLifecycleEvent({
      accountId: 'acc_primary',
      provider: 'gemini',
      debugPort: 9223,
      googleAccountIndex: 0,
      sharedBrowser: true,
      browserStatus: 'CONNECTED',
      authHint: 'SIGNED_OUT',
      rawStatus: 'login_required',
      message: 'Please sign in to your Google account',
      hasEverConnected: true,
      timestamp: new Date().toISOString()
    });

    const signedOutSnap = wf.getSnapshot();
    assert.equal(signedOutSnap.employees.gemini_pro_reviewer.browserStatus, 'CONNECTED');
    assert.equal(signedOutSnap.employees.gemini_pro_reviewer.authStatus, 'SIGNED_OUT');
    assert.equal(signedOutSnap.employees.gemini_pro_reviewer.derivedStatus, 'WAITING_FOR_SIGN_IN');
    assert.notEqual(signedOutSnap.employees.gemini_pro_reviewer.derivedStatus, 'OFFLINE');
    assert.notEqual(signedOutSnap.employees.gemini_pro_reviewer.derivedStatus, 'READY');

    // 2. Now user signs in and live Pro model is verified -> READY
    await wf.detectAndApply({
      refresh: true,
      probeOverride: {
        getAccountSubscriptionInfo: async () => ({
          accountId: 'acc_primary',
          debugPort: 9223,
          signedIn: true,
          sessionExpired: false,
          emailMasked: 'pro***@gmail.com',
          accountKey: 'key_pro_1',
          plan: 'GOOGLE_AI_PRO',
          planVerified: true,
          verificationSource: 'visible_account_subscription',
          visibleEvidence: 'PRO badge',
          lastCheckedAt: new Date().toISOString()
        }),
        getAvailableModels: async () => ({
          models: [
            { value: 'auto', name: 'Auto', label: 'Auto', badge: 'STANDARD' },
            { value: '4-neon', name: '4 Neon', label: '4 Neon', badge: 'PRO', selected: true }
          ],
          currentModel: '4-neon',
          source: 'live',
          verifiedAt: new Date().toISOString()
        })
      }
    });

    const readySnap = wf.getSnapshot();
    assert.equal(readySnap.employees.gemini_pro_reviewer.browserStatus, 'CONNECTED');
    assert.equal(readySnap.employees.gemini_pro_reviewer.authStatus, 'SIGNED_IN');
    assert.equal(readySnap.employees.gemini_pro_reviewer.subscriptionType, 'PRO');
    assert.equal(readySnap.employees.gemini_pro_reviewer.subscriptionVerification, 'VERIFIED');
    assert.equal(readySnap.employees.gemini_pro_reviewer.modelAvailability, 'AVAILABLE');
    assert.equal(readySnap.employees.gemini_pro_reviewer.derivedStatus, 'READY');
  } finally {
    cleanup();
  }
});

test('3 & 4: Gemini Pro verified -> READY; Gemini Free -> Translator READY while Pro Reviewer is WAITING_FOR_MODEL (not OFFLINE)', async () => {
  const { wf, controllers, cleanup } = createSyncHarness();
  try {
    controllers.set('acc_primary', { connected: true, debugPort: 9223 });

    // Free Google account signed in with standard model only
    await wf.detectAndApply({
      refresh: true,
      probeOverride: {
        getAccountSubscriptionInfo: async () => ({
          accountId: 'acc_primary',
          debugPort: 9223,
          signedIn: true,
          sessionExpired: false,
          emailMasked: 'free***@gmail.com',
          accountKey: 'key_free_1',
          plan: 'FREE',
          planVerified: true,
          verificationSource: 'visible_account_subscription',
          visibleEvidence: 'Upgrade button visible',
          lastCheckedAt: new Date().toISOString()
        }),
        getAvailableModels: async () => ({
          models: [{ value: 'auto', name: 'Auto', label: 'Auto', selected: true }],
          currentModel: 'auto',
          source: 'live',
          verifiedAt: new Date().toISOString()
        })
      }
    });

    const snap = wf.getSnapshot();
    // Translator is READY
    assert.equal(snap.employees.gemini_translator.browserStatus, 'CONNECTED');
    assert.equal(snap.employees.gemini_translator.authStatus, 'SIGNED_IN');
    assert.equal(snap.employees.gemini_translator.subscriptionType, 'FREE');
    assert.equal(snap.employees.gemini_translator.subscriptionVerification, 'VERIFIED');
    assert.equal(snap.employees.gemini_translator.modelAvailability, 'AVAILABLE');
    assert.equal(snap.employees.gemini_translator.derivedStatus, 'READY');

    // Pro Reviewer is CONNECTED & SIGNED_IN, but WAITING_FOR_MODEL (never OFFLINE and never READY!)
    assert.equal(snap.employees.gemini_pro_reviewer.browserStatus, 'CONNECTED');
    assert.equal(snap.employees.gemini_pro_reviewer.authStatus, 'SIGNED_IN');
    assert.equal(snap.employees.gemini_pro_reviewer.subscriptionType, 'FREE');
    assert.equal(snap.employees.gemini_pro_reviewer.modelAvailability, 'UNAVAILABLE');
    assert.equal(snap.employees.gemini_pro_reviewer.derivedStatus, 'WAITING_FOR_MODEL');
  } finally {
    cleanup();
  }
});

test('5 & 6: ChatGPT Free and ChatGPT Plus accounts are accurately identified and never fabricate verified models', async () => {
  const { wf, controllers, cleanup } = createSyncHarness();
  try {
    // 5. ChatGPT Free with generic Web Session Default (plan verified FREE, model NOT specifically verified)
    controllers.set('acc_chatgpt_free', { connected: true, provider: 'chatgpt', debugPort: 9226 });
    await wf.syncChatGptAccount('acc_chatgpt_free', {
      accountId: 'acc_chatgpt_free',
      debugPort: 9226,
      signedIn: true,
      sessionExpired: false,
      emailMasked: 'gptf***@gmail.com',
      accountKey: 'gpt_free_key',
      plan: 'FREE',
      planLabel: 'ChatGPT Free',
      planVerified: true,
      selectedModel: null,
      selectedModelLabel: 'ChatGPT',
      modelVerified: false,
      modelDetectionStatus: 'WEB_SESSION_DEFAULT',
      sessionHealth: 'healthy',
      verificationSource: 'visible_account_subscription',
      lastCheckedAt: new Date().toISOString()
    });

    const freeSnap = wf.getSnapshot();
    const freeCg = freeSnap.chatgptReviewers.find((c) => c.accountId === 'acc_chatgpt_free');
    assert.ok(freeCg);
    assert.equal(freeCg.browserStatus, 'CONNECTED');
    assert.equal(freeCg.authStatus, 'SIGNED_IN');
    assert.equal(freeCg.subscriptionType, 'FREE');
    assert.equal(freeCg.subscriptionVerification, 'VERIFIED');
    assert.equal(freeCg.modelVerified, false, 'Generic ChatGPT label must NOT be falsely marked verified');
    assert.equal(freeCg.modelDetectionStatus, 'WEB_SESSION_DEFAULT');
    assert.equal(freeCg.selectedModelLabel, 'Web Session Default');
    assert.equal(freeCg.derivedStatus, 'READY');

    // 6. ChatGPT Plus with verified specific model GPT-4o
    controllers.set('acc_chatgpt_plus', { connected: true, provider: 'chatgpt', debugPort: 9227 });
    await wf.syncChatGptAccount('acc_chatgpt_plus', {
      accountId: 'acc_chatgpt_plus',
      debugPort: 9227,
      signedIn: true,
      sessionExpired: false,
      emailMasked: 'gptp***@gmail.com',
      accountKey: 'gpt_plus_key',
      plan: 'PLUS',
      planLabel: 'ChatGPT Plus',
      planVerified: true,
      selectedModel: 'GPT-4o',
      selectedModelLabel: 'GPT-4o',
      modelVerified: true,
      modelDetectionStatus: 'VERIFIED',
      sessionHealth: 'healthy',
      verificationSource: 'visible_account_subscription',
      lastCheckedAt: new Date().toISOString()
    });

    const plusSnap = wf.getSnapshot();
    const plusCg = plusSnap.chatgptReviewers.find((c) => c.accountId === 'acc_chatgpt_plus');
    assert.ok(plusCg);
    assert.equal(plusCg.subscriptionType, 'PLUS');
    assert.equal(plusCg.planLabel, 'ChatGPT Plus');
    assert.equal(plusCg.subscriptionVerification, 'VERIFIED');
    assert.equal(plusCg.selectedModel, 'GPT-4o');
    assert.equal(plusCg.modelVerified, true);
    assert.equal(plusCg.derivedStatus, 'READY');
  } finally {
    cleanup();
  }
});

test('7 & 8: Browser disconnect transitions READY -> OFFLINE, and reconnect restores READY cleanly', async () => {
  const { wf, controllers, cleanup } = createSyncHarness();
  try {
    controllers.set('acc_primary', { connected: true, debugPort: 9223 });
    await wf.detectAndApply({
      refresh: true,
      probeOverride: {
        getAccountSubscriptionInfo: async () => ({
          accountId: 'acc_primary',
          debugPort: 9223,
          signedIn: true,
          sessionExpired: false,
          emailMasked: 'pro***@gmail.com',
          accountKey: 'key_pro_recon',
          plan: 'GOOGLE_AI_PRO',
          planVerified: true,
          verificationSource: 'visible_account_subscription',
          lastCheckedAt: new Date().toISOString()
        }),
        getAvailableModels: async () => ({
          models: [{ value: 'gemini-pro', name: 'Gemini Pro', label: 'Gemini Pro', badge: 'PRO', selected: true }],
          currentModel: 'gemini-pro',
          source: 'live',
          verifiedAt: new Date().toISOString()
        })
      }
    });
    assert.equal(wf.getSnapshot().employees.gemini_pro_reviewer.derivedStatus, 'READY');

    // 7. Browser disconnects -> OFFLINE
    controllers.set('acc_primary', { connected: false, debugPort: 9223 });
    wf.handleBrowserLifecycleEvent({
      accountId: 'acc_primary',
      provider: 'gemini',
      debugPort: 9223,
      googleAccountIndex: 0,
      sharedBrowser: true,
      browserStatus: 'DISCONNECTED',
      rawStatus: 'disconnected',
      message: 'Chrome window was closed',
      hasEverConnected: true,
      timestamp: new Date().toISOString()
    });
    const offlineSnap = wf.getSnapshot();
    assert.equal(offlineSnap.employees.gemini_pro_reviewer.browserStatus, 'DISCONNECTED');
    assert.equal(offlineSnap.employees.gemini_pro_reviewer.derivedStatus, 'OFFLINE');

    // 8. Browser restarts -> STARTING (INITIALIZING) -> CONNECTED (READY restored without losing verified state)
    wf.handleBrowserLifecycleEvent({
      accountId: 'acc_primary',
      provider: 'gemini',
      debugPort: 9223,
      googleAccountIndex: 0,
      sharedBrowser: true,
      browserStatus: 'STARTING',
      rawStatus: 'launching',
      message: 'Initializing Shared Gemini Chrome :9223',
      hasEverConnected: true,
      timestamp: new Date().toISOString()
    });
    assert.equal(wf.getSnapshot().employees.gemini_pro_reviewer.derivedStatus, 'INITIALIZING');

    controllers.set('acc_primary', { connected: true, debugPort: 9223 });
    wf.handleBrowserLifecycleEvent({
      accountId: 'acc_primary',
      provider: 'gemini',
      debugPort: 9223,
      googleAccountIndex: 0,
      sharedBrowser: true,
      browserStatus: 'CONNECTED',
      authHint: 'SIGNED_IN',
      rawStatus: 'ready',
      message: 'Reconnected to Gemini Web',
      hasEverConnected: true,
      timestamp: new Date().toISOString()
    });
    const reconnectedSnap = wf.getSnapshot();
    assert.equal(reconnectedSnap.employees.gemini_pro_reviewer.browserStatus, 'CONNECTED');
    assert.equal(reconnectedSnap.employees.gemini_pro_reviewer.authStatus, 'SIGNED_IN');
    assert.equal(reconnectedSnap.employees.gemini_pro_reviewer.derivedStatus, 'READY');
  } finally {
    cleanup();
  }
});

test('9, 10 & 11: Shared Gemini :9223 accounts stay isolated, /u/{index} tab redirect refuses cross-account attribution, and ChatGPT :9226 is isolated from Gemini', async () => {
  // 9 & 11: Store isolation across shared :9223 Gemini accounts and isolated :9226 ChatGPT account
  const store = new AccountStatusStore();
  store.updateBrowser('acc_primary', { provider: 'gemini', debugPort: 9223, googleAccountIndex: 0, sharedBrowser: true, browserStatus: 'CONNECTED' });
  store.updateAuth('acc_primary', { authStatus: 'SIGNED_IN', emailMasked: 'pro***@gmail.com', accountKey: 'k_pro' });
  store.updateModel('acc_primary', {
    subscriptionType: 'PRO',
    subscriptionVerification: 'VERIFIED',
    modelAvailability: 'AVAILABLE',
    proModelAvailable: true,
    proModel: 'gemini-pro'
  });

  store.updateBrowser('acc_free_1', { provider: 'gemini', debugPort: 9223, googleAccountIndex: 1, sharedBrowser: true, browserStatus: 'CONNECTED' });
  store.updateAuth('acc_free_1', { authStatus: 'SIGNED_OUT' });

  store.updateBrowser('acc_chatgpt_1', { provider: 'chatgpt', debugPort: 9226, sharedBrowser: false, browserStatus: 'CONNECTED' });
  store.updateAuth('acc_chatgpt_1', { authStatus: 'SIGNED_IN', emailMasked: 'gpt***@gmail.com', accountKey: 'k_gpt' });
  store.updateModel('acc_chatgpt_1', {
    subscriptionType: 'FREE',
    subscriptionVerification: 'VERIFIED',
    modelAvailability: 'AVAILABLE',
    selectedModel: 'GPT-4o mini',
    modelVerified: true
  });

  // Updating Gemini primary to DISCONNECTED/SIGNED_OUT must NOT affect acc_free_1 or acc_chatgpt_1
  store.updateBrowser('acc_primary', { browserStatus: 'DISCONNECTED' });
  store.updateAuth('acc_primary', { authStatus: 'SIGNED_OUT' });

  const sPrimary = store.get('acc_primary');
  const sFree1 = store.get('acc_free_1');
  const sGpt = store.get('acc_chatgpt_1');

  assert.equal(sPrimary.debugPort, 9223);
  assert.equal(sFree1.debugPort, 9223);
  assert.equal(sGpt.debugPort, 9226);
  assert.equal(sPrimary.browserStatus, 'DISCONNECTED');
  assert.equal(sFree1.browserStatus, 'CONNECTED');
  assert.equal(sFree1.subscriptionType, 'UNKNOWN', 'Secondary /u/1 account must NEVER inherit primary PRO subscription');
  assert.equal(sGpt.browserStatus, 'CONNECTED');
  assert.equal(sGpt.authStatus, 'SIGNED_IN');
  assert.equal(sGpt.selectedModel, 'GPT-4o mini', 'Gemini updates must NEVER overwrite ChatGPT state');

  // 10. Tab-switch / wrong /u/{index} route guard on GeminiBrowserController
  const secCtrl = new GeminiBrowserController({ debugPort: 9223, googleAccountIndex: 1 });
  secCtrl.page = {
    isClosed: () => false,
    // Simulates Google redirecting /u/1 tab to /u/0 (Account A's session!)
    getUrl: async () => 'https://gemini.google.com/u/0/app',
    evaluate: async () => {
      throw new Error('Should not evaluate DOM of wrong /u/0 route for googleAccountIndex=1');
    }
  };
  const guardedRes = await secCtrl.getAccountSubscriptionInfo();
  assert.equal(guardedRes.signedIn, false);
  assert.equal(guardedRes.plan, 'UNKNOWN');
  assert.equal(guardedRes.planVerified, false);
  assert.match(guardedRes.visibleEvidence || '', /\/u\/1/);

  // BrowserService.getController must NEVER fall back to acc_primary for another accountId
  const bs = new BrowserService({ broadcast: () => {}, addLog: () => {} });
  assert.ok(bs.getController('acc_primary'));
  assert.equal(bs.getController('acc_nonexistent_chatgpt'), null);
});

test('12: Concurrent account detection for two Gemini accounts on :9223 does not overwrite results', async () => {
  const { detectionSvc, cleanup } = createSyncHarness();
  try {
    const probe = {
      getAccountSubscriptionInfo: async (accountId) => {
        await new Promise((r) => setTimeout(r, accountId === 'acc_a' ? 25 : 5));
        if (accountId === 'acc_a') {
          return {
            accountId: 'acc_a',
            debugPort: 9223,
            signedIn: true,
            sessionExpired: false,
            emailMasked: 'a***@gmail.com',
            accountKey: 'key_a',
            plan: 'GOOGLE_AI_PRO',
            planVerified: true,
            verificationSource: 'visible_account_subscription',
            lastCheckedAt: new Date().toISOString()
          };
        }
        return {
          accountId: 'acc_b',
          debugPort: 9223,
          signedIn: true,
          sessionExpired: false,
          emailMasked: 'b***@gmail.com',
          accountKey: 'key_b',
          plan: 'FREE',
          planVerified: true,
          verificationSource: 'visible_account_subscription',
          lastCheckedAt: new Date().toISOString()
        };
      },
      getAvailableModels: async (accountId) => {
        await new Promise((r) => setTimeout(r, accountId === 'acc_a' ? 10 : 20));
        return accountId === 'acc_a'
          ? {
              models: [{ value: 'gemini-pro', name: 'Gemini Pro', badge: 'PRO', selected: true }],
              currentModel: 'gemini-pro',
              source: 'live'
            }
          : {
              models: [{ value: 'auto', name: 'Auto', badge: 'STANDARD', selected: true }],
              currentModel: 'auto',
              source: 'live'
            };
      }
    };

    const [resA, resB] = await Promise.all([
      detectionSvc.detect({ accountId: 'acc_a', probeOverride: probe, publishEvent: false }),
      detectionSvc.detect({ accountId: 'acc_b', probeOverride: probe, publishEvent: false })
    ]);

    assert.equal(resA.account.accountId, 'acc_a');
    assert.equal(resA.account.plan, 'GOOGLE_AI_PRO');
    assert.equal(resA.status, 'READY');
    assert.equal(resB.account.accountId, 'acc_b');
    assert.equal(resB.account.plan, 'FREE');
    assert.equal(resB.status, 'PARTIALLY_READY');

    assert.equal(detectionSvc.getLastResult('acc_a').account.plan, 'GOOGLE_AI_PRO');
    assert.equal(detectionSvc.getLastResult('acc_b').account.plan, 'FREE');
  } finally {
    cleanup();
  }
});

test('13 & 14: Initial REST/dashboard snapshot matches WebSocket broadcasts and reconnecting WS receives latest state', async () => {
  const { wf, controllers, events, cleanup } = createSyncHarness();
  try {
    controllers.set('acc_primary', { connected: true, debugPort: 9223 });
    await wf.detectAndApply({
      refresh: true,
      probeOverride: {
        getAccountSubscriptionInfo: async () => ({
          accountId: 'acc_primary',
          debugPort: 9223,
          signedIn: true,
          sessionExpired: false,
          emailMasked: 'ws***@gmail.com',
          accountKey: 'ws_key',
          plan: 'GOOGLE_AI_PRO',
          planVerified: true,
          verificationSource: 'visible_account_subscription',
          lastCheckedAt: new Date().toISOString()
        }),
        getAvailableModels: async () => ({
          models: [{ value: 'gemini-pro', name: 'Gemini Pro', badge: 'PRO', selected: true }],
          currentModel: 'gemini-pro',
          source: 'live',
          verifiedAt: new Date().toISOString()
        })
      }
    });

    const restSnapshot = wf.getSnapshot();
    const wsUpdateEvents = events.filter((e) => e.type === 'workforce_state_updated');
    assert.ok(wsUpdateEvents.length >= 1, 'Must broadcast authoritative workforce_state_updated over WebSocket');
    const latestWsSnapshot = wsUpdateEvents[wsUpdateEvents.length - 1].payload;

    assert.deepEqual(latestWsSnapshot.employees.gemini_pro_reviewer, restSnapshot.employees.gemini_pro_reviewer);
    assert.deepEqual(latestWsSnapshot.accountStatuses, restSnapshot.accountStatuses);

    // 14. Simulate WebSocket client reconnect receiving init payload
    const reconnectPayload = {
      type: 'init',
      payload: { workforce: wf.getSnapshot() }
    };
    assert.equal(reconnectPayload.payload.workforce.employees.gemini_pro_reviewer.derivedStatus, 'READY');
    assert.deepEqual(reconnectPayload.payload.workforce.accountStatuses, restSnapshot.accountStatuses);
  } finally {
    cleanup();
  }
});

test('15: Browser-dependent actions wait for in-flight initialization and pre-launch idle checks do not emit Browser Not Open errors', async () => {
  const logs = [];
  const bs = new BrowserService({
    broadcast: () => {},
    addLog: (source, level, message) => logs.push({ source, level, message })
  });

  // Pre-launch idle check when CDP port is closed should NOT emit an error log
  const ctrl = bs.getController('acc_primary');
  ctrl.checkCdpPortReady = async () => false;
  await ctrl.refreshAuthStatus();
  const errorLogs = logs.filter((l) => l.level === 'error' && /browser is not open/i.test(l.message));
  assert.equal(errorLogs.length, 0, 'Pre-launch idle check must not emit premature Browser is not open error');

  // Simultaneous browser-dependent action waits for in-flight _launchPromise
  let resolveLaunch;
  let launchFinished = false;
  ctrl.isLaunching = true;
  ctrl._launchPromise = new Promise((r) => {
    resolveLaunch = () => {
      launchFinished = true;
      ctrl.isLaunching = false;
      ctrl._launchPromise = null;
      ctrl.page = {
        isClosed: () => false,
        getUrl: async () => 'https://gemini.google.com/u/0/app',
        evaluate: async () => ({ signedIn: true, email: 'init@gmail.com', tierLabel: 'PRO', hasUpgradeBtn: false })
      };
      r({ status: 'ready' });
    };
  });

  let waitedForInit = false;
  ctrl.getAccountSubscriptionInfo = async () => {
    waitedForInit = launchFinished;
    return {
      signedIn: true,
      sessionExpired: false,
      emailMasked: 'in***@gmail.com',
      accountKey: 'init_key',
      plan: 'GOOGLE_AI_PRO',
      planVerified: true,
      verificationSource: 'visible_account_subscription',
      lastCheckedAt: new Date().toISOString()
    };
  };

  const pendingSub = bs.getAccountSubscriptionInfo('acc_primary');
  setTimeout(() => resolveLaunch(), 25);
  const subResult = await pendingSub;

  assert.equal(waitedForInit, true, 'Browser-dependent action must wait for initialization to finish');
  assert.equal(subResult.signedIn, true);
  assert.equal(subResult.plan, 'GOOGLE_AI_PRO');
});

test('16: Failed model verification never falsely marks an employee READY', async () => {
  const { wf, controllers, cleanup } = createSyncHarness();
  try {
    controllers.set('acc_primary', { connected: true, debugPort: 9223 });

    await wf.detectAndApply({
      refresh: true,
      probeOverride: {
        getAccountSubscriptionInfo: async () => ({
          accountId: 'acc_primary',
          debugPort: 9223,
          signedIn: true,
          sessionExpired: false,
          emailMasked: 'fail***@gmail.com',
          accountKey: 'fail_key',
          plan: 'GOOGLE_AI_PRO',
          planVerified: true,
          verificationSource: 'visible_account_subscription',
          lastCheckedAt: new Date().toISOString()
        }),
        getAvailableModels: async () => {
          throw new Error('Model picker DOM timeout');
        }
      }
    });

    const snap = wf.getSnapshot();
    assert.notEqual(snap.employees.gemini_pro_reviewer.derivedStatus, 'READY');
    assert.notEqual(snap.employees.gemini_translator.derivedStatus, 'READY');
    assert.equal(snap.employees.gemini_pro_reviewer.modelAvailability, 'UNAVAILABLE');
  } finally {
    cleanup();
  }
});

test('17: Transient UNKNOWN values do not overwrite verified auth/subscription/model state without a genuine invalidation event', () => {
  let state = createInitialAccountRuntimeStatus({
    accountId: 'acc_primary',
    provider: 'gemini',
    debugPort: 9223,
    googleAccountIndex: 0,
    sharedBrowser: true
  });

  state = applyBrowserLifecycleUpdate(state, { browserStatus: 'CONNECTED' });
  state = applyAccountAuthUpdate(state, {
    authStatus: 'SIGNED_IN',
    emailMasked: 'pro***@gmail.com',
    accountKey: 'key_pro_stable'
  });
  state = applyModelVerificationUpdate(state, {
    subscriptionType: 'PRO',
    subscriptionPlan: 'GOOGLE_AI_PRO',
    subscriptionLabel: 'Google AI Pro',
    subscriptionVerification: 'VERIFIED',
    modelAvailability: 'AVAILABLE',
    selectedModel: 'gemini-pro',
    selectedModelName: 'Gemini Pro',
    modelVerified: true,
    availableModels: ['auto', 'gemini-pro'],
    proModelAvailable: true,
    proModel: 'gemini-pro'
  });

  // Browser connection event alone must NOT overwrite auth or model verification
  state = applyBrowserLifecycleUpdate(state, { browserStatus: 'CONNECTED', browserMessage: 'Tab active' });
  assert.equal(state.authStatus, 'SIGNED_IN');
  assert.equal(state.subscriptionType, 'PRO');
  assert.equal(state.subscriptionVerification, 'VERIFIED');
  assert.equal(state.modelAvailability, 'AVAILABLE');

  // Transient UNKNOWN auth & model updates while still connected must NOT clobber verified state
  state = applyAccountAuthUpdate(state, { authStatus: 'UNKNOWN' });
  state = applyModelVerificationUpdate(state, {
    subscriptionType: 'UNKNOWN',
    subscriptionVerification: 'UNVERIFIED',
    modelAvailability: 'UNKNOWN'
  });
  assert.equal(state.authStatus, 'SIGNED_IN');
  assert.equal(state.subscriptionType, 'PRO');
  assert.equal(state.subscriptionVerification, 'VERIFIED');
  assert.equal(state.modelAvailability, 'AVAILABLE');
  assert.equal(state.selectedModel, 'gemini-pro');

  // Genuine invalidation (SESSION_EXPIRED) MUST clear stale verified subscription & model fields!
  state = applyAccountAuthUpdate(state, { authStatus: 'SESSION_EXPIRED' });
  assert.equal(state.authStatus, 'SESSION_EXPIRED');
  assert.equal(state.subscriptionType, 'UNKNOWN');
  assert.equal(state.subscriptionVerification, 'UNVERIFIED');
  assert.equal(state.modelAvailability, 'UNKNOWN');
  assert.equal(state.selectedModel, null);
  assert.equal(
    deriveEmployeeStatus({
      browserStatus: state.browserStatus,
      authStatus: state.authStatus,
      modelAvailability: state.modelAvailability
    }).status,
    'WAITING_FOR_SIGN_IN'
  );

  // ChatGPT controller also protects verified observedPlan/observedModel from transient UNKNOWN
  const cgCtrl = new ChatGPTBrowserController({ debugPort: 9226 });
  cgCtrl.observedPlan = 'PLUS';
  cgCtrl.observedPlanVerified = true;
  cgCtrl.observedModel = 'GPT-4o';
  cgCtrl.observedAccountKey = 'user@example.com';
  cgCtrl.refreshAuthStatus = async () => true;
  cgCtrl.inspectLiveDomSignals = async () => ({
    signedIn: true,
    bodySnippet: 'Welcome',
    upgradeText: '',
    planBadge: '',
    modelButtonText: ''
  });
  cgCtrl.getActiveAccountInfo = async () => ({ email: 'user@example.com' });
  return cgCtrl.getAccountSubscriptionInfo('acc_chatgpt_1').then(() => {
    assert.equal(cgCtrl.observedPlan, 'PLUS', 'Transient empty DOM must not clobber verified ChatGPT Plus plan');
    assert.equal(cgCtrl.observedModel, 'GPT-4o', 'Transient empty DOM must not clobber verified ChatGPT model');
  });
});

test('Live regression fix: ChatGPT healthy signed-in session without switcher label resolves to Web Session Default (READY, modelVerified=false) and Gemini Free background tab preserves Auto', async () => {
  const { wf, controllers, mockBrowser, cleanup } = createSyncHarness();
  try {
    // 1. ChatGPT signed-in healthy composer with empty modelButtonText (modelDetectionStatus='UNKNOWN') -> Web Session Default & READY
    controllers.set('acc_chatgpt_live', { connected: true, provider: 'chatgpt', debugPort: 9226 });
    await wf.syncChatGptAccount('acc_chatgpt_live', {
      accountId: 'acc_chatgpt_live',
      debugPort: 9226,
      signedIn: true,
      sessionExpired: false,
      emailMasked: 'th***@gmail.com',
      accountKey: 'cg_live_key',
      plan: 'FREE',
      planLabel: 'ChatGPT Free',
      planVerified: true,
      selectedModel: null,
      selectedModelLabel: null,
      modelVerified: false,
      modelDetectionStatus: 'UNKNOWN',
      sessionHealth: 'healthy',
      verificationSource: 'visible_account_subscription',
      lastCheckedAt: new Date().toISOString()
    });
    const snapCg = wf.getSnapshot();
    const cg = snapCg.chatgptReviewers.find((c) => c.accountId === 'acc_chatgpt_live');
    assert.ok(cg);
    assert.equal(cg.derivedStatus, 'READY');
    assert.equal(cg.modelAvailability, 'AVAILABLE');
    assert.equal(cg.modelVerified, false);
    assert.equal(cg.modelDetectionStatus, 'WEB_SESSION_DEFAULT');
    assert.equal(cg.selectedModelLabel, 'Web Session Default');

    // 2. Secondary Gemini Free tab whose background picker returned [] preserves active selected model 'Auto'
    controllers.set('acc_free_bg', {
      connected: true,
      provider: 'gemini',
      debugPort: 9223,
      googleAccountIndex: 1,
      subscription: {
        accountId: 'acc_free_bg',
        debugPort: 9223,
        signedIn: true,
        sessionExpired: false,
        emailMasked: 'th***@gmail.com',
        accountKey: 'free_bg_key',
        plan: 'FREE',
        planVerified: true,
        verificationSource: 'visible_account_subscription',
        lastCheckedAt: new Date().toISOString()
      }
    });
    mockBrowser.getAvailableModelsForAccount = async () => ({ models: [], currentModel: null, source: 'none', verifiedAt: null });
    mockBrowser.getSelectedModel = async () => ({ found: true, rawText: 'Auto', normalizedValue: 'auto' });

    const secRuntime = await wf.syncSecondaryGeminiAccount('acc_free_bg');
    assert.ok(secRuntime);
    assert.equal(secRuntime.browserStatus, 'CONNECTED');
    assert.equal(secRuntime.authStatus, 'SIGNED_IN');
    assert.equal(secRuntime.modelAvailability, 'AVAILABLE');
    assert.deepEqual(secRuntime.availableModels, ['Auto']);
    assert.equal(
      deriveEmployeeStatus({
        browserStatus: secRuntime.browserStatus,
        authStatus: secRuntime.authStatus,
        modelAvailability: secRuntime.modelAvailability
      }).status,
      'READY'
    );
  } finally {
    cleanup();
  }
});

test('Manual override matching: explicit fallback matches canonical/version-prefixed model names and never substitutes unrelated Auto when absent', async () => {
  const { wf, controllers, cleanup } = createSyncHarness();
  try {
    controllers.set('acc_primary', { connected: true, debugPort: 9223 });
    wf.updateModelConfig({ explicitFallbackModel: '4-neon' });

    const subProbe = async () => ({
      accountId: 'acc_primary',
      debugPort: 9223,
      signedIn: true,
      sessionExpired: false,
      emailMasked: 'pro***@gmail.com',
      accountKey: 'key_pro_override',
      plan: 'GOOGLE_AI_PRO',
      planVerified: true,
      verificationSource: 'visible_account_subscription',
      visibleEvidence: 'Google AI Pro',
      lastCheckedAt: new Date().toISOString()
    });

    // Case A: Live picker exposes "4 Neon" (and "4 Hydrogen", "Auto") -> selects "4 Neon" as STANDARD_REVIEW_FALLBACK
    const matchedRes = await wf.detectAndApply({
      refresh: true,
      probeOverride: {
        getAccountSubscriptionInfo: subProbe,
        getAvailableModels: async () => ({
          models: [
            { value: 'auto', name: 'Auto', label: 'Auto', selected: false },
            { value: '4-hydrogen', name: '4 Hydrogen', label: '4 Hydrogen', selected: false },
            { value: '4-neon', name: '4 Neon', label: '4 Neon', selected: true }
          ],
          currentModel: '4-neon',
          source: 'live',
          verifiedAt: new Date().toISOString()
        })
      }
    });
    assert.equal(matchedRes.recommended.reviewerMode, 'STANDARD_REVIEW_FALLBACK');
    assert.equal(matchedRes.recommended.reviewerModel, '4-neon');
    assert.equal(wf.getSnapshot().employees.gemini_pro_reviewer.actualModel, '4-neon');
    assert.equal(wf.getSnapshot().employees.gemini_pro_reviewer.derivedStatus, 'READY');

    // Case B: Live picker only exposes "Auto" -> MUST NOT silently substitute "Auto" for explicit fallback "4-neon"
    const missingRes = await wf.detectAndApply({
      refresh: true,
      probeOverride: {
        getAccountSubscriptionInfo: subProbe,
        getAvailableModels: async () => ({
          models: [{ value: 'auto', name: 'Auto', label: 'Auto', selected: true }],
          currentModel: 'auto',
          source: 'live',
          verifiedAt: new Date().toISOString()
        })
      }
    });
    assert.equal(missingRes.recommended.reviewerMode, 'UNAVAILABLE');
    assert.equal(missingRes.recommended.reviewerModel, null);
    assert.equal(wf.getSnapshot().employees.gemini_pro_reviewer.actualModel, null);
    assert.equal(wf.getSnapshot().employees.gemini_pro_reviewer.derivedStatus, 'WAITING_FOR_MODEL');
  } finally {
    cleanup();
  }
});

test('Automatic Pro reviewer detection: verified Google AI Pro auto-selects deeper unlocked model (4 Neon) with zero manual override, while Plus and standard-only stay WAITING_FOR_MODEL', async () => {
  const { wf, controllers, cleanup } = createSyncHarness();
  try {
    controllers.set('acc_primary', { connected: true, debugPort: 9223 });

    // Case 1: Verified Google AI Pro with live picker (no explicit PRO badge pill) and ZERO manual overrides
    await wf.detectAndApply({
      refresh: true,
      probeOverride: {
        getAccountSubscriptionInfo: async () => ({
          accountId: 'acc_primary',
          debugPort: 9223,
          signedIn: true,
          sessionExpired: false,
          emailMasked: 'th***@gmail.com',
          accountKey: 'key_pro_auto',
          plan: 'GOOGLE_AI_PRO',
          planVerified: true,
          verificationSource: 'visible_account_subscription',
          visibleEvidence: 'Google AI Pro',
          lastCheckedAt: new Date().toISOString()
        }),
        getAvailableModels: async () => ({
          models: [
            { value: 'auto', name: 'Auto', label: 'Auto', description: 'Adapts to your needs', selected: false },
            { value: '4-hydrogen', name: '4 Hydrogen', label: '4 Hydrogen', description: 'Everyday help', selected: false },
            { value: '4-neon', name: '4 Neon', label: '4 Neon', description: 'Deeper analysis', selected: true }
          ],
          allModels: [
            { value: 'auto', name: 'Auto', label: 'Auto', description: 'Adapts to your needs', locked: false, selected: false },
            { value: '4-hydrogen', name: '4 Hydrogen', label: '4 Hydrogen', description: 'Everyday help', locked: false, selected: false },
            { value: '4-neon', name: '4 Neon', label: '4 Neon', description: 'Deeper analysis', locked: false, selected: true },
            { value: '4-carbon', name: '4 Carbon', label: '4 Carbon', description: 'Code & complex work', locked: true, selected: false }
          ],
          currentModel: '4-neon',
          source: 'live',
          verifiedAt: new Date().toISOString()
        })
      }
    });

    const proAutoSnap = wf.getSnapshot();
    assert.equal(proAutoSnap.employees.gemini_translator.actualModel, 'auto');
    assert.equal(proAutoSnap.employees.gemini_translator.derivedStatus, 'READY');
    assert.equal(proAutoSnap.employees.gemini_pro_reviewer.actualModel, '4-neon');
    assert.equal(proAutoSnap.employees.gemini_pro_reviewer.actualModelName, '4 Neon');
    assert.equal(proAutoSnap.employees.gemini_pro_reviewer.isExplicitFallback, false);
    assert.equal(proAutoSnap.employees.gemini_pro_reviewer.modelTier, 'UNKNOWN');
    assert.equal(proAutoSnap.employees.gemini_pro_reviewer.modelAvailability, 'AVAILABLE');
    assert.equal(proAutoSnap.employees.gemini_pro_reviewer.derivedStatus, 'READY');

    // Case 2: Verified Google AI Plus with the exact same picker MUST NOT auto-promote to Pro Reviewer
    await wf.detectAndApply({
      refresh: true,
      probeOverride: {
        getAccountSubscriptionInfo: async () => ({
          accountId: 'acc_primary',
          debugPort: 9223,
          signedIn: true,
          sessionExpired: false,
          emailMasked: 'pl***@gmail.com',
          accountKey: 'key_plus_auto',
          plan: 'GOOGLE_AI_PLUS',
          planVerified: true,
          verificationSource: 'visible_account_subscription',
          visibleEvidence: 'Google AI Plus',
          lastCheckedAt: new Date().toISOString()
        }),
        getAvailableModels: async () => ({
          models: [
            { value: 'auto', name: 'Auto', label: 'Auto', description: 'Adapts to your needs', selected: true },
            { value: '4-neon', name: '4 Neon', label: '4 Neon', description: 'Deeper analysis', selected: false }
          ],
          currentModel: 'auto',
          source: 'live',
          verifiedAt: new Date().toISOString()
        })
      }
    });

    const plusSnap = wf.getSnapshot();
    assert.equal(plusSnap.employees.gemini_pro_reviewer.actualModel, null);
    assert.equal(plusSnap.employees.gemini_pro_reviewer.derivedStatus, 'WAITING_FOR_MODEL');

    // Case 3: Verified Google AI Pro with ONLY Auto + Free-tier 4 Hydrogen ("Everyday help") stays WAITING_FOR_MODEL
    await wf.detectAndApply({
      refresh: true,
      probeOverride: {
        getAccountSubscriptionInfo: async () => ({
          accountId: 'acc_primary',
          debugPort: 9223,
          signedIn: true,
          sessionExpired: false,
          emailMasked: 'th***@gmail.com',
          accountKey: 'key_pro_std_only',
          plan: 'GOOGLE_AI_PRO',
          planVerified: true,
          verificationSource: 'visible_account_subscription',
          visibleEvidence: 'Google AI Pro',
          lastCheckedAt: new Date().toISOString()
        }),
        getAvailableModels: async () => ({
          models: [
            { value: 'auto', name: 'Auto', description: 'Adapts to your needs', selected: true },
            { value: '4-hydrogen', name: '4 Hydrogen', description: 'Everyday help', selected: false }
          ],
          currentModel: 'auto',
          source: 'live',
          verifiedAt: new Date().toISOString()
        })
      }
    });

    const proStdSnap = wf.getSnapshot();
    assert.equal(proStdSnap.employees.gemini_pro_reviewer.actualModel, null);
    assert.equal(proStdSnap.employees.gemini_pro_reviewer.derivedStatus, 'WAITING_FOR_MODEL');
  } finally {
    cleanup();
  }
});

test('Room 103 keeps a switching profile paused despite a ready runtime record', async () => {
  const {wf, controllers, cleanup} = createSyncHarness();
  try {
    const accountId = 'acc_chatgpt_switch';
    controllers.set(accountId, {connected:true, provider:'chatgpt', debugPort:9235});
    await wf.syncChatGptAccount(accountId, {
      accountId, debugPort:9235, signedIn:true, sessionExpired:false, plan:'FREE',
      planVerified:true, sessionHealth:'healthy', lastCheckedAt:new Date().toISOString()
    });
    const dir = path.join(wf.rootDir, 'backend', 'data');
    fs.mkdirSync(dir, {recursive:true});
    fs.writeFileSync(path.join(dir,'accounts.json'),JSON.stringify([{
      id:accountId, provider:'chatgpt', debugPort:9235, status:'cooldown', switchPending:true
    }]));
    const reviewers = wf.getSnapshot().chatgptReviewers.filter(row=>row.accountId===accountId);
    assert.equal(reviewers.length,1);
    assert.equal(reviewers[0].ready,false);
    assert.equal(reviewers[0].derivedStatus,'WAITING_FOR_SIGN_IN');
    assert.match(reviewers[0].statusReason,/Verify/);
  } finally {
    cleanup();
  }
});

test('Startup retries a partial Neon-only picker and restores the configured Auto reviewer', async () => {
  const {wf, controllers, mockBrowser, cleanup} = createSyncHarness();
  try {
    const {parsePickerMenuItems} = require('../src/engine/geminiBrowser');
    const models = parsePickerMenuItems([
      ['Auto', 'Adapts to your needs'], ['Everyday help', 'Helium'],
      ['check_small', 'Deeper analysis', 'Neon']
    ]);
    assert.deepEqual(models.map(m => m.value), ['auto', 'helium', 'neon']);
    assert.equal(models[2].selected, true);
    controllers.set('acc_primary', {connected:true, debugPort:9223, subscription:{
      accountId:'acc_primary', signedIn:true, sessionExpired:false, plan:'UNKNOWN',
      planVerified:false, verificationSource:'none', lastCheckedAt:new Date().toISOString()
    }});
    wf.updateModelConfig({explicitFallbackModel:'auto'});
    let retry;
    wf.scheduleBoundedRetry = (id, attempt, fn) => {
      assert.equal(id, 'acc_primary');
      assert.equal(attempt, 1);
      retry = fn;
    };
    let probes = 0;
    mockBrowser.getAvailableModelsForAccount = async () => ({
      models: ++probes === 1 ? [models[2]] : models, currentModel:'neon',
      source:'live', verifiedAt:new Date().toISOString()
    });
    await wf.triggerPrimaryDetectionWithBackoff('startup');
    assert.equal(wf.getLatestDetection().recommended.reviewerMode, 'UNAVAILABLE');
    await retry();
    assert.equal(probes, 2);
    const current = wf.getLatestDetection();
    assert.equal(current.account.planVerified, false);
    assert.equal(current.recommended.reviewerMode, 'STANDARD_REVIEW_FALLBACK');
    assert.equal(current.recommended.reviewerModel, 'auto');
  } finally { cleanup(); }
});
