import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { WsHubService } from '../events/ws-hub.service';
import {
  ClassifiedModel,
  classifyModels,
  ModelDiscoverySource
} from '../workforce/model-classifier';
import { AccountAuthState, BrowserConnectionState } from '../workforce/workforce.types';

export interface BrowserLifecycleEvent {
  accountId: string;
  provider: 'gemini' | 'chatgpt';
  debugPort: number;
  googleAccountIndex?: number;
  sharedBrowser: boolean;
  browserStatus: BrowserConnectionState;
  authHint?: AccountAuthState;
  rawStatus: string;
  message: string;
  hasEverConnected: boolean;
  timestamp: string;
}

// Updated controller loader v3: multi-account isolated Chrome pools
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { GeminiBrowserController } = require('../engine/geminiBrowser');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ChatGPTBrowserController, chatGptModelsMatch } = require('../engine/chatgptBrowser');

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
  debugPort?: number | null;
  signedIn: boolean;
  sessionExpired: boolean;
  emailMasked: string | null;
  accountKey: string | null;
  plan: 'FREE' | 'GOOGLE_AI_PLUS' | 'GOOGLE_AI_PRO' | 'GOOGLE_AI_ULTRA' | 'WORKSPACE_OR_ORGANIZATION' | 'UNKNOWN';
  planLabel?: string;
  savedPlan?: BrowserAccountSubscriptionResult['plan'];
  planVerified: boolean;
  selectedModel?: string | null;
  selectedModelLabel?: string | null;
  modelVerified?: boolean;
  modelSelectionVerified?: boolean;
  modelDetectionStatus?: string;
  sessionHealth?: string;
  verificationSource: 'visible_account_subscription' | 'none';
  visibleEvidence?: string | null;
  lastCheckedAt: string;
}

// Historical context for display only. Never used for model access or selection.
export function matchingSavedPlan(rows: any[], id: string, live: BrowserAccountSubscriptionResult) {
  if (!live.signedIn || live.sessionExpired || !live.accountKey || live.plan !== 'UNKNOWN') return;
  const row = rows.find(a => a.id === id && a.provider !== 'chatgpt');
  if (!row?.planVerified || !row.email?.includes('@') || !['GOOGLE_AI_PRO','GOOGLE_AI_PLUS','GOOGLE_AI_ULTRA','WORKSPACE_OR_ORGANIZATION','FREE'].includes(row.plan)) return;
  const key = createHash('sha256').update(row.email.trim().toLowerCase()).digest('hex').slice(0,16);
  if (key === live.accountKey) return row.plan as BrowserAccountSubscriptionResult['plan'];
}

export interface AccountModelCacheEntry {
  accountId: string;
  accountKey: string | null;
  plan: string | null;
  models: ClassifiedModel[];
  allModels: NonNullable<AvailableModelsResult['allModels']>;
  selectedModel: string | null;
  source: ModelDiscoverySource;
  lastVerifiedAt: string | null;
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
  private readonly modelOwners = new Map<string, Pick<AccountModelCacheEntry, 'accountKey' | 'plan'>>();
  private readonly accountModelCaches = new Map<string, AccountModelCacheEntry>();
  private readonly inFlightSwitches = new Map<string, Promise<ModelSwitchResult>>();
  private readonly inFlightByAccount = new Map<string, number>();
  private readonly failedAccounts = new Set<string>();
  public readonly onBrowserReadyListeners: Array<(accountId: string) => void> = [];
  public readonly onBrowserLifecycleListeners: Array<(event: BrowserLifecycleEvent) => void> = [];
  public readonly onAccountDetectedListeners: Array<
    (event: {
      accountId: string;
      provider: 'gemini' | 'chatgpt';
      debugPort?: number;
      googleAccountIndex?: number;
      subscription: BrowserAccountSubscriptionResult;
      availableModels?: string[];
    }) => void
  > = [];

  public notifyAccountDetected(event: {
    accountId: string;
    provider: 'gemini' | 'chatgpt';
    debugPort?: number;
    googleAccountIndex?: number;
    subscription: BrowserAccountSubscriptionResult;
    availableModels?: string[];
  }) {
    for (const listener of this.onAccountDetectedListeners) {
      try {
        listener(event);
      } catch (_) {}
    }
  }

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
        const primaryMeta = accounts.find(
          (a: any) => a && (a.provider || 'gemini') !== 'chatgpt' && (a.isPrimary || a.id === 'acc_primary')
        );
        if (primaryMeta?.debugPort) {
          this.controller.debugPort = primaryMeta.debugPort;
        }
        const primaryPort = primaryMeta?.debugPort || 9223;
        const profilesRoot = path.join(this.rootDir, 'data', 'chrome-profiles');
        const primaryProfile = primaryMeta?.profileDir || path.join(profilesRoot, 'acc_primary');

