import { Injectable } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { WsHubService } from '../events/ws-hub.service';
import {
  ClassifiedModel,
  classifyModels,
  ModelDiscoverySource
} from '../workforce/model-classifier';

// Updated controller loader v3: multi-account isolated Chrome pools
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { GeminiBrowserController } = require('../engine/geminiBrowser');

export interface ModelSwitchResult {
  success: boolean;
  verified: boolean;
  model: string;
  requestedModel: string;
  observedModel: string | null;
  observedLabel?: string | null;
  error?: string | null;
}

export interface AvailableModelsResult {
  models: ClassifiedModel[];
  allModels?: Array<
    ClassifiedModel & {
      visibleBadge?: string;
      availability?: 'AVAILABLE' | 'LOCKED' | 'UNAVAILABLE';
      selectionVerified?: boolean;
      locked?: boolean;
    }
  >;
  currentModel: string | null;
  source: ModelDiscoverySource;
  verifiedAt: string | null;
  fallbackSuggestions?: ClassifiedModel[];
}

export interface BrowserAccountSubscriptionResult {
  accountId: string;
  signedIn: boolean;
  sessionExpired: boolean;
  emailMasked: string | null;
  accountKey: string | null;
  plan: 'FREE' | 'GOOGLE_AI_PLUS' | 'GOOGLE_AI_PRO' | 'GOOGLE_AI_ULTRA' | 'WORKSPACE_OR_ORGANIZATION' | 'UNKNOWN';
  planVerified: boolean;
  verificationSource: 'visible_account_subscription' | 'none';
  visibleEvidence?: string | null;
  lastCheckedAt: string;
}

const STATIC_FALLBACK_SUGGESTIONS: ClassifiedModel[] = classifyModels(
  [
    { value: 'auto', name: 'Auto', label: 'Auto (Unverified suggestion)', description: 'Unverified static suggestion' }
  ],
  { source: 'fallback', verifiedAt: null }
);

@Injectable()
export class BrowserService {
  public readonly controller: any;
  private readonly controllers = new Map<string, any>();
  private readonly rootDir = path.resolve(__dirname, '..', '..');
  private rrIndex = 0;
  private cachedModels: ClassifiedModel[] = [];
  private cachedAllModels: AvailableModelsResult['allModels'] = [];
  private cachedCurrentModel: string | null = null;
  private cachedVerifiedAt: string | null = null;
  public readonly onBrowserReadyListeners: Array<(accountId: string) => void> = [];

  constructor(private readonly wsHub: WsHubService) {
    const primaryDir = path.join(this.rootDir, 'data', 'chrome-profiles', 'acc_primary');
    this.controller = new GeminiBrowserController({
      debugPort: 9223,
      userDataDir: primaryDir
    });

    this.controllers.set('acc_primary', this.controller);
    this.attachControllerEvents('acc_primary', this.controller);

    // Auto-load any other registered Google accounts from disk
    this.loadAllAccountsFromDisk();
  }

  public loadAllAccountsFromDisk() {
    const storagePath = path.join(this.rootDir, 'data', 'accounts.json');
    if (!fs.existsSync(storagePath)) return;
    try {
      const raw = fs.readFileSync(storagePath, 'utf8');
      const accounts = JSON.parse(raw);
      if (Array.isArray(accounts)) {
        const primaryMeta = accounts.find((a: any) => a && a.id === 'acc_primary');
        if (primaryMeta?.debugPort) {
          this.controller.debugPort = primaryMeta.debugPort;
        }
        for (const acc of accounts) {
          if (!acc || !acc.id || acc.id === 'acc_primary') continue;
          const port = acc.debugPort || 9224;
          const profileDir = acc.profileDir || path.join(this.rootDir, 'data', 'chrome-profiles', acc.id);
          this.getOrCreateController(acc.id, port, profileDir);
        }
      }
    } catch (_) {}
  }

  public recordAccountServed(accountId: string, latencyMs?: number) {
    const storagePath = path.join(this.rootDir, 'data', 'accounts.json');
    try {
      if (!fs.existsSync(storagePath)) return;
      const accounts = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
      const target = accounts.find((a: any) => a.id === accountId);
      if (target) {
        target.requestsServed = (target.requestsServed || 0) + 1;
        target.lastActive = 'Active now';
        if (latencyMs) {
          target.latencyMs = Math.round(target.latencyMs ? (target.latencyMs + latencyMs) / 2 : latencyMs);
        }
        fs.writeFileSync(storagePath, JSON.stringify(accounts, null, 2), 'utf8');
        this.wsHub.broadcast('accounts_updated', { accountId, requestsServed: target.requestsServed });
      }
    } catch (_) {}
  }