        const usedPorts = new Set<number>([primaryPort]);
        const usedGeminiProfiles = new Set<string>([path.resolve(primaryProfile)]);
        const usedChatGptProfiles = new Set<string>();
        let fallbackGeminiIdx = 1;

        for (const acc of accounts) {
          if (!acc || !acc.id || acc.id === 'acc_primary') continue;
          if (acc.provider === 'chatgpt') continue;
          const port = acc.debugPort || primaryPort;
          const profileDir = acc.profileDir || path.join(profilesRoot, acc.id);
          const googleAccountIndex =
            typeof acc.googleAccountIndex === 'number' ? acc.googleAccountIndex : fallbackGeminiIdx++;
          usedPorts.add(port);
          usedGeminiProfiles.add(path.resolve(profileDir));
          this.getOrCreateController(acc.id, port, profileDir, 'gemini', googleAccountIndex);
        }

        let nextIsolatedPort = Math.max(9225, ...Array.from(usedPorts)) + 1;
        for (const acc of accounts) {
          if (!acc || !acc.id || acc.provider !== 'chatgpt') continue;
          let port = Number(acc.debugPort);
          if (!Number.isInteger(port) || port < 1024 || port > 65535 || usedPorts.has(port)) {
            while (usedPorts.has(nextIsolatedPort)) nextIsolatedPort++;
            port = nextIsolatedPort++;
          }
          usedPorts.add(port);

          let profileDir = String(acc.profileDir || '').trim();
          const resolvedKey = profileDir ? path.resolve(profileDir) : '';
          if (!resolvedKey || usedGeminiProfiles.has(resolvedKey) || usedChatGptProfiles.has(resolvedKey)) {
            const safeId = String(acc.id).replace(/[^a-zA-Z0-9._-]/g, '_') || 'acc_chatgpt';
            profileDir = path.join(profilesRoot, safeId);
            let suffix = 1;
            while (
              usedGeminiProfiles.has(path.resolve(profileDir)) ||
              usedChatGptProfiles.has(path.resolve(profileDir))
            ) {
              profileDir = path.join(
                profilesRoot,
                suffix === 1 ? `${safeId}_isolated` : `${safeId}_isolated_${suffix}`
              );
              suffix++;
            }
          }
          usedChatGptProfiles.add(path.resolve(profileDir));
          this.getOrCreateController(acc.id, port, profileDir, 'chatgpt', 0);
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
    const nextInFlight = Math.max(0, (this.inFlightByAccount.get(accountId) || 0) + delta);
    this.inFlightByAccount.set(accountId, nextInFlight);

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

  public isAccountBusy(accountId: string): boolean {
    const ctrl = this.controllers.get(accountId);
    return (
      (this.inFlightByAccount.get(accountId) || 0) > 0 ||
      Boolean(ctrl?.isProcessingQueue) ||
      ctrl?.status === 'busy'
    );
  }

  public getAccountCache(accountId: string): AccountModelCacheEntry | null {
    return this.accountModelCaches.get(accountId) || null;
  }

  public invalidateAccountCache(accountId: string, reason?: string) {
    if (this.accountModelCaches.has(accountId)) {
      this.accountModelCaches.delete(accountId);
      if (reason) {
        this.wsHub.addLog('browser', 'info', `[${accountId}] Invalidated account model cache: ${reason}`);
      }
    }
  }

  public markAccountFailed(accountId: string) {
    this.failedAccounts.add(accountId);
  }

  public clearAccountFailed(accountId: string) {
    this.failedAccounts.delete(accountId);
  }

  public getReadyWorkers(): {
    id: string;
    provider?: 'gemini' | 'chatgpt';
    email?: string;
    tier?: string;
    plan?: string;
    availableModels?: string[];
    debugPort?: number;
    controller: any;
  }[] {
    this.loadAllAccountsFromDisk();
    const workers: {
      id: string;
      provider?: 'gemini' | 'chatgpt';
      email?: string;
      tier?: string;
      plan?: string;
      availableModels?: string[];
      debugPort?: number;
      controller: any;
    }[] = [];
    const storagePath = path.join(this.rootDir, 'data', 'accounts.json');
    let accountsList: any[] = [];
    try {
      if (fs.existsSync(storagePath)) accountsList = JSON.parse(fs.readFileSync(storagePath, 'utf8'));
    } catch (_) {}

    for (const [id, ctrl] of this.controllers.entries()) {
      const accMeta = accountsList.find((a) => a.id === id);
      const isPaused =
        accMeta?.switchPending ||
        accMeta?.status === 'cooldown' ||
        accMeta?.status === 'error' ||
        accMeta?.status === 'login_required' ||
        (accMeta?.provider === 'chatgpt' && accMeta?.status === 'disconnected') ||
        ctrl?.status === 'login_required' ||
        ctrl?.sessionHealth === 'challenge_required' ||
        ctrl?.sessionHealth === 'login_required' ||
        ctrl?.sessionHealth === 'rate_limited' ||
        this.failedAccounts.has(id);
      if (isPaused) continue;

      const cache = this.accountModelCaches.get(id);
      const verifiedModels = cache
        ? cache.models.map((m) => m.value)
        : Array.isArray(accMeta?.availableModels)
        ? accMeta.availableModels.map((m: string) =>
            String(m).trim().toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '')
          )
        : [];

      workers.push({
        id,
        provider: (accMeta?.provider === 'chatgpt' || ctrl?.provider === 'chatgpt' ? 'chatgpt' : 'gemini') as
          | 'gemini'
          | 'chatgpt',
        email: accMeta?.email || id,
        tier: accMeta?.tier || 'UNKNOWN',
        plan: accMeta?.plan || 'UNKNOWN',
        availableModels: verifiedModels,
        debugPort: accMeta?.debugPort || (id === 'acc_primary' ? 9223 : undefined),
        controller: ctrl
      });
    }

    return workers;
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
        if (allWorkers.length === 0) {
          throw new Error('No ready Google accounts available to execute prompt');
        }

        const requestedModel = String(options.model || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9.]+/g, '-')
          .replace(/^-+|-+$/g, '');

        const hasVerifiedAccess = (w: (typeof allWorkers)[number], modelSlug: string) => {
          if (w.provider === 'chatgpt') {
            if (!modelSlug || modelSlug === 'default' || modelSlug === 'auto' || modelSlug === 'web-session-default') {
              return true;
            }
            if (w.controller?.observedModel && chatGptModelsMatch(modelSlug, w.controller.observedModel)) {
              return true;
            }
            const avail = Array.isArray(w.availableModels) ? w.availableModels : [];
            return avail.some((m) => chatGptModelsMatch(modelSlug, m));
          }
          if (!modelSlug || modelSlug === 'default') return true;
          const avail = Array.isArray(w.availableModels) ? w.availableModels : [];
          if (avail.length > 0) {
            return avail.includes(modelSlug);
          }
          // If no model list has been verified yet for this account, only allow 'auto'
          return modelSlug === 'auto';
        };

        let chosenWorker: (typeof allWorkers)[number] | undefined;

        if (options.accountId) {
          const found = allWorkers.find((w) => w.id === options.accountId);
          if (!found) {
            throw new Error(`Requested account "${options.accountId}" is unavailable or in cooldown`);
          }
          if (found.provider === 'chatgpt' && options.filePath) {
            throw new Error(
              `Account "${found.id}" is a ChatGPT Web account (Reviewer QA only — media uploads are not supported)`
            );
          }
          if (requestedModel && requestedModel !== 'auto' && requestedModel !== 'default' && !hasVerifiedAccess(found, requestedModel)) {
            throw new Error(
              `Account "${found.id}" does not have verified access to model "${requestedModel}"`
            );
          }
          chosenWorker = found;
        } else {
          // General pool routing is strictly Gemini-only; ChatGPT Free accounts are reserved for Reviewer QA
          const geminiWorkers = allWorkers.filter((w) => w.provider !== 'chatgpt');
          const eligibleWorkers =
            requestedModel && requestedModel !== 'default'
              ? geminiWorkers.filter((w) => hasVerifiedAccess(w, requestedModel))
              : geminiWorkers;

          if (eligibleWorkers.length === 0) {
            throw new Error(
              `No connected Google account has verified access to requested model "${requestedModel}"`
            );
          }

          if (eligibleWorkers.length > 1) {
            const getWorkerLoad = (w: (typeof allWorkers)[number]) =>
              (w.controller.queue?.length || 0) + (w.controller.isProcessingQueue ? 1 : 0);
            const sorted = [...eligibleWorkers].sort((a, b) => getWorkerLoad(a) - getWorkerLoad(b));
            if (getWorkerLoad(sorted[0]) === getWorkerLoad(sorted[1])) {
              chosenWorker = eligibleWorkers[self.rrIndex % eligibleWorkers.length];
              self.rrIndex++;
            } else {
              chosenWorker = sorted[0];
            }
          } else {
            chosenWorker = eligibleWorkers[0];
          }
        }

        const accountId = chosenWorker.id;
        const port = chosenWorker.debugPort || (accountId === 'acc_primary' ? 9223 : 9224);