  public setAccountInFlight(accountId: string, delta: number) {
    const storagePath = path.join(this.rootDir, 'data', 'accounts.json');
    try {
      if (!fs.existsSync(storagePath)) return;
      const accounts = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
      const target = accounts.find((a: any) => a.id === accountId);
      if (target) {
        target.inFlight = Math.max(0, (target.inFlight || 0) + delta);
        fs.writeFileSync(storagePath, JSON.stringify(accounts, null, 2), 'utf8');
        this.wsHub.broadcast('accounts_updated', { accountId, inFlight: target.inFlight });
      }
    } catch (_) {}
  }

  public getReadyWorkers(): { id: string; email?: string; tier?: string; debugPort?: number; controller: any }[] {
    this.loadAllAccountsFromDisk();
    const workers: { id: string; email?: string; tier?: string; debugPort?: number; controller: any }[] = [];
    const storagePath = path.join(this.rootDir, 'data', 'accounts.json');
    let accountsList: any[] = [];
    try {
      if (fs.existsSync(storagePath)) accountsList = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
    } catch (_) {}

    for (const [id, ctrl] of this.controllers.entries()) {
      const accMeta = accountsList.find((a) => a.id === id);
      const isPaused = accMeta?.status === 'cooldown';
      if (isPaused) continue;
      workers.push({
        id,
        email: accMeta?.email || id,
        tier: accMeta?.tier || (id === 'acc_primary' ? 'PRO' : 'FREE'),
        debugPort: accMeta?.debugPort || (id === 'acc_primary' ? 9223 : undefined),
        controller: ctrl
      });
    }

    return workers.length > 0 ? workers : [{ id: 'acc_primary', tier: 'PRO', controller: this.controller }];
  }

  public getPoolRouter() {
    const self = this;
    return {
      getReadyWorkers: () => self.getReadyWorkers(),
      getStatus: (accId?: string) => self.getStatus(accId),
      clearQueue: (reason?: string) => {
        for (const ctrl of self.controllers.values()) {
          if (ctrl && ctrl.clearQueue) ctrl.clearQueue(reason);
        }
      },
      enqueuePrompt: async (promptText: string, options: any = {}) => {
        const allWorkers = self.getReadyWorkers();
        const requestedModel = String(options.model || '').trim().toLowerCase();
        // Free accounts only have "auto" unlocked (Hydrogen/Neon/Carbon are locked with padlock).
        // Route explicit non-auto model requests to PRO/subscribed accounts only!
        const eligibleWorkers =
          !options.accountId && requestedModel && requestedModel !== 'auto' && requestedModel !== 'default'
            ? allWorkers.filter((w) => String(w.tier || '').toUpperCase() === 'PRO' || w.id === 'acc_primary')
            : allWorkers;
        const workers = eligibleWorkers.length > 0 ? eligibleWorkers : allWorkers;
        let chosenWorker = workers[0];

        if (options.accountId) {
          const found = allWorkers.find((w) => w.id === options.accountId);
          if (found) chosenWorker = found;
        } else if (workers.length > 1) {
          // Round robin with queue balancing
          const sorted = [...workers].sort(
            (a, b) => (a.controller.queue?.length || 0) - (b.controller.queue?.length || 0)
          );
          if ((sorted[0].controller.queue?.length || 0) === (sorted[1].controller.queue?.length || 0)) {
            chosenWorker = workers[self.rrIndex % workers.length];
            self.rrIndex++;
          } else {
            chosenWorker = sorted[0];
          }
        }

        const accountId = chosenWorker.id;
        const port = chosenWorker.debugPort || (accountId === 'acc_primary' ? 9223 : 9224);
        const startTime = Date.now();

        self.setAccountInFlight(accountId, 1);
        self.wsHub.addLog(
          'gemini',
          'info',
          `[Router] Dispatched task to Account [${accountId}] (${chosenWorker.email || ''} Port ${port})`
        );

        try {
          const res = await chosenWorker.controller.enqueuePrompt(promptText, {
            ...options,
            statusLabel: `[${chosenWorker.email || accountId}] ${options.statusLabel || 'Translating...'}`
          });
          const latency = Date.now() - startTime;
          self.recordAccountServed(accountId, latency);
          self.wsHub.addLog(
            'gemini',
            'success',
            `[Router] Account [${accountId}] (${chosenWorker.email || ''}) finished in ${latency}ms`
          );
          return res;
        } catch (err: any) {
          self.wsHub.addLog(
            'gemini',
            'error',
            `[Router] Task failed on Account [${accountId}]: ${err.message}`
          );
          throw err;
        } finally {
          self.setAccountInFlight(accountId, -1);
        }
      }
    };
  }