        // V5.2 account failover: when a dispatch fails provably before the
        // prompt was submitted, hand the same prompt to another eligible Gemini
        // worker instead of failing the whole batch. Submitted, timed-out,
        // duplicate, aborted and provider-paused errors are never replayed.
        const failoverCandidates = options.accountId
          ? [chosenWorker]
          : [chosenWorker, ...allWorkers.filter((w) => w !== chosenWorker && w.provider !== 'chatgpt' &&
              (!requestedModel || requestedModel === 'auto' || requestedModel === 'default' ||
                hasVerifiedAccess(w, requestedModel)))];

        let lastError: any = null;
        for (let attemptIdx = 0; attemptIdx < failoverCandidates.length; attemptIdx++) {
          const worker = failoverCandidates[attemptIdx];
          const workerAccountId = worker.id;
          const workerPort = worker.debugPort || (workerAccountId === 'acc_primary' ? 9223 : 9224);
          const startTime = Date.now();

          self.setAccountInFlight(workerAccountId, 1);
          self.wsHub.addLog(
            'gemini',
            'info',
            `[Router] Dispatched task to Account [${workerAccountId}] (Port ${workerPort})`
          );
          try {
            const res = await worker.controller.enqueuePrompt(promptText, {
              ...options,
              statusLabel: `[${workerAccountId}] ${options.statusLabel || 'Translating...'}`
            });
            const latency = Date.now() - startTime;
            self.clearAccountFailed(workerAccountId);
            self.recordAccountServed(workerAccountId, latency);
            self.wsHub.addLog(
              'gemini',
              'success',
              `[Router] Account [${workerAccountId}] finished in ${latency}ms`
            );
            return res;
          } catch (err: any) {
            lastError = err;
            self.wsHub.addLog(
              'gemini',
              'error',
              `[Router] Task failed on Account [${workerAccountId}]: ${err.message}`
            );
            const errMsg = String(err?.message || '').toLowerCase();
            const alreadySubmitted =
              Boolean(err?.promptSubmitted) || errMsg.includes('timed out') || errMsg.includes('duplicate');
            const requiresManual =
              /disconnect|closed|target closed|websocket|econnrefused|not running|cdp|cloudflare|human verification|challenge|captcha|login_required|sign-in|sign in|rate\s*limit|quota/i.test(
                errMsg
              );
            const preSubmissionTransient =
              errMsg.includes('encountered an error') ||
              errMsg.includes('encountering an error') ||
              errMsg.includes('try again') ||
              errMsg.includes('remained unsent') ||
              errMsg.includes('no ready') ||
              errMsg.includes('unavailable or in cooldown');
            const aborted = Boolean(options.signal?.aborted);
            if (
              alreadySubmitted ||
              requiresManual ||
              aborted ||
              !preSubmissionTransient ||
              attemptIdx + 1 >= failoverCandidates.length
            ) {
              throw err;
            }
            self.markAccountFailed(workerAccountId);
            self.wsHub.addLog(
              'gemini',
              'warn',
              `[Router] V5.2 failover: retrying the unsent prompt on Account [${failoverCandidates[attemptIdx + 1]?.id}]`
            );
          } finally {
            self.setAccountInFlight(workerAccountId, -1);
          }
        }
        throw lastError || new Error('No ready Google account could execute the prompt');
      }
    };
  }

  private formatChromeTopologyLabel(accountId: string, controller: any): string {
    const provider = controller?.provider === 'chatgpt' ? 'chatgpt' : 'gemini';
    const port = Number(controller?.debugPort) || (provider === 'chatgpt' ? 9226 : 9223);
    if (provider === 'chatgpt') {
      return `Isolated ChatGPT Chrome :${port}`;
    }
    const tabIdx = typeof controller?.googleAccountIndex === 'number' ? controller.googleAccountIndex : 0;
    return `Shared Gemini Chrome :${port} (tab /u/${tabIdx})`;
  }

  private mapRawControllerStatusToLifecycle(
    statusObj: any,
    controller: any
  ): { browserStatus: BrowserConnectionState; authHint?: AccountAuthState } {
    const raw = String(statusObj?.status || 'disconnected').toLowerCase();
    const hasOpenPage = Boolean(controller?.page && !controller.page.isClosed());

    if (raw === 'launching') {
      return { browserStatus: 'STARTING' };
    }
    if (raw === 'ready' || raw === 'busy') {
      return { browserStatus: 'CONNECTED', authHint: 'SIGNED_IN' };
    }
    if (raw === 'login_required') {
      return { browserStatus: hasOpenPage ? 'CONNECTED' : 'CONNECTED', authHint: 'SIGNED_OUT' };
    }
    if (raw === 'error') {
      return { browserStatus: 'ERROR', authHint: 'ERROR' };
    }
    if (statusObj?.lastError && String(statusObj?.currentAction || '').toLowerCase().includes('failed to launch')) {
      return { browserStatus: 'ERROR' };
    }
    return { browserStatus: 'DISCONNECTED' };
  }

  private attachControllerEvents(accountId: string, controller: any) {
    let prevStatus: string | null = null;
    let prevBrowserState: BrowserConnectionState | null = null;
    controller.on('status', (statusObj: any) => {
      const provider: 'gemini' | 'chatgpt' = controller?.provider === 'chatgpt' ? 'chatgpt' : 'gemini';
      const debugPort = Number(controller?.debugPort) || (provider === 'chatgpt' ? 9226 : 9223);
      const googleAccountIndex =
        provider === 'gemini' && typeof controller?.googleAccountIndex === 'number'
          ? controller.googleAccountIndex
          : undefined;
      const sharedBrowser = provider === 'gemini';
      const topology = this.formatChromeTopologyLabel(accountId, controller);
      const { browserStatus, authHint } = this.mapRawControllerStatusToLifecycle(statusObj, controller);
      const hasEverConnected = Boolean(controller?.hasEverConnected || statusObj?.hasEverConnected);

      this.wsHub.broadcast('browser_status', {
        accountId,
        provider,
        debugPort,
        sharedBrowser,
        browserStatus,
        authHint,
        ...statusObj
      });

      const lifecycleEvent: BrowserLifecycleEvent = {
        accountId,
        provider,
        debugPort,
        ...(googleAccountIndex !== undefined ? { googleAccountIndex } : {}),
        sharedBrowser,
        browserStatus,
        authHint,
        rawStatus: String(statusObj?.status || 'disconnected'),
        message: String(statusObj?.currentAction || ''),
        hasEverConnected,
        timestamp: new Date().toISOString()
      };
      for (const listener of this.onBrowserLifecycleListeners) {
        try {
          listener(lifecycleEvent);
        } catch (_) {}
      }

      if (statusObj.status === 'ready' && prevStatus !== 'ready') {
        for (const listener of this.onBrowserReadyListeners) {
          try {
            listener(accountId);
          } catch (_) {}
        }
      }

      const isPreLaunchIdle =
        statusObj.status === 'disconnected' &&
        !hasEverConnected &&
        !statusObj.lastError &&
        prevBrowserState !== 'CONNECTED' &&
        prevBrowserState !== 'STARTING';

      const action = String(statusObj.currentAction || '').trim();
      if (action && action !== 'Idle') {
        if (isPreLaunchIdle) {
          // Avoid premature "[BROWSER/ERROR] Browser is not open" noise before Chrome has ever been started
          if (prevStatus !== 'disconnected') {
            this.wsHub.addLog(
              'browser',
              'info',
              `[BROWSER][${accountId}][DISCONNECTED] ${topology} — ${action}`,
              { accountId, browserStatus, status: statusObj.status, queueLength: statusObj.queueLength }
            );
          }
        } else {
          const level =
            browserStatus === 'CONNECTED' && authHint !== 'SIGNED_OUT'
              ? 'success'
              : authHint === 'SIGNED_OUT'
              ? 'warn'
              : browserStatus === 'ERROR'
              ? 'error'
              : browserStatus === 'DISCONNECTED' && hasEverConnected
              ? 'warn'
              : 'info';
          this.wsHub.addLog(
            'browser',
            level,
            `[BROWSER][${accountId}][${browserStatus}] ${topology} — ${action}`,
            {
              accountId,
              provider,
              debugPort,
              browserStatus,
              status: statusObj.status,
              queueLength: statusObj.queueLength
            }
          );
        }
      }

      prevStatus = statusObj.status;
      prevBrowserState = browserStatus;
    });
  }

  getController(accountId = 'acc_primary') {
    if (accountId === 'acc_primary') {
      return this.controllers.get('acc_primary') || this.controller;
    }
    return this.controllers.get(accountId) || null;
  }

  public isBrowserConnected(accountId = 'acc_primary'): boolean {
    const ctrl = this.getController(accountId);
    if (!ctrl) return false;
    return Boolean(ctrl.page && !ctrl.page.isClosed());
  }

  public isBrowserStarting(accountId = 'acc_primary'): boolean {
    const ctrl = this.getController(accountId);
    return Boolean(ctrl?.isLaunching || ctrl?._launchPromise);
  }

  public async waitForBrowserInitialization(accountId = 'acc_primary', timeoutMs = 15000): Promise<boolean> {
    const ctrl = this.getController(accountId);
    if (!ctrl) return false;
    if (ctrl._launchPromise) {
      let timer: NodeJS.Timeout | null = null;
      try {
        await Promise.race([
          ctrl._launchPromise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Browser initialization wait timed out')), timeoutMs);
            if (timer.unref) timer.unref();
          })
        ]);
      } catch (_) {
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return Boolean(ctrl.page && !ctrl.page.isClosed());
  }

  getOrCreateController(
    accountId: string,
    debugPort: number,
    profileDir?: string,
    provider: 'gemini' | 'chatgpt' = 'gemini',
    googleAccountIndex = 0
  ) {
    if (this.controllers.has(accountId)) {
      return this.controllers.get(accountId);
    }
    const targetDir = profileDir || path.join(this.rootDir, 'data', 'chrome-profiles', accountId);
    const ControllerClass = provider === 'chatgpt' ? ChatGPTBrowserController : GeminiBrowserController;
    const ctrl = new ControllerClass({
      debugPort,
      userDataDir: targetDir,
      googleAccountIndex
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
    if (ctrl._launchPromise) {
      await this.waitForBrowserInitialization(accountId);
    }
    await ctrl.refreshAuthStatus();
    return ctrl.getStatus();
  }

  async launchBrowser(accountId = 'acc_primary') {
    const ctrl = this.getController(accountId);
    if (!ctrl) {
      throw new Error(`No browser controller registered for account "${accountId}"`);
    }
    const topology = this.formatChromeTopologyLabel(accountId, ctrl);
    this.wsHub.addLog('browser', 'info', `[BROWSER][${accountId}][STARTING] ${topology}`);
    try {
      const res = await ctrl.launchBrowser();
      this.wsHub.addLog(
        'browser',
        'success',
        `[BROWSER][${accountId}][CONNECTED] ${topology} (session: ${res.status})`
      );
      return res;
    } catch (err: any) {
      this.wsHub.addLog('browser', 'error', `[BROWSER][${accountId}][ERROR] ${topology} launch failed: ${err.message}`);
      throw err;
    }
  }

  async launchBrowserForAccount(account: {
    id: string;
    debugPort: number;
    profileDir?: string;
    provider?: 'gemini' | 'chatgpt';
    googleAccountIndex?: number;
  }) {
    const provider = account.provider === 'chatgpt' ? 'chatgpt' : 'gemini';
    const ctrl = this.getOrCreateController(
      account.id,
      account.debugPort,
      account.profileDir,
      provider,
      account.googleAccountIndex || 0
    );
    const topology = this.formatChromeTopologyLabel(account.id, ctrl);
    this.wsHub.addLog('browser', 'info', `[BROWSER][${account.id}][STARTING] ${topology}`);
    try {
      const res = await ctrl.launchBrowser();
      this.wsHub.addLog(
        'browser',
        'success',
        `[BROWSER][${account.id}][CONNECTED] ${topology}`
      );
      return res;
    } catch (err: any) {
      this.wsHub.addLog(
        'browser',
        'error',
        `[BROWSER][${account.id}][ERROR] ${topology} launch failed: ${err.message}`
      );
      throw err;
    }
  }

  async checkAccountAuth(
    accountId: string,
    debugPort?: number,
    profileDir?: string,
    provider: 'gemini' | 'chatgpt' = 'gemini',
    googleAccountIndex = 0
  ) {
    let ctrl = this.controllers.get(accountId);
    if (!ctrl && debugPort) {
      ctrl = this.getOrCreateController(accountId, debugPort, profileDir, provider, googleAccountIndex);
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
      const sharesPort = Array.from(this.controllers.entries()).some(
        ([otherId, otherCtrl]) => otherId !== accountId && otherCtrl?.debugPort === ctrl.debugPort
      );
      try {
        if (sharesPort && typeof ctrl.closeTab === 'function') {
          await ctrl.closeTab();
        } else if (!sharesPort && ctrl.chromeProcess) {
          ctrl.chromeProcess.kill();
        }
      } catch (_) {}
      this.controllers.delete(accountId);
      this.modelOwners.delete(accountId);
      this.invalidateAccountCache(accountId);
    }
    return { ok: true };
  }

  async startNewChat(accountId = 'acc_primary') {
    const ctrl = this.getController(accountId);
    if (!ctrl) {
      throw new Error(`No browser controller registered for account "${accountId}"`);
    }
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
        debugPort: ctrl?.debugPort ?? null,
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

    if (ctrl._launchPromise) {
      await this.waitForBrowserInitialization(accountId);
    }

    if ((!ctrl.page || ctrl.page.isClosed()) && typeof ctrl.refreshAuthStatus === 'function') {
      try {
        await ctrl.refreshAuthStatus();
      } catch (_) {}
    }

    if (!ctrl.page || ctrl.page.isClosed()) {
      return {
        accountId,
        debugPort: ctrl.debugPort ?? null,
        signedIn: false,
        sessionExpired: false,
        emailMasked: null,
        accountKey: null,
        plan: 'UNKNOWN',
        planVerified: false,
        verificationSource: 'none',
        visibleEvidence: ctrl.provider === 'chatgpt' ? 'ChatGPT Chrome is not connected' : 'Gemini Chrome is not connected',
        lastCheckedAt: new Date().toISOString()
      };
    }

    const res = await ctrl.getAccountSubscriptionInfo(accountId);
    let savedPlan: BrowserAccountSubscriptionResult['plan'];
    if (ctrl.provider !== 'chatgpt' && res?.plan === 'UNKNOWN' && res.accountKey) {
      try {
        const rows = JSON.parse(fs.readFileSync(path.join(this.rootDir, 'data', 'accounts.json'), 'utf8'));
        savedPlan = matchingSavedPlan(rows, accountId, res);
      } catch { /* No saved identity evidence. */ }
    }
    const owner = {accountKey:res?.accountKey ?? null, plan:res?.plan ?? null};
    this.modelOwners.set(accountId, owner);
    const prevCache = this.accountModelCaches.get(accountId);
    if (
      prevCache &&
      (res?.sessionExpired ||
        !res?.signedIn ||
        prevCache.accountKey !== owner.accountKey ||
        (res?.plan && prevCache.plan && prevCache.plan !== res.plan))
    ) {
      this.invalidateAccountCache(
        accountId,
        res?.sessionExpired ? 'session expired' : 'account identity or subscription changed'
      );
    }

    return {
      accountId,
      debugPort: ctrl.debugPort ?? null,
      signedIn: Boolean(res?.signedIn),
      sessionExpired: Boolean(res?.sessionExpired),
      emailMasked: res?.emailMasked ?? null,
      accountKey: res?.accountKey ?? null,
      plan: res?.plan || 'UNKNOWN',
      savedPlan,
      planVerified: Boolean(res?.planVerified),
      verificationSource: res?.verificationSource === 'visible_account_subscription' ? 'visible_account_subscription' : 'none',
      visibleEvidence: res?.visibleEvidence ?? null,
      lastCheckedAt: res?.lastCheckedAt || new Date().toISOString(),
      ...(res?.planLabel !== undefined ? { planLabel: res.planLabel } : {}),
      ...(res?.selectedModel !== undefined ? { selectedModel: res.selectedModel } : {}),
      ...(res?.selectedModelLabel !== undefined ? { selectedModelLabel: res.selectedModelLabel } : {}),
      ...(res?.modelVerified !== undefined ? { modelVerified: Boolean(res.modelVerified) } : {}),
      ...(res?.modelSelectionVerified !== undefined
        ? { modelSelectionVerified: Boolean(res.modelSelectionVerified) }
        : {}),
      ...(res?.modelDetectionStatus !== undefined ? { modelDetectionStatus: res.modelDetectionStatus } : {}),
      ...(res?.sessionHealth !== undefined ? { sessionHealth: res.sessionHealth } : {})
    };
  }

  /**
   * Account-isolated model discovery with account-specific caching.
   * NEVER uses models discovered from Account A to configure Account B.
   */
  async getAvailableModelsForAccount(accountId: string, refresh = false): Promise<AvailableModelsResult> {
    const owner = this.modelOwners.get(accountId);
    const existingCache = this.accountModelCaches.get(accountId);
    if (!refresh && existingCache && existingCache.models.length > 0) {
      return {
        models: existingCache.models.map((m) => ({
          ...m,
          verificationSource: 'CACHE' as const
        })),
        allModels: existingCache.allModels.map((m) => ({
          ...m,
          verificationSource: 'CACHE' as const
        })),
        currentModel: existingCache.selectedModel,
        source: 'cache',
        verifiedAt: existingCache.lastVerifiedAt
      };
    }

    const ctrl = this.controllers.get(accountId);
    if (!ctrl || typeof ctrl.getAvailableModels !== 'function') {
      return {
        models: [],
        allModels: [],
        currentModel: null,
        source: 'none',
        verifiedAt: null,
        fallbackSuggestions: STATIC_FALLBACK_SUGGESTIONS
      };
    }

    // Never click the live model picker while this account is actively uploading/translating.
    // Doing so interrupts active Gemini chats and causes false UNAVAILABLE / Discovery: NONE drops.
    if (this.isAccountBusy(accountId)) {
      if (existingCache && existingCache.models.length > 0) {
        return {
          models: existingCache.models.map((m) => ({
            ...m,
            verificationSource: 'CACHE' as const
          })),
          allModels: existingCache.allModels.map((m) => ({
            ...m,
            verificationSource: 'CACHE' as const
          })),
          currentModel: existingCache.selectedModel,
          source: 'cache',
          verifiedAt: existingCache.lastVerifiedAt
        };
      }
      return {models: [], allModels: [], currentModel: null, source: 'none', verifiedAt: null};
    }

    if (ctrl._launchPromise) {
      await this.waitForBrowserInitialization(accountId);
    }

    if ((!ctrl.page || ctrl.page.isClosed()) && typeof ctrl.refreshAuthStatus === 'function') {
      try {
        await ctrl.refreshAuthStatus();
      } catch (_) {}
    }

    if (ctrl.page && !ctrl.page.isClosed()) {
      try {
        const result = await ctrl.getAvailableModels();
        const current = this.modelOwners.get(accountId);
        if (owner?.accountKey !== current?.accountKey || owner?.plan !== current?.plan)
          return {models: [], allModels: [], currentModel: null, source: 'none', verifiedAt: null};
        if (result && Array.isArray(result.models) && result.models.length > 0) {
          const verifiedAt = result.verifiedAt || new Date().toISOString();
          const classified = classifyModels(result.models, {
            source: 'live',
            verifiedAt
          });
          const rawAll =
            Array.isArray(result.allModels) && result.allModels.length > 0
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
            const selectedModel = result.currentModel || classified[0].value;
            this.accountModelCaches.set(accountId, {
              accountId,
              accountKey: owner?.accountKey ?? null,
              plan: owner?.plan ?? null,
              models: classified,
              allModels: classifiedAll,
              selectedModel,
              source: 'live',
              lastVerifiedAt: verifiedAt
            });
            this.wsHub.broadcast('models_updated', {
              accountId,
              models: classified,
              allModels: classifiedAll,
              currentModel: selectedModel,
              source: 'live',
              verifiedAt
            });
            return {
              models: classified,
              allModels: classifiedAll,
              currentModel: selectedModel,
              source: 'live',
              verifiedAt
            };
          }
        }
      } catch (_) {}
    }

    return {
      models: [],
      allModels: [],
      currentModel: null,
      source: 'none',
      verifiedAt: null,
      fallbackSuggestions: STATIC_FALLBACK_SUGGESTIONS
    };
  }

  async getAvailableModels(refresh = false, accountId = 'acc_primary'): Promise<AvailableModelsResult> {
    return this.getAvailableModelsForAccount(accountId, refresh);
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
    // Prevent concurrent model switches on the same account
    const existing = this.inFlightSwitches.get(accountId);
    if (existing) {
      await existing.catch(() => {});
    }

    const switchPromise = (async (): Promise<ModelSwitchResult> => {
      const ctrl = this.controllers.get(accountId);
      if (!ctrl) {
        return {
          success: false,
          verified: false,
          model,
          requestedModel: model,
          observedModel: null,
          observedLabel: null,
          error: `No browser controller registered for account "${accountId}"`
        };
      }

      this.wsHub.addLog('browser', 'info', `[${accountId}] Switching Gemini model in browser to: ${model}...`);
      const rawResult = await ctrl.switchModel(model);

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
        const cache = this.accountModelCaches.get(accountId);
        if (cache) {
          cache.selectedModel = result.observedModel || model;
          cache.lastVerifiedAt = new Date().toISOString();
        }
        this.wsHub.addLog(
          'browser',
          'success',
          `[${accountId}] Gemini model switched & verified: requested=${result.requestedModel}, observed=${result.observedLabel || result.observedModel}`
        );
      } else {
        this.invalidateAccountCache(accountId, `model selection failed for "${model}"`);
        this.wsHub.addLog(
          'browser',
          'error',
          `[${accountId}] Gemini model switch/verification failed: requested=${result.requestedModel}, observed=${result.observedLabel || result.observedModel || 'none'} (${result.error || 'unverified'})`
        );
      }

      return result;
    })();

    this.inFlightSwitches.set(accountId, switchPromise);
    try {
      return await switchPromise;
    } finally {
      this.inFlightSwitches.delete(accountId);
    }
  }

  async captureScreenshotBase64(accountId = 'acc_primary') {
    const ctrl = this.getController(accountId);
    if (!ctrl || typeof ctrl.captureScreenshotBase64 !== 'function') return null;
    return ctrl.captureScreenshotBase64();
  }

  async enqueuePrompt(promptText: string, options: any = {}) {
    return this.getPoolRouter().enqueuePrompt(promptText, options);
  }
}