  private attachControllerEvents(accountId: string, controller: any) {
    let prevStatus: string | null = null;
    controller.on('status', (statusObj: any) => {
      this.wsHub.broadcast('browser_status', { accountId, ...statusObj });
      if (statusObj.status === 'ready' && prevStatus !== 'ready') {
        for (const listener of this.onBrowserReadyListeners) {
          try {
            listener(accountId);
          } catch (_) {}
        }
      }
      prevStatus = statusObj.status;
      if (statusObj.currentAction && statusObj.currentAction !== 'Idle') {
        const level =
          statusObj.status === 'ready'
            ? 'success'
            : statusObj.status === 'login_required'
            ? 'warn'
            : statusObj.status === 'disconnected'
            ? 'error'
            : 'info';
        this.wsHub.addLog('browser', level, `[${accountId}] ${statusObj.currentAction}`, {
          accountId,
          status: statusObj.status,
          queueLength: statusObj.queueLength
        });
      }
    });
  }

  getController(accountId = 'acc_primary') {
    return this.controllers.get(accountId) || this.controller;
  }

  getOrCreateController(accountId: string, debugPort: number, profileDir?: string) {
    if (this.controllers.has(accountId)) {
      return this.controllers.get(accountId);
    }
    const targetDir = profileDir || path.join(this.rootDir, 'data', 'chrome-profiles', accountId);
    const ctrl = new GeminiBrowserController({
      debugPort,
      userDataDir: targetDir
    });
    this.controllers.set(accountId, ctrl);
    this.attachControllerEvents(accountId, ctrl);
    return ctrl;
  }

  getStatus(accountId = 'acc_primary') {
    const ctrl = this.getController(accountId);
    return ctrl ? ctrl.getStatus() : { status: 'disconnected', currentAction: 'No browser' };
  }

  async getActiveAccountInfo(accountId = 'acc_primary') {
    const ctrl = this.getController(accountId);
    try {
      if (ctrl && typeof ctrl.getActiveAccountInfo === 'function') {
        return await ctrl.getActiveAccountInfo();
      }
    } catch (_) {}
    return null;
  }

  async refreshAuthStatus(accountId = 'acc_primary') {
    const ctrl = this.getController(accountId);
    if (!ctrl) return { status: 'disconnected' };
    await ctrl.refreshAuthStatus();
    return ctrl.getStatus();
  }

  async launchBrowser(accountId = 'acc_primary') {
    const ctrl = this.getController(accountId);
    this.wsHub.addLog('browser', 'info', `Initiating Google Chrome launch for [${accountId}]...`);
    try {
      const res = await ctrl.launchBrowser();
      this.wsHub.addLog('browser', 'success', `Chrome browser launched for [${accountId}] (status: ${res.status})`);
      return res;
    } catch (err: any) {
      this.wsHub.addLog('browser', 'error', `Failed to launch Chrome for [${accountId}]: ${err.message}`);
      throw err;
    }
  }

  async launchBrowserForAccount(account: { id: string; debugPort: number; profileDir?: string }) {
    const ctrl = this.getOrCreateController(account.id, account.debugPort, account.profileDir);
    this.wsHub.addLog(
      'browser',
      'info',
      `Opening separate Chrome window for account [${account.id}] on port ${account.debugPort}...`
    );
    try {
      const res = await ctrl.launchBrowser();
      this.wsHub.addLog(
        'browser',
        'success',
        `Separate Chrome window ready for [${account.id}] (port ${account.debugPort})`
      );
      return res;
    } catch (err: any) {
      this.wsHub.addLog(
        'browser',
        'error',
        `Failed opening Chrome for [${account.id}]: ${err.message}`
      );
      throw err;
    }
  }

  async checkAccountAuth(accountId: string, debugPort?: number, profileDir?: string) {
    let ctrl = this.controllers.get(accountId);
    if (!ctrl && debugPort) {
      ctrl = this.getOrCreateController(accountId, debugPort, profileDir);
    }
    if (!ctrl) {
      return { status: { status: 'disconnected' }, info: null };
    }

    try {
      await ctrl.refreshAuthStatus();
      const status = ctrl.getStatus();
      const info = await ctrl.getActiveAccountInfo();
      return { status, info };
    } catch (err: any) {
      return { status: { status: 'error', lastError: err.message }, info: null };
    }
  }

  async closeBrowserForAccount(accountId: string) {
    const ctrl = this.controllers.get(accountId);
    if (ctrl) {
      try {
        if (ctrl.chromeProcess) {
          ctrl.chromeProcess.kill();
        }
      } catch (_) {}
      this.controllers.delete(accountId);
    }
    return { ok: true };
  }

  async startNewChat(accountId = 'acc_primary') {
    const ctrl = this.getController(accountId);
    this.wsHub.addLog('gemini', 'info', `Resetting chat session on gemini.google.com for [${accountId}]...`);
    await ctrl.startNewChat();
    this.wsHub.addLog('gemini', 'success', `New chat session ready in Gemini Web for [${accountId}]`);
    return ctrl.getStatus();
  }

  async getAccountSubscriptionInfo(accountId = 'acc_primary'): Promise<BrowserAccountSubscriptionResult> {
    const ctrl = this.getController(accountId);
    if (!ctrl || typeof ctrl.getAccountSubscriptionInfo !== 'function') {
      return {
        accountId,
        signedIn: false,
        sessionExpired: false,
        emailMasked: null,
        accountKey: null,
        plan: 'UNKNOWN',
        planVerified: false,
        verificationSource: 'none',
        visibleEvidence: 'Browser controller unavailable',
        lastCheckedAt: new Date().toISOString()
      };
    }

    if ((!ctrl.page || ctrl.page.isClosed()) && typeof ctrl.refreshAuthStatus === 'function') {
      try {
        await ctrl.refreshAuthStatus();
      } catch (_) {}
    }

    if (!ctrl.page || ctrl.page.isClosed()) {
      return {
        accountId,
        signedIn: false,
        sessionExpired: false,
        emailMasked: null,
        accountKey: null,
        plan: 'UNKNOWN',
        planVerified: false,
        verificationSource: 'none',
        visibleEvidence: 'Gemini browser is not open',
        lastCheckedAt: new Date().toISOString()
      };
    }

    const res = await ctrl.getAccountSubscriptionInfo();
    return {
      accountId,
      signedIn: Boolean(res?.signedIn),
      sessionExpired: Boolean(res?.sessionExpired),
      emailMasked: res?.emailMasked ?? null,
      accountKey: res?.accountKey ?? null,
      plan: res?.plan || 'UNKNOWN',
      planVerified: Boolean(res?.planVerified),
      verificationSource: res?.verificationSource === 'visible_account_subscription' ? 'visible_account_subscription' : 'none',
      visibleEvidence: res?.visibleEvidence ?? null,
      lastCheckedAt: res?.lastCheckedAt || new Date().toISOString()
    };
  }

  async getAvailableModels(refresh = false): Promise<AvailableModelsResult> {
    if (!refresh && this.cachedModels.length > 0) {
      const cached = this.cachedModels.map((m) => ({
        ...m,
        verificationSource: 'CACHE' as const
      }));
      return {
        models: cached,
        allModels: (this.cachedAllModels || []).map((m) => ({
          ...m,
          verificationSource: 'CACHE' as const
        })),
        currentModel: this.cachedCurrentModel,
        source: 'cache',
        verifiedAt: this.cachedVerifiedAt
      };
    }

    const readyWorkers = this.getReadyWorkers();
    for (const w of readyWorkers) {
      const ctrl = w.controller;
      if (!ctrl || typeof ctrl.getAvailableModels !== 'function') continue;

      // Auto-attach to an already-running Chrome CDP session if page is not attached yet
      if ((!ctrl.page || ctrl.page.isClosed()) && typeof ctrl.refreshAuthStatus === 'function') {
        try {
          await ctrl.refreshAuthStatus();
        } catch (_) {}
      }

      if (ctrl.page && !ctrl.page.isClosed()) {
        try {
          const result = await ctrl.getAvailableModels();
          if (result && Array.isArray(result.models) && result.models.length > 0) {
            const verifiedAt = result.verifiedAt || new Date().toISOString();
            const classified = classifyModels(result.models, {
              source: 'live',
              verifiedAt
            });
            const rawAll = Array.isArray(result.allModels) && result.allModels.length > 0
              ? result.allModels
              : result.models;
            const classifiedAll = rawAll.map((rawItem: any) => {
              const base = classifyModels([rawItem], { source: 'live', verifiedAt })[0];
              return {
                ...base,
                visibleBadge: rawItem.visibleBadge || rawItem.badge || undefined,
                availability: rawItem.locked ? ('LOCKED' as const) : ('AVAILABLE' as const),
                selectionVerified: Boolean(rawItem.selectionVerified || rawItem.selected),
                locked: Boolean(rawItem.locked)
              };
            });

            if (classified.length > 0) {
              this.cachedModels = classified;
              this.cachedAllModels = classifiedAll;
              this.cachedCurrentModel = result.currentModel || classified[0].value;
              this.cachedVerifiedAt = verifiedAt;
              this.wsHub.broadcast('models_updated', {
                models: this.cachedModels,
                allModels: this.cachedAllModels,
                currentModel: this.cachedCurrentModel,
                source: 'live',
                verifiedAt
              });
              return {
                models: this.cachedModels,
                allModels: this.cachedAllModels,
                currentModel: this.cachedCurrentModel,
                source: 'live',
                verifiedAt
              };
            }
          }
        } catch (_) {}
      }
    }

    // Never return hardcoded fallback models as proof of live availability.
    return {
      models: [],
      allModels: [],
      currentModel: null,
      source: 'none',
      verifiedAt: null,
      fallbackSuggestions: STATIC_FALLBACK_SUGGESTIONS
    };
  }

  async getSelectedModel(accountId = 'acc_primary'): Promise<{
    found: boolean;
    rawText: string | null;
    normalizedValue: string | null;
  }> {
    const ctrl = this.getController(accountId);
    if (!ctrl || typeof ctrl.getSelectedModel !== 'function') {
      return { found: false, rawText: null, normalizedValue: null };
    }
    try {
      return await ctrl.getSelectedModel();
    } catch (_) {
      return { found: false, rawText: null, normalizedValue: null };
    }
  }

  async switchModel(model: string, accountId = 'acc_primary'): Promise<ModelSwitchResult> {
    const ctrl = this.getController(accountId);
    this.wsHub.addLog('browser', 'info', `Switching Gemini model in browser to: ${model}...`);
    const rawResult = await ctrl.switchModel(model);

    // Support both structured switch result and legacy boolean return
    const result: ModelSwitchResult =
      rawResult && typeof rawResult === 'object'
        ? {
            success: Boolean(rawResult.success && rawResult.verified),
            verified: Boolean(rawResult.verified),
            model: rawResult.observedModel || model,
            requestedModel: rawResult.requestedModel || model,
            observedModel: rawResult.observedModel ?? null,
            observedLabel: rawResult.observedLabel ?? null,
            error: rawResult.error ?? null
          }
        : {
            success: Boolean(rawResult),
            verified: false,
            model,
            requestedModel: model,
            observedModel: null,
            observedLabel: null,
            error: rawResult ? 'Switch returned without post-selection verification' : `Failed to switch to ${model}`
          };

    if (result.success && result.verified) {
      this.cachedCurrentModel = result.observedModel || model;
      this.wsHub.addLog(
        'browser',
        'success',
        `Gemini model switched & verified: requested=${result.requestedModel}, observed=${result.observedLabel || result.observedModel}`
      );
    } else {
      this.wsHub.addLog(
        'browser',
        'error',
        `Gemini model switch/verification failed: requested=${result.requestedModel}, observed=${result.observedLabel || result.observedModel || 'none'} (${result.error || 'unverified'})`
      );
    }

    return result;
  }

  async captureScreenshotBase64(accountId = 'acc_primary') {
    const ctrl = this.getController(accountId);
    return ctrl.captureScreenshotBase64();
  }

  async enqueuePrompt(promptText: string, options: any = {}) {
    return this.getPoolRouter().enqueuePrompt(promptText, options);
  }
}
