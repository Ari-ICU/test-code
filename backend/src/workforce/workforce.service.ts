import { withChromePortLock } from '../engine/geminiBrowser';
import { atomicWrite } from '../jobs/checkpoints';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit
} from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { probeMediaInfo } = require('../engine/reelExporter');
import {
  BrowserAccountSubscriptionResult,
  BrowserLifecycleEvent,
  BrowserService
} from '../browser/browser.service';
import { WsHubService } from '../events/ws-hub.service';
import { TranslationService } from '../translation/translation.service';
import {
  DetectionProbe,
  GeminiAccountDetectionService,
  GeminiDetectionResult
} from './gemini-account-detection.service';
import { auditCuesTimestampQa, validateTimestampProposal } from './timestamp-validator';
import {
  applyHumanApproval, semanticDimensions, languageDimensions,
  ensureCueProtectionFields,
  ensureStableCueIdentity,
  findCueByStableId,
  getStableCueId,
  isFindingPendingHumanApproval,
  recordAgentSuggestion,
} from './review-validator';
import { reviewAccounts, reviewDeadline, reviewKey, reviewSize } from './adaptive-review';
import { recoverReview, reviewFormat, compactReviewFormat } from './review-recovery';
import {
  classifyModels,
  mapDiscoverySourceToVerificationSource,
  modelsMatch,
  ModelDiscoverySource,
  ModelTier,
  VerificationSource
} from './model-classifier';
import {
  AccountStatusStore,
  deriveEmployeeStatus,
  formatSubscriptionDisplayLabel,
  normalizeSubscriptionType
} from './status-sync';
import {
  AccountAuthState,
  AccountRuntimeStatus,
  BatchRecord,
  BrowserConnectionState,
  DerivedEmployeeStatus,
  DiscoveredModel,
  EmployeeId,
  EmployeeState,
  EmployeeStatus,
  JobWorkforceState,
  ModelAvailabilityState,
  StageOutcomeStatus,
  TimestampProposal,
  TranslationQaFinding,
  TranslatorPoolMember,
  WorkflowStageStates,
  WorkforceActivityEntry,
  WorkforceModelConfig,
  WorkforceSnapshot
} from './workforce.types';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { sceneBatches, sceneContext } = require('../localization/sceneContext');
const { guidance, provisionalTerm } = require('../projects/rules');
const { getTranslationStyleGuide } = require('../engine/videoPipeline');
const { maskEmailAddress } = require('../engine/geminiBrowser');

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { formatMsToSrtTime, parseBatchTranslationResponse } = require('../engine/subtitleParser');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const {
  cleanTranslatedSubtitleText,
  detectTranslationIssues,
  conflictsWithSource,
  isSoundEffectCue
} = require('../engine/khmerUtils');

export interface PromptExecutor {
  getAvailableModels: (
    refresh?: boolean
  ) => Promise<{
    models: any[];
    currentModel: string | null;
    source: string;
    verifiedAt?: string | null;
    fallbackSuggestions?: any[];
  }>;
  switchModel: (
    model: string
  ) => Promise<{
    success: boolean;
    verified?: boolean;
    model: string;
    requestedModel?: string;
    observedModel?: string | null;
    observedLabel?: string | null;
    error?: string | null;
  }>;
  getSelectedModel?: () => Promise<{
    found: boolean;
    rawText: string | null;
    normalizedValue: string | null;
  }>;
  enqueuePrompt: (prompt: string, options?: any) => Promise<string>;
}

@Injectable()
export class WorkforceService implements OnModuleInit, OnModuleDestroy {
  private readonly rootDir = path.resolve(__dirname, '..', '..', '..');
  private readonly configPath = path.join(this.rootDir, 'backend', 'data', 'workforce_config.json');
  private readonly jobsDataDir = path.join(this.rootDir, 'backend', 'data', 'jobs');

  private discoveredModels: DiscoveredModel[] = [];
  private fallbackSuggestions: DiscoveredModel[] = [];
  private modelDiscoverySource: ModelDiscoverySource = 'none';
  private lastVerifiedAt: string | null = null;
  private configWarnings: string[] = [];
  private latestDetection: GeminiDetectionResult | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private monitorInterval: NodeJS.Timeout | null = null;
  private lastFullDetectionMs = 0;
  private modelConfig: WorkforceModelConfig = {
    translatorModel: '',
    reviewerModel: '',
    explicitFallbackModel: null,
    explicitFallbackSelectedByUser: false,
    explicitFallbackSelectedAt: null
  };

  private readonly accountStatuses = new AccountStatusStore();
  private readonly retryTimers = new Map<string, NodeJS.Timeout>();
  private readonly inFlightAccountSyncs = new Map<string, Promise<void>>();
  private employees: Record<EmployeeId, EmployeeState>;
  private translatorWorkers: TranslatorPoolMember[] = [];
  private activeChatGptAccountId: string | null = null;
  private autoReviewedJobs = new Set<string>();
  private jobStates = new Map<string, JobWorkforceState>();
  private activeJobId: string | null = null;
  private activityLog: WorkforceActivityEntry[] = [];
  private inFlightBatches = new Set<string>();
  private cancelledJobs = new Set<string>();
  private reviewQueue = Promise.resolve();
  private readonly reviewSignals = new Map<string, AbortController>();
  private activeJobRuns = new Set<string>();
  private readonly interruptedJobs = new Set<string>();

  constructor(
    private readonly browserService: BrowserService,
    private readonly wsHub: WsHubService,
    private readonly translationService: TranslationService,
    private readonly accountDetectionService: GeminiAccountDetectionService
  ) {
    this.loadModelConfigFromDisk();
    this.employees = {
      gemini_translator: this.createInitialEmployee('gemini_translator'),
      gemini_pro_reviewer: this.createInitialEmployee('gemini_pro_reviewer'),
      chatgpt_reviewer: this.createInitialEmployee('chatgpt_reviewer')
    };
    this.syncTranslatorPoolFromAccounts();
    this.loadPersistedJobStatesFromDisk();
    this.translationService.onRestore = id => this.loadPersistedJobStatesFromDisk(id);
    this.translationService.reviewing = id => this.activeJobRuns.has(id);
    this.translationService.onStop = id => {
      if (this.activeJobRuns.has(id)) this.cancelJobWorkforce(id);
    };
    this.translationService.onJobProgressListeners.push((job: any) => this.syncFromTranslationJob(job));
    this.translationService.onJobsClearedListeners.push(() => this.clearAllJobStates());
    if (this.translationService && typeof this.translationService === 'object') {
      (this.translationService as any).workforceStateProvider = (jobId: string) => this.getJobWorkforceState(jobId);
    }
    if (Array.isArray((this.browserService as any)?.onBrowserLifecycleListeners)) {
      this.browserService.onBrowserLifecycleListeners.push((ev: BrowserLifecycleEvent) => {
        this.handleBrowserLifecycleEvent(ev);
      });
    } else if (Array.isArray(this.browserService?.onBrowserReadyListeners)) {
      // Legacy fallback only when a test mock exposes onBrowserReadyListeners without onBrowserLifecycleListeners
      this.browserService.onBrowserReadyListeners.push((accountId: string) => {
        if (this.isAutoMonitorDisabled() || this.activeJobRuns.size > 0) return;
        if (accountId === 'acc_primary') {
          if (!this.browserService.isAccountBusy('acc_primary')) {
            this.triggerPrimaryDetectionWithBackoff('browser_ready').catch(() => {});
          }
        } else {
          const ctrl = this.browserService.getController(accountId);
          if (ctrl?.provider === 'chatgpt') {
            this.syncChatGptAccount(accountId).catch(() => {});
          } else if (ctrl) {
            this.syncSecondaryGeminiAccount(accountId).catch(() => {});
          }
        }
      });
    }
    if (Array.isArray((this.browserService as any)?.onAccountDetectedListeners)) {
      this.browserService.onAccountDetectedListeners.push((ev) => {
        this.applyExternalAccountDetection(ev);
      });
    }
  }

  private clearRetryTimer(accountId: string) {
    const existing = this.retryTimers.get(accountId);
    if (existing) {
      clearTimeout(existing);
      this.retryTimers.delete(accountId);
    }
  }

  private scheduleBoundedRetry(accountId: string, attempt: number, fn: () => Promise<void>) {
    if (attempt > 2 || this.isAutoMonitorDisabled()) return;
    this.clearRetryTimer(accountId);
    const delayMs = attempt === 1 ? 1500 : 3000;
    const timer = setTimeout(() => {
      this.retryTimers.delete(accountId);
      if (typeof this.browserService?.isBrowserConnected === 'function' && !this.browserService.isBrowserConnected(accountId)) {
        return;
      }
      fn().catch(() => {});
    }, delayMs);
    if (timer.unref) timer.unref();
    this.retryTimers.set(accountId, timer);
  }

  private logStructured(
    level: 'info' | 'warn' | 'error' | 'success',
    message: string,
    source: 'browser' | 'gemini' | 'system' = 'system'
  ) {
    if (typeof (this.wsHub as any)?.addLog === 'function') {
      (this.wsHub as any).addLog(source, level, message);
    }
  }

  public broadcastWorkforceState() {
    this.wsHub.broadcast('workforce_state_updated', this.getSnapshot());
  }

  public getAccountStatus(accountId: string): AccountRuntimeStatus | null {
    return this.accountStatuses.get(accountId);
  }

  /**
   * Authoritative browser lifecycle handler.
   * Updates ONLY browser connectivity (and explicit sign-out hint) without clobbering
   * verified account/subscription/model state during normal reconnects, then recalculates
   * employee states and broadcasts the latest complete snapshot.
   */
  public handleBrowserLifecycleEvent(ev: BrowserLifecycleEvent) {
    if (!ev || !ev.accountId) return;
    const prev = this.accountStatuses.get(ev.accountId);
    const updated = this.accountStatuses.updateBrowser(
      ev.accountId,
      {
        provider: ev.provider,
        debugPort: ev.debugPort,
        googleAccountIndex: ev.googleAccountIndex,
        sharedBrowser: ev.sharedBrowser,
        browserStatus: ev.browserStatus,
        browserMessage: ev.message || null,
        error: ev.browserStatus === 'ERROR' ? ev.message || 'Browser connection error' : null,
        timestamp: ev.timestamp
      },
      {
        provider: ev.provider,
        debugPort: ev.debugPort,
        googleAccountIndex: ev.googleAccountIndex,
        sharedBrowser: ev.sharedBrowser
      }
    );

    if (ev.browserStatus === 'DISCONNECTED' || ev.browserStatus === 'ERROR') {
      this.clearRetryTimer(ev.accountId);
    } else if (ev.browserStatus === 'CONNECTED') {
      if (ev.authHint === 'SIGNED_OUT') {
        this.accountStatuses.updateAuth(ev.accountId, {
          authStatus: 'SIGNED_OUT',
          statusReason: ev.message || 'Browser connected — waiting for account sign-in',
          timestamp: ev.timestamp
        });
      } else if (ev.authHint === 'SIGNED_IN' && updated.authStatus !== 'SIGNED_IN') {
        this.accountStatuses.updateAuth(ev.accountId, {
          authStatus: 'CHECKING',
          statusReason: 'Browser connected — verifying account & model availability...',
          timestamp: ev.timestamp
        });
      }
    }

    this.applyDerivedDimensionsToEmployees();
    this.broadcastWorkforceState();

    // Trigger immediate live verification when a browser finishes connecting/reconnecting
    const newlyConnected = ev.browserStatus === 'CONNECTED' && prev?.browserStatus !== 'CONNECTED';
    if (newlyConnected && !this.isAutoMonitorDisabled() && this.activeJobRuns.size === 0) {
      if (ev.accountId === 'acc_primary' && !this.browserService.isAccountBusy('acc_primary')) {
        this.triggerPrimaryDetectionWithBackoff('browser_connected').catch(() => {});
      } else if (ev.provider === 'chatgpt') {
        this.syncChatGptAccount(ev.accountId).catch(() => {});
      } else if (ev.provider === 'gemini') {
        this.syncSecondaryGeminiAccount(ev.accountId).catch(() => {});
      }
    }
  }

  private async triggerPrimaryDetectionWithBackoff(_trigger: string, attempt = 0) {
    if (this.activeJobRuns.size > 0 || this.browserService.isAccountBusy('acc_primary')) return;
    if (this.accountDetectionService.isCurrentlyDetecting('acc_primary')) return;
    if (typeof this.browserService.isBrowserStarting === 'function' && this.browserService.isBrowserStarting('acc_primary')) {
      await this.browserService.waitForBrowserInitialization('acc_primary');
    }
    const res = await this.detectAndApply({ refresh: true });
    const primaryState = this.accountStatuses.get('acc_primary');
    // The picker can initially expose only the active model. That makes
    // translation available while the configured reviewer is still missing.
    const partialPicker = res.models.verifiedSelectable.length <= 1 &&
      res.recommended.reviewerMode === 'UNAVAILABLE' &&
      Boolean(this.modelConfig.explicitFallbackModel || this.modelConfig.reviewerModel);
    if (
      primaryState &&
      primaryState.browserStatus === 'CONNECTED' &&
      (primaryState.authStatus === 'UNKNOWN' ||
        (primaryState.authStatus === 'SIGNED_IN' && (primaryState.modelAvailability === 'UNKNOWN' || partialPicker)))
    ) {
      this.scheduleBoundedRetry('acc_primary', attempt + 1, () =>
        this.triggerPrimaryDetectionWithBackoff('backoff_retry', attempt + 1)
      );
    } else if (res.account.signedIn) {
      this.clearRetryTimer('acc_primary');
    }
  }

  public applyExternalAccountDetection(ev: {
    accountId: string;
    provider: 'gemini' | 'chatgpt';
    debugPort?: number;
    googleAccountIndex?: number;
    subscription: BrowserAccountSubscriptionResult;
    availableModels?: string[];
  }) {
    if (!ev || !ev.accountId || !ev.subscription) return;
    if (ev.provider === 'chatgpt') {
      this.applyChatGptSubscriptionToStore(ev.accountId, ev.subscription, ev.debugPort);
    } else {
      this.applyGeminiSubscriptionToStore(
        ev.accountId,
        ev.subscription,
        ev.availableModels || [],
        ev.debugPort,
        ev.googleAccountIndex
      );
    }
    this.applyDerivedDimensionsToEmployees();
    this.broadcastWorkforceState();
  }

  private applyChatGptSubscriptionToStore(
    accountId: string,
    sub: BrowserAccountSubscriptionResult,
    debugPortOverride?: number
  ): AccountRuntimeStatus {
    const ctrl = this.browserService.getController(accountId);
    const debugPort = debugPortOverride || sub.debugPort || ctrl?.debugPort || 9226;
    const browserConnected =
      Boolean(ctrl?.page && !ctrl.page.isClosed()) ||
      Boolean(sub.signedIn) ||
      sub.sessionHealth === 'login_required' ||
      sub.sessionHealth === 'challenge_required' ||
      sub.sessionHealth === 'rate_limited' ||
      sub.sessionHealth === 'healthy';

    const browserStatus: BrowserConnectionState = browserConnected ? 'CONNECTED' : 'DISCONNECTED';
    this.accountStatuses.updateBrowser(
      accountId,
      {
        provider: 'chatgpt',
        debugPort,
        sharedBrowser: false,
        browserStatus,
        browserMessage: browserConnected ? `Isolated ChatGPT Chrome :${debugPort}` : sub.visibleEvidence || 'ChatGPT Chrome disconnected',
        timestamp: sub.lastCheckedAt
      },
      { provider: 'chatgpt', debugPort, sharedBrowser: false }
    );

    const authStatus: AccountAuthState = !browserConnected
      ? 'UNKNOWN'
      : sub.sessionExpired
      ? 'SESSION_EXPIRED'
      : sub.signedIn
      ? 'SIGNED_IN'
      : sub.sessionHealth === 'login_required' || sub.sessionHealth === 'challenge_required'
      ? 'SIGNED_OUT'
      : 'UNKNOWN';

    this.accountStatuses.updateAuth(accountId, {
      authStatus,
      emailMasked: sub.emailMasked ?? null,
      accountKey: sub.accountKey ?? null,
      sessionHealth: sub.sessionHealth || (sub.signedIn ? 'healthy' : browserConnected ? 'login_required' : 'disconnected'),
      statusReason: !sub.signedIn ? sub.visibleEvidence || 'Sign in to ChatGPT in Chrome' : null,
      timestamp: sub.lastCheckedAt
    });

    const subType = normalizeSubscriptionType(sub.plan);
    const subVerified = Boolean(sub.planVerified && subType !== 'UNKNOWN');
    const selectedModel = sub.selectedModel || null;
    const modelVerified = Boolean(sub.modelVerified && selectedModel);
    const isHealthySignedInSession =
      sub.signedIn &&
      sub.sessionHealth !== 'challenge_required' &&
      sub.sessionHealth !== 'rate_limited' &&
      sub.sessionHealth !== 'login_required' &&
      sub.sessionHealth !== 'disconnected';

    const modelDetectionStatus =
      sub.modelDetectionStatus && sub.modelDetectionStatus !== 'UNKNOWN'
        ? sub.modelDetectionStatus
        : modelVerified
        ? 'VERIFIED'
        : isHealthySignedInSession
        ? 'WEB_SESSION_DEFAULT'
        : 'UNKNOWN';

    // A connected, signed-in ChatGPT Web session with a healthy composer is usable via the
    // web session default model (honestly keeping modelVerified=false unless a specific model name is visible).
    const modelAvailability: ModelAvailabilityState = !sub.signedIn
      ? 'UNKNOWN'
      : !isHealthySignedInSession
      ? 'UNAVAILABLE'
      : modelVerified || modelDetectionStatus === 'WEB_SESSION_DEFAULT'
      ? 'AVAILABLE'
      : 'UNAVAILABLE';

    const selectedModelLabel =
      selectedModel ||
      (modelDetectionStatus === 'WEB_SESSION_DEFAULT' ? 'Web Session Default' : null);

    const reason = !browserConnected
      ? 'ChatGPT Chrome is disconnected'
      : !sub.signedIn
      ? sub.visibleEvidence || 'Waiting for ChatGPT sign-in'
      : modelAvailability === 'AVAILABLE'
      ? modelVerified
        ? `Verified ChatGPT model: ${selectedModel}`
        : 'Signed in · Using ChatGPT Web session default (specific model label not shown)'
      : 'ChatGPT model could not be verified from web session';

    const finalState = this.accountStatuses.updateModel(accountId, {
      subscriptionType: subType,
      subscriptionPlan: sub.plan || 'UNKNOWN',
      subscriptionLabel: sub.planLabel || formatSubscriptionDisplayLabel('chatgpt', subType),
      subscriptionVerification: subVerified ? 'VERIFIED' : sub.signedIn ? 'UNVERIFIED' : 'UNVERIFIED',
      modelAvailability,
      selectedModel,
      selectedModelName: selectedModelLabel,
      selectedModelLabel,
      modelVerified,
      modelDetectionStatus,
      availableModels: selectedModel ? [selectedModel] : [],
      proModelAvailable: modelAvailability === 'AVAILABLE',
      proModel: selectedModel,
      proModelName: selectedModelLabel,
      statusReason: reason,
      timestamp: sub.lastCheckedAt
    });

    this.logStructured(
      authStatus === 'SIGNED_IN' ? 'success' : 'warn',
      `[ACCOUNT][${accountId}][${authStatus}] ChatGPT session ${authStatus === 'SIGNED_IN' ? 'verified' : reason}`
    );
    this.logStructured(
      modelAvailability === 'AVAILABLE' ? 'info' : 'warn',
      `[MODEL][${accountId}][${finalState.subscriptionVerification}] Subscription: ${finalState.subscriptionType}, Model: ${finalState.selectedModelLabel || 'UNKNOWN'} (${finalState.modelAvailability})`
    );
    return finalState;
  }

  private applyGeminiSubscriptionToStore(
    accountId: string,
    sub: BrowserAccountSubscriptionResult,
    availableModels: string[],
    debugPortOverride?: number,
    googleAccountIndexOverride?: number
  ): AccountRuntimeStatus {
    const ctrl = this.browserService.getController(accountId);
    const debugPort = debugPortOverride || sub.debugPort || ctrl?.debugPort || 9223;
    const googleAccountIndex =
      googleAccountIndexOverride ??
      (typeof ctrl?.googleAccountIndex === 'number' ? ctrl.googleAccountIndex : accountId === 'acc_primary' ? 0 : 1);
    const browserConnected =
      Boolean(ctrl?.page && !ctrl.page.isClosed()) || Boolean(sub.signedIn) || Boolean(sub.sessionExpired);

    this.accountStatuses.updateBrowser(
      accountId,
      {
        provider: 'gemini',
        debugPort,
        googleAccountIndex,
        sharedBrowser: true,
        browserStatus: browserConnected ? 'CONNECTED' : 'DISCONNECTED',
        browserMessage: browserConnected
          ? `Shared Gemini Chrome :${debugPort} (tab /u/${googleAccountIndex})`
          : sub.visibleEvidence || 'Gemini Chrome disconnected',
        timestamp: sub.lastCheckedAt
      },
      { provider: 'gemini', debugPort, googleAccountIndex, sharedBrowser: true }
    );

    const authStatus: AccountAuthState = !browserConnected
      ? 'UNKNOWN'
      : sub.sessionExpired
      ? 'SESSION_EXPIRED'
      : sub.signedIn
      ? 'SIGNED_IN'
      : 'SIGNED_OUT';

    this.accountStatuses.updateAuth(accountId, {
      authStatus,
      emailMasked: sub.emailMasked ?? null,
      accountKey: sub.accountKey ?? null,
      statusReason: !sub.signedIn ? sub.visibleEvidence || 'Waiting for Google sign-in' : null,
      timestamp: sub.lastCheckedAt
    });

    const subType = normalizeSubscriptionType(sub.plan);
    const subVerified = Boolean(sub.planVerified && subType !== 'UNKNOWN');
    const hasModels = availableModels.length > 0;
    return this.accountStatuses.updateModel(accountId, {
      subscriptionType: subType,
      subscriptionPlan: sub.plan || 'UNKNOWN',
      subscriptionLabel: formatSubscriptionDisplayLabel('gemini', subType),
      subscriptionVerification: subVerified ? 'VERIFIED' : 'UNVERIFIED',
      modelAvailability: !sub.signedIn ? 'UNKNOWN' : hasModels ? 'AVAILABLE' : 'UNAVAILABLE',
      selectedModel: hasModels ? availableModels[0] : null,
      selectedModelName: hasModels ? availableModels[0] : null,
      selectedModelLabel: hasModels ? availableModels[0] : null,
      modelVerified: hasModels,
      modelDetectionStatus: hasModels ? 'VERIFIED' : 'UNKNOWN',
      availableModels,
      statusReason: !sub.signedIn
        ? sub.visibleEvidence || 'Waiting for Google sign-in'
        : hasModels
        ? `Ready (${availableModels[0]})`
        : 'No selectable Gemini models found',
      timestamp: sub.lastCheckedAt
    });
  }

  public async syncChatGptAccount(
    accountId: string,
    subscriptionOverride?: BrowserAccountSubscriptionResult,
    attempt = 0
  ): Promise<AccountRuntimeStatus | null> {
    if (!subscriptionOverride) {
      const inFlight = this.inFlightAccountSyncs.get(accountId);
      if (inFlight) {
        await inFlight;
        return this.accountStatuses.get(accountId);
      }
    }

    const run = (async () => {
      let sub = subscriptionOverride;
      if (!sub) {
        if (typeof this.browserService.waitForBrowserInitialization === 'function' && this.browserService.isBrowserStarting?.(accountId)) {
          await this.browserService.waitForBrowserInitialization(accountId);
        }
        sub = await this.browserService.getAccountSubscriptionInfo(accountId);
      }
      const next = this.applyChatGptSubscriptionToStore(accountId, sub);
      this.persistChatGptDetectionToAccountsJson(accountId, next);
      this.applyDerivedDimensionsToEmployees();
      this.broadcastWorkforceState();

      if (
        !subscriptionOverride &&
        next.browserStatus === 'CONNECTED' &&
        (next.authStatus === 'UNKNOWN' || (next.authStatus === 'SIGNED_IN' && next.modelAvailability === 'UNKNOWN'))
      ) {
        this.scheduleBoundedRetry(accountId, attempt + 1, async () => {
          await this.syncChatGptAccount(accountId, undefined, attempt + 1);
        });
      }
    })();

    if (!subscriptionOverride) {
      this.inFlightAccountSyncs.set(accountId, run);
    }
    try {
      await run;
    } finally {
      if (!subscriptionOverride) {
        this.inFlightAccountSyncs.delete(accountId);
      }
    }
    return this.accountStatuses.get(accountId);
  }

  public async syncSecondaryGeminiAccount(accountId: string): Promise<AccountRuntimeStatus | null> {
    if (!accountId || accountId === 'acc_primary') return null;
    const inFlight = this.inFlightAccountSyncs.get(accountId);
    if (inFlight) {
      await inFlight;
      return this.accountStatuses.get(accountId);
    }
    const run = (async () => {
      try {
        if (typeof this.browserService.waitForBrowserInitialization === 'function' && this.browserService.isBrowserStarting?.(accountId)) {
          await this.browserService.waitForBrowserInitialization(accountId);
        }
        const sub = await this.browserService.getAccountSubscriptionInfo(accountId);
        let modelNames: string[] = [];
        if (sub.signedIn && typeof this.browserService.getAvailableModelsForAccount === 'function') {
          const modelsRes = await this.browserService.getAvailableModelsForAccount(accountId, true);
          modelNames = (modelsRes?.models || []).map((m) => String(m.name || m.value));
        }
        // If background tab picker didn't expose dropdown items while signed in, check active selected label
        // or preserve previously verified models (e.g. Auto on Gemini Free) so we never falsely flip to UNAVAILABLE.
        if (sub.signedIn && modelNames.length === 0) {
          if (typeof this.browserService.getSelectedModel === 'function') {
            const sel = await this.browserService.getSelectedModel(accountId).catch(() => null);
            if (sel?.found && (sel.rawText || sel.normalizedValue)) {
              modelNames = [String(sel.rawText || sel.normalizedValue)];
            }
          }
          if (modelNames.length === 0) {
            const prevRuntime = this.accountStatuses.get(accountId);
            if (prevRuntime && prevRuntime.availableModels.length > 0) {
              modelNames = [...prevRuntime.availableModels];
            } else {
              try {
                const accountsPath = path.join(this.rootDir, 'backend', 'data', 'accounts.json');
                if (fs.existsSync(accountsPath)) {
                  const list = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
                  const match = Array.isArray(list) ? list.find((a: any) => a && a.id === accountId) : null;
                  if (Array.isArray(match?.availableModels) && match.availableModels.length > 0) {
                    modelNames = match.availableModels.map(String);
                  } else if (match?.model && match.model !== 'Unavailable' && match.model !== 'Detecting...') {
                    modelNames = [String(match.model)];
                  }
                }
              } catch (_) {}
            }
          }
        }
        this.applyGeminiSubscriptionToStore(accountId, sub, modelNames);
        this.applyDerivedDimensionsToEmployees();
        this.broadcastWorkforceState();
      } catch (_) {}
    })();
    this.inFlightAccountSyncs.set(accountId, run);
    try {
      await run;
    } finally {
      this.inFlightAccountSyncs.delete(accountId);
    }
    return this.accountStatuses.get(accountId);
  }

  private persistChatGptDetectionToAccountsJson(accountId: string, runtime: AccountRuntimeStatus) {
    const accountsPath = path.join(this.rootDir, 'backend', 'data', 'accounts.json');
    try {
      if (!fs.existsSync(accountsPath)) return;
      const parsed = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
      if (!Array.isArray(parsed)) return;
      const target = parsed.find((a: any) => a && a.id === accountId && a.provider === 'chatgpt');
      if (!target) return;
      let changed = false;
      if (runtime.subscriptionVerification === 'VERIFIED' && runtime.subscriptionType !== 'UNKNOWN') {
        if (target.plan !== runtime.subscriptionPlan || target.planVerified !== true) {
          target.plan = runtime.subscriptionPlan;
          target.planLabel = runtime.subscriptionLabel;
          target.planVerified = true;
          target.tier = runtime.subscriptionType;
          changed = true;
        }
      }
      if (runtime.selectedModel) {
        if (target.model !== runtime.selectedModel) {
          target.model = runtime.selectedModel;
          changed = true;
        }
      } else if (runtime.modelDetectionStatus === 'WEB_SESSION_DEFAULT' && (!target.model || target.model === 'Unavailable' || target.model === 'UNKNOWN')) {
        target.model = 'WEB_SESSION_DEFAULT';
        changed = true;
      }
      if (runtime.authStatus === 'SIGNED_IN' && target.status !== 'cooldown' && target.status !== 'ready') {
        target.status = 'ready';
        changed = true;
      } else if (
        (runtime.authStatus === 'SIGNED_OUT' || runtime.authStatus === 'SESSION_EXPIRED') &&
        target.status !== 'cooldown' &&
        target.status !== 'login_required'
      ) {
        target.status = 'login_required';
        changed = true;
      }
      if (changed) {
        target.lastDetectedAt = runtime.lastModelUpdateAt || new Date().toISOString();
        fs.writeFileSync(accountsPath, JSON.stringify(parsed, null, 2), 'utf8');
      }
    } catch (_) {}
  }

  private applyDerivedDimensionsToEmployees() {
    const primary = this.accountStatuses.get('acc_primary');
    if (primary) {
      const transBusy = this.employees.gemini_translator.status === 'WORKING';
      const transDerived = deriveEmployeeStatus({
        browserStatus: primary.browserStatus,
        authStatus: primary.authStatus,
        modelAvailability: primary.modelAvailability,
        isBusy: transBusy,
        statusReason: primary.statusReason,
        lastError: primary.lastError
      });
      this.employees.gemini_translator.browserStatus = primary.browserStatus;
      this.employees.gemini_translator.authStatus = primary.authStatus;
      this.employees.gemini_translator.subscriptionType = primary.subscriptionType;
      this.employees.gemini_translator.subscriptionVerification = primary.subscriptionVerification;
      this.employees.gemini_translator.modelAvailability = primary.modelAvailability;
      this.employees.gemini_translator.derivedStatus = transDerived.status;
      this.employees.gemini_translator.statusReason = transDerived.reason;

      const revBusy =
        this.employees.gemini_pro_reviewer.status === 'REVIEWING' ||
        this.employees.gemini_pro_reviewer.status === 'WORKING';
      const revModelAvail: ModelAvailabilityState =
        primary.authStatus !== 'SIGNED_IN'
          ? 'UNKNOWN'
          : primary.proModelAvailable || Boolean(this.employees.gemini_pro_reviewer.actualModel)
          ? 'AVAILABLE'
          : primary.modelAvailability === 'UNKNOWN'
          ? 'UNKNOWN'
          : 'UNAVAILABLE';
      const revDerived = deriveEmployeeStatus({
        browserStatus: primary.browserStatus,
        authStatus: primary.authStatus,
        modelAvailability: revModelAvail,
        isBusy: revBusy,
        statusReason:
          revModelAvail === 'UNAVAILABLE'
            ? this.employees.gemini_pro_reviewer.unavailableReason || primary.statusReason
            : primary.statusReason,
        lastError: this.employees.gemini_pro_reviewer.lastError || primary.lastError
      });
      this.employees.gemini_pro_reviewer.browserStatus = primary.browserStatus;
      this.employees.gemini_pro_reviewer.authStatus = primary.authStatus;
      this.employees.gemini_pro_reviewer.subscriptionType = primary.subscriptionType;
      this.employees.gemini_pro_reviewer.subscriptionVerification = primary.subscriptionVerification;
      this.employees.gemini_pro_reviewer.modelAvailability = revModelAvail;
      this.employees.gemini_pro_reviewer.derivedStatus = revDerived.status;
      this.employees.gemini_pro_reviewer.statusReason = revDerived.reason;
      if (primary.browserStatus === 'CONNECTED' && !revBusy) {
        if (revDerived.status === 'READY') {
          this.employees.gemini_pro_reviewer.connectionStatus = 'connected';
          if (this.employees.gemini_pro_reviewer.status === 'UNAVAILABLE' || this.employees.gemini_pro_reviewer.status === 'CONNECTING') {
            this.employees.gemini_pro_reviewer.status = 'IDLE';
          }
        }
      }
    }
  }

  private isAutoMonitorDisabled(): boolean {
    return (
      process.env.STUDIO_DISABLE_AUTO_MONITOR === 'true' ||
      process.env.STUDIO_DISABLE_RATE_LIMIT === 'true' ||
      process.env.NODE_ENV === 'test' ||
      process.env.STUDIO_AUTH_TOKEN?.startsWith('wf-test-') === true
    );
  }

  public onModuleInit() {
    if (this.isAutoMonitorDisabled()) return;

    // 1. Safe startup synchronization: only run detection once Chrome is actually connected or finishing startup.
    // Never fire premature "Browser is not open" checks before Chrome launches.
    this.startupTimer = setTimeout(() => {
      if (this.activeJobRuns.size !== 0) return;
      const isPrimaryConnected =
        typeof this.browserService.isBrowserConnected === 'function' &&
        this.browserService.isBrowserConnected('acc_primary');
      const isPrimaryStarting =
        typeof this.browserService.isBrowserStarting === 'function' &&
        this.browserService.isBrowserStarting('acc_primary');

      if (isPrimaryConnected || isPrimaryStarting) {
        this.triggerPrimaryDetectionWithBackoff('startup').catch(() => {});
      }
    }, 2000);
    if (this.startupTimer.unref) this.startupTimer.unref();

    // 2. Periodic background monitor (only inspects already-connected sessions; never spams closed browsers)
    this.monitorInterval = setInterval(() => {
      this.runPeriodicMonitorCheck().catch(() => {});
    }, 45000);
    if (this.monitorInterval.unref) this.monitorInterval.unref();
  }

  public onModuleDestroy() {
    for (const id of this.activeJobRuns) this.cancelJobWorkforce(id);
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
  }

  // Never replay a possibly submitted browser request on startup. Automatic
  // recovery only runs between requests for V8 or explicitly opted-in legacy jobs.
  private resumeReadyCheckpoint() {
    if (process.env.STUDIO_AUTO_RESUME_REVIEWS === 'false' || this.activeJobRuns.size) return;
    for (const id of this.interruptedJobs) {
      const state = this.jobStates.get(id);
      const job = this.translationService.getJob(id);
      if (!state?.adaptiveReview && process.env.STUDIO_AUTO_RESUME_REVIEWS !== 'true') continue;
      if (!state || !job || state.approvalStatus !== 'pending' || job.status !== 'completed' ||
          job.contextChanged || job.cuesVersion !== state.cuesVersion ||
          state.batches.some(b => b.stage === 'failed' || b.stage === 'translating' || b.stage === 'reviewing' ||
            b.stage === 'rechecking' || b.geminiReview?.status === 'running' || b.chatgptReview?.status === 'running' ||
            b.geminiReview?.status === 'failed' || b.chatgptReview?.status === 'failed')) continue;
      this.interruptedJobs.delete(id);
      void this.runWorkforcePipeline(id, {
        retryOnlyFailed: true, enableChatGptQa: state.enableChatGptQa,
        allowGeminiOnlyCompletion: state.allowGeminiOnlyCompletion
      }).catch(() => this.addWorkflowWarning(state, 'Automatic recovery paused. Check the accounts and resume manually.'));
      break;
    }
  }

  private async runPeriodicMonitorCheck() {
    if (this.activeJobRuns.size > 0 || this.accountDetectionService.isCurrentlyDetecting()) {
      return;
    }
    if (this.browserService.isAccountBusy('acc_primary')) return;
    if (
      typeof this.browserService.isBrowserConnected === 'function' &&
      !this.browserService.isBrowserConnected('acc_primary')
    ) {
      return;
    }

    this.resumeReadyCheckpoint();
    if (this.activeJobRuns.size) return;
    const now = Date.now();
    const staleMs = 5 * 60 * 1000;
    const isStale = now - this.lastFullDetectionMs >= staleMs;

    // Lightweight account-change check first (does not open picker menu)
    try {
      const acc = await this.browserService.getAccountSubscriptionInfo('acc_primary');
      const prevAcc = this.latestDetection?.account;
      const accountChanged =
        !prevAcc ||
        prevAcc.accountKey !== acc.accountKey ||
        prevAcc.plan !== acc.plan ||
        prevAcc.signedIn !== acc.signedIn ||
        prevAcc.sessionExpired !== acc.sessionExpired;

      if (accountChanged || (isStale && acc.signedIn)) {
        await this.detectAndApply({ refresh: true });
      }
    } catch (_) {}
  }

  public getLatestDetection(): GeminiDetectionResult | null {
    return this.latestDetection || this.accountDetectionService.getLastResult();
  }

  // A saved SRT may replace the draft between review and export. Reuse a
  // batch only when the checked backup proves its IDs and inputs still match.
  private changedReviewBatches(job: any, state: JobWorkforceState): Set<number> | null {
    if (state.cuesVersion === job.cuesVersion) return new Set();
    if (!Number.isSafeInteger(state.cuesVersion)) return null;
    const old = this.translationService.reviewedDraft(job.id, state.cuesVersion);
    const context = ['sourceVersion', 'targetLanguage', 'seriesId', 'glossaryVersion', 'episodeGlossary',
      'allowedChineseTerms', 'allowedEnglishTerms', 'translationStyle'];
    if (!old || old.cues.length !== job.cues.length || context.some(k =>
      JSON.stringify(old[k]) !== JSON.stringify(job[k]))) return null;
    const changed = new Set<number>();
    let cursor = 0;
    for (const b of state.batches) {
      if (b.startCueIndex !== cursor || !b.cueIds?.length) return null;
      for (const id of b.cueIds) {
        const before = old.cues[cursor], now = job.cues[cursor];
        if (!before || !now || getStableCueId(before,cursor+1) !== id || getStableCueId(now,cursor+1) !== id)
          return null;
        if (['text','translatedText','startMs','endMs','pendingLanguageEdit','characterId'].some(k => before[k] !== now[k]) ||
            !!before.locked !== !!now.locked || !!before.humanApproved !== !!now.humanApproved)
          changed.add(b.batchIndex);
        cursor++;
      }
      if (b.endCueIndex !== cursor - 1) return null;
    }
    return cursor === job.cues.length ? changed : null;
  }

  // Keep selection identical for export recovery and manual retries. A draft may
  // be ready but have no review yet if a sibling failed during translation.
  private needsRetry(b: BatchRecord, chatGpt: boolean) {
    return b.pendingRecheck || ['waiting', 'translating', 'translation_completed', 'reviewing', 'rechecking', 'failed'].includes(b.stage)
      || b.geminiReview?.status === 'running' || b.geminiReview?.status === 'failed'
      || (chatGpt && (b.chatgptReview?.status === 'running' || b.chatgptReview?.status === 'failed'));
  }

  exportCheck(jobId: string) {
    const job = this.translationService.getJob(jobId);
    if (!job) throw new NotFoundException('Job not found');
    const { exportGate } = this.translationService.evaluateJobExportSafety(jobId);
    const state = this.jobStates.get(jobId);
    const failed = state?.batches.filter(b => this.needsRetry(b, true)).map(b => b.batchIndex + 1) || [];
    const stale = !!state && state.cuesVersion !== job.cuesVersion;
    const changed = stale && failed.length ? this.changedReviewBatches(job, state) : new Set<number>();
    return {
      jobId, version: job.cuesVersion, allowed: exportGate.allowed, reasons: exportGate.blockingReasons,
      failed, stale, changed: changed ? [...changed].map(i => i + 1) : null
    };
  }

  public getJobWorkforceState(jobId: string): JobWorkforceState | null {
    return this.jobStates.get(jobId) || null;
  }

  /**
   * Keep the Gemini Translator employee card & batch queue live-synced when
   * translations are started via the main Studio Translate button (video/SRT pipeline).
   */
  public clearAllJobStates() {
    for (const id of this.activeJobRuns) {
      this.cancelledJobs.add(id);
    }
    this.jobStates.clear();
    this.interruptedJobs.clear();
    this.mediaDurationSecByJob.clear();
    this.inFlightBatches.clear();
    this.activeJobId = null;
    this.activeChatGptAccountId = null;
    this.autoReviewedJobs.clear();
    this.activityLog = [];

    for (const w of this.translatorWorkers) {
      w.status = 'IDLE';
      w.progress = 0;
      w.currentTask = null;
      w.currentBatchIndex = null;
      w.totalBatches = 0;
      w.completedCount = 0;
      w.failedCount = 0;
      w.lastError = null;
    }

    this.updateEmployee('gemini_translator', {
      status: 'IDLE',
      currentJobId: null,
      currentBatchIndex: null,
      totalBatches: 0,
      currentTask: null,
      progress: 0,
      completedCount: 0,
      failedCount: 0,
      lastError: null
    });

    this.updateEmployee('gemini_pro_reviewer', {
      status: 'IDLE',
      currentJobId: null,
      currentBatchIndex: null,
      totalBatches: 0,
      currentTask: null,
      progress: 0,
      approvedLines: 0,
      rejectedLines: 0,
      correctedLines: 0,
      timestampIssuesFound: 0,
      lastError: null
    });
    this.updateEmployee('chatgpt_reviewer', {
      status: 'IDLE',
      currentJobId: null,
      currentBatchIndex: null,
      totalBatches: 0,
      currentTask: null,
      progress: 0,
      approvedLines: 0,
      rejectedLines: 0,
      correctedLines: 0,
      missingLines: 0,
      missingReviewIds: [],
      timestampIssuesFound: 0,
      lastError: null,
      retryCount: 0
    });
  }

  public syncFromTranslationJob(job: any) {
    if (!job || !job.id || this.activeJobRuns.has(job.id)) return;
    const cues = Array.isArray(job.cues) ? job.cues : [];
    const translatedCount = cues.filter((c: any) => Boolean((c?.translatedText || '').trim())).length;
    const pct = Math.max(0, Math.min(100, Math.round(Number(job.percent) || 0)));
    const model = job.model || this.employees.gemini_translator.actualModel || this.modelConfig.translatorModel || null;
    this.activeJobId = job.id;

    if (job.status === 'running' || job.status === 'starting') {
      const prevPct = this.employees.gemini_translator.progress;
      const prevCount = this.employees.gemini_translator.completedCount;
      const prevTask = this.employees.gemini_translator.currentTask;
      const nowIso = new Date().toISOString();
      if (this.translatorWorkers.length === 0) {
        this.syncTranslatorPoolFromAccounts();
      }
      const msgText = String(job.message || '').trim();
      const accountMatch = msgText.match(/\[Account:\s*([^\]]+)\]/i);
      const mentionedEmail = accountMatch ? accountMatch[1].trim().toLowerCase() : null;

      for (const w of this.translatorWorkers) {
        if (w.connectionStatus === 'connected') {
          const workerCtrl = this.browserService.getController(w.accountId);
          const workerBusy = this.browserService.isAccountBusy(w.accountId);
          const ownAction =
            workerBusy && workerCtrl?.currentAction && workerCtrl.currentAction !== 'Idle'
              ? String(workerCtrl.currentAction)
              : null;

          w.status = 'WORKING';
          w.progress = pct;
          w.completedCount = Math.ceil(translatedCount / Math.max(1, this.translatorWorkers.length));

          if (ownAction) {
            w.currentTask = ownAction;
          } else if (mentionedEmail) {
            // Only display a specific [Account: email] message on the matching worker card
            const workerEmailPrefix = (w.emailMasked || '').split('*')[0].toLowerCase();
            const isLikelyMatch =
              workerEmailPrefix.length > 0 && mentionedEmail.startsWith(workerEmailPrefix) && workerBusy;
            w.currentTask = isLikelyMatch
              ? msgText
              : workerBusy
              ? `Translating ${job.fileName || 'video'} (${pct}%)...`
              : `Ready for next audio clip (${pct}%)`;
          } else {
            w.currentTask = msgText || `Translating ${job.fileName || 'video'}...`;
          }
          w.lastActivity = nowIso;
          w.lastError = null;
        }
      }
      this.updateEmployee(
        'gemini_translator',
        {
          status: 'WORKING',
          connectionStatus: 'connected',
          actualModel: model,
          currentJobId: job.id,
          currentTask: job.message || `Translating ${job.fileName || 'video'}...`,
          progress: pct,
          completedCount: translatedCount,
          lastError: null
        },
        job.message || `Gemini Translator working (${pct}%)`
      );
      if (pct !== prevPct || translatedCount !== prevCount || (job.message && job.message !== prevTask)) {
        this.emitEvent('employee_progress', 'gemini_translator', {
          jobId: job.id,
          status: 'WORKING',
          progress: pct,
          message: job.message || `Translated ${translatedCount} lines (${pct}%)`
        });
      }
      return;
    }

    if (job.status === 'completed') {
      const nowIso = new Date().toISOString();
      for (const w of this.translatorWorkers) {
        if (w.status === 'WORKING') {
          w.status = 'COMPLETED';
          w.progress = 100;
          w.currentTask = `Completed — ready for Pro review`;
          w.lastActivity = nowIso;
        }
      }
      this.updateEmployee(
        'gemini_translator',
        {
          status: 'COMPLETED',
          connectionStatus: 'connected',
          actualModel: model,
          currentJobId: job.id,
          currentTask: `Completed ${translatedCount} lines — ready for Pro review`,
          progress: 100,
          completedCount: translatedCount,
          lastError: null
        },
        `Gemini Translator completed ${translatedCount} lines`
      );
      if (cues.length > 0) {
        const existing = this.jobStates.get(job.id);
        const existingApproved = existing && existing.approvalStatus === 'approved';
        if (!existing || (!existingApproved && existing.batches.every((b) => b.stage === 'waiting' || b.stage === 'translating'))) {
          const batches = this.ensureTranslationKeys(job.id, this.buildBatches(cues, reviewSize(cues, job.batchSize))).map((b) => ({
            ...b,
            stage: 'translation_completed' as const,
            translatedCount: b.endCueIndex - b.startCueIndex + 1
          }));
          const timingAudit = auditCuesTimestampQa(cues, {
            maxDurationSec: this.mediaDurationSecByJob.get(job.id) || 0
          });
          const state: JobWorkforceState = {
            jobId: job.id,
            fileName: job.fileName || job.id,
            approvalStatus: 'pending',
            batches,
            translationFindings: [],
            timestampIssues: timingAudit.issues,
            timestampProposals: timingAudit.proposals,
            updatedAt: new Date().toISOString()
          };
          this.persistJobState(state);
          this.emitEvent('translation_batch_completed', 'gemini_translator', {
            jobId: job.id,
            status: 'COMPLETED',
            progress: 100,
            message: `${batches.length} batch(es) ready — auto-starting Stage 2 (Gemini Pro QA) → Stage 3 (ChatGPT Final QA)`
          });

          // Automatically hand off freshly translated episodes to Stage 2 (Gemini Pro QA) -> Stage 3 (ChatGPT Final QA)
          const wasJustLoadedFromSrt = /^loaded\s+\d+/i.test(String(job.message || '').trim());
          if (!wasJustLoadedFromSrt && !this.autoReviewedJobs.has(job.id) && !this.activeJobRuns.has(job.id)) {
            this.autoReviewedJobs.add(job.id);
            void this.runWorkforcePipeline(job.id, {
              batchSize: Number(job.batchSize) || 25,
              skipTranslationIfPresent: true
            }).catch((err: any) => {
              this.emitEvent('employee_progress', 'gemini_pro_reviewer', {
                jobId: job.id,
                status: 'ERROR',
                message: `Auto QA handoff failed: ${err?.message || 'unknown error'}`
              });
            });
          }
        }
      }
      return;
    }

    if (job.status === 'error') {
      const nowIso = new Date().toISOString();
      for (const w of this.translatorWorkers) {
        if (w.status === 'WORKING') {
          w.status = 'ERROR';
          w.currentTask = 'Translation failed';
          w.lastError = job.message || 'Translation failed';
          w.lastActivity = nowIso;
        }
      }
      this.updateEmployee(
        'gemini_translator',
        {
          status: 'ERROR',
          currentJobId: job.id,
          currentTask: 'Translation failed',
          lastError: job.message || 'Translation failed'
        },
        job.message || 'Translation failed'
      );
      return;
    }

    if (job.status === 'cancelled' || job.status === 'paused') {
      const nowIso = new Date().toISOString();
      for (const w of this.translatorWorkers) {
        if (w.status === 'WORKING') {
          w.status = 'PAUSED';
          w.currentTask = 'Stopped by user';
          w.lastActivity = nowIso;
        }
      }
      this.updateEmployee(
        'gemini_translator',
        {
          status: 'PAUSED',
          currentJobId: job.id,
          currentTask: 'Stopped by user'
        },
        'Translation stopped by user'
      );
    }
  }

  private createInitialEmployee(id: EmployeeId): EmployeeState {
    const isGeminiReviewer = id === 'gemini_pro_reviewer';
    const isChatGptReviewer = id === 'chatgpt_reviewer';
    return {
      workerId: id,
      name: isChatGptReviewer
        ? 'ChatGPT Final QA'
        : isGeminiReviewer
        ? 'Gemini Pro Reviewer'
        : 'Gemini Translator',
      role: isChatGptReviewer
        ? 'ChatGPT Final QA'
        : isGeminiReviewer
        ? 'Senior QA Reviewer'
        : 'Translator',
      configuredModel: isChatGptReviewer
        ? ''
        : isGeminiReviewer
        ? this.modelConfig.reviewerModel
        : this.modelConfig.translatorModel,
      actualModel: null,
      actualModelName: null,
      modelTier: 'UNKNOWN',
      verificationSource: 'UNVERIFIED',
      verifiedAt: null,
      isExplicitFallback: false,
      requestedModel: null,
      observedModel: null,
      configWarning: null,
      connectionStatus: 'disconnected',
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
      missingLines: 0,
      missingReviewIds: [],
      timestampIssuesFound: 0,
      lastActivity: null,
      lastError: null,
      unavailableReason: null,
      sessionHealth: 'disconnected',
      modelDetectionStatus: 'UNKNOWN',
      retryCount: 0,
      browserStatus: 'DISCONNECTED',
      authStatus: 'UNKNOWN',
      subscriptionType: 'UNKNOWN',
      subscriptionVerification: 'UNVERIFIED',
      modelAvailability: 'UNKNOWN',
      derivedStatus: 'OFFLINE',
      statusReason: 'Browser not started'
    };
  }

  private loadModelConfigFromDisk() {
    try {
      if (fs.existsSync(this.configPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          const fb = parsed.explicitFallbackModel ? String(parsed.explicitFallbackModel).trim() : null;
          this.modelConfig = {
            translatorModel: String(parsed.translatorModel || '').trim(),
            reviewerModel: String(parsed.reviewerModel || '').trim(),
            explicitFallbackModel: fb,
            explicitFallbackSelectedByUser: Boolean(
              parsed.explicitFallbackSelectedByUser ?? Boolean(fb)
            ),
            explicitFallbackSelectedAt: parsed.explicitFallbackSelectedAt
              ? String(parsed.explicitFallbackSelectedAt)
              : null
          };
        }
      }
    } catch (_) {}
  }

  private saveModelConfigToDisk() {
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(this.modelConfig, null, 2), 'utf8');
    } catch (_) {}
  }

  private getJobStatePath(jobId: string): string {
    const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.jobsDataDir, safeId, 'workforce_state.json');
  }

  private persistJobState(state: JobWorkforceState) {
    state.updatedAt = new Date().toISOString();
    state.cuesVersion = this.translationService.getJob(state.jobId)?.cuesVersion;
    atomicWrite(this.getJobStatePath(state.jobId), JSON.stringify(state));
    this.jobStates.set(state.jobId, state);
  }

  private loadPersistedJobStatesFromDisk(onlyId?:string) {
    try {
      if (!fs.existsSync(this.jobsDataDir)) return;
      for (const entry of fs.readdirSync(this.jobsDataDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || (onlyId && entry.name !== onlyId)) continue;
        const p = path.join(this.jobsDataDir, entry.name, 'workforce_state.json');
        if (!fs.existsSync(p)) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as JobWorkforceState;
          if (parsed?.jobId === entry.name && Array.isArray(parsed.batches)) {
            const job = this.translationService.getJob(parsed.jobId);
            if (!job && ['job.json','archive.backup.json'].some(file => fs.existsSync(path.join(this.jobsDataDir, entry.name, file)))) continue;
            if (parsed.approvalStatus === 'in_progress') {
              this.interruptedJobs.add(parsed.jobId);
              parsed.approvalStatus = 'pending';
              parsed.workflowStage = 'PARTIAL';
              parsed.warnings = [...(parsed.warnings || []), 'Interrupted. Retry to resume incomplete reviews.'];
            }
            this.refreshMissingReviewSummary(parsed);
            this.jobStates.set(parsed.jobId, parsed);
          }
        } catch (_) {}
      }
    } catch (_) {}
  }

  private emitEvent(
    eventName:
      | 'employee_status_changed'
      | 'employee_task_started'
      | 'employee_progress'
      | 'employee_task_completed'
      | 'employee_task_failed'
      | 'translation_batch_completed'
      | 'review_batch_completed'
      | 'timestamp_issue_found'
      | 'qa_approval_updated',
    workerId: EmployeeId | 'system',
    details: {
      jobId?: string | null;
      batchIndex?: number | null;
      status?: EmployeeStatus | string;
      progress?: number;
      message: string;
      extra?: Record<string, any>;
    }
  ) {
    const emp = workerId === 'system' ? null : this.employees[workerId];
    const timestamp = new Date().toISOString();
    const payload = {
      workerId,
      role: emp ? emp.role : 'System',
      model: emp ? emp.actualModel || emp.configuredModel || null : null,
      jobId: details.jobId ?? emp?.currentJobId ?? this.activeJobId ?? null,
      batchIndex: details.batchIndex ?? emp?.currentBatchIndex ?? null,
      status: details.status ?? emp?.status ?? 'IDLE',
      progress: details.progress ?? emp?.progress ?? 0,
      timestamp,
      message: details.message,
      ...(details.extra || {})
    };

    const entry: WorkforceActivityEntry = {
      id: `wf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp,
      event: eventName,
      workerId,
      role: payload.role as any,
      model: payload.model,
      jobId: payload.jobId,
      batchIndex: payload.batchIndex,
      status: payload.status,
      progress: payload.progress,
      message: payload.message
    };
    this.activityLog.push(entry);
    if (this.activityLog.length > 150) {
      this.activityLog.shift();
    }

    this.wsHub.broadcast(eventName, payload);
  }

  private updateEmployee(
    workerId: EmployeeId,
    patch: Partial<EmployeeState>,
    reasonMessage?: string
  ) {
    const prevStatus = this.employees[workerId].status;
    this.employees[workerId] = {
      ...this.employees[workerId],
      ...patch,
      lastActivity: new Date().toISOString()
    };
    if (patch.status && patch.status !== prevStatus) {
      this.emitEvent('employee_status_changed', workerId, {
        status: patch.status,
        message: reasonMessage || `${this.employees[workerId].name} status changed to ${patch.status}`,
        extra: { employee: this.employees[workerId] }
      });
    }
  }

  async projectPrompt(stage:string, prompt:string, idempotencyKey:string, signal:AbortSignal, observed?:(label:string)=>void) {
    const previous=this.reviewQueue;
    let release:()=>void;
    this.reviewQueue=new Promise<void>(done=>{release=done;});
    try {
      await previous;
      signal.throwIfAborted();
      const options={newChat:true,idempotencyKey,signal,statusLabel:'Localization '+stage};
      if(stage==='103'){
        const worker=this.browserService.getReadyWorkers().find(w=>w.provider==='chatgpt');
        if(!worker) throw new ConflictException('Connect ChatGPT for Room 103');
        observed?.(worker.controller?.observedModel || 'ChatGPT Web · model unknown');
        return await this.browserService.enqueuePrompt(prompt,{...options,accountId:worker.id});
      }
      const models=await this.verifyModels(true);
      const room=stage==='101'?models.translator:models.reviewer;
      if(!room.available||!room.model)throw new ConflictException(room.reason||'Gemini unavailable');
      signal.throwIfAborted();
      const verified=await this.switchAndVerifyModel(stage==='101'?'gemini_translator':'gemini_pro_reviewer',room.model,this.getDefaultExecutor());
      if(!verified.ok)throw new ConflictException(verified.error||'Model unavailable');
      signal.throwIfAborted();
      observed?.(verified.observedModel||room.model);
      // V5.2: Room 101 lets the pool router load-balance across ready Gemini
      // accounts (independent workers); Room 102 fails over from the primary
      // Pro account when it is unavailable.
      return await this.browserService.enqueuePrompt(prompt,{
        ...options,
        model:room.model,
        ...(stage==='101'?{}:{accountId:this.pickReviewerAccount(room.model)})
      });
    } finally {release();}
  }

  private getDefaultExecutor(accountId = 'acc_primary'): PromptExecutor {
    return {
      getAvailableModels: (refresh = false) => this.browserService.getAvailableModels(refresh),
      switchModel: (model: string) => this.browserService.switchModel(model, accountId),
      getSelectedModel: () => this.browserService.getSelectedModel(accountId),
      enqueuePrompt: (prompt: string, options?: any) => this.browserService.enqueuePrompt(prompt, options)
    };
  }

  /**
   * Build one Translator employee desk per connected Free Google account
   * (e.g. 2 Free accounts -> Gemini Translator #1 + Gemini Translator #2).
   * Falls back to 1 Translator on the primary account if no Free accounts exist.
   */
  public syncTranslatorPoolFromAccounts() {
    const accountsPath = path.join(this.rootDir, 'backend', 'data', 'accounts.json');
    let accounts: any[] = [];
    try {
      if (fs.existsSync(accountsPath)) {
        const parsed = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
        if (Array.isArray(parsed)) accounts = parsed;
      }
    } catch (_) {}

    const activeAccounts = accounts.filter(
      (a) => a && a.id && a.status !== 'cooldown' && a.provider !== 'chatgpt'
    );
    const secondaryGemini = activeAccounts.filter((a) => !a.isPrimary && a.id !== 'acc_primary');
    const freeAccounts = activeAccounts.filter(
      (a) =>
        String(a.plan || '').toUpperCase() === 'FREE' ||
        String(a.tier || '').toUpperCase() === 'FREE'
    );

    const chosenAccounts =
      secondaryGemini.length > 0
        ? secondaryGemini
        : freeAccounts.length > 0
        ? freeAccounts
        : activeAccounts.slice(0, 1);
    const prevByAccount = new Map(this.translatorWorkers.map((w) => [w.accountId, w]));

    this.translatorWorkers = chosenAccounts.map((acc, idx) => {
      const prev = prevByAccount.get(acc.id);
      const runtime = this.accountStatuses.get(acc.id);
      const ctrl = this.browserService.getController(acc.id);
      const ctrlConnected = Boolean(ctrl?.page && !ctrl.page.isClosed());
      const browserStatus: BrowserConnectionState =
        runtime?.browserStatus ||
        (ctrl?.isLaunching
          ? 'STARTING'
          : ctrlConnected || ctrl?.status === 'ready' || ctrl?.status === 'busy' || ctrl?.status === 'login_required'
          ? 'CONNECTED'
          : 'DISCONNECTED');
      const authStatus: AccountAuthState =
        runtime?.authStatus ||
        (browserStatus !== 'CONNECTED'
          ? 'UNKNOWN'
          : ctrl?.status === 'login_required' || acc.status === 'login_required'
          ? 'SIGNED_OUT'
          : ctrl?.status === 'ready' || ctrl?.status === 'busy'
          ? 'SIGNED_IN'
          : 'UNKNOWN');
      const unlockedModels: string[] =
        runtime && runtime.availableModels.length > 0
          ? runtime.availableModels
          : Array.isArray(acc.availableModels)
          ? acc.availableModels
          : [];
      const modelName =
        runtime?.selectedModelName ||
        unlockedModels.find((m) => /^auto$/i.test(m)) ||
        unlockedModels[0] ||
        (acc.model && acc.model !== 'Detecting...' && acc.model !== 'Unavailable' ? acc.model : null) ||
        (acc.id === 'acc_primary' ? this.employees.gemini_translator.actualModelName : null) ||
        null;
      const modelSlug = modelName
        ? String(modelName)
            .toLowerCase()
            .replace(/[^a-z0-9.]+/g, '-')
            .replace(/^-+|-+$/g, '')
        : null;

      const subType = runtime?.subscriptionType || normalizeSubscriptionType(acc.plan || acc.tier);
      const subVer =
        runtime?.subscriptionVerification ||
        (acc.planVerified && subType !== 'UNKNOWN' ? 'VERIFIED' : 'UNVERIFIED');
      const modelAvailability: ModelAvailabilityState =
        runtime?.modelAvailability ||
        (authStatus !== 'SIGNED_IN'
          ? 'UNKNOWN'
          : unlockedModels.length > 0 || Boolean(modelSlug)
          ? 'AVAILABLE'
          : 'UNKNOWN');
      const isBusy = prev?.status === 'WORKING' || this.browserService.isAccountBusy(acc.id);
      const derived = deriveEmployeeStatus({
        browserStatus,
        authStatus,
        modelAvailability,
        isBusy,
        statusReason: runtime?.statusReason || null,
        lastError: prev?.lastError || runtime?.lastError || null
      });
      const isConnected = browserStatus === 'CONNECTED' && authStatus === 'SIGNED_IN';

      return {
        accountId: acc.id,
        workerName:
          (acc as any).agentName ||
          (chosenAccounts.length > 1
            ? `Gemini Translator #${idx + 1}`
            : 'Gemini Translator'),
        emailMasked: runtime?.emailMasked || maskEmailAddress(acc.email) || acc.maskedEmail || acc.id,
        debugPort: Number(runtime?.debugPort || acc.debugPort) || 9223,
        googleAccountIndex:
          typeof runtime?.googleAccountIndex === 'number'
            ? runtime.googleAccountIndex
            : typeof acc.googleAccountIndex === 'number'
            ? acc.googleAccountIndex
            : idx,
        plan: runtime?.subscriptionPlan || acc.plan || subType,
        planLabel:
          runtime?.subscriptionLabel ||
          formatSubscriptionDisplayLabel('gemini', subType, acc.planLabel),
        planVerified: subVer === 'VERIFIED',
        actualModel: isConnected ? modelSlug : null,
        actualModelName: isConnected ? modelName : null,
        modelTier: modelSlug === 'auto' ? 'STANDARD' : 'UNKNOWN',
        verificationSource:
          runtime?.lastModelUpdateAt || acc.lastDetectedAt
            ? 'LIVE'
            : acc.id === 'acc_primary'
            ? this.employees.gemini_translator.verificationSource
            : 'UNVERIFIED',
        connectionStatus: isConnected ? 'connected' : 'disconnected',
        status: prev?.status && prev.status !== 'IDLE' ? prev.status : 'IDLE',
        currentTask: prev?.currentTask ?? null,
        currentBatchIndex: prev?.currentBatchIndex ?? null,
        totalBatches: prev?.totalBatches ?? 0,
        progress: prev?.progress ?? 0,
        completedCount: prev?.completedCount ?? 0,
        failedCount: prev?.failedCount ?? 0,
        lastActivity: prev?.lastActivity ?? runtime?.lastModelUpdateAt ?? acc.lastDetectedAt ?? null,
        lastError: prev?.lastError ?? runtime?.lastError ?? null,
        browserStatus,
        authStatus,
        subscriptionType: subType,
        subscriptionVerification: subVer,
        modelAvailability,
        derivedStatus: derived.status,
        statusReason: derived.reason
      };
    });
  }

  public getSnapshot(): WorkforceSnapshot {
    this.syncTranslatorPoolFromAccounts();
    const accountsPath = path.join(this.rootDir, 'backend', 'data', 'accounts.json');
    let chatgptReviewers: NonNullable<WorkforceSnapshot['chatgptReviewers']> = [];
    const seenChatGptIds = new Set<string>();
    const agentNamesById = new Map<string, string>();
    try {
      if (fs.existsSync(accountsPath)) {
        const parsed = JSON.parse(fs.readFileSync(accountsPath, 'utf8'));
        if (Array.isArray(parsed)) {
          for (const a of parsed) {
            if (a?.id && typeof a.agentName === 'string' && a.agentName.trim()) {
              agentNamesById.set(a.id, a.agentName.trim());
            }
          }
          chatgptReviewers = parsed
            .filter((a: any) => {
              if (!a?.id || a.provider !== 'chatgpt') return false;
              // A cached runtime record must not reintroduce paused reviewers as ready.
              seenChatGptIds.add(a.id);
              return a.switchPending || a.status !== 'cooldown';
            })
            .map((a: any) => {
              if (a.switchPending) {
                return {
                  accountId: a.id, emailMasked: 'Account switch pending', debugPort: a.debugPort,
                  status: 'cooldown', ready: false, sessionHealth: 'verification_pending',
                  browserStatus: this.browserService.isBrowserConnected(a.id) ? 'CONNECTED' : 'DISCONNECTED',
                  authStatus: 'UNKNOWN', derivedStatus: 'WAITING_FOR_SIGN_IN',
                  statusReason: 'QA paused. Verify the active tab in Accounts.'
                } as NonNullable<WorkforceSnapshot['chatgptReviewers']>[number];
              }
              const runtime = this.accountStatuses.get(a.id);
              const ctrl = this.browserService.getController(a.id);
              const ctrlConnected = Boolean(ctrl?.page && !ctrl.page.isClosed());

              const browserStatus: BrowserConnectionState =
                runtime?.browserStatus ||
                (ctrl?.isLaunching
                  ? 'STARTING'
                  : ctrlConnected ||
                    ctrl?.status === 'ready' ||
                    ctrl?.status === 'busy' ||
                    ctrl?.status === 'login_required'
                  ? 'CONNECTED'
                  : 'DISCONNECTED');
              const authStatus: AccountAuthState =
                runtime?.authStatus ||
                (browserStatus !== 'CONNECTED'
                  ? 'UNKNOWN'
                  : ctrl?.status === 'login_required' || a.status === 'login_required'
                  ? 'SIGNED_OUT'
                  : ctrl?.status === 'ready' || ctrl?.status === 'busy'
                  ? 'SIGNED_IN'
                  : 'UNKNOWN');

              const rawPlan = runtime?.subscriptionPlan || ctrl?.observedPlan || a.plan || 'UNKNOWN';
              const subType = runtime?.subscriptionType || normalizeSubscriptionType(rawPlan);
              const subVerified =
                runtime?.subscriptionVerification === 'VERIFIED' ||
                Boolean((ctrl?.observedPlanVerified || a.planVerified) && subType !== 'UNKNOWN');
              const subscriptionVerification =
                runtime?.subscriptionVerification || (subVerified ? 'VERIFIED' : 'UNVERIFIED');

              const rawModel =
                runtime?.selectedModel ||
                ctrl?.observedModel ||
                (a.model &&
                a.model !== 'Unavailable' &&
                a.model !== 'UNKNOWN' &&
                a.model !== 'WEB_SESSION_DEFAULT' &&
                !/^chatgpt(\s+free)?$/i.test(String(a.model).trim())
                  ? a.model
                  : null);
              const modelVerified = Boolean(runtime ? runtime.modelVerified : rawModel);
              const modelDetectionStatus =
                runtime?.modelDetectionStatus ||
                ctrl?.observedModelDetectionStatus ||
                (modelVerified
                  ? 'VERIFIED'
                  : a.model === 'WEB_SESSION_DEFAULT'
                  ? 'WEB_SESSION_DEFAULT'
                  : 'UNKNOWN');
              const modelAvailability: ModelAvailabilityState =
                runtime?.modelAvailability ||
                (authStatus !== 'SIGNED_IN'
                  ? 'UNKNOWN'
                  : modelVerified || modelDetectionStatus === 'WEB_SESSION_DEFAULT'
                  ? 'AVAILABLE'
                  : 'UNKNOWN');

              const liveHealth =
                runtime?.sessionHealth ||
                ctrl?.sessionHealth ||
                (browserStatus === 'CONNECTED' && authStatus === 'SIGNED_IN' ? 'healthy' : a.status || 'disconnected');
              const isBusy = this.activeChatGptAccountId === a.id;
              const derived = deriveEmployeeStatus({
                browserStatus,
                authStatus,
                modelAvailability,
                isBusy,
                sessionHealth: liveHealth,
                statusReason: runtime?.statusReason || null,
                lastError: runtime?.lastError || null
              });

              const selectedModelLabel =
                rawModel ||
                runtime?.selectedModelLabel ||
                (modelDetectionStatus === 'WEB_SESSION_DEFAULT' ? 'Web Session Default' : null);

              return {
                accountId: a.id,
                agentName: agentNamesById.get(a.id),
                emailMasked: runtime?.emailMasked || maskEmailAddress(a.email) || a.maskedEmail || a.id,
                debugPort: runtime?.debugPort || a.debugPort || 9226,
                status: isBusy ? 'REVIEWING' : a.status || 'disconnected',
                ready: derived.status === 'READY' || derived.status === 'BUSY' || derived.status === 'SLEEPING',
                plan: rawPlan,
                planLabel:
                  runtime?.subscriptionLabel ||
                  formatSubscriptionDisplayLabel('chatgpt', subType, a.planLabel),
                planVerified: subVerified,
                selectedModel: rawModel,
                selectedModelLabel: selectedModelLabel || modelDetectionStatus,
                modelVerified,
                modelDetectionStatus,
                sessionHealth: liveHealth,
                browserStatus,
                authStatus,
                subscriptionType: subType,
                subscriptionVerification,
                modelAvailability,
                derivedStatus: derived.status,
                statusReason: derived.reason
              };
            });
        }
      }
    } catch (_) {}

    // Include any live ChatGPT accounts registered in AccountStatusStore (e.g. unit tests or newly synced sessions)
    for (const [id, runtime] of Object.entries(this.accountStatuses.getAll())) {
      if (runtime.provider !== 'chatgpt' || seenChatGptIds.has(id)) continue;
      const isBusy = this.activeChatGptAccountId === id;
      const derived = deriveEmployeeStatus({
        browserStatus: runtime.browserStatus,
        authStatus: runtime.authStatus,
        modelAvailability: runtime.modelAvailability,
        isBusy,
        sessionHealth: runtime.sessionHealth,
        statusReason: runtime.statusReason,
        lastError: runtime.lastError
      });
      chatgptReviewers.push({
        accountId: id,
        agentName: agentNamesById.get(id),
        emailMasked: runtime.emailMasked || id,
        debugPort: runtime.debugPort || 9226,
        status: isBusy ? 'REVIEWING' : runtime.authStatus === 'SIGNED_IN' ? 'ready' : 'disconnected',
        ready: derived.status === 'READY' || derived.status === 'BUSY' || derived.status === 'SLEEPING',
        plan: runtime.subscriptionPlan,
        planLabel: runtime.subscriptionLabel,
        planVerified: runtime.subscriptionVerification === 'VERIFIED',
        selectedModel: runtime.selectedModel,
        selectedModelLabel: runtime.selectedModelLabel || runtime.modelDetectionStatus,
        modelVerified: runtime.modelVerified,
        modelDetectionStatus: runtime.modelDetectionStatus,
        sessionHealth: runtime.sessionHealth,
        browserStatus: runtime.browserStatus,
        authStatus: runtime.authStatus,
        subscriptionType: runtime.subscriptionType,
        subscriptionVerification: runtime.subscriptionVerification,
        modelAvailability: runtime.modelAvailability,
        derivedStatus: derived.status,
        statusReason: derived.reason
      });
    }

    const jobsObj: Record<string, JobWorkforceState> = {};
    for (const [k, v] of this.jobStates.entries()) {
      jobsObj[k] = v;
    }
    const primaryBusy = this.browserService.isAccountBusy('acc_primary');
    const primaryCtrl = this.browserService.getController('acc_primary');
    const primaryAction =
      primaryBusy && primaryCtrl?.currentAction && primaryCtrl.currentAction !== 'Idle'
        ? String(primaryCtrl.currentAction)
        : null;

    this.applyDerivedDimensionsToEmployees();

    const primaryAgentName = agentNamesById.get('acc_primary');
    const reviewerSnapshot: EmployeeState = {
      ...this.employees.gemini_pro_reviewer,
      ...(primaryAgentName ? { name: primaryAgentName } : {})
    };
    if (reviewerSnapshot.status !== 'REVIEWING' && primaryBusy) {
      reviewerSnapshot.status = 'WORKING';
      reviewerSnapshot.derivedStatus = 'BUSY';
      reviewerSnapshot.currentTask = primaryAction || 'Assisting translation in Chrome :9223...';
      reviewerSnapshot.progress = this.employees.gemini_translator.progress || 0;
    }

    const primaryChatGpt = chatgptReviewers[0] || null;
    const liveChatGptDisconnected =
      this.employees.chatgpt_reviewer.connectionStatus === 'disconnected' &&
      this.employees.chatgpt_reviewer.sessionHealth === 'disconnected' &&
      (this.employees.chatgpt_reviewer.status === 'ERROR' || this.employees.chatgpt_reviewer.status === 'UNAVAILABLE');
    const resolvedChatGptConn = liveChatGptDisconnected
      ? 'disconnected'
      : primaryChatGpt?.ready && primaryChatGpt.sessionHealth !== 'disconnected'
      ? 'connected'
      : primaryChatGpt
      ? 'disconnected'
      : this.employees.chatgpt_reviewer.connectionStatus || 'unavailable';
    const resolvedChatGptHealth = liveChatGptDisconnected
      ? 'disconnected'
      : primaryChatGpt?.sessionHealth || this.employees.chatgpt_reviewer.sessionHealth || 'disconnected';
    const cgBrowserStatus: BrowserConnectionState = liveChatGptDisconnected
      ? 'DISCONNECTED'
      : primaryChatGpt?.browserStatus || this.employees.chatgpt_reviewer.browserStatus || 'DISCONNECTED';
    const cgAuthStatus: AccountAuthState = liveChatGptDisconnected
      ? 'UNKNOWN'
      : primaryChatGpt?.authStatus || this.employees.chatgpt_reviewer.authStatus || 'UNKNOWN';
    const cgModelAvailability: ModelAvailabilityState = liveChatGptDisconnected
      ? 'UNKNOWN'
      : primaryChatGpt?.modelAvailability || this.employees.chatgpt_reviewer.modelAvailability || 'UNKNOWN';
    const cgDerived = deriveEmployeeStatus({
      browserStatus: cgBrowserStatus,
      authStatus: cgAuthStatus,
      modelAvailability: cgModelAvailability,
      isBusy: this.employees.chatgpt_reviewer.status === 'REVIEWING',
      sessionHealth: resolvedChatGptHealth,
      statusReason: primaryChatGpt?.statusReason || this.employees.chatgpt_reviewer.statusReason || null,
      lastError: this.employees.chatgpt_reviewer.lastError || null
    });

    const chatgptSnapshot: EmployeeState = {
      ...this.employees.chatgpt_reviewer,
      connectionStatus: resolvedChatGptConn,
      observedModel: primaryChatGpt?.selectedModel ?? this.employees.chatgpt_reviewer.observedModel ?? null,
      actualModel: primaryChatGpt?.selectedModel ?? this.employees.chatgpt_reviewer.actualModel ?? null,
      actualModelName:
        primaryChatGpt?.selectedModel ||
        primaryChatGpt?.selectedModelLabel ||
        primaryChatGpt?.modelDetectionStatus ||
        this.employees.chatgpt_reviewer.actualModelName ||
        'UNKNOWN',
      verificationSource: primaryChatGpt?.modelVerified ? 'LIVE' : 'UNVERIFIED',
      sessionHealth: resolvedChatGptHealth,
      modelDetectionStatus:
        primaryChatGpt?.modelDetectionStatus || this.employees.chatgpt_reviewer.modelDetectionStatus || 'UNKNOWN',
      browserStatus: cgBrowserStatus,
      authStatus: cgAuthStatus,
      subscriptionType: primaryChatGpt?.subscriptionType || this.employees.chatgpt_reviewer.subscriptionType || 'UNKNOWN',
      subscriptionVerification:
        primaryChatGpt?.subscriptionVerification ||
        this.employees.chatgpt_reviewer.subscriptionVerification ||
        'UNVERIFIED',
      modelAvailability: cgModelAvailability,
      derivedStatus:
        this.employees.chatgpt_reviewer.status === 'ERROR' ? 'ERROR' : cgDerived.status,
      statusReason:
        this.employees.chatgpt_reviewer.status === 'ERROR'
          ? this.employees.chatgpt_reviewer.lastError || cgDerived.reason
          : cgDerived.reason
    };

    return {
      employees: {
        gemini_translator: { ...this.employees.gemini_translator },
        gemini_pro_reviewer: reviewerSnapshot,
        chatgpt_reviewer: chatgptSnapshot
      },
      translatorWorkers: this.translatorWorkers.map((w) => ({ ...w })),
      chatgptReviewers,
      accountStatuses: this.accountStatuses.getAll(),
      modelConfig: { ...this.modelConfig },
      discoveredModels: [...this.discoveredModels],
      fallbackSuggestions: [...this.fallbackSuggestions],
      modelDiscoverySource: this.modelDiscoverySource,
      lastVerifiedAt: this.lastVerifiedAt,
      configWarnings: [...this.configWarnings],
      detection: this.latestDetection,
      runtime: {
        rssMiB: Math.round(process.memoryUsage().rss / 1048576),
        queuedJobs: Math.max(0, this.activeJobRuns.size - 1),
        activeIds: [...this.activeJobRuns]
      },
      activeJobId: this.activeJobId,
      jobs: jobsObj,
      activityLog: this.activityLog.slice(-60)
    };
  }

  public updateModelConfig(input: Partial<WorkforceModelConfig>): WorkforceModelConfig {
    if (typeof input.translatorModel === 'string') {
      this.modelConfig.translatorModel = input.translatorModel.trim();
      this.employees.gemini_translator.configuredModel = this.modelConfig.translatorModel;
      // Clear stale actualModel until re-verified
      this.employees.gemini_translator.actualModel = null;
      this.employees.gemini_translator.actualModelName = null;
      this.employees.gemini_translator.verificationSource = 'UNVERIFIED';
      this.employees.gemini_translator.modelTier = 'UNKNOWN';
      this.employees.gemini_translator.configWarning = null;
    }
    if (typeof input.reviewerModel === 'string') {
      this.modelConfig.reviewerModel = input.reviewerModel.trim();
      this.employees.gemini_pro_reviewer.configuredModel = this.modelConfig.reviewerModel;
      // Clear stale actualModel until re-verified
      this.employees.gemini_pro_reviewer.actualModel = null;
      this.employees.gemini_pro_reviewer.actualModelName = null;
      this.employees.gemini_pro_reviewer.verificationSource = 'UNVERIFIED';
      this.employees.gemini_pro_reviewer.modelTier = 'UNKNOWN';
      this.employees.gemini_pro_reviewer.configWarning = null;
    }
    if (input.explicitFallbackModel !== undefined) {
      const fb = input.explicitFallbackModel ? String(input.explicitFallbackModel).trim() : null;
      this.modelConfig.explicitFallbackModel = fb;
      this.modelConfig.explicitFallbackSelectedByUser = Boolean(fb);
      this.modelConfig.explicitFallbackSelectedAt = fb ? new Date().toISOString() : null;
      // Clear stale reviewer state until re-verified
      this.employees.gemini_pro_reviewer.actualModel = null;
      this.employees.gemini_pro_reviewer.actualModelName = null;
      this.employees.gemini_pro_reviewer.isExplicitFallback = false;
      this.employees.gemini_pro_reviewer.verificationSource = 'UNVERIFIED';
      this.employees.gemini_pro_reviewer.modelTier = 'UNKNOWN';
    }
    this.saveModelConfigToDisk();
    this.broadcastWorkforceState();
    return { ...this.modelConfig };
  }

  /**
   * Switch to the requested model and verify the live Gemini picker actually selected it
   * BEFORE submitting any prompt. Never trusts switchModel() returning true alone without verification.
   */
  public async switchAndVerifyModel(
    workerId: EmployeeId,
    requestedModel: string,
    exec: PromptExecutor
  ): Promise<{
    ok: boolean;
    requestedModel: string;
    observedModel: string | null;
    observedLabel: string | null;
    error: string | null;
  }> {
    const req = String(requestedModel || '').trim();
    if (!req) {
      const err = 'No model specified for switch verification';
      this.recordSwitchFailure(workerId, req, null, err);
      return { ok: false, requestedModel: req, observedModel: null, observedLabel: null, error: err };
    }

    let switchRes: any;
    try {
      switchRes = await exec.switchModel(req);
    } catch (err: any) {
      const msg = err?.message || `Error switching to model "${req}"`;
      this.recordSwitchFailure(workerId, req, null, msg);
      return { ok: false, requestedModel: req, observedModel: null, observedLabel: null, error: msg };
    }

    let observedModel: string | null = switchRes?.observedModel ?? null;
    let observedLabel: string | null = switchRes?.observedLabel ?? null;

    if (!switchRes || !switchRes.success) {
      const msg =
        switchRes?.error ||
        `Failed to switch browser to requested model "${req}" (observed: "${observedLabel || observedModel || 'unknown'}")`;
      this.recordSwitchFailure(workerId, req, observedModel || observedLabel, msg);
      return { ok: false, requestedModel: req, observedModel, observedLabel, error: msg };
    }

    // Read the picker again if executor exposes getSelectedModel, otherwise require explicit verified=true + exact match
    let verified = false;
    if (typeof exec.getSelectedModel === 'function') {
      try {
        const selected = await exec.getSelectedModel();
        if (selected && selected.found) {
          observedModel = selected.normalizedValue || observedModel;
          observedLabel = selected.rawText || observedLabel;
          verified = modelsMatch(req, selected.normalizedValue, selected.rawText);
        } else {
          verified = false;
        }
      } catch (err: any) {
        const msg = err?.message || `Failed to read back selected model after switching to "${req}"`;
        this.recordSwitchFailure(workerId, req, observedModel || observedLabel, msg);
        return { ok: false, requestedModel: req, observedModel, observedLabel, error: msg };
      }
    } else {
      verified =
        switchRes.verified === true &&
        modelsMatch(req, switchRes.observedModel || switchRes.model, switchRes.observedLabel);
    }

    if (!verified) {
      const msg = `Model switch verification failed: requested "${req}", observed "${observedLabel || observedModel || 'unverified'}" — prompt submission blocked.`;
      this.recordSwitchFailure(workerId, req, observedModel || observedLabel, msg);
      return { ok: false, requestedModel: req, observedModel, observedLabel, error: msg };
    }

    const matchedDiscovered = this.discoveredModels.find(
      (m) => modelsMatch(req, m.value, m.name)
    );
    this.updateEmployee(workerId, {
      requestedModel: req,
      observedModel: observedModel || matchedDiscovered?.value || req,
      actualModel: matchedDiscovered?.value || observedModel || req,
      actualModelName: matchedDiscovered?.name || observedLabel || req,
      lastError: null
    });

    return {
      ok: true,
      requestedModel: req,
      observedModel: observedModel || req,
      observedLabel,
      error: null
    };
  }

  private recordSwitchFailure(
    workerId: EmployeeId,
    requestedModel: string,
    observedModel: string | null,
    error: string
  ) {
    const isReviewer = workerId === 'gemini_pro_reviewer';
    this.updateEmployee(
      workerId,
      {
        status: isReviewer ? 'UNAVAILABLE' : 'ERROR',
        connectionStatus: isReviewer ? 'unavailable' : 'disconnected',
        actualModel: null,
        actualModelName: null,
        modelTier: 'UNKNOWN',
        verificationSource: 'UNVERIFIED',
        requestedModel,
        observedModel,
        lastError: error,
        ...(isReviewer ? { unavailableReason: error } : {})
      },
      error
    );
  }

  /**
   * Automatically selects the best unlocked non-Auto, non-STANDARD reviewer model when
   * the signed-in account has a VERIFIED Google AI Pro / Ultra subscription but Google's
   * live model picker does not attach a literal "PRO" badge pill to model rows (e.g.
   * "Auto", "4 Hydrogen (Everyday help)", "4 Neon (Deeper analysis)").
   *
   * Never activates for FREE, PLUS, WORKSPACE, or unverified/UNKNOWN subscriptions,
   * and never selects Auto or explicitly STANDARD-badged models.
   */
  private pickAutomaticProAccountReviewerModel(detection: GeminiDetectionResult) {
    if (!detection.account.signedIn || !detection.account.planVerified) return null;
    if (detection.account.plan !== 'GOOGLE_AI_PRO' && detection.account.plan !== 'GOOGLE_AI_ULTRA') {
      return null;
    }
    const freeStandardPattern = /\b(hydrogen|flash|everyday|fast|lightweight)\b/i;
    const candidates = detection.models.verifiedSelectable.filter((m) => {
      if (m.value === 'auto' || m.tier === 'STANDARD') return false;
      // Gemini 4 Hydrogen ("Everyday help") is Google's official Free/standard tier model — never auto-assign as Pro Reviewer
      if (m.tier !== 'PRO' && freeStandardPattern.test(`${m.value} ${m.name} ${m.description || ''}`)) {
        return false;
      }
      return true;
    });
    if (candidates.length === 0) return null;

    const deeperPattern = /\b(neon|carbon|deeper|deep|analysis|thinking|reason|reasoning|complex|advanced|research|pro)\b/i;
    const deeperMatches = candidates.filter((m) =>
      deeperPattern.test(`${m.value} ${m.name} ${m.description || ''} ${m.label || ''}`)
    );
    if (deeperMatches.length > 0) {
      return (
        deeperMatches.find((m) => m.selected) ||
        deeperMatches[deeperMatches.length - 1]
      );
    }

    return candidates.find((m) => m.selected) || candidates[candidates.length - 1];
  }

  /**
   * Fully automatic account subscription + live model detection and workforce configuration.
   * Updates both employees, broadcasts workforce_detection_updated, and requires zero manual setup.
   */
  public async detectAndApply(options: {
    refresh?: boolean;
    verifySelection?: boolean;
    autoStandardFallback?: boolean;
    probeOverride?: DetectionProbe;
  } = {}): Promise<GeminiDetectionResult> {
    this.updateEmployee('gemini_translator', { status: 'CONNECTING', lastError: null }, 'Detecting signed-in account & models...');
    this.updateEmployee('gemini_pro_reviewer', { status: 'CONNECTING', lastError: null }, 'Detecting account plan & reviewer capability...');

    const detection = await this.accountDetectionService.detect({
      refresh: options.refresh !== false,
      verifySelection: Boolean(options.verifySelection),
      autoStandardFallback: options.autoStandardFallback === true,
      explicitFallbackModel: this.modelConfig.explicitFallbackModel,
      probeOverride: options.probeOverride,
      publishEvent: true
    });

    this.latestDetection = detection;
    const evidenceLower = String(detection.account.visibleEvidence || '').toLowerCase();
    const isBrowserActuallyConnected =
      Boolean(detection.account.signedIn) ||
      Boolean(detection.account.sessionExpired) ||
      detection.source === 'live' ||
      detection.source === 'cache' ||
      (typeof this.browserService.isBrowserConnected === 'function' &&
        this.browserService.isBrowserConnected(detection.account.accountId)) ||
      (!evidenceLower.includes('not connected') &&
        !evidenceLower.includes('not open') &&
        !evidenceLower.includes('unavailable') &&
        !evidenceLower.includes('not started'));

    if (isBrowserActuallyConnected) {
      this.lastFullDetectionMs = Date.now();
    }
    this.modelDiscoverySource = detection.source;
    this.lastVerifiedAt = detection.lastCheckedAt;
    this.configWarnings = [];

    const primaryAccountId = detection.account.accountId || 'acc_primary';
    const primaryPort = detection.account.debugPort || 9223;
    const primaryBrowserStatus: BrowserConnectionState = isBrowserActuallyConnected
      ? 'CONNECTED'
      : 'DISCONNECTED';
    const primaryAuthStatus: AccountAuthState = !isBrowserActuallyConnected
      ? 'UNKNOWN'
      : detection.account.sessionExpired
      ? 'SESSION_EXPIRED'
      : detection.account.signedIn
      ? 'SIGNED_IN'
      : detection.status === 'ERROR'
      ? 'ERROR'
      : 'SIGNED_OUT';

    this.accountStatuses.updateBrowser(
      primaryAccountId,
      {
        provider: 'gemini',
        debugPort: primaryPort,
        googleAccountIndex: 0,
        sharedBrowser: true,
        browserStatus: primaryBrowserStatus,
        browserMessage: isBrowserActuallyConnected
          ? `Shared Gemini Chrome :${primaryPort} (tab /u/0)`
          : detection.account.visibleEvidence || 'Browser is disconnected',
        timestamp: detection.lastCheckedAt
      },
      { provider: 'gemini', debugPort: primaryPort, googleAccountIndex: 0, sharedBrowser: true }
    );
    this.accountStatuses.updateAuth(primaryAccountId, {
      authStatus: primaryAuthStatus,
      emailMasked: detection.account.emailMasked ?? null,
      accountKey: detection.account.accountKey ?? null,
      statusReason: !detection.account.signedIn
        ? detection.recommended.reviewerReason || detection.account.visibleEvidence || 'Waiting for Google sign-in'
        : null,
      error: detection.error || null,
      timestamp: detection.lastCheckedAt
    });

    this.logStructured(
      primaryAuthStatus === 'SIGNED_IN' ? 'success' : 'warn',
      `[ACCOUNT][${primaryAccountId}][${primaryAuthStatus}] ${
        primaryAuthStatus === 'SIGNED_IN'
          ? 'Google sign-in confirmed'
          : detection.account.visibleEvidence || 'Google account not signed in'
      }`
    );

    // Populate discoveredModels with selectable unlocked models
    this.discoveredModels = detection.models.verifiedSelectable.map((m) => ({
      value: m.value,
      name: m.name,
      label: m.label,
      description: m.description,
      badge: m.badge,
      tier: m.tier,
      isPro: m.isPro,
      verificationSource: m.verificationSource,
      verifiedAt: m.verifiedAt,
      selected: m.selected
    }));

    const verSource = mapDiscoverySourceToVerificationSource(detection.source);

    // Apply Translator state automatically (respect optional valid user override if present in live selectable models)
    const configuredTrans = this.modelConfig.translatorModel;
    const overrideTrans = configuredTrans
      ? detection.models.verifiedSelectable.find((m) => modelsMatch(configuredTrans, m.value, m.name))
      : null;
    const activeTrans =
      overrideTrans ||
      (detection.recommended.translatorModel
        ? detection.models.verifiedSelectable.find((m) => m.value === detection.recommended.translatorModel)
        : null) ||
      null;

    if (activeTrans) {
      this.updateEmployee(
        'gemini_translator',
        {
          status: 'IDLE',
          connectionStatus: 'connected',
          configuredModel: activeTrans.value,
          actualModel: activeTrans.value,
          actualModelName: activeTrans.name,
          modelTier: activeTrans.tier,
          verificationSource: verSource,
          verifiedAt: activeTrans.lastVerifiedAt,
          isExplicitFallback: false,
          configWarning: null,
          unavailableReason: null,
          lastError: null
        },
        `Gemini Translator automatically configured with ${activeTrans.name} (${detection.account.planLabel})`
      );
    } else {
      const reason = detection.error || detection.recommended.reviewerReason || 'No selectable Gemini models found';
      this.updateEmployee(
        'gemini_translator',
        {
          status: detection.status === 'ERROR' ? 'ERROR' : 'UNAVAILABLE',
          connectionStatus: 'disconnected',
          actualModel: null,
          actualModelName: null,
          modelTier: 'UNKNOWN',
          verificationSource: 'UNVERIFIED',
          verifiedAt: null,
          isExplicitFallback: false,
          unavailableReason: reason,
          lastError: detection.error || null
        },
        reason
      );
    }

    // Apply Reviewer state automatically
    const configuredRev = this.modelConfig.reviewerModel;
    const overrideRev = configuredRev
      ? detection.models.proReviewerCandidates.find((m) => modelsMatch(configuredRev, m.value, m.name))
      : null;
    const activeRev =
      overrideRev ||
      (detection.recommended.reviewerModel
        ? detection.models.verifiedSelectable.find((m) => m.value === detection.recommended.reviewerModel)
        : null) ||
      null;
    const matchedExplicitFb = this.modelConfig.explicitFallbackModel
      ? detection.models.verifiedSelectable.find((m) =>
          modelsMatch(this.modelConfig.explicitFallbackModel, m.value, m.name)
        ) || null
      : null;
    const autoProAccountModel =
      !this.modelConfig.explicitFallbackModel && !activeRev
        ? this.pickAutomaticProAccountReviewerModel(detection)
        : null;

    if (activeRev && (overrideRev || detection.recommended.reviewerMode === 'VERIFIED_ADVANCED')) {
      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: 'IDLE',
          connectionStatus: 'connected',
          configuredModel: activeRev.value,
          actualModel: activeRev.value,
          actualModelName: activeRev.name,
          modelTier: 'PRO',
          verificationSource: verSource,
          verifiedAt: activeRev.lastVerifiedAt,
          isExplicitFallback: false,
          configWarning: null,
          unavailableReason: null,
          lastError: null
        },
        `Gemini Pro Reviewer automatically verified with ${activeRev.name} (${detection.account.planLabel})`
      );
    } else if (matchedExplicitFb) {
      const fbNotice =
        detection.recommended.reviewerReason ||
        `STANDARD REVIEW FALLBACK: Using ${matchedExplicitFb.name} (${matchedExplicitFb.tier}) — user manual override.`;
      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: 'IDLE',
          connectionStatus: 'connected',
          configuredModel: matchedExplicitFb.value,
          actualModel: matchedExplicitFb.value,
          actualModelName: matchedExplicitFb.name,
          modelTier: matchedExplicitFb.tier,
          verificationSource: verSource,
          verifiedAt: matchedExplicitFb.lastVerifiedAt,
          isExplicitFallback: true,
          configWarning: null,
          unavailableReason: fbNotice,
          lastError: null
        },
        fbNotice
      );
    } else if (autoProAccountModel) {
      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: 'IDLE',
          connectionStatus: 'connected',
          configuredModel: autoProAccountModel.value,
          actualModel: autoProAccountModel.value,
          actualModelName: autoProAccountModel.name,
          modelTier: autoProAccountModel.tier,
          verificationSource: verSource,
          verifiedAt: autoProAccountModel.lastVerifiedAt,
          isExplicitFallback: false,
          configWarning: null,
          unavailableReason: null,
          lastError: null
        },
        `Gemini Pro Reviewer automatically configured with ${autoProAccountModel.name} (${detection.account.planLabel})`
      );
    } else if (detection.recommended.reviewerMode === 'STANDARD_REVIEW_FALLBACK' && activeRev) {
      const fbNotice =
        detection.recommended.reviewerReason ||
        `STANDARD REVIEW FALLBACK: Using ${activeRev.name} (${activeRev.tier}) — not verified Gemini Pro.`;
      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: 'IDLE',
          connectionStatus: 'connected',
          configuredModel: activeRev.value,
          actualModel: activeRev.value,
          actualModelName: activeRev.name,
          modelTier: activeRev.tier,
          verificationSource: verSource,
          verifiedAt: activeRev.lastVerifiedAt,
          isExplicitFallback: true,
          configWarning: null,
          unavailableReason: fbNotice,
          lastError: null
        },
        fbNotice
      );
    } else {
      const reason =
        detection.recommended.reviewerReason ||
        'No verified advanced reviewer model available for the signed-in account.';
      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: 'UNAVAILABLE',
          connectionStatus: 'unavailable',
          actualModel: null,
          actualModelName: null,
          modelTier: 'UNKNOWN',
          verificationSource: verSource,
          verifiedAt: detection.lastCheckedAt,
          isExplicitFallback: false,
          configWarning: null,
          unavailableReason: reason,
          lastError: detection.error || null
        },
        reason
      );
    }

    const primarySubType = normalizeSubscriptionType(detection.account.plan);
    const primarySubVer =
      detection.account.planVerified && primarySubType !== 'UNKNOWN'
        ? 'VERIFIED'
        : detection.status === 'ERROR'
        ? 'FAILED'
        : 'UNVERIFIED';
    const primaryTransAvail: ModelAvailabilityState = !detection.account.signedIn
      ? 'UNKNOWN'
      : activeTrans
      ? 'AVAILABLE'
      : 'UNAVAILABLE';
    const hasReviewerModel = Boolean(this.employees.gemini_pro_reviewer.actualModel);
    const primaryProAvail: ModelAvailabilityState = !detection.account.signedIn
      ? 'UNKNOWN'
      : hasReviewerModel
      ? 'AVAILABLE'
      : 'UNAVAILABLE';

    this.accountStatuses.updateModel(primaryAccountId, {
      subscriptionType: primarySubType,
      subscriptionPlan: detection.account.plan,
      subscriptionLabel: detection.account.planLabel,
      subscriptionVerification: primarySubVer,
      modelAvailability: primaryTransAvail,
      selectedModel: activeTrans?.value || null,
      selectedModelName: activeTrans?.name || null,
      selectedModelLabel: activeTrans?.label || null,
      modelVerified: Boolean(activeTrans && (verSource === 'LIVE' || verSource === 'CACHE')),
      modelDetectionStatus: activeTrans ? 'VERIFIED' : detection.account.signedIn ? 'UNAVAILABLE' : 'UNKNOWN',
      availableModels: detection.models.verifiedSelectable.map((m) => m.value),
      proModelAvailable: hasReviewerModel,
      proModel: this.employees.gemini_pro_reviewer.actualModel,
      proModelName: this.employees.gemini_pro_reviewer.actualModelName,
      statusReason:
        hasReviewerModel
          ? 'All requirements satisfied'
          : this.employees.gemini_pro_reviewer.unavailableReason || detection.recommended.reviewerReason || null,
      error: detection.error || null,
      timestamp: detection.lastCheckedAt
    });

    this.applyDerivedDimensionsToEmployees();

    this.logStructured(
      primarySubVer === 'VERIFIED' ? 'success' : 'info',
      `[MODEL][${primaryAccountId}][${primarySubVer}] Subscription: ${primarySubType} · Reviewer model: ${
        this.employees.gemini_pro_reviewer.actualModelName || 'UNAVAILABLE'
      } (${primaryProAvail})`
    );
    this.logStructured(
      this.employees.gemini_pro_reviewer.derivedStatus === 'READY' ? 'success' : 'warn',
      `[WORKFORCE][gemini-pro-reviewer][${this.employees.gemini_pro_reviewer.derivedStatus || 'OFFLINE'}] ${
        this.employees.gemini_pro_reviewer.statusReason || 'Status updated'
      }`
    );

    this.syncTranslatorPoolFromAccounts();
    this.broadcastWorkforceState();
    return detection;
  }

  /**
   * Discover models from the connected Gemini browser session and honestly verify
   * availability for both Gemini Translator and Gemini Pro Reviewer.
   * When called without executorOverride, uses the centralized GeminiAccountDetectionService.
   */
  public async verifyModels(
    refresh = true,
    executorOverride?: PromptExecutor
  ): Promise<{
    discoveredModels: DiscoveredModel[];
    fallbackSuggestions: DiscoveredModel[];
    source: ModelDiscoverySource;
    verifiedAt: string | null;
    configWarnings: string[];
    detection?: GeminiDetectionResult | null;
    translator: {
      available: boolean;
      model: string | null;
      modelName: string | null;
      tier: ModelTier;
      verificationSource: VerificationSource;
      reason?: string;
    };
    reviewer: {
      available: boolean;
      model: string | null;
      modelName: string | null;
      tier: ModelTier;
      verificationSource: VerificationSource;
      isExplicitFallback: boolean;
      reason?: string;
    };
  }> {
    if (!executorOverride) {
      const detection = await this.detectAndApply({ refresh });
      const t = this.employees.gemini_translator;
      const r = this.employees.gemini_pro_reviewer;
      return {
        discoveredModels: [...this.discoveredModels],
        fallbackSuggestions: [...this.fallbackSuggestions],
        source: detection.source,
        verifiedAt: detection.lastCheckedAt,
        configWarnings: [...this.configWarnings],
        detection,
        translator: {
          available: Boolean(t.actualModel),
          model: t.actualModel,
          modelName: t.actualModelName,
          tier: t.modelTier,
          verificationSource: t.verificationSource,
          reason: t.unavailableReason || undefined
        },
        reviewer: {
          available: Boolean(r.actualModel),
          model: r.actualModel,
          modelName: r.actualModelName,
          tier: r.modelTier,
          verificationSource: r.verificationSource,
          isExplicitFallback: r.isExplicitFallback,
          reason: r.unavailableReason || undefined
        }
      };
    }

    const exec = executorOverride;
    this.updateEmployee('gemini_translator', { status: 'CONNECTING', lastError: null }, 'Discovering Gemini models...');
    this.updateEmployee('gemini_pro_reviewer', { status: 'CONNECTING', lastError: null }, 'Checking Gemini Pro availability...');

    let res: {
      models: any[];
      currentModel: string | null;
      source: string;
      verifiedAt?: string | null;
      fallbackSuggestions?: any[];
    };
    try {
      res = await exec.getAvailableModels(refresh);
    } catch (err: any) {
      const msg = err?.message || 'Could not query Gemini browser session';
      this.modelDiscoverySource = 'none';
      this.discoveredModels = [];
      this.fallbackSuggestions = [];
      this.lastVerifiedAt = null;
      this.configWarnings = [];
      this.updateEmployee('gemini_translator', {
        status: 'ERROR',
        connectionStatus: 'disconnected',
        actualModel: null,
        actualModelName: null,
        modelTier: 'UNKNOWN',
        verificationSource: 'UNVERIFIED',
        verifiedAt: null,
        isExplicitFallback: false,
        configWarning: null,
        lastError: msg
      });
      this.updateEmployee('gemini_pro_reviewer', {
        status: 'UNAVAILABLE',
        connectionStatus: 'unavailable',
        actualModel: null,
        actualModelName: null,
        modelTier: 'UNKNOWN',
        verificationSource: 'UNVERIFIED',
        verifiedAt: null,
        isExplicitFallback: false,
        configWarning: null,
        unavailableReason: msg,
        lastError: msg
      });
      return {
        discoveredModels: [],
        fallbackSuggestions: [],
        source: 'none',
        verifiedAt: null,
        configWarnings: [],
        translator: {
          available: false,
          model: null,
          modelName: null,
          tier: 'UNKNOWN',
          verificationSource: 'UNVERIFIED',
          reason: msg
        },
        reviewer: {
          available: false,
          model: null,
          modelName: null,
          tier: 'UNKNOWN',
          verificationSource: 'UNVERIFIED',
          isExplicitFallback: false,
          reason: msg
        }
      };
    }

    const rawSource = String(res?.source || 'none').toLowerCase();
    const normalizedSource: ModelDiscoverySource =
      rawSource === 'live' || rawSource === 'cache' || rawSource === 'fallback'
        ? (rawSource as ModelDiscoverySource)
        : 'none';
    const isVerifiedSession = normalizedSource === 'live' || normalizedSource === 'cache';
    const verifiedAt = isVerifiedSession ? (res?.verifiedAt || new Date().toISOString()) : null;
    const verificationSource = mapDiscoverySourceToVerificationSource(normalizedSource);

    this.modelDiscoverySource = normalizedSource;
    this.lastVerifiedAt = verifiedAt;
    this.configWarnings = [];

    if (Array.isArray(res?.fallbackSuggestions)) {
      this.fallbackSuggestions = classifyModels(res.fallbackSuggestions, {
        source: 'fallback',
        verifiedAt: null
      });
    } else if (normalizedSource === 'fallback' && Array.isArray(res?.models)) {
      this.fallbackSuggestions = classifyModels(res.models, {
        source: 'fallback',
        verifiedAt: null
      });
    } else {
      this.fallbackSuggestions = [];
    }

    // Only populate discoveredModels from live or cache discovery — never treat fallback suggestions as discovered live models!
    this.discoveredModels = isVerifiedSession
      ? classifyModels(Array.isArray(res?.models) ? res.models : [], {
          source: normalizedSource,
          verifiedAt
        })
      : [];

    if (!isVerifiedSession || this.discoveredModels.length === 0) {
      const reason =
        normalizedSource === 'fallback'
          ? 'Only static fallback suggestions are available; no live Gemini browser models verified.'
          : 'Gemini browser session is not connected or model picker could not be read; live models could not be verified.';

      // Clear stale actual-model status after a failed verification
      this.updateEmployee('gemini_translator', {
        status: 'IDLE',
        connectionStatus: 'disconnected',
        configuredModel: this.modelConfig.translatorModel,
        actualModel: null,
        actualModelName: null,
        modelTier: 'UNKNOWN',
        verificationSource: 'UNVERIFIED',
        verifiedAt: null,
        isExplicitFallback: false,
        configWarning: this.modelConfig.translatorModel
          ? `Saved translator model "${this.modelConfig.translatorModel}" could not be verified without a live Gemini session.`
          : null,
        unavailableReason: reason
      });
      this.updateEmployee('gemini_pro_reviewer', {
        status: 'UNAVAILABLE',
        connectionStatus: 'unavailable',
        configuredModel: this.modelConfig.reviewerModel,
        actualModel: null,
        actualModelName: null,
        modelTier: 'UNKNOWN',
        verificationSource: 'UNVERIFIED',
        verifiedAt: null,
        isExplicitFallback: false,
        configWarning: this.modelConfig.reviewerModel
          ? `Saved reviewer model "${this.modelConfig.reviewerModel}" could not be verified without a live Gemini session.`
          : null,
        unavailableReason: reason
      });
      return {
        discoveredModels: [],
        fallbackSuggestions: this.fallbackSuggestions,
        source: normalizedSource,
        verifiedAt: null,
        configWarnings: this.configWarnings,
        translator: {
          available: false,
          model: null,
          modelName: null,
          tier: 'UNKNOWN',
          verificationSource: 'UNVERIFIED',
          reason
        },
        reviewer: {
          available: false,
          model: null,
          modelName: null,
          tier: 'UNKNOWN',
          verificationSource: 'UNVERIFIED',
          isExplicitFallback: false,
          reason
        }
      };
    }

    // ---- Validate & Resolve Employee 1: Gemini Translator ----
    const configuredTrans = this.modelConfig.translatorModel;
    const matchedConfiguredTrans = configuredTrans
      ? this.discoveredModels.find((m) => modelsMatch(configuredTrans, m.value, m.name))
      : null;

    let transWarning: string | null = null;
    if (configuredTrans && !matchedConfiguredTrans) {
      transWarning = `Saved translator model "${configuredTrans}" is not available in the live Gemini session. Please select a discovered model and verify.`;
      this.configWarnings.push(transWarning);
    }

    // Do NOT silently overwrite valid user selection on disk; if configured model is missing or unset, pick active non-Pro model for runtime
    const activeTrans =
      matchedConfiguredTrans ||
      this.discoveredModels.find((m) => m.tier === 'STANDARD') ||
      this.discoveredModels.find((m) => m.tier !== 'PRO') ||
      this.discoveredModels[0];

    this.updateEmployee(
      'gemini_translator',
      {
        status: 'IDLE',
        connectionStatus: 'connected',
        configuredModel: configuredTrans || activeTrans.value,
        actualModel: activeTrans.value,
        actualModelName: activeTrans.name,
        modelTier: activeTrans.tier,
        verificationSource,
        verifiedAt,
        isExplicitFallback: false,
        configWarning: transWarning,
        unavailableReason: null,
        lastError: null
      },
      `Gemini Translator verified with ${verificationSource} model ${activeTrans.name} (tier: ${activeTrans.tier})`
    );

    // ---- Validate & Resolve Employee 2: Gemini Pro Reviewer ----
    // Strictly require tier === 'PRO' from verified live/cache classification.
    const proModels = this.discoveredModels.filter((m) => m.tier === 'PRO');
    const configuredRev = this.modelConfig.reviewerModel;

    let revWarning: string | null = null;
    const matchedConfiguredPro = configuredRev
      ? proModels.find((m) => modelsMatch(configuredRev, m.value, m.name))
      : null;

    if (configuredRev && !matchedConfiguredPro) {
      const existsAsNonPro = this.discoveredModels.find((m) => modelsMatch(configuredRev, m.value, m.name));
      revWarning = existsAsNonPro
        ? `Saved reviewer model "${configuredRev}" is present in the live session but is classified as ${existsAsNonPro.tier}, not verified PRO.`
        : `Saved reviewer model "${configuredRev}" is no longer available in the live Gemini session. Click Verify Models or choose an explicit fallback.`;
      this.configWarnings.push(revWarning);
    }

    const foundPro = matchedConfiguredPro || (!configuredRev ? proModels[0] : proModels[0]) || null;

    if (foundPro) {
      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: 'IDLE',
          connectionStatus: 'connected',
          configuredModel: configuredRev || foundPro.value,
          actualModel: foundPro.value,
          actualModelName: foundPro.name,
          modelTier: 'PRO',
          verificationSource,
          verifiedAt,
          isExplicitFallback: false,
          configWarning: revWarning,
          unavailableReason: null,
          lastError: null
        },
        `Gemini Pro Reviewer verified with ${verificationSource} Pro model ${foundPro.name}`
      );
      return {
        discoveredModels: this.discoveredModels,
        fallbackSuggestions: this.fallbackSuggestions,
        source: normalizedSource,
        verifiedAt,
        configWarnings: this.configWarnings,
        translator: {
          available: true,
          model: activeTrans.value,
          modelName: activeTrans.name,
          tier: activeTrans.tier,
          verificationSource
        },
        reviewer: {
          available: true,
          model: foundPro.value,
          modelName: foundPro.name,
          tier: 'PRO',
          verificationSource,
          isExplicitFallback: false
        }
      };
    }

    // No verified PRO model exposed. Check if user EXPLICITLY selected a standard fallback model that exists in live models.
    if (this.modelConfig.explicitFallbackModel) {
      const fb = this.discoveredModels.find((m) =>
        modelsMatch(this.modelConfig.explicitFallbackModel, m.value, m.name)
      );
      if (fb) {
        const fbNotice = `STANDARD FALLBACK: No verified Gemini Pro model is exposed. Using user-selected fallback "${fb.name}" (tier: ${fb.tier}).`;
        this.updateEmployee(
          'gemini_pro_reviewer',
          {
            status: 'IDLE',
            connectionStatus: 'connected',
            configuredModel: configuredRev || '',
            actualModel: fb.value,
            actualModelName: fb.name,
            modelTier: fb.tier,
            verificationSource,
            verifiedAt,
            isExplicitFallback: true,
            configWarning: revWarning,
            unavailableReason: fbNotice,
            lastError: null
          },
          `Reviewer using explicit user STANDARD FALLBACK model ${fb.name} (not verified Pro)`
        );
        return {
          discoveredModels: this.discoveredModels,
          fallbackSuggestions: this.fallbackSuggestions,
          source: normalizedSource,
          verifiedAt,
          configWarnings: this.configWarnings,
          translator: {
            available: true,
            model: activeTrans.value,
            modelName: activeTrans.name,
            tier: activeTrans.tier,
            verificationSource
          },
          reviewer: {
            available: true,
            model: fb.value,
            modelName: fb.name,
            tier: fb.tier,
            verificationSource,
            isExplicitFallback: true,
            reason: fbNotice
          }
        };
      } else {
        const staleFbWarn = `Saved explicit fallback model "${this.modelConfig.explicitFallbackModel}" is no longer available in the live session.`;
        this.configWarnings.push(staleFbWarn);
        revWarning = revWarning ? `${revWarning} ${staleFbWarn}` : staleFbWarn;
      }
    }

    const noProReason = `No verified Gemini Pro model is available in the connected session (discovered: ${this.discoveredModels
      .map((m) => `${m.name} [${m.tier}]`)
      .join(', ')}). Do not silently substitute a standard model; explicitly select a standard fallback if desired.`;

    this.updateEmployee(
      'gemini_pro_reviewer',
      {
        status: 'UNAVAILABLE',
        connectionStatus: 'unavailable',
        configuredModel: configuredRev || '',
        actualModel: null,
        actualModelName: null,
        modelTier: 'UNKNOWN',
        verificationSource,
        verifiedAt,
        isExplicitFallback: false,
        configWarning: revWarning,
        unavailableReason: noProReason,
        lastError: null
      },
      noProReason
    );
    return {
      discoveredModels: this.discoveredModels,
      fallbackSuggestions: this.fallbackSuggestions,
      source: normalizedSource,
      verifiedAt,
      configWarnings: this.configWarnings,
      translator: {
        available: true,
        model: activeTrans.value,
        modelName: activeTrans.name,
        tier: activeTrans.tier,
        verificationSource
      },
      reviewer: {
        available: false,
        model: null,
        modelName: null,
        tier: 'UNKNOWN',
        verificationSource,
        isExplicitFallback: false,
        reason: noProReason
      }
    };
  }

  // Another batch may finish concurrently. Only invalidate replies whose
  // own input or localization context changed while waiting for the browser.
  private batchGuard(job:any, batch:BatchRecord) {
    const snapshot = () => JSON.stringify([job.seriesId,job.seriesRevision,job.glossaryVersion,
      job.episodeGlossary,job.translationStyle,job.cues.slice(batch.startCueIndex,batch.endCueIndex+1)
        .map(c=>[c.index,c.subtitleId,c.text,c.translatedText,c.startMs,c.endMs,c.characterId,
          c.humanApproved,c.locked,c.revisionHistory?.length])]);
    const before = snapshot();
    return () => {
      if (job.archived || snapshot() !== before)
        throw new ConflictException('Batch changed during review. Stale response discarded.');
    };
  }

  private buildBatches(cues: any[], batchSize: number): BatchRecord[] {
    // V5.2 auto batch splitting: one shared clamp (1..100, default 25) for job
    // creation, the review pipeline and the Stage-0 browser translation pass.
    const safeSize = Math.max(1, Math.min(100, Math.round(Number(batchSize) || 25)));
    const ranges = sceneBatches(cues,safeSize);
    const totalBatches = ranges.length;
    const nowIso = new Date().toISOString();
    const batches: BatchRecord[] = [];
    for (let b = 0; b < totalBatches; b++) {
      const {start,end} = ranges[b];
      const cueIds: number[] = [];
      for (let i = start; i <= end; i++) {
        cueIds.push(ensureStableCueIdentity(cues[i], i + 1));
      }
      batches.push({
        batchIndex: b,
        totalBatches,
        startCueIndex: start,
        endCueIndex: end,
        cueIds,
        stage: 'waiting',
        translatedCount: 0,
        approvedCount: 0,
        rejectedCount: 0,
        correctedCount: 0,
        missingReviewCount: 0,
        missingReviewIds: [],
        timestampIssuesCount: 0,
        lastError: null,
        updatedAt: nowIso
      });
    }
    return batches;
  }

  // V5.2 checkpoint recovery: persist one stable translator prompt key per batch
  // so restarts and retries can deduplicate submissions instead of replaying.
  private ensureTranslationKeys(jobId: string, batches: BatchRecord[]) {
    for (const b of batches) {
      if (!b.translationKey) b.translationKey = `${jobId}:trans:batch:${b.batchIndex}`;
    }
    return batches;
  }

  /**
   * V5.2 account failover for Room 102: keep the primary Pro account when it is
   * ready, otherwise hand the review prompt to any other ready Gemini account
   * with verified access to the reviewer model.
   */
  public pickReviewerAccount(modelSlug?: string | null): string {
    try {
      const workers =
        typeof this.browserService?.getReadyWorkers === 'function'
          ? this.browserService.getReadyWorkers().filter((w) => w.provider !== 'chatgpt')
          : [];
      if (workers.some((w) => w.id === 'acc_primary')) return 'acc_primary';
      const slug = String(modelSlug || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9.]+/g, '-')
        .replace(/^-+|-+$/g, '');
      const eligible =
        slug && slug !== 'auto' && slug !== 'default'
          ? workers.filter((w) => (w.availableModels || []).includes(slug))
          : workers;
      if (eligible.length > 0) return eligible[0].id;
      return workers[0]?.id || 'acc_primary';
    } catch (_) {
      return 'acc_primary';
    }
  }

  public cancelJobWorkforce(jobId: string) {
    this.reviewSignals.get(jobId)?.abort();
    this.cancelledJobs.add(jobId);
    const st = this.jobStates.get(jobId);
    if (st) {
      st.approvalStatus = 'cancelled';
      this.persistJobState(st);
    }
    if (this.employees.gemini_translator.currentJobId === jobId) {
      this.updateEmployee('gemini_translator', { status: 'PAUSED', currentTask: 'Cancelled by user' });
    }
    if (this.employees.gemini_pro_reviewer.currentJobId === jobId) {
      this.updateEmployee('gemini_pro_reviewer', { status: 'PAUSED', currentTask: 'Cancelled by user' });
    }
    if (this.employees.chatgpt_reviewer.currentJobId === jobId) {
      this.updateEmployee('chatgpt_reviewer', { status: 'PAUSED', currentTask: 'Cancelled by user' });
    }
    return { ok: true, jobId, status: 'cancelled' };
  }

  /**
   * Timestamp policy: the original media timeline is the single source of truth.
   * Duration is probed once per job and cached so every deterministic audit and
   * timestamp-proposal validation can reject cues or proposals that would land
   * beyond the media end. Probing failures degrade to 0 (no cap) rather than
   * blocking translation QA.
   */
  private readonly mediaDurationSecByJob = new Map<string, number>();

  private async cacheMediaDurationSec(job: any): Promise<number> {
    if (!job?.id) return 0;
    const cached = this.mediaDurationSecByJob.get(job.id);
    if (cached !== undefined) return cached;
    let durationSec = 0;
    try {
      if (job.inputType !== 'subtitle' && job.filePath && fs.existsSync(job.filePath)) {
        const media = await probeMediaInfo(job.filePath);
        durationSec = Number(media?.durationSec) || 0;
      }
    } catch (_) {
      durationSec = 0;
    }
    if (durationSec > 0) this.mediaDurationSecByJob.set(job.id, durationSec);
    return durationSec;
  }

  private buildDeterministicQaOptions(job: any): {
    episodeGlossary: string;
    allowedEnglishTerms: string[];
    allowedChineseTerms: string[];
  } {
    return {
      episodeGlossary: String(job?.episodeGlossary || ''),
      allowedEnglishTerms: Array.isArray(job?.allowedEnglishTerms) ? job.allowedEnglishTerms : [],
      allowedChineseTerms: Array.isArray(job?.allowedChineseTerms) ? job.allowedChineseTerms : []
    };
  }

  private createInitialStageStates(nowIso = new Date().toISOString()): WorkflowStageStates {
    return {
      gemini_translator: { status: 'PENDING', reason: null, updatedAt: nowIso },
      gemini_pro_reviewer: { status: 'PENDING', reason: null, updatedAt: nowIso },
      chatgpt_reviewer: { status: 'PENDING', reason: null, updatedAt: nowIso },
      deterministic_qa: { status: 'PENDING', reason: null, updatedAt: nowIso },
      human_approval: { status: 'PENDING', reason: null, updatedAt: nowIso }
    };
  }

  private setStageState(
    state: JobWorkforceState,
    stage: keyof WorkflowStageStates,
    status: StageOutcomeStatus,
    reason: string | null = null
  ) {
    if (!state.stageStates) {
      state.stageStates = this.createInitialStageStates();
    }
    state.stageStates[stage] = {
      status,
      reason,
      updatedAt: new Date().toISOString()
    };
  }

  private addWorkflowWarning(state: JobWorkforceState, warning: string) {
    if (!warning) return;
    if (!Array.isArray(state.warnings)) {
      state.warnings = [];
    }
    if (!state.warnings.includes(warning)) {
      state.warnings.push(warning);
    }
  }

  private refreshMissingReviewSummary(state: JobWorkforceState) {
    const unresolvedMissingFindings = (state.translationFindings || []).filter(
      (f) => f.category === 'missing_review' && !f.humanApproved && !f.reverted
    );
    const proMissingIds = [
      ...new Set(
        unresolvedMissingFindings
          .filter((f) => f.agent === 'gemini_pro_reviewer')
          .map((f) => f.subtitleId ?? f.cueIndex + 1)
      )
    ];
    const cgMissingIds = [
      ...new Set(
        unresolvedMissingFindings
          .filter((f) => f.agent === 'chatgpt_reviewer')
          .map((f) => f.subtitleId ?? f.cueIndex + 1)
      )
    ];
    // A failed batch yields no per-row findings. Its IDs are still unverified.
    for (const batch of state.batches) {
      for (const id of batch.cueIds || []) {
        if (batch.geminiReview?.status === 'failed' && !proMissingIds.includes(id)) proMissingIds.push(id);
        if (!state.allowGeminiOnlyCompletion && batch.chatgptReview?.status === 'failed' && !cgMissingIds.includes(id)) cgMissingIds.push(id);
      }
    }
    const allMissingIds = [...new Set([...proMissingIds, ...cgMissingIds])];
    state.missingReviewSummary = {
      count: allMissingIds.length,
      subtitleIds: allMissingIds,
      byAgent: {
        gemini_pro_reviewer: proMissingIds,
        chatgpt_reviewer: cgMissingIds
      }
    };
    for (const b of state.batches) {
      const bIds = new Set(b.cueIds || []);
      const bMissing = b.geminiReview?.status === 'failed' || (!state.allowGeminiOnlyCompletion && b.chatgptReview?.status === 'failed')
        ? [...bIds] : [
        ...new Set(
          unresolvedMissingFindings
            .filter((f) =>
              f.subtitleId !== undefined
                ? bIds.has(f.subtitleId)
                : f.cueIndex >= b.startCueIndex && f.cueIndex <= b.endCueIndex
            )
            .map((f) => f.subtitleId ?? f.cueIndex + 1)
        )
      ];
      b.missingReviewIds = bMissing;
      b.missingReviewCount = bMissing.length;
    }
  }

  private recomputeWorkflowOutcome(
    state: JobWorkforceState,
    options: { allowGeminiOnlyCompletion?: boolean; cancelled?: boolean; humanActed?: boolean } = {}
  ) {
    const allowGeminiOnly = (options.allowGeminiOnlyCompletion ?? state.allowGeminiOnlyCompletion) !== false;
    if (!state.stageStates) {
      state.stageStates = this.createInitialStageStates();
    }

    if (options.cancelled || state.approvalStatus === 'cancelled') {
      state.approvalStatus = 'cancelled';
      state.workflowStage = 'CANCELLED';
      return;
    }

    const unresolvedFindings = state.translationFindings.filter((f) => isFindingPendingHumanApproval(f));
    this.refreshMissingReviewSummary(state);

    const pendingProposals = state.timestampProposals.filter((p) => p.status === 'proposed');
    const changesRequestedBatches = state.batches.filter((b) => b.stage === 'changes_requested');
    const anyBatchFailed = state.batches.some((b) => b.stage === 'failed');

    const needsHumanApproval =
      unresolvedFindings.length > 0 || pendingProposals.length > 0 || changesRequestedBatches.length > 0;

    if (needsHumanApproval) {
      const reasons: string[] = [];
      if (unresolvedFindings.length > 0) {
        reasons.push(`${unresolvedFindings.length} unresolved QA finding(s)`);
      }
      if (pendingProposals.length > 0) {
        reasons.push(`${pendingProposals.length} pending timestamp proposal(s)`);
      }
      if (changesRequestedBatches.length > 0 && unresolvedFindings.length === 0) {
        reasons.push(`${changesRequestedBatches.length} batch(es) requesting changes`);
      }
      this.setStageState(state, 'human_approval', 'WAITING_FOR_APPROVAL', `Awaiting human review: ${reasons.join(', ')}`);
    } else if (
      options.humanActed ||
      state.translationFindings.some((f) => f.humanApproved || f.reverted) ||
      state.timestampProposals.some((p) => p.status === 'accepted' || p.status === 'rejected')
    ) {
      this.setStageState(state, 'human_approval', 'COMPLETED', 'All human review items resolved');
    } else {
      this.setStageState(state, 'human_approval', 'SKIPPED', 'No QA findings or timestamp proposals required human approval');
    }

    const transStatus = state.stageStates.gemini_translator.status;
    const proStatus = state.stageStates.gemini_pro_reviewer.status;
    const cgStatus = state.stageStates.chatgpt_reviewer.status;
    const detStatus = state.stageStates.deterministic_qa.status;
    const humanStatus = state.stageStates.human_approval.status;

    const hardFailure =
      anyBatchFailed ||
      transStatus === 'FAILED' ||
      proStatus === 'FAILED' ||
      detStatus === 'FAILED' ||
      (!allowGeminiOnly && cgStatus === 'FAILED');

    const incomplete = state.batches.some(b => this.needsRetry(b, true));
    const partialOutcome =
      incomplete ||
      transStatus === 'PARTIAL' ||
      proStatus === 'PARTIAL' ||
      proStatus === 'SKIPPED' ||
      cgStatus === 'FAILED' ||
      cgStatus === 'PARTIAL' ||
      cgStatus === 'SKIPPED';

    if (hardFailure) {
      state.workflowStage = 'FAILED';
    } else if (humanStatus === 'WAITING_FOR_APPROVAL') {
      state.workflowStage = 'WAITING_FOR_APPROVAL';
    } else if (partialOutcome) {
      state.workflowStage = 'PARTIAL';
    } else {
      state.workflowStage = 'COMPLETED';
    }

    const allBatchesApproved =
      state.batches.length > 0 && state.batches.every((b) => b.stage === 'approved');
    if (hardFailure) {
      state.approvalStatus = 'failed';
    } else if (allBatchesApproved && unresolvedFindings.length === 0 && !incomplete) {
      state.approvalStatus = 'approved';
    } else {
      state.approvalStatus = 'changes_requested';
    }
  }

  /**
   * Run the multi-stage AI workflow on a job:
   *   Employee 1 (Gemini Translator) -> Save Drafts -> Employee 2 (Gemini Pro Reviewer)
   *   -> Employee 3 (ChatGPT Final QA) -> Deterministic Khmer & Timing QA -> Human Approval
   */
  public async runWorkforcePipeline(
    jobId: string,
    options: {
      batchSize?: number;
      skipTranslationIfPresent?: boolean;
      retryOnlyFailed?: boolean;
      recoverVersion?: number;
      executorOverride?: PromptExecutor;
      enableChatGptQa?: boolean;
      allowGeminiOnlyCompletion?: boolean;
    } = {}
  ): Promise<JobWorkforceState> {
    const job = this.translationService.getJob(jobId);
    if (!job) {
      throw new NotFoundException('Job not found');
    }
    if (job.status === 'running' || job.status === 'starting') {
      throw new ConflictException(
        'Video subtitle extraction is currently running. Wait for cues to finish extracting before running AI Workforce review.'
      );
    }
    if (!Array.isArray(job.cues) || job.cues.length === 0) {
      throw new BadRequestException(
        'No subtitle cues yet. Run video translation or load an SRT file first so the AI Workforce has dialogue to translate and review.'
      );
    }
    if (this.activeJobRuns.has(jobId)) {
      throw new ConflictException('Workforce pipeline is already running for this job');
    }

    this.interruptedJobs.delete(jobId);
    this.activeJobRuns.add(jobId);
    this.cancelledJobs.delete(jobId);
    const previous = this.reviewQueue;
    let release: () => void;
    this.reviewQueue = new Promise<void>(done => { release = done; });
    const controller = new AbortController();
    this.reviewSignals.set(jobId, controller);
    const exec = options.executorOverride || this.getDefaultExecutor();
    try {
      // A shared reviewer tab can only serve one job at a time. Within the
      // job each free translator and the two review rooms still run in parallel.
      await previous;
      controller.signal.throwIfAborted();
      this.activeJobId = jobId;
      this.translationService.beginReviewContext?.(job);
      // Ensure every cue carries an explicit stable subtitle identity from the start
      for (let ci = 0; ci < job.cues.length; ci++) {
        ensureStableCueIdentity(job.cues[ci], ci + 1);
      }

      const prior = this.jobStates.get(jobId);
      let existingState = prior?.cuesVersion === job.cuesVersion ? prior : undefined;
      if (options.retryOnlyFailed && options.recoverVersion !== undefined) {
        if (!prior || options.recoverVersion !== job.cuesVersion)
          throw new ConflictException('Draft changed. Check export readiness again.');
        const changed = this.changedReviewBatches(job, prior);
        if (!changed) throw new ConflictException('Review the current draft. Batch history cannot be matched safely.');
        existingState = structuredClone(prior);
        existingState.cuesVersion = job.cuesVersion;
        for (const b of existingState.batches) {
          if (!changed.has(b.batchIndex)) continue;
          // Never resume a downstream pass against obsolete upstream results.
          b.stage = 'failed';
          delete b.geminiReview;
          delete b.chatgptReview;
          delete b.reviewedByChatGpt;
          b.approvedCount = b.rejectedCount = b.correctedCount = 0;
          b.missingReviewIds = [];
          b.missingReviewCount = 0;
          b.pendingRecheck = true;
        }
      }
      if (options.retryOnlyFailed && !existingState?.batches.length) {
        throw new ConflictException('No matching batch history. Refresh the job before retrying.');
      }
      // A retry from the UI normally supplies no options. Keep the saved
      // review policy, including an explicit opt-out of the final provider.
      const savedPolicy = options.retryOnlyFailed ? existingState : undefined;
      const useLiveChatGpt = options.enableChatGptQa ?? savedPolicy?.enableChatGptQa ?? !options.executorOverride;
      const allowGeminiOnlyCompletion = options.allowGeminiOnlyCompletion ?? savedPolicy?.allowGeminiOnlyCompletion ?? true;
      const retryIndices = options.retryOnlyFailed ? new Set(existingState!.batches
        .filter(b => this.needsRetry(b, useLiveChatGpt))
        .map(b => b.batchIndex)) : undefined;
      if (retryIndices && !retryIndices.size) {
        // A crash may occur after the last reviewer persisted its result
        // but before deterministic checks and stage summaries were saved.
        if (existingState.approvalStatus === 'pending' && existingState.workflowStage === 'PARTIAL' &&
            existingState.batches.every(b => b.geminiReview?.status === 'completed')) {
          this.setStageState(existingState, 'gemini_translator', 'COMPLETED', 'Recovered saved draft');
          this.setStageState(existingState, 'gemini_pro_reviewer', 'COMPLETED', 'Recovered Gemini reviews');
          const finalDone = existingState.batches.every(b => b.chatgptReview?.status === 'completed');
          this.setStageState(existingState, 'chatgpt_reviewer', finalDone ? 'COMPLETED' : 'SKIPPED',
            finalDone ? 'Recovered final reviews' : 'Final reviews not available for every batch');
          this.runDeterministicQa(job, existingState, await this.cacheMediaDurationSec(job));
          this.recomputeWorkflowOutcome(existingState, {allowGeminiOnlyCompletion});
          this.persistJobState(existingState);
        }
        return existingState!;
      }
      const finalOnly = new Set(existingState?.batches.filter(b => retryIndices?.has(b.batchIndex) &&
        useLiveChatGpt && !b.pendingRecheck && b.geminiReview?.status === 'completed' &&
        (b.chatgptReview?.status === 'failed' || b.chatgptReview?.status === 'running')).map(b => b.batchIndex));
      const resumeChatGpt = retryIndices && retryIndices.size === finalOnly.size;
      const verification = resumeChatGpt ? null : await this.verifyModels(true, options.executorOverride);
      controller.signal.throwIfAborted();
      if (verification && (!verification.translator.available || !verification.translator.model)) {
        throw new BadRequestException(verification.translator.reason || 'Gemini Translator is not connected');
      }
      if (retryIndices && !resumeChatGpt && (!verification?.reviewer.available || !verification.reviewer.model))
        throw new ConflictException('Connect the Gemini reviewer before retrying. Saved review results were retained.');
      if (retryIndices && existingState.cuesVersion !== job.cuesVersion) {
        throw new ConflictException('Subtitles changed during verification. Refresh before retrying.');
      }
      const requestedSize = options.batchSize ?? job.batchSize ?? 25;
      const batchSize = options.skipTranslationIfPresent && job.cues.every(c => c.translatedText?.trim())
        ? reviewSize(job.cues, requestedSize) : requestedSize;
      if (options.skipTranslationIfPresent && !options.retryOnlyFailed && !job.contextChanged &&
          existingState?.approvalStatus === 'approved' && existingState.reviewCacheKey &&
          existingState.allowGeminiOnlyCompletion === allowGeminiOnlyCompletion &&
          verification?.reviewer?.model && existingState.reviewCacheKey === reviewKey(job, verification.reviewer.model, useLiveChatGpt)) {
        return existingState;
      }
      const batches =
        options.retryOnlyFailed && existingState && existingState.batches.length > 0
          ? existingState.batches
          : this.buildBatches(job.cues, batchSize);
      // V5.2: older checkpoints have no translator key yet; backfill it in place.
      this.ensureTranslationKeys(jobId, batches);

      const state: JobWorkforceState = {
        jobId,
        fileName: job.fileName || jobId,
        adaptiveReview: !options.executorOverride,
        resuming: !!options.retryOnlyFailed,
        enableChatGptQa: useLiveChatGpt, allowGeminiOnlyCompletion,
        linguisticEstimates: options.retryOnlyFailed ? {...existingState?.linguisticEstimates} : {},
        startedAt: new Date().toISOString(),
        approvalStatus: 'in_progress',
        workflowStage: 'RUNNING',
        stageStates: this.createInitialStageStates(),
        warnings: [],
        batches,
        translationFindings: options.retryOnlyFailed && existingState ? [...existingState.translationFindings] : [],
        timestampIssues: [],
        timestampProposals: options.retryOnlyFailed && existingState ? [...existingState.timestampProposals] : [],
        updatedAt: new Date().toISOString()
      };
      if (resumeChatGpt) {
        this.setStageState(state, 'gemini_translator', 'COMPLETED', 'Kept saved translations');
        this.setStageState(state, 'gemini_pro_reviewer', 'COMPLETED', 'Kept completed Gemini reviews');
        this.persistJobState(state);
      } else {
        this.setStageState(state, 'gemini_translator', 'RUNNING', `Translating ${job.cues.length} subtitle lines`);
        this.persistJobState(state);

        const translatorModel = verification.translator.model;
        let totalTranslated = 0;
        let totalNewlyTranslated = 0;
        const freshlyTranslated=new Set<number>();
        let totalSkippedPreTranslated = 0;
        let totalFailedTrans = 0;

        // ---- STAGE 1: Employee 1 (Gemini Translator — 1 worker per Free account in parallel) ----
        this.syncTranslatorPoolFromAccounts();
        const connectedPoolWorkers =
          !options.executorOverride && this.translatorWorkers.length >= 1
            ? this.translatorWorkers.filter((w) => w.connectionStatus === 'connected')
            : [];

        const activeWorkers = connectedPoolWorkers.length > 0 ? connectedPoolWorkers : null;
        if (activeWorkers) {
          for (const w of activeWorkers) {
            w.status = 'WORKING';
            w.totalBatches = batches.length;
            w.progress = 0;
            w.completedCount = 0;
            w.failedCount = 0;
            w.lastError = null;
            w.currentTask = `Translating ${job.fileName} (parallel pool)`;
            w.lastActivity = new Date().toISOString();
          }
        }

        this.updateEmployee(
          'gemini_translator',
          {
            status: 'WORKING',
            currentJobId: jobId,
            totalBatches: batches.length,
            currentTask: activeWorkers
              ? `Translating ${job.fileName} with ${activeWorkers.length} Free Translators (${batches.length} batches)`
              : `Translating ${job.fileName} (${batches.length} batch${batches.length === 1 ? '' : 'es'})`,
            progress: 0,
            completedCount: 0,
            failedCount: 0,
            lastError: null
          },
          `Gemini Translator started translating ${job.fileName}`
        );
        this.emitEvent('employee_task_started', 'gemini_translator', {
          jobId,
          batchIndex: 0,
          status: 'WORKING',
          progress: 0,
          message: `Started translating ${job.cues.length} subtitle lines in ${batches.length} batch(es)`
        });

        let completedBatchesCount = 0;

        const processTranslatorBatch = async (
          batch: BatchRecord,
          assignedWorker: TranslatorPoolMember | null
        ) => {
          if (this.cancelledJobs.has(jobId)) return;

          if (retryIndices && (!retryIndices.has(batch.batchIndex) || finalOnly.has(batch.batchIndex))) {
            totalTranslated += batch.translatedCount;
            completedBatchesCount++;
            return;
          }

          const lockKey = `${jobId}:trans:${batch.batchIndex}`;
          if (this.inFlightBatches.has(lockKey)) return;
          this.inFlightBatches.add(lockKey);

          try {
            const slice = job.cues.slice(batch.startCueIndex, batch.endCueIndex + 1);
            const allAlreadyTranslated =
              (options.skipTranslationIfPresent || options.retryOnlyFailed || slice.every(c => c.humanApproved || c.locked)) && slice.every((c: any) => Boolean((c.translatedText || '').trim()));

            batch.stage = 'translating';
            batch.lastError = null;
            batch.updatedAt = new Date().toISOString();
            this.employees.gemini_translator.currentBatchIndex = batch.batchIndex;
            if (assignedWorker) {
              assignedWorker.status = 'WORKING';
              assignedWorker.currentBatchIndex = batch.batchIndex;
              assignedWorker.currentTask = `Translating Batch #${batch.batchIndex + 1}/${batch.totalBatches}`;
              assignedWorker.lastActivity = new Date().toISOString();
            }
            this.persistJobState(state);

            if (!allAlreadyTranslated) {
              const batchModel = assignedWorker?.actualModel || translatorModel;
              if (!assignedWorker) {
                const switchCheck = await this.switchAndVerifyModel('gemini_translator', batchModel, exec);
                if (!switchCheck.ok) {
                  throw new Error(
                    switchCheck.error || `Failed to switch and verify translator model "${batchModel}"`
                  );
                }
              }

              const editable = slice.flatMap((cue,i)=>cue.humanApproved || cue.locked || (retryIndices && cue.translatedText?.trim()) ? [] :
                [{cue,id:getStableCueId(cue,batch.startCueIndex+i+1),i}]);
              if (!editable.length) throw new Error('Protected subtitles need human attention');
              const translationQaOptions = this.buildDeterministicQaOptions(job);
              const translateRows = async (rows:typeof editable, pass:number, qualityHint = ''):Promise<void> => {
                const assertCurrent = this.batchGuard(job,batch);
                const ids = rows.map(entry=>entry.id);
                const numberedLines = rows.map(({cue,id}) => `[${id}] ${cue.text || ''}`).join('\n');

                const prompt =
                  `You are a professional Chinese-to-Khmer translator.\n` +
                  JSON.stringify(guidance(numberedLines)) + '\n' + getTranslationStyleGuide('km', job.translationStyle || 'natural') + '\n' +
                  (this.translationService.localizationContext?.(job,slice) || '') + '\n' +
                  `Translate each numbered Chinese line into natural spoken Khmer. Preserve exact IDs ${ids.map(id=>'['+id+']').join(', ')}, character names, and context-specific terms. NEVER translate Chinese character names or place names literally by meaning (e.g., 清水 -> ឈីងស៊ួយ, NEVER ទឹកថ្លា); always transliterate proper names phonetically into Khmer or use the glossary spelling. Do NOT leave untranslated Chinese/Thai/Lao characters or copy the source.\n` +
                  (!job.seriesId && job.episodeGlossary ? `Glossary:\n${job.episodeGlossary}\n` : '') +
                  sceneContext(job.cues,batch.startCueIndex,batch.endCueIndex) + '\n' +
                  (qualityHint ? `${qualityHint}\n` : '') +
                  `Lines to translate:\n${numberedLines}\n` +
                  `Return ONLY numbered lines ${ids.map(id=>'['+id+']').join(', ')} in clean Khmer Unicode.`;

                // Reroute only before enqueue. A timeout or lost reply may mean
                // the original provider already received the prompt.
                const eligible = assignedWorker && activeWorkers
                  ? this.browserService.getReadyWorkers().filter(w => w.provider !== 'chatgpt' &&
                    activeWorkers.some(a=>a.accountId === w.id) && (batchModel === 'auto' ||
                    w.availableModels?.includes(batchModel))) : [];
                const alternate = assignedWorker && !eligible.some(w=>w.id===assignedWorker.accountId)
                  ? eligible.find(w => w.id !== assignedWorker.accountId && !this.browserService.isAccountBusy(w.id))
                  : undefined;
                if (alternate) this.addWorkflowWarning(state, 'Switched translator before sending batch ' + (batch.batchIndex + 1));
                // V5.2 duplicate prompt protection + smart retry with account failover.
                // The stable per-batch key is persisted with the checkpoint, so a
                // resumed run can never double-submit a batch that already ran.
                const promptOptions: any = {
                  signal: controller.signal,
                  timeoutMs: 420000,
                  newChat: true,
                  model: batchModel,
                  idempotencyKey: pass ? batch.translationKey + ':missing:' + ids.join('-') : batch.translationKey,
                  allowRetry: Boolean(options.retryOnlyFailed),
                  ...(assignedWorker ? { accountId: alternate?.id || assignedWorker.accountId } : {}),
                  statusLabel: `${assignedWorker?.workerName || 'Translator'} Batch ${batch.batchIndex + 1}/${batch.totalBatches}`
                };
                let rawReply = '';
                let lastPromptErr: any = null;
                let failoverAccountId: string | null = null;
                for (let attempt = 1; attempt <= 3; attempt++) {
                  try {
                    rawReply = await exec.enqueuePrompt(prompt, attempt === 1 ? promptOptions : {
                      ...promptOptions,
                      newChat: true,
                      forceReload: true,
                      allowRetry: true,
                      ...(failoverAccountId ? { accountId: failoverAccountId } : {}),
                      statusLabel: `${promptOptions.statusLabel} (Safe retry ${attempt - 1})`
                    });
                    lastPromptErr = null;
                    break;
                  } catch (promptErr: any) {
                    lastPromptErr = promptErr;
                    if (controller.signal.aborted || this.cancelledJobs.has(jobId)) throw promptErr;
                    const errMsg = String(promptErr?.message || '').toLowerCase();
                    const confirmedStallRetry = Boolean(promptErr?.stalled && promptErr?.stopConfirmed && promptErr?.retryable);
                    const isTransientGeminiError =
                      errMsg.includes('gemini returned error response') &&
                      (errMsg.includes('encountered an error') ||
                        errMsg.includes('encountering an error') ||
                        errMsg.includes('something went wrong') ||
                        errMsg.includes('try again') ||
                        errMsg.includes('try something else') ||
                        errMsg.includes('stopped this response') ||
                        errMsg.includes('you stopped'));
                    const alreadySubmitted =
                      !confirmedStallRetry &&
                      !isTransientGeminiError &&
                      (Boolean(promptErr?.promptSubmitted) || errMsg.includes('timed out') || errMsg.includes('duplicate'));
                    const requiresManual =
                      /disconnect|closed|websocket|econnrefused|not running|cdp|cloudflare|human verification|challenge|captcha|login_required|sign-in|sign in|rate\s*limit|quota/i.test(
                        errMsg
                      );
                    const preSubmissionTransient =
                      confirmedStallRetry ||
                      isTransientGeminiError ||
                      errMsg.includes('encountered an error') ||
                      errMsg.includes('encountering an error') ||
                      errMsg.includes('try again') ||
                      errMsg.includes('remained unsent') ||
                      errMsg.includes('no ready') ||
                      errMsg.includes('unavailable or in cooldown');
                    if (!preSubmissionTransient || alreadySubmitted || requiresManual || attempt >= 3) throw promptErr;
                    // Fail over to another ready Gemini account before resubmitting.
                    if (!options.executorOverride && typeof this.browserService.getReadyWorkers === 'function') {
                      const readyAlternate = this.browserService.getReadyWorkers().find(w =>
                        w.provider !== 'chatgpt' &&
                        w.id !== promptOptions.accountId &&
                        (batchModel === 'auto' || !w.availableModels || w.availableModels.includes(batchModel)) &&
                        !this.browserService.isAccountBusy(w.id));
                      if (readyAlternate) failoverAccountId = readyAlternate.id;
                    }
                    this.addWorkflowWarning(state,
                      `Batch ${batch.batchIndex + 1} retried after a safe pre-submission error` +
                      (failoverAccountId ? ` on account ${failoverAccountId}` : ''));
                    await new Promise((r) => setTimeout(r, 1500 * attempt));
                  }
                }
                if (lastPromptErr) throw lastPromptErr;
                controller.signal.throwIfAborted();
                assertCurrent();
                const parsedMap = parseBatchTranslationResponse(rawReply, rows.map(e=>e.cue), {strict:true,allowGaps:true});
                if (!Object.keys(parsedMap).length) throw new Error('Incomplete or duplicate Room 101 subtitle IDs');
                const missing:typeof editable = [];
                const defectReasons: string[] = [];
                const accepted = [];
                for (const row of rows) {
                  if (!parsedMap[row.id]) {
                    missing.push(row);
                    continue;
                  }
                  const text = provisionalTerm(row.cue.text,
                    cleanTranslatedSubtitleText(parsedMap[row.id], 'km'), 'km', job.episodeGlossary);
                  const hasConflict = Boolean(text && conflictsWithSource(row.cue.text, text));
                  const detQa = text ? detectTranslationIssues(row.cue.text, text, 'km', translationQaOptions) : { ok: false, reasons: ['empty_translation'] };
                  if (!text || hasConflict || !detQa.ok) {
                    if (pass < 2) {
                      missing.push(row);
                      if (detQa.reasons.length) defectReasons.push(`#${row.id}: ${detQa.reasons.join(', ')}`);
                      continue;
                    }
                    if (!text) throw new Error('Incomplete Khmer translation');
                    if (hasConflict)
                      throw new Error('Khmer conflicts with Chinese at subtitle ' + row.id + '. Retry this batch.');
                  }
                  accepted.push({i:row.i,text});
                }
                for (const {i,text} of accepted) job.cues[batch.startCueIndex+i].translatedText = text;
                if (!missing.length) return;
                this.translationService.updateCues(jobId,job.cues,{actor:'system'});
                if (pass>=2) throw new Error('Unresolved translation IDs '+missing.map(r=>r.id).join(', '));
                const nextHint = defectReasons.length
                  ? `Fix these translation quality issues cleanly in natural pure Khmer: ${defectReasons.slice(0, 6).join('; ')}.`
                  : '';
                const size = pass===0 ? 10 : 5;
                for (let i=0;i<missing.length;i+=size) await translateRows(missing.slice(i,i+size),pass+1,nextHint);
              };
              await translateRows(editable,0);
              for (const row of editable) freshlyTranslated.add(row.id);
              const batchOk = slice.length;
              batch.translatedCount = batchOk;
              totalTranslated += batchOk;
              totalNewlyTranslated += batchOk;
              if (assignedWorker) {
                assignedWorker.completedCount += batchOk;
              }
            } else {
              batch.translatedCount = slice.length;
              totalTranslated += slice.length;
              totalSkippedPreTranslated += slice.length;
              if (assignedWorker) {
                assignedWorker.completedCount += slice.length;
              }
            }

            batch.stage = 'translation_completed';
            batch.updatedAt = new Date().toISOString();
            completedBatchesCount++;
            const pct = Math.round((completedBatchesCount / batches.length) * 100);
            this.employees.gemini_translator.progress = pct;
            this.employees.gemini_translator.completedCount = totalTranslated;
            if (assignedWorker) {
              assignedWorker.progress = pct;
              assignedWorker.lastActivity = new Date().toISOString();
            }

            // A skipped batch has no draft changes. Saving it would increment
            // cuesVersion, invalidate exports and rewrite the entire SRT.
            if (!allAlreadyTranslated) {
              this.translationService.updateCues(jobId, job.cues, { actor: 'system' });
            }
            this.persistJobState(state);

            this.emitEvent('employee_progress', 'gemini_translator', {
              jobId,
              batchIndex: batch.batchIndex,
              status: 'WORKING',
              progress: pct,
              message: `${assignedWorker?.workerName || 'Translator'} translated batch ${batch.batchIndex + 1}/${batches.length} (${batch.translatedCount} lines)`
            });
            this.emitEvent('translation_batch_completed', 'gemini_translator', {
              jobId,
              batchIndex: batch.batchIndex,
              status: 'WORKING',
              progress: pct,
              message: `Batch ${batch.batchIndex + 1} draft saved (${batch.translatedCount} lines)`
            });
          } catch (err: any) {
            const msg = err?.message || 'Batch translation failed';
            batch.stage = 'failed';
            batch.lastError = msg;
            batch.updatedAt = new Date().toISOString();
            totalFailedTrans += batch.cueIds.length;
            this.employees.gemini_translator.failedCount = totalFailedTrans;
            this.employees.gemini_translator.lastError = msg;
            if (assignedWorker) {
              assignedWorker.failedCount += batch.cueIds.length;
              assignedWorker.lastError = msg;
              assignedWorker.lastActivity = new Date().toISOString();
            }
            this.persistJobState(state);
            this.emitEvent('employee_task_failed', 'gemini_translator', {
              jobId,
              batchIndex: batch.batchIndex,
              status: 'ERROR',
              message: `Batch ${batch.batchIndex + 1} failed: ${msg}`
            });
          } finally {
            this.inFlightBatches.delete(lockKey);
          }
        };

        if (activeWorkers) {
          let nextBatchIdx = 0;
          await Promise.all(
            activeWorkers.map(async (worker) => {
              while (!this.cancelledJobs.has(jobId)) {
                const myIdx = nextBatchIdx++;
                if (myIdx >= state.batches.length) break;
                await processTranslatorBatch(state.batches[myIdx], worker);
              }
              if (this.cancelledJobs.has(jobId)) {
                worker.status = 'PAUSED';
                worker.currentTask = `Paused (${worker.completedCount} lines)`;
              } else if (worker.completedCount === 0 && worker.failedCount > 0) {
                worker.status = 'ERROR';
                worker.progress = 0;
                worker.currentTask = `Failed (${worker.failedCount} lines failed)`;
              } else if (worker.failedCount > 0) {
                worker.status = 'COMPLETED';
                worker.progress = Math.round(
                  (worker.completedCount / (worker.completedCount + worker.failedCount)) * 100
                );
                worker.currentTask = `Completed ${worker.completedCount} lines (${worker.failedCount} failed)`;
              } else {
                worker.status = 'COMPLETED';
                worker.progress = 100;
                worker.currentTask = `Completed ${worker.completedCount} lines`;
              }
              worker.lastActivity = new Date().toISOString();
            })
          );
        } else {
          for (const batch of state.batches) {
            if (this.cancelledJobs.has(jobId)) break;
            await processTranslatorBatch(batch, null);
          }
        }

        if (this.cancelledJobs.has(jobId)) {
          this.setStageState(state, 'gemini_translator', 'CANCELLED', 'Cancelled by user');
          this.recomputeWorkflowOutcome(state, { allowGeminiOnlyCompletion, cancelled: true });
          this.persistJobState(state);
          return state;
        }

        if (totalFailedTrans > 0) {
          this.updateEmployee('gemini_translator', { status: 'ERROR', currentTask: 'Translation failed' });
          this.setStageState(state, 'gemini_translator', 'FAILED', `${totalFailedTrans} line(s) failed translation`);
          this.setStageState(state, 'gemini_pro_reviewer', 'SKIPPED', 'Skipped because translation failed');
          this.setStageState(state, 'chatgpt_reviewer', 'SKIPPED', 'Skipped because translation failed');
          this.setStageState(state, 'deterministic_qa', 'SKIPPED', 'Skipped because translation failed');
          this.recomputeWorkflowOutcome(state, { allowGeminiOnlyCompletion });
          this.persistJobState(state);
          return state;
        }

        if (freshlyTranslated.size && this.translationService.repairTranslatedDuplicates) {
          const corrected=await this.translationService.repairTranslatedDuplicates(
            job,job.cues,exec,controller.signal,translatorModel,freshlyTranslated);
          controller.signal.throwIfAborted();
          if (corrected!==job.cues) {
            this.translationService.updateCues(jobId,corrected,{actor:'system'});
            this.persistJobState(state);
          }
        }
        if (totalNewlyTranslated === 0 && totalSkippedPreTranslated > 0) {
          this.setStageState(
            state,
            'gemini_translator',
            'SKIPPED',
            `Preserved ${totalSkippedPreTranslated} existing translated line(s)`
          );
        } else {
          this.setStageState(state, 'gemini_translator', 'COMPLETED', `Translated ${totalTranslated} line(s)`);
        }

        this.updateEmployee(
          'gemini_translator',
          {
            status: totalFailedTrans > 0 ? 'PARTIAL' : 'COMPLETED',
            progress: 100,
            currentTask:
              totalFailedTrans > 0
                ? `Partially completed ${totalTranslated} lines (${totalFailedTrans} failed)`
                : `Completed ${totalTranslated} lines`
          },
          `Gemini Translator completed ${totalTranslated} lines`
        );
        this.emitEvent('employee_task_completed', 'gemini_translator', {
          jobId,
          status: totalFailedTrans > 0 ? 'PARTIAL' : 'COMPLETED',
          progress: 100,
          message: `Translation completed (${totalTranslated} lines, ${totalFailedTrans} failed)`
        });
      }

      // ---- STAGE 2: Employee 2 (Gemini Pro Reviewer) + Stage 3 (ChatGPT Final QA) ----
      await this.runReviewerStage(job, state, verification?.reviewer, exec, useLiveChatGpt, !options.executorOverride, retryIndices, finalOnly);

      // ---- STAGE 4: Deterministic Khmer & Timing QA ----
      this.runDeterministicQa(job, state, await this.cacheMediaDurationSec(job));

      this.recomputeWorkflowOutcome(state, {
        allowGeminiOnlyCompletion,
        cancelled: this.cancelledJobs.has(jobId)
      });

      if (state.approvalStatus === 'approved' && !options.retryOnlyFailed && verification?.reviewer?.model && !this.cancelledJobs.has(jobId) &&
          state.batches.every(b => b.geminiReview?.status === 'completed' && !b.missingReviewCount &&
            (!useLiveChatGpt || b.chatgptReview?.status === 'completed'))) {
        state.reviewCacheKey = reviewKey(job, verification.reviewer.model, useLiveChatGpt);
      }
      this.persistJobState(state);
      this.emitEvent('qa_approval_updated', 'gemini_pro_reviewer', {
        jobId,
        status: state.approvalStatus,
        progress: 100,
        message: `Final QA status: ${state.workflowStage} (${state.approvalStatus})`
      });

      // Reset idle state cleanly after completing if not in ERROR/UNAVAILABLE/PAUSED
      if (this.employees.gemini_translator.status === 'WORKING') {
        this.updateEmployee('gemini_translator', { status: 'IDLE', currentTask: null });
      }
      return state;
    } catch (error) {
      const unfinished = this.jobStates.get(jobId);
      if (unfinished?.approvalStatus === 'in_progress') {
        unfinished.approvalStatus = 'pending';
        unfinished.workflowStage = 'PARTIAL';
        this.addWorkflowWarning(unfinished, 'Run interrupted. Check the last provider response before resuming.');
        this.persistJobState(unfinished);
      }
      throw error;
    } finally {
      controller.abort();
      this.translationService.endReviewContext?.(job);
      this.reviewSignals.delete(jobId);
      this.activeJobRuns.delete(jobId);
      release();
      // Publish final QA after the review lock clears without starting another handoff.
      if (job.status === 'completed' && this.translationService.activeJobs?.get(jobId) === job) {
        try {
          this.translationService.broadcastJob?.(job, false);
        } catch (error) {
          this.wsHub.addLog('system', 'error', 'Could not refresh final review metrics.');
        }
      }
    }
  }

  private runDeterministicQa(job: any, state: JobWorkforceState, maxDurationSec: number) {
    const jobId = job.id;
    const qaOptions = this.buildDeterministicQaOptions(job);
    const timingAudit = auditCuesTimestampQa(job.cues, {
      maxDurationSec
    });
    state.timestampIssues = timingAudit.issues;
    // Merge new deterministic proposals without duplicating existing IDs
    const existingPropIds = new Set(state.timestampProposals.map((p) => p.id));
    for (const prop of timingAudit.proposals) {
      if (!existingPropIds.has(prop.id)) {
        state.timestampProposals.push(prop);
      }
    }
    if (timingAudit.issues.length > 0) {
      this.employees.gemini_pro_reviewer.timestampIssuesFound = Math.max(
        this.employees.gemini_pro_reviewer.timestampIssuesFound,
        timingAudit.issues.length
      );
      this.emitEvent('timestamp_issue_found', 'gemini_pro_reviewer', {
        jobId,
        status: this.employees.gemini_pro_reviewer.status,
        message: `Deterministic Timing QA found ${timingAudit.issues.length} timing issue(s)`
      });
    }

    let detKhmerErrors = 0;
    for (let i = 0; i < job.cues.length; i++) {
      const cue = job.cues[i];
      if (!cue || isSoundEffectCue(cue.text)) continue;
      const cueStableId = getStableCueId(cue, i + 1);
      const det = detectTranslationIssues(cue.text, cue.translatedText, 'km', qaOptions);
      if (!det.ok) {
        detKhmerErrors++;
        const alreadyLogged = state.translationFindings.some(
          (f) =>
            (f.subtitleId !== undefined ? f.subtitleId === cueStableId : f.cueIndex === i) &&
            f.agent === 'deterministic_qa' &&
            !f.applied &&
            !f.reverted
        );
        if (!alreadyLogged) {
          state.translationFindings.push({
            id: `qa_det_${jobId}_${cueStableId}_${Date.now()}`,
            cueIndex: i,
            subtitleId: cueStableId,
            severity: 'error',
            category: 'deterministic_guard',
            agent: 'deterministic_qa',
            message: `Deterministic Khmer QA error: ${det.reasons.join(', ')}`,
            originalChinese: cue.originalChinese || cue.text || '',
            originalKhmer: cue.originalTranslation || cue.translatedText || '',
            applied: false,
            timestamp: new Date().toISOString()
          });
        }
      }
    }

    const blockingTimingErrors = timingAudit.issues.filter((i) => i.severity === 'error').length;
    if (blockingTimingErrors > 0 || detKhmerErrors > 0) {
      this.setStageState(
        state,
        'deterministic_qa',
        'FAILED',
        `Deterministic QA found ${detKhmerErrors} Khmer error(s) and ${blockingTimingErrors} timing error(s)`
      );
    } else {
      this.setStageState(
        state,
        'deterministic_qa',
        'COMPLETED',
        timingAudit.issues.length > 0
          ? `Passed blocking checks with ${timingAudit.issues.length} timing warning(s)`
          : 'All deterministic Khmer & timing checks passed'
      );
    }
  }

  private async runReviewerStage(
    job: any,
    state: JobWorkforceState,
    reviewerInfo: { available: boolean; model: string | null; isExplicitFallback: boolean; reason?: string } | undefined,
    exec: PromptExecutor,
    useLiveChatGpt = true,
    requireDetails = false,
    retryIndices?: Set<number>,
    finalOnly = new Set<number>()
  ) {
    const qaOptions = this.buildDeterministicQaOptions(job);

    const resumeChatGpt = retryIndices && retryIndices.size === finalOnly.size;
    if (!resumeChatGpt && (!reviewerInfo?.available || !reviewerInfo.model)) {
      const reason = reviewerInfo?.reason || 'Gemini Pro model is unavailable in the connected session';
      this.setStageState(state, 'gemini_pro_reviewer', 'SKIPPED', reason);
      this.setStageState(state, 'chatgpt_reviewer', 'SKIPPED', 'Skipped because Gemini Pro reviewer was unavailable');
      this.addWorkflowWarning(state, `Gemini Pro Reviewer skipped: ${reason}`);
      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: 'UNAVAILABLE',
          connectionStatus: 'unavailable',
          actualModel: null,
          unavailableReason: reason,
          currentTask: null
        },
        reason
      );
      return;
    }

    const reviewerModel = reviewerInfo?.model;
    // V5.2 account failover: prefer the primary Pro account, else any ready
    // Gemini account with verified access to the reviewer model.
    const fallback = this.pickReviewerAccount(reviewerModel);
    const accounts = resumeChatGpt ? [fallback] : reviewAccounts(
      this.browserService.getReadyWorkers?.() || [], reviewerModel || '', fallback);
    const reviewerAccountId = accounts[0];
    if (reviewerAccountId !== 'acc_primary') {
      this.addWorkflowWarning(state, `Gemini Pro review failed over to account ${reviewerAccountId}`);
    }
    const reviewRunId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const reviewableBatches = state.batches.filter(
      (b) => (!retryIndices || retryIndices.has(b.batchIndex)) &&
        (finalOnly.has(b.batchIndex) || b.stage === 'translation_completed' || b.stage === 'changes_requested' || b.stage === 'rechecking')
    );
    if (reviewableBatches.length === 0) {
      this.setStageState(state, 'gemini_pro_reviewer', 'SKIPPED', 'No reviewable batches');
      this.setStageState(state, 'chatgpt_reviewer', 'SKIPPED', 'No reviewable batches');
      return;
    }

    let approvedTotal = 0;
    let rejectedTotal = 0;
    let correctedTotal = 0;
    let proMissingTotal = 0;
    const proMissingIds: number[] = [];
    let proFailedBatches = 0;
    let proLastError: string | null = null;
    let tsIssuesTotal = 0;

    if (!resumeChatGpt) {
      this.setStageState(
        state,
        'gemini_pro_reviewer',
        'RUNNING',
        `Reviewing ${reviewableBatches.length} batch(es) with ${reviewerModel}`
      );

      this.updateEmployee(
        'gemini_pro_reviewer',
        {
          status: 'REVIEWING',
          currentJobId: job.id,
          totalBatches: state.batches.length,
          currentTask: `V8 · Reviewing ${reviewableBatches.length} batches with ${accounts.length} Gemini account(s)`,
          progress: 0,
          failedCount: 0,
          approvedLines: 0,
          rejectedLines: 0,
          correctedLines: 0,
          missingLines: 0,
          missingReviewIds: [],
          timestampIssuesFound: 0,
          lastError: null
        },
        `Gemini Pro Reviewer started QA review on ${job.fileName}`
      );
      this.emitEvent('employee_task_started', 'gemini_pro_reviewer', {
        jobId: job.id,
        batchIndex: reviewableBatches[0].batchIndex,
        status: 'REVIEWING',
        progress: 0,
        message: `Reviewing ${reviewableBatches.length} completed translation batch(es) with ${reviewerModel}`
      });
    }

    let pendingChatGptPass: Promise<void> | null = null;
    let cgCompletedBatches = 0;
    let cgCorrectedTotal = 0;
    let cgApprovedTotal = 0;
    let cgRejectedTotal = 0;
    let cgMissingTotal = 0;
    const cgMissingIds: number[] = [];
    let cgFailedBatches = 0;
    let cgRetryTotal = 0;
    let cgParticipated = false;
    let cgUnavailable = false;
    let cgDisconnected = false;
    let cgAuthChallenge: 'challenge_required' | 'login_required' | 'rate_limited' | null = null;
    let cgLastError: string | null = null;
    state.workflowStage = 'REVIEWING';

    const initialChatGptWorkers =
      useLiveChatGpt && typeof this.browserService.getReadyWorkers === 'function'
        ? this.browserService.getReadyWorkers().filter((w) => w.provider === 'chatgpt')
        : [];
    if (!useLiveChatGpt) {
      this.setStageState(state, 'chatgpt_reviewer', 'SKIPPED', 'ChatGPT Final QA not enabled for this run');
    } else if (initialChatGptWorkers.length === 0) {
      cgUnavailable = true;
      const reason = 'ChatGPT Final QA unavailable — no ready ChatGPT Chrome session connected';
      this.setStageState(state, 'chatgpt_reviewer', 'SKIPPED', reason);
      this.addWorkflowWarning(state, 'ChatGPT Final QA was unavailable; workflow proceeded with Gemini-only review.');
      this.updateEmployee(
        'chatgpt_reviewer',
        {
          status: 'UNAVAILABLE',
          connectionStatus: 'unavailable',
          currentJobId: job.id,
          currentTask: reason,
          unavailableReason: reason,
          progress: 0,
          completedCount: 0,
          failedCount: 0,
          approvedLines: 0,
          rejectedLines: 0,
          correctedLines: 0,
          missingLines: 0,
          missingReviewIds: [],
          lastError: null
        },
        reason
      );
    } else {
      this.setStageState(state, 'chatgpt_reviewer', 'RUNNING', 'Waiting for Stage 2 batches');
      this.updateEmployee('chatgpt_reviewer', {
        status: 'WAITING',
        connectionStatus: 'connected',
        currentJobId: job.id,
        totalBatches: reviewableBatches.length,
        progress: 0,
        completedCount: 0,
        failedCount: 0,
        approvedLines: 0,
        rejectedLines: 0,
        correctedLines: 0,
        missingLines: 0,
        missingReviewIds: [],
        retryCount: 0,
        unavailableReason: null,
        lastError: null
      });
    }

    let cursor = 0;
    let reviewed = 0;
    const disabledAccounts = new Set<string>();
    const emptyTimeouts = new Map<string, number>();
    let pausedForTimeout = false;
    const reviewBatch = async (reviewerAccountId: string, accountExec: PromptExecutor, rIdx: number) => {
      const batch = reviewableBatches[rIdx];
      if (this.cancelledJobs.has(job.id)) return;

      const lockKey = `${job.id}:rev:${batch.batchIndex}`;
      if (this.inFlightBatches.has(lockKey)) return;
      this.inFlightBatches.add(lockKey);

      try {
        const slice = job.cues.slice(batch.startCueIndex, batch.endCueIndex + 1);
        const reviewContext = JSON.stringify(guidance(slice.map(c=>c.text).join('\n'))) + '\n' + (this.translationService.localizationContext?.(job,slice) || '') +
          '\n' + getTranslationStyleGuide('km',job.translationStyle || 'natural') +
          '\n' + sceneContext(job.cues,batch.startCueIndex,batch.endCueIndex) + '\nEvery correction requires correctedKhmer, reason, category, severity (error or warning) and confidence (a numeric estimate from 0 to 1).\n';
        if (!finalOnly.has(batch.batchIndex)) {
          batch.geminiReview = {status: 'running', retries: 0};
          batch.chatgptReview = undefined;
          batch.reviewedByChatGpt = false;
          batch.stage = batch.stage === 'changes_requested' ? 'rechecking' : 'reviewing';
          batch.updatedAt = new Date().toISOString();
          this.employees.gemini_pro_reviewer.currentBatchIndex = batch.batchIndex;
          this.persistJobState(state);

          // Model picker clicks share focus with submissions on the same Chrome
          // port. Only the picker needs this lock, responses can run in parallel.
          const verify = () => this.switchAndVerifyModel('gemini_pro_reviewer', reviewerModel, accountExec);
          const port = this.browserService.getController?.(reviewerAccountId)?.debugPort;
          const switchCheck = requireDetails && port ? await withChromePortLock(port, verify) : await verify();
          if (this.cancelledJobs.has(job.id)) return;
          if (!switchCheck.ok) {
            // A broken picker must not claim every queued batch while the
            // other account is still generating. No prompt has been sent.
            disabledAccounts.add(reviewerAccountId);
            const alternate = accounts.find(id => !disabledAccounts.has(id));
            if (alternate) {
              batch.stage = 'translation_completed';
              batch.geminiReview = undefined;
              this.addWorkflowWarning(state, 'Reviewer unavailable. Reassigning unsent batch ' + (batch.batchIndex + 1));
              this.persistJobState(state);
              return 'unsent';
            }
            const reason =
              switchCheck.error ||
              `Failed to switch and verify reviewer model "${reviewerModel}" — refusing to submit prompt.`;
            batch.stage = 'failed';
            batch.geminiReview = {status: 'failed', retries: 0, error: reason};
            batch.lastError = reason;
            this.setStageState(state, 'gemini_pro_reviewer', rIdx > 0 ? 'PARTIAL' : 'FAILED', reason);
            if (!cgParticipated && !cgUnavailable) {
              this.setStageState(state, 'chatgpt_reviewer', 'SKIPPED', 'Skipped due to Gemini Pro switch failure');
            }
            this.persistJobState(state);
            return;
          }

          const batchPayload = slice.map((c: any, idx: number) => ({
            id: getStableCueId(c, batch.startCueIndex + idx + 1),
            startMs: c.startMs,
            endMs: c.endMs,
            chinese: c.text || '',
            proposedEditForVerification: c.pendingLanguageEdit,
            khmer: c.translatedText || ''
          }));

          const assertCurrent = this.batchGuard(job,batch);
          const reviewPrompt = (items: {id: number}[], hint = '') =>
            `You are a Senior Chinese-to-Khmer QA Manager.\n` +
            reviewContext +
            (requireDetails ? '' : `For each review include scores as an object with these keys: ${semanticDimensions.join(', ')}. Rate 1 (poor) to 5 (excellent), integers only.\n`) +
            `Verify any proposedEditForVerification against Chinese before adopting it in correctedKhmer. Compare against Chinese directly. Check missing or invented meaning, negation, agent and patient, pronouns, speaker relationships, ranks, names, terminology, idioms and cultural accuracy. Suggest only targeted fixes.\n` +
            `Review every item in this batch. Preserve intentional English technical terms and approved glossary context-specific terms/character names. Flag and fix any Chinese character name or place name that was translated literally by dictionary meaning (e.g., 清水 translated as ទឹកថ្លា instead of phonetic ឈីងស៊ួយ) back to phonetic Khmer transliteration. Do NOT rewrite already-good Khmer lines. NEVER change or invent subtitle IDs, NEVER merge unrelated lines, and NEVER modify timestamps during linguistic correction.\n` +
            'For timing suggestions include proposedStartMs, proposedEndMs and timestampEvidence.\n' +
            (requireDetails ? compactReviewFormat : reviewFormat)(semanticDimensions) +
            (!job.seriesId && job.episodeGlossary ? `Glossary:\n${job.episodeGlossary}\n` : '') +
            (hint ? hint + '\n' : '') +
            `Batch:\n${JSON.stringify(items)}`;

          // Stage 2: Gemini Pro Reviewer (QA Pass 1)
          // Safe retry: ONLY retry pre-submission transient errors, completed transient Gemini error
          // responses, or confirmed-Stop stalls; NEVER duplicate an uncancelled in-flight prompt.
          const proIdempotencyKey = `${job.id}:${reviewRunId}:gemini_pro:batch:${batch.batchIndex}`;
          const runGeminiReviewPrompt = async (
            promptText: string,
            itemCount: number,
            baseKey: string,
            baseLabel: string
          ): Promise<string> => {
            let reply = '';
            let lastErr: any = null;
            for (let attempt = 1; attempt <= 3; attempt++) {
              try {
                reply = await accountExec.enqueuePrompt(promptText, {
                  signal: this.reviewSignals.get(job.id)?.signal,
                  ...reviewDeadline(itemCount),
                  model: reviewerModel,
                  accountId: reviewerAccountId,
                  newChat: true,
                  // Always reload a clean Gemini chat session between Pro review batches;
                  // SPA "New chat" clicks frequently trigger a zombie "Thinking..." stall in Gemini Web.
                  forceReload: true,
                  idempotencyKey: attempt > 1 ? `${baseKey}:retry:${attempt}` : baseKey,
                  statusLabel: attempt > 1 ? `${baseLabel} (Retry ${attempt - 1})` : baseLabel
                });
                lastErr = null;
                break;
              } catch (revErr: any) {
                lastErr = revErr;
                const errMsg = String(revErr?.message || '').toLowerCase();
                const confirmedStallRetry = Boolean(revErr?.stalled && revErr?.stopConfirmed && revErr?.retryable);
                const isTransientGeminiError =
                  errMsg.includes('gemini returned error response') &&
                  (errMsg.includes('encountered an error') ||
                    errMsg.includes('encountering an error') ||
                    errMsg.includes('something went wrong') ||
                    errMsg.includes('try again') ||
                    errMsg.includes('try something else') ||
                    errMsg.includes('stopped this response') ||
                    errMsg.includes('you stopped'));
                const alreadySubmitted =
                  !confirmedStallRetry &&
                  !isTransientGeminiError &&
                  (Boolean(revErr?.promptSubmitted) ||
                    errMsg.includes('timed out') ||
                    errMsg.includes('gemini returned error response'));
                const isBlockingOrDisconnect =
                  /disconnect|closed|target closed|websocket|econnrefused|not running|cdp|cloudflare|human verification|challenge|login_required|sign-in|rate\s*limit|duplicate/i.test(
                    errMsg
                  );
                const isSafeTransient =
                  confirmedStallRetry ||
                  isTransientGeminiError ||
                  errMsg.includes('encountered an error') ||
                  errMsg.includes('encountering an error') ||
                  errMsg.includes('try again') ||
                  errMsg.includes('remained unsent');
                if (
                  !isSafeTransient ||
                  alreadySubmitted ||
                  isBlockingOrDisconnect ||
                  attempt >= 3 ||
                  this.cancelledJobs.has(job.id)
                ) {
                  throw revErr;
                }
                batch.geminiReview!.retries++;
                this.persistJobState(state);
                await new Promise((r) => setTimeout(r, 3000 * attempt));
              }
            }
            if (lastErr) throw lastErr;
            return reply;
          };

          const rawReview = await runGeminiReviewPrompt(
            reviewPrompt(batchPayload),
            batchPayload.length,
            proIdempotencyKey,
            `Gemini Pro QA Batch ${batch.batchIndex + 1}/${batch.totalBatches}`
          );
          if (this.cancelledJobs.has(job.id)) return;
          assertCurrent();

          const validation = await recoverReview(rawReview, batchPayload, requireDetails, () => {
            this.reviewSignals.get(job.id)?.signal.throwIfAborted();
            assertCurrent();
          }, (group, part, hint) => {
            batch.geminiReview!.retries++;
            this.persistJobState(state);
            return runGeminiReviewPrompt(
              reviewPrompt(group, hint),
              group.length,
              proIdempotencyKey + ':repair:' + part,
              'Gemini Pro QA Batch ' + (batch.batchIndex + 1) + '/' + batch.totalBatches + ' (Repair ' + part + ')'
            );
          }, requireDetails ? semanticDimensions : undefined, reason =>
            this.logStructured('warn', `Gemini QA batch ${batch.batchIndex + 1}/${batch.totalBatches} · ${reason}`, 'gemini'));
          emptyTimeouts.delete(reviewerAccountId);
          if (!validation.ok) {
            // Strict JSON policy: NEVER apply partial changes from invalid, malformed, duplicate-ID, or unknown-ID responses.
            const errDetail = `Strict JSON validation rejected Gemini Pro batch ${batch.batchIndex + 1} (${validation.error}: ${validation.errorDetail})`;
            proFailedBatches++;
            proLastError = errDetail;
            batch.stage = 'failed';
            batch.lastError = errDetail;
            batch.geminiReview = { ...batch.geminiReview, status: 'failed', error: errDetail };
            batch.updatedAt = new Date().toISOString();
            this.updateEmployee('gemini_pro_reviewer', {
              failedCount: proFailedBatches,
              lastError: errDetail
            });
            this.addWorkflowWarning(state, `${errDetail} — original translations preserved unchanged`);
            this.persistJobState(state);
            this.emitEvent('employee_task_failed', 'gemini_pro_reviewer', {
              jobId: job.id,
              batchIndex: batch.batchIndex,
              status: 'ERROR',
              message: errDetail
            });
            return;
          }
          // Keep prior findings until a valid replacement arrives, even across interrupted retries.
          if (batch.pendingRecheck) {
            for (const id of batch.cueIds) delete state.linguisticEstimates?.[id];
            state.translationFindings = state.translationFindings.filter(f =>
              f.humanApproved || f.reverted || !this.findingBelongsToBatch(batch, f));
            state.timestampProposals = state.timestampProposals.filter(p =>
              p.status !== 'proposed' || p.cueIndex < batch.startCueIndex || p.cueIndex > batch.endCueIndex);
            delete batch.pendingRecheck;
          }
          const parsedReviews = validation.reviewsById;
          for (const [id,item] of parsedReviews) {
            if (item.scores) state.linguisticEstimates[id] = Object.fromEntries(
              semanticDimensions.filter(key=>item.scores[key]!==undefined).map(key=>[key,item.scores[key]]));
          }
          let bApproved = 0;
          let bRejected = 0;
          let bCorrected = 0;
          let bMissing = 0;
          const bMissingIds: number[] = [];
          let bTsIssues = 0;

          for (let i = 0; i < slice.length; i++) {
            const globalIdx = batch.startCueIndex + i;
            const cue = job.cues[globalIdx];
            const expectedId = getStableCueId(cue, globalIdx + 1);
            ensureCueProtectionFields(cue, expectedId);
            const rev = parsedReviews.get(expectedId);

            if (!rev) {
              // Missing review result MUST NOT auto-approve; record a finding and require human review
              bMissing++;
              proMissingTotal++;
              bMissingIds.push(expectedId);
              if (!proMissingIds.includes(expectedId)) proMissingIds.push(expectedId);
              const det = detectTranslationIssues(cue.text, cue.translatedText, 'km', qaOptions);
              if (!det.ok) {
                bRejected++;
              }
              state.translationFindings.push({
                id: `qa_missing_${job.id}_${expectedId}_${Date.now()}_${i}`,
                cueIndex: globalIdx,
                subtitleId: expectedId,
                severity: det.ok ? 'warning' : 'error',
                category: 'missing_review',
                agent: 'gemini_pro_reviewer',
                message: det.ok
                  ? `[Gemini Pro QA] Missing review result for cue #${expectedId} — not auto-approved; requires review`
                  : `[Gemini Pro QA] Missing review result for cue #${expectedId} and deterministic Khmer QA failed: ${det.reasons.join(', ')}`,
                originalChinese: cue.originalChinese || cue.text || '',
                originalKhmer: cue.originalTranslation || cue.translatedText || '',
                applied: false,
                timestamp: new Date().toISOString()
              });
              continue;
            }

            const currentKhmer = String(cue.translatedText || '').trim();
            const rawSuggestion = typeof rev.correctedKhmer === 'string' ? rev.correctedKhmer.trim() : '';
            const cleanedSuggestion = rawSuggestion ? provisionalTerm(cue.text, cleanTranslatedSubtitleText(rawSuggestion, 'km'), 'km', job.episodeGlossary) : '';
            const hasCorrectionRequired = Boolean(
              rawSuggestion && (cleanedSuggestion !== currentKhmer || (!cleanedSuggestion && rawSuggestion !== currentKhmer))
            );

            if (hasCorrectionRequired) {
              const detCheck = detectTranslationIssues(cue.text, cleanedSuggestion, 'km', qaOptions);
              const suggestionText = cleanedSuggestion || rawSuggestion;
              const reasonText = rev.reason || (rev.approved ? 'Senior QA Khmer phrasing correction' : 'Rejected by Gemini Pro QA');
              delete cue.pendingLanguageEdit;
              const applyRes = recordAgentSuggestion(cue, {
                agent: 'gemini_pro_reviewer',
                suggestedKhmer: suggestionText,
                reason: !detCheck.ok
                  ? `[Invalid Khmer suggestion blocked: ${detCheck.reasons.join(', ')}] ${reasonText}`
                  : reasonText,
                autoApply: detCheck.ok
              });
              const finding: TranslationQaFinding = {
                id: `qa_${job.id}_${expectedId}_${Date.now()}_${i}`,
                cueIndex: globalIdx,
                subtitleId: expectedId,
                confidence:rev.confidence ?? null, errorCategory:rev.category || 'semantic',
                severity: !detCheck.ok || !rev.approved ? 'error' : rev.severity || 'warning',
                category: !detCheck.ok
                  ? 'invalid_correction'
                  : !rev.approved
                  ? 'reviewer_rejected'
                  : 'reviewer_correction',
                agent: 'gemini_pro_reviewer',
                message: applyRes.blockedByHumanApproval
                  ? `[Protected — human-approved line preserved] ${reasonText}`
                  : !detCheck.ok
                  ? `[Invalid Khmer suggestion blocked: ${detCheck.reasons.join(', ')}] ${reasonText}`
                  : reasonText,
                originalChinese: cue.originalChinese || cue.text || '',
                originalKhmer: currentKhmer,
                suggestedKhmer: suggestionText,
                applied: applyRes.applied,
                humanApproved: applyRes.blockedByHumanApproval ? true : undefined,
                timestamp: new Date().toISOString()
              };
              state.translationFindings.push(finding);
              if (applyRes.applied) {
                bCorrected++;
              }
              if (!detCheck.ok || (!rev.approved && !applyRes.blockedByHumanApproval)) {
                bRejected++;
              }
            } else if (rev.approved) {
              delete cue.pendingLanguageEdit;
              const det = detectTranslationIssues(cue.text, cue.translatedText, 'km', qaOptions);
              if (det.ok) {
                bApproved++;
              } else {
                bRejected++;
                state.translationFindings.push({
                  id: `qa_${job.id}_${expectedId}_${Date.now()}_${i}`,
                  cueIndex: globalIdx,
                  subtitleId: expectedId,
                  severity: 'error',
                  category: 'deterministic_guard',
                  agent: 'deterministic_qa',
                  message: `Deterministic guard blocked approval: ${det.reasons.join(', ')}`,
                  originalChinese: cue.originalChinese || cue.text || '',
                  originalKhmer: cue.originalTranslation || cue.translatedText || '',
                  applied: false,
                  timestamp: new Date().toISOString()
                });
              }
            } else {
              bRejected++;
              state.translationFindings.push({
                id: `qa_${job.id}_${expectedId}_${Date.now()}_${i}`,
                cueIndex: globalIdx,
                subtitleId: expectedId,
                severity: 'error',
                category: 'reviewer_rejected',
                agent: 'gemini_pro_reviewer',
                message: rev.reason || 'Reviewer requested changes',
                originalChinese: cue.originalChinese || cue.text || '',
                originalKhmer: cue.originalTranslation || cue.translatedText || '',
                applied: false,
                humanApproved: cue.humanApproved ? true : undefined,
                timestamp: new Date().toISOString()
              });
            }

            // Validate any AI-proposed timestamp correction deterministically (NEVER blindly apply or fabricate incomplete proposals!)
            if (rev.proposedStartMs !== undefined && rev.proposedEndMs !== undefined) {
              const pStart = rev.proposedStartMs;
              const pEnd = rev.proposedEndMs;
              const tsVal = validateTimestampProposal(job.cues, globalIdx, pStart, pEnd, {
                reason: rev.reason || '',
                evidence: rev.timestampEvidence || '',
                maxDurationSec: await this.cacheMediaDurationSec(job)
              });
              const proposal: TimestampProposal = {
                id: `ts_ai_${job.id}_${expectedId}_${Date.now()}_${i}`,
                cueIndex: globalIdx,
                subtitleId: expectedId,
                originalStartMs: Number(cue.startMs),
                originalEndMs: Number(cue.endMs),
                proposedStartMs: pStart,
                proposedEndMs: pEnd,
                reason: rev.reason || '',
                evidence: rev.timestampEvidence || '',
                source: 'reviewer_ai',
                status: tsVal.valid ? 'proposed' : 'rejected',
                validationError: tsVal.valid ? undefined : tsVal.error,
                createdAt: new Date().toISOString()
              };
              state.timestampProposals.push(proposal);
              bTsIssues++;
              this.emitEvent('timestamp_issue_found', 'gemini_pro_reviewer', {
                jobId: job.id,
                batchIndex: batch.batchIndex,
                status: 'REVIEWING',
                message: tsVal.valid
                  ? `Cue #${expectedId}: proposed timing adjustment awaiting approval`
                  : `Cue #${expectedId}: rejected invalid AI timestamp (${tsVal.error})`
              });
            }
          }

          // Commit Gemini Pro's batch results BEFORE launching pipelined ChatGPT Pass 2
          // so ChatGPT updates never race against Gemini Pro batch assignments.
          batch.approvedCount = bApproved;
          batch.rejectedCount = bRejected;
          batch.correctedCount = bCorrected;
          batch.geminiReview = { ...batch.geminiReview, status: 'completed', approved: bApproved,
            corrected: bCorrected, rejected: bRejected, missing: bMissing };
          batch.missingReviewCount = bMissingIds.length;
          batch.missingReviewIds = [...bMissingIds];
          batch.timestampIssuesCount = bTsIssues;
          // Checkpoint the pending hand-off with the Gemini result.
          if (useLiveChatGpt) batch.chatgptReview = {status:'running', retries:0};
          batch.stage = bRejected > 0 || bMissing > 0 ? 'changes_requested' : 'approved';
          batch.updatedAt = new Date().toISOString();

          approvedTotal += bApproved;
          rejectedTotal += bRejected;
          correctedTotal += bCorrected;
          tsIssuesTotal += bTsIssues;

          const pct = Math.round(((++reviewed) / reviewableBatches.length) * 100);
          this.employees.gemini_pro_reviewer.progress = pct;
          this.employees.gemini_pro_reviewer.approvedLines = approvedTotal;
          this.employees.gemini_pro_reviewer.rejectedLines = rejectedTotal;
          this.employees.gemini_pro_reviewer.correctedLines = correctedTotal;
          this.employees.gemini_pro_reviewer.missingLines = proMissingTotal;
          this.employees.gemini_pro_reviewer.missingReviewIds = [...proMissingIds];
          this.employees.gemini_pro_reviewer.timestampIssuesFound = tsIssuesTotal;

          if (bCorrected > 0) {
            this.translationService.updateCues(job.id, job.cues, { actor: 'system' });
          }
          this.persistJobState(state);

          this.emitEvent('employee_progress', 'gemini_pro_reviewer', {
            jobId: job.id,
            batchIndex: batch.batchIndex,
            status: 'REVIEWING',
            progress: pct,
            message: `Reviewed batch ${batch.batchIndex + 1}/${batch.totalBatches}: ${bApproved} approved, ${bCorrected} corrected, ${bRejected} rejected`
          });
          this.emitEvent('review_batch_completed', 'gemini_pro_reviewer', {
            jobId: job.id,
            batchIndex: batch.batchIndex,
            status: batch.stage,
            progress: pct,
            message: `Batch ${batch.batchIndex + 1} review finished (${batch.stage})`
          });

        }

        // Stage 3: Pipelined ChatGPT Chrome Final QA Pass 2
        // Runs concurrently with Gemini Pro's NEXT batch (N+1) so Room 102 and Room 103 overlap (~40-50% faster QA).
        batch.chatgptReview = finalOnly.has(batch.batchIndex)
          ? {status: 'failed', retries: batch.chatgptReview?.retries || 0, error: 'Reconnect ChatGPT to resume final review'}
          : {status: 'skipped', retries: 0};
        const readyChatGptReviewers =
          useLiveChatGpt && typeof this.browserService.getReadyWorkers === 'function'
            ? this.browserService.getReadyWorkers().filter((w) => w.provider === 'chatgpt')
            : [];
        if (readyChatGptReviewers.length > 0 && !this.cancelledJobs.has(job.id)) {
          const chatGptWorker = readyChatGptReviewers[batch.batchIndex % readyChatGptReviewers.length];
          const batchSnapshotIndex = batch.batchIndex;
          const batchSnapshotTotal = batch.totalBatches;
          const batchStartCue = batch.startCueIndex;
          const finalGuard = this.batchGuard(job,batch);
          const sliceCopy = job.cues.slice(batchStartCue,batch.endCueIndex+1);
          const postGeminiPayload = sliceCopy.map((c: any, idx: number) => ({
            id: getStableCueId(c, batchStartCue + idx + 1),
            chinese: c.text || '',
            khmer: c.translatedText || ''
          }));
          const finalQaPrompt = (items: {id: number}[], hint = '') =>
            `You are the Final Khmer QA Editor (Pass 2 after Gemini Pro Review).\n` +
            reviewContext +
            (requireDetails ? '' : `For each review include scores as an object with these keys: ${languageDimensions.join(', ')}. Rate 1 (poor) to 5 (excellent), integers only.\n`) +
            `Act as a native Cambodian movie subtitle editor. Check naturalness, grammar, dialogue flow, personality, emotion, readability and speakability separately. Compare every suggestion to the Chinese and preserve its precise meaning.\n` +
            `Only suggest a correction if a Khmer line still has grammar defects, awkward phrasing, wrong tone, mixed-script leftovers, or a character/place proper name translated literally by meaning (e.g., 清水 -> ទឹកថ្លា instead of phonetic ឈីងស៊ួយ). Keep already-good Khmer lines approved unchanged. Preserve intentional English technical terms and approved glossary context-specific terms/character names. NEVER change or invent subtitle IDs, and NEVER modify timestamps.\n` +
            (requireDetails ? compactReviewFormat : reviewFormat)(languageDimensions) +
            (!job.seriesId && job.episodeGlossary ? `Glossary:\n${job.episodeGlossary}\n` : '') +
            (hint ? hint + '\n' : '') +
            `Batch:\n${JSON.stringify(items)}`;

          batch.chatgptReview = { status: 'running', retries: 0 };
          this.persistJobState(state);
          const prevPass = pendingChatGptPass;
          cgParticipated = true;
          pendingChatGptPass = (async () => {
            if (prevPass) await prevPass;
            if (this.cancelledJobs.has(job.id)) return;
            if (cgDisconnected || cgAuthChallenge) {
              cgFailedBatches++;
              const skipReason = cgDisconnected
                ? 'ChatGPT Chrome browser disconnected on an earlier batch'
                : `ChatGPT Final QA paused (${cgAuthChallenge}) — manual user action required`;
              cgLastError = skipReason;
              batch.chatgptReview = { retries: batch.chatgptReview?.retries || 0, status: 'failed', error: skipReason };
              this.updateEmployee('chatgpt_reviewer', {
                failedCount: cgFailedBatches,
                lastError: skipReason
              });
              return;
            }
            const chatGptCtrl = this.browserService.getController(chatGptWorker.id);
            const observedChatGptModel = chatGptCtrl?.observedModel || undefined;
            const maxAttempts = 2;

            try {
              this.activeChatGptAccountId = chatGptWorker.id;
              this.updateEmployee(
                'chatgpt_reviewer',
                {
                  status: 'REVIEWING',
                  connectionStatus: 'connected',
                  currentJobId: job.id,
                  currentBatchIndex: batchSnapshotIndex,
                  totalBatches: reviewableBatches.length,
                  currentTask: `ChatGPT Final QA Pass 2 · Batch ${batchSnapshotIndex + 1}/${batchSnapshotTotal}`,
                  observedModel: observedChatGptModel || null,
                  lastError: null
                },
                `ChatGPT Final QA Pass 2 started on batch ${batchSnapshotIndex + 1}/${batchSnapshotTotal}`
              );
              this.emitEvent('employee_progress', 'chatgpt_reviewer', {
                jobId: job.id,
                batchIndex: batchSnapshotIndex,
                status: 'REVIEWING',
                progress: Math.round((cgCompletedBatches / Math.max(1, reviewableBatches.length)) * 100),
                message: `ChatGPT Final QA Pass 2 started on batch ${batchSnapshotIndex + 1}/${batchSnapshotTotal}`
              });

              let rawFinalReview = '';
              let lastAttemptErr: any = null;
              const batchIdempotencyKey = `${job.id}:${reviewRunId}:chatgpt:batch:${batchSnapshotIndex}`;
              for (let attempt = 1; attempt <= maxAttempts; attempt++) {
                try {
                  rawFinalReview = await exec.enqueuePrompt(finalQaPrompt(postGeminiPayload), {
                    signal: this.reviewSignals.get(job.id)?.signal,
                    timeoutMs: 360000,
                    ...(observedChatGptModel ? { model: observedChatGptModel } : {}),
                    accountId: chatGptWorker.id,
                    newChat: true,
                    idempotencyKey: batchIdempotencyKey,
                    statusLabel:
                      attempt === 1
                        ? `ChatGPT Final QA Batch ${batchSnapshotIndex + 1}/${batchSnapshotTotal}`
                        : `ChatGPT Final QA Batch ${batchSnapshotIndex + 1}/${batchSnapshotTotal} (Retry)`
                  });
                  lastAttemptErr = null;
                  break;
                } catch (attemptErr: any) {
                  lastAttemptErr = attemptErr;
                  const errText = String(attemptErr?.message || '');
                  const isDisconnect =
                    /disconnect|closed|target closed|websocket|econnrefused|not running|cdp/i.test(errText);
                  const isChallenge = /cloudflare|human verification|challenge/i.test(errText);
                  const isLogin = /login_required|sign-in required|sign in to chatgpt/i.test(errText);
                  const isRateLimit = /rate\s*limit|limit of messages|too many requests/i.test(errText);
                  const isDuplicate = /duplicate chatgpt prompt/i.test(errText);
                  const alreadySubmitted = Boolean(attemptErr?.promptSubmitted);

                  if (isDisconnect) {
                    cgDisconnected = true;
                    this.updateEmployee('chatgpt_reviewer', {
                      connectionStatus: 'disconnected',
                      sessionHealth: 'disconnected',
                      lastError: errText
                    });
                  } else if (isChallenge) {
                    cgAuthChallenge = 'challenge_required';
                    this.updateEmployee('chatgpt_reviewer', {
                      sessionHealth: 'challenge_required',
                      lastError: errText
                    });
                  } else if (isLogin) {
                    cgAuthChallenge = 'login_required';
                    this.updateEmployee('chatgpt_reviewer', {
                      sessionHealth: 'login_required',
                      lastError: errText
                    });
                  } else if (isRateLimit) {
                    cgAuthChallenge = 'rate_limited';
                    this.updateEmployee('chatgpt_reviewer', {
                      sessionHealth: 'rate_limited',
                      lastError: errText
                    });
                  }

                  const canRetrySafely =
                    attempt < maxAttempts &&
                    !alreadySubmitted && !/timeout|timed out/i.test(errText) &&
                    !isDisconnect &&
                    !isChallenge &&
                    !isLogin &&
                    !isRateLimit &&
                    !isDuplicate &&
                    !this.cancelledJobs.has(job.id);

                  if (canRetrySafely) {
                    cgRetryTotal++;
                    this.updateEmployee('chatgpt_reviewer', {
                      retryCount: cgRetryTotal,
                      lastError: errText,
                      currentTask: `Retrying batch ${batchSnapshotIndex + 1}/${batchSnapshotTotal} (${errText})`
                    });
                    continue;
                  }
                  throw attemptErr;
                }
              }
              if (this.cancelledJobs.has(job.id)) return;
              if (lastAttemptErr) throw lastAttemptErr;
              finalGuard();

              const valFinal = await recoverReview(rawFinalReview, postGeminiPayload, requireDetails, () => {
                this.reviewSignals.get(job.id)?.signal.throwIfAborted();
                finalGuard();
              }, (group, part, hint) => {
                cgRetryTotal++;
                batch.chatgptReview!.retries++;
                this.persistJobState(state);
                return exec.enqueuePrompt(finalQaPrompt(group, hint), {
                  signal: this.reviewSignals.get(job.id)?.signal,
                  timeoutMs: 360000,
                  ...(observedChatGptModel ? { model: observedChatGptModel } : {}), accountId: chatGptWorker.id, newChat: true,
                  idempotencyKey: batchIdempotencyKey + ':repair:' + part,
                  statusLabel: 'ChatGPT Final QA Batch ' + (batch.batchIndex + 1) + '/' + batch.totalBatches + ' (Retry ' + part + ')'
                });
              }, requireDetails ? languageDimensions : undefined, reason =>
                this.logStructured('warn', `ChatGPT Final QA batch ${batch.batchIndex + 1}/${batch.totalBatches} · ${reason}`, 'browser'));
              this.activeChatGptAccountId = null;
              if (!valFinal.ok) {
                cgFailedBatches++;
                const errDetail = `Strict JSON validation rejected batch ${batchSnapshotIndex + 1} (${valFinal.error}: ${valFinal.errorDetail})`;
                cgLastError = errDetail;
                batch.chatgptReview = { retries: batch.chatgptReview?.retries || 0, status: 'failed', error: errDetail };
                this.updateEmployee('chatgpt_reviewer', {
                  failedCount: cgFailedBatches,
                  lastError: errDetail
                });
                this.addWorkflowWarning(state, `ChatGPT Final QA rejected batch ${batchSnapshotIndex + 1}: ${errDetail}`);
                this.persistJobState(state);
                this.emitEvent('employee_progress', 'chatgpt_reviewer', {
                  jobId: job.id,
                  batchIndex: batchSnapshotIndex,
                  status: 'REVIEWING',
                  message: `${errDetail} — kept Gemini Pro QA result`
                });
                return;
              }

              for (const [id,item] of valFinal.reviewsById) {
                if (item.scores) state.linguisticEstimates[id] = {...state.linguisticEstimates[id], ...Object.fromEntries(
                  languageDimensions.filter(key=>item.scores[key]!==undefined).map(key=>[key,item.scores[key]]))};
              }
              let cgApplied = 0;
              let cgSuggested = 0;
              let cgBatchApproved = 0;
              let cgBatchRejected = 0;
              let cgBatchMissing = 0;
              const cgBatchMissingIds: number[] = [];

              for (let i = 0; i < sliceCopy.length; i++) {
                const globalIdx = batchStartCue + i;
                const expectedId = postGeminiPayload[i].id;
                const located = findCueByStableId(job.cues, expectedId, globalIdx);
                const cue = located?.cue || job.cues[globalIdx];
                const resolvedIdx = located?.arrayIndex ?? globalIdx;
                if (!cue) continue;
                ensureCueProtectionFields(cue, expectedId);
                const rev2 = valFinal.reviewsById.get(expectedId);

                // 1. Missing review result MUST NOT auto-approve
                if (!rev2) {
                  cgBatchMissing++;
                  cgMissingTotal++;
                  cgBatchMissingIds.push(expectedId);
                  if (!cgMissingIds.includes(expectedId)) cgMissingIds.push(expectedId);
                  const detExisting = detectTranslationIssues(cue.text, cue.translatedText, 'km', qaOptions);
                  if (!detExisting.ok) {
                    cgBatchRejected++;
                    batch.rejectedCount = (batch.rejectedCount || 0) + 1;
                  }
                  batch.stage = 'changes_requested';
                  batch.missingReviewIds = [...new Set([...(batch.missingReviewIds || []), expectedId])];
                  batch.missingReviewCount = batch.missingReviewIds.length;
                  state.translationFindings.push({
                    id: `qa2_missing_${job.id}_${expectedId}_${Date.now()}_${i}`,
                    cueIndex: resolvedIdx,
                    subtitleId: expectedId,
                    severity: detExisting.ok ? 'warning' : 'error',
                    category: 'missing_review',
                    agent: 'chatgpt_reviewer',
                    message: detExisting.ok
                      ? `[ChatGPT Final QA] Missing review result for cue #${expectedId} — not auto-approved; requires review`
                      : `[ChatGPT Final QA] Missing review result for cue #${expectedId} and deterministic Khmer QA failed: ${detExisting.reasons.join(', ')}`,
                    originalChinese: cue.originalChinese || cue.text || '',
                    originalKhmer: cue.originalTranslation || cue.translatedText || '',
                    applied: false,
                    timestamp: new Date().toISOString()
                  });
                  continue;
                }

                const currentKhmer = String(cue.translatedText || '').trim();
                const rawSuggested = typeof rev2.correctedKhmer === 'string' ? rev2.correctedKhmer.trim() : '';
                const cleaned2 = rawSuggested ? provisionalTerm(cue.text, cleanTranslatedSubtitleText(rawSuggested, 'km'), 'km', job.episodeGlossary) : '';
                const hasCorrectionRequired = Boolean(
                  rawSuggested && (cleaned2 !== currentKhmer || (!cleaned2 && rawSuggested !== currentKhmer))
                );

                // 2. Correction suggested (whether approved is false OR true — never count as approved when a correction is required!)
                if (hasCorrectionRequired) {
                  const det2 = detectTranslationIssues(cue.text, cleaned2, 'km', qaOptions);
                  const suggestionText = cleaned2 || rawSuggested;
                  const reasonText = rev2.reason || (rev2.approved ? 'Final Khmer phrasing polish' : 'Rejected by ChatGPT Final QA');
                  const apply2 = recordAgentSuggestion(cue, {
                    agent: 'chatgpt_reviewer',
                    suggestedKhmer: suggestionText,
                    reason: !det2.ok
                      ? `[Blocked by deterministic Khmer QA: ${det2.reasons.join(', ')}] ${reasonText}`
                      : reasonText,
                    autoApply: det2.ok && !requireDetails
                  });

                  if (requireDetails && det2.ok && !cue.humanApproved && !cue.locked) {
                    cue.pendingLanguageEdit = suggestionText;
                    cgSuggested++;
                  }
                  const findingMessage = !det2.ok
                    ? `[ChatGPT Final QA — invalid Khmer suggestion blocked: ${det2.reasons.join(', ')}] ${reasonText}`
                    : apply2.blockedByHumanApproval
                    ? `[ChatGPT Final QA — human-approved line preserved] ${reasonText}`
                    : `[ChatGPT Final QA] ${reasonText}`;

                  state.translationFindings.push({
                    id: `qa2_${job.id}_${expectedId}_${Date.now()}_${i}`,
                    cueIndex: resolvedIdx,
                    subtitleId: expectedId,
                    confidence:rev2.confidence ?? null, errorCategory:rev2.category || 'language',
                    severity: !det2.ok || !rev2.approved ? 'error' : rev2.severity || 'warning',
                    category: !det2.ok
                      ? 'invalid_correction'
                      : !rev2.approved
                      ? 'reviewer_rejected'
                      : 'reviewer_correction',
                    agent: 'chatgpt_reviewer',
                    message: findingMessage,
                    originalChinese: cue.originalChinese || cue.text || '',
                    originalKhmer: currentKhmer,
                    suggestedKhmer: suggestionText,
                    applied: apply2.applied,
                    humanApproved: apply2.blockedByHumanApproval ? true : undefined,
                    timestamp: new Date().toISOString()
                  });

                  if (apply2.applied) {
                    cgApplied++;
                    cgCorrectedTotal++;
                    batch.correctedCount = (batch.correctedCount || 0) + 1;
                  }
                  if (!rev2.approved || !det2.ok) {
                    cgBatchRejected++;
                  }
                  // approved: false with a correction REMAINS a rejected/revision-required review
                  // awaiting human approval even when the AI suggestion is valid (never silently becomes human-approved).
                  if (!det2.ok || (!rev2.approved && !apply2.blockedByHumanApproval) || (!apply2.applied && !apply2.blockedByHumanApproval)) {
                    batch.rejectedCount = (batch.rejectedCount || 0) + 1;
                    batch.stage = 'changes_requested';
                  }
                } else if (rev2.approved) {
                  // 3. approved: true with NO correction required — verify deterministically before counting approved
                  const detCurrent = detectTranslationIssues(cue.text, cue.translatedText, 'km', qaOptions);
                  if (detCurrent.ok) {
                    cgBatchApproved++;
                  } else {
                    cgBatchRejected++;
                    batch.rejectedCount = (batch.rejectedCount || 0) + 1;
                    batch.stage = 'changes_requested';
                    state.translationFindings.push({
                      id: `qa2_det_${job.id}_${expectedId}_${Date.now()}_${i}`,
                      cueIndex: resolvedIdx,
                      subtitleId: expectedId,
                      severity: 'error',
                      category: 'deterministic_guard',
                      agent: 'deterministic_qa',
                      message: `Deterministic guard blocked ChatGPT approval: ${detCurrent.reasons.join(', ')}`,
                      originalChinese: cue.originalChinese || cue.text || '',
                      originalKhmer: cue.originalTranslation || cue.translatedText || '',
                      applied: false,
                      timestamp: new Date().toISOString()
                    });
                  }
                } else {
                  // 4. approved: false with NO correction — MUST create QA finding preserving rejection reason & count as rejected
                  cgBatchRejected++;
                  if (!cue.humanApproved) {
                    batch.rejectedCount = (batch.rejectedCount || 0) + 1;
                    batch.stage = 'changes_requested';
                  }
                  state.translationFindings.push({
                    id: `qa2_rej_${job.id}_${expectedId}_${Date.now()}_${i}`,
                    cueIndex: resolvedIdx,
                    subtitleId: expectedId,
                    severity: 'error',
                    category: 'reviewer_rejected',
                    agent: 'chatgpt_reviewer',
                    message: rev2.reason
                      ? `[ChatGPT Final QA] ${rev2.reason}`
                      : '[ChatGPT Final QA] Rejected without a suggested correction',
                    originalChinese: cue.originalChinese || cue.text || '',
                    originalKhmer: cue.originalTranslation || cue.translatedText || '',
                    suggestedKhmer: undefined,
                    applied: false,
                    humanApproved: cue.humanApproved ? true : undefined,
                    timestamp: new Date().toISOString()
                  });
                }
              }

              batch.reviewedByChatGpt = cgBatchMissing === 0;
              batch.chatgptReview = { retries: batch.chatgptReview?.retries || 0, status: 'completed',
                approved: cgBatchApproved, corrected: cgApplied, suggested: cgSuggested,
                rejected: cgBatchRejected, missing: cgBatchMissing };
              cgCompletedBatches++;
              cgApprovedTotal += cgBatchApproved;
              cgRejectedTotal += cgBatchRejected;
              const cgPct = Math.round((cgCompletedBatches / Math.max(1, reviewableBatches.length)) * 100);

              if (cgApplied > 0) {
                this.translationService.updateCues(job.id, job.cues, { actor: 'system' });
              }
              this.persistJobState(state);

              this.updateEmployee('chatgpt_reviewer', {
                progress: cgPct,
                completedCount: cgCompletedBatches,
                approvedLines: cgApprovedTotal,
                rejectedLines: cgRejectedTotal,
                correctedLines: cgCorrectedTotal,
                missingLines: cgMissingTotal,
                missingReviewIds: [...cgMissingIds],
                lastError:
                  cgBatchMissing > 0
                    ? `${cgBatchMissing} cue(s) omitted in ChatGPT review (IDs: ${cgBatchMissingIds.join(', ')})`
                    : null
              });
              this.emitEvent('employee_progress', 'chatgpt_reviewer', {
                jobId: job.id,
                batchIndex: batchSnapshotIndex,
                status: 'REVIEWING',
                progress: cgPct,
                message: `ChatGPT Final QA Pass 2 finished batch ${batchSnapshotIndex + 1}/${batchSnapshotTotal} (${cgBatchApproved} approved, ${cgApplied} polished, ${cgBatchRejected} rejected, ${cgBatchMissing} missing)`
              });
            } catch (cgErr: any) {
              this.activeChatGptAccountId = null;
              cgFailedBatches++;
              const errMsg = cgErr?.message || 'unavailable';
              cgLastError = errMsg;
              batch.chatgptReview = { retries: batch.chatgptReview?.retries || 0, status: 'failed', error: errMsg };
              this.updateEmployee('chatgpt_reviewer', {
                failedCount: cgFailedBatches,
                lastError: errMsg,
                ...(cgDisconnected
                  ? { connectionStatus: 'disconnected', sessionHealth: 'disconnected' }
                  : cgAuthChallenge
                  ? { sessionHealth: cgAuthChallenge }
                  : {})
              });
              this.addWorkflowWarning(state, `ChatGPT Final QA failed on batch ${batchSnapshotIndex + 1}: ${errMsg}`);
              this.persistJobState(state);
              this.emitEvent('employee_progress', 'chatgpt_reviewer', {
                jobId: job.id,
                batchIndex: batchSnapshotIndex,
                status: cgDisconnected ? 'ERROR' : 'REVIEWING',
                message: `ChatGPT Final QA failed for batch ${batchSnapshotIndex + 1} (${errMsg}) — kept Gemini Pro QA result`
              });
            }
          })();
        } else if (useLiveChatGpt && !cgParticipated && !cgUnavailable && !this.cancelledJobs.has(job.id)) {
          cgUnavailable = true;
          const reason = 'ChatGPT Final QA became unavailable (no ready ChatGPT Chrome session)';
          this.setStageState(state, 'chatgpt_reviewer', 'SKIPPED', reason);
          this.addWorkflowWarning(state, reason);
        }
      } catch (err: any) {
        const msg = err?.message || 'Reviewer batch failed';
        if (batch.geminiReview?.status === 'completed') {
          batch.chatgptReview = { status: 'failed', retries: 0, error: msg };
          cgFailedBatches++;
          cgLastError = msg;
          this.persistJobState(state);
          return;
        }
        // Stop assigning fresh work after repeated timeouts before the first
        // structured row. Never replay a submitted prompt on another account.
        if (/Timed out waiting for complete Gemini Web response .*waiting for first review row/i.test(msg)) {
          const count = (emptyTimeouts.get(reviewerAccountId) || 0) + 1;
          emptyTimeouts.set(reviewerAccountId, count);
          if (count >= 2) {
            disabledAccounts.add(reviewerAccountId);
            pausedForTimeout = true;
            const reason = 'Gemini QA paused on ' + reviewerAccountId + ' after two consecutive timeouts without a review row';
            this.addWorkflowWarning(state, reason);
            this.logStructured('warn', reason, 'gemini');
          }
        } else emptyTimeouts.delete(reviewerAccountId);
        batch.geminiReview = { status: 'failed', retries: batch.geminiReview?.retries || 0, error: msg };
        proLastError = msg;
        batch.stage = 'failed';
        batch.lastError = msg;
        batch.updatedAt = new Date().toISOString();
        this.employees.gemini_pro_reviewer.lastError = msg;
        this.persistJobState(state);
        this.emitEvent('employee_task_failed', 'gemini_pro_reviewer', {
          jobId: job.id,
          batchIndex: batch.batchIndex,
          status: 'ERROR',
          message: `Reviewer batch ${batch.batchIndex + 1} failed: ${msg}`
        });
      } finally {
        this.inFlightBatches.delete(lockKey);
      }
    };
    const unsent: number[] = [];
    const runLane = async (accountId: string) => {
      const accountExec = requireDetails ? this.getDefaultExecutor(accountId) : exec;
      while (!disabledAccounts.has(accountId) && cursor < reviewableBatches.length && !this.cancelledJobs.has(job.id)) {
        const index = cursor++;
        if (await reviewBatch(accountId, accountExec, index) === 'unsent') {
          unsent.push(index);
          return;
        }
      }
    };
    // Drain both accounts and the serialized final pass before releasing the job.
    const lanes = await Promise.allSettled(accounts.map(runLane));
    if (accounts.every(id => disabledAccounts.has(id)) && !this.cancelledJobs.has(job.id)) {
      while (cursor < reviewableBatches.length) unsent.push(cursor++);
    }
    for (const index of unsent) {
      if (this.cancelledJobs.has(job.id)) break;
      const next = accounts.find(id => !disabledAccounts.has(id));
      if (next) {
        await reviewBatch(next, requireDetails ? this.getDefaultExecutor(next) : exec, index);
      } else {
        const batch = reviewableBatches[index];
        batch.stage = 'failed';
        batch.lastError = pausedForTimeout
          ? 'Not submitted: Gemini QA paused after repeated timeouts. Retry when the reviewer is ready.'
          : 'No verified reviewer available for unsent batch';
        batch.geminiReview = {status:'failed', retries:0, error:batch.lastError};
        this.persistJobState(state);
      }
    }

    if (pendingChatGptPass) {
      state.workflowStage = 'QA_CHECKING';
      await pendingChatGptPass;
    }
    for (const lane of lanes) if (lane.status === 'rejected') throw lane.reason;

    if (!this.cancelledJobs.has(job.id)) {
      for (const batch of reviewableBatches) {
        if (batch.geminiReview?.status === 'failed') {
          for (const id of batch.cueIds || []) if (!proMissingIds.includes(id)) proMissingIds.push(id);
        }
        if (batch.chatgptReview?.status === 'failed') {
          for (const id of batch.cueIds || []) if (!cgMissingIds.includes(id)) cgMissingIds.push(id);
        }
      }
      proMissingTotal = proMissingIds.length;
      cgMissingTotal = cgMissingIds.length;
      const failedProBatches = reviewableBatches.filter((b) => b.stage === 'failed').length;
      const unsentCount = reviewableBatches.filter(b => b.stage === 'failed' &&
        (b.lastError?.startsWith('Not submitted:') || b.lastError === 'No verified reviewer available for unsent batch')).length;
      const failureSummary = unsentCount
        ? `${failedProBatches - unsentCount} failed, ${unsentCount} not submitted`
        : `${failedProBatches} failed`;
      const allProFailed = failedProBatches === reviewableBatches.length;
      const someProFailedOrMissing =
        (failedProBatches > 0 && failedProBatches < reviewableBatches.length) ||
        (!allProFailed && proMissingTotal > 0);

      if (!resumeChatGpt) {
        const proStageReason = allProFailed
          ? [proLastError || 'Gemini Pro review failed on all batches', unsentCount ? failureSummary : ''].filter(Boolean).join(' · ')
          : someProFailedOrMissing
          ? `Gemini Pro review partial: ${reviewableBatches.length - failedProBatches}/${reviewableBatches.length} batch(es) completed, ${failureSummary}, ${proMissingTotal} missing cue(s)`
          : `Reviewed ${reviewableBatches.length} batch(es): ${approvedTotal} approved, ${correctedTotal} corrected, ${rejectedTotal} rejected`;

        this.setStageState(
          state,
          'gemini_pro_reviewer',
          allProFailed ? 'FAILED' : someProFailedOrMissing ? 'PARTIAL' : 'COMPLETED',
          proStageReason
        );
        if (someProFailedOrMissing) {
          this.addWorkflowWarning(state, proStageReason);
        }

        this.updateEmployee(
          'gemini_pro_reviewer',
          {
            status: allProFailed ? 'ERROR' : someProFailedOrMissing ? 'PARTIAL' : 'COMPLETED',
            progress: 100,
            failedCount: failedProBatches,
            missingLines: proMissingTotal,
            missingReviewIds: [...proMissingIds],
            currentTask: allProFailed
              ? 'Review failed on all batches'
              : someProFailedOrMissing
              ? proStageReason
              : `Approved ${approvedTotal} lines (${correctedTotal} corrected)`
          },
          `Gemini Pro Reviewer finished QA pass`
        );
      }

      if (allProFailed && !cgParticipated && !cgUnavailable) {
        this.setStageState(state, 'chatgpt_reviewer', 'SKIPPED', 'Skipped because Gemini Pro review failed on all batches');
      }

      if (cgParticipated) {
        const cgAllFailed = cgCompletedBatches === 0 && cgFailedBatches > 0;
        const cgPartial =
          !cgAllFailed &&
          (cgFailedBatches > 0 || cgMissingTotal > 0 || cgCompletedBatches < reviewableBatches.length);

        const cgStageStatus: StageOutcomeStatus = cgAllFailed
          ? 'FAILED'
          : cgPartial
          ? 'PARTIAL'
          : 'COMPLETED';
        const cgStageReason = cgAllFailed
          ? cgLastError || 'ChatGPT Final QA failed on all batches'
          : cgPartial
          ? `ChatGPT Final QA partial: ${cgCompletedBatches}/${reviewableBatches.length} batch(es) completed, ${cgFailedBatches} failed, ${cgMissingTotal} missing cue(s)`
          : `Completed ${cgCompletedBatches}/${reviewableBatches.length} batch(es): ${cgApprovedTotal} approved, ${cgCorrectedTotal} polished, ${cgRejectedTotal} rejected`;

        this.setStageState(state, 'chatgpt_reviewer', cgStageStatus, cgStageReason);
        if (cgAllFailed || cgPartial) {
          this.addWorkflowWarning(state, cgStageReason);
        }

        const cgEmployeeStatus: EmployeeStatus = cgAllFailed
          ? 'ERROR'
          : cgPartial
          ? 'PARTIAL'
          : 'COMPLETED';

        this.updateEmployee(
          'chatgpt_reviewer',
          {
            status: cgEmployeeStatus,
            progress: Math.round((cgCompletedBatches / Math.max(1, reviewableBatches.length)) * 100),
            completedCount: cgCompletedBatches,
            failedCount: cgFailedBatches,
            approvedLines: cgApprovedTotal,
            rejectedLines: cgRejectedTotal,
            correctedLines: cgCorrectedTotal,
            missingLines: cgMissingTotal,
            missingReviewIds: [...cgMissingIds],
            retryCount: cgRetryTotal,
            ...(cgDisconnected
              ? { connectionStatus: 'disconnected', sessionHealth: 'disconnected' }
              : cgAuthChallenge
              ? { sessionHealth: cgAuthChallenge }
              : {}),
            currentTask: cgStageReason
          },
          `ChatGPT Final QA finished Pass 2 (${cgStageStatus})`
        );

        if (cgStageStatus === 'COMPLETED') {
          this.emitEvent('employee_task_completed', 'chatgpt_reviewer', {
            jobId: job.id,
            status: 'COMPLETED',
            progress: 100,
            message: `ChatGPT Final QA completed: ${cgApprovedTotal} approved, ${cgCorrectedTotal} polished, ${cgRejectedTotal} rejected`
          });
        } else {
          this.emitEvent('employee_task_failed', 'chatgpt_reviewer', {
            jobId: job.id,
            status: cgEmployeeStatus,
            progress: Math.round((cgCompletedBatches / Math.max(1, reviewableBatches.length)) * 100),
            message: cgStageReason
          });
        }
      }

      if (!allProFailed && !someProFailedOrMissing) {
        this.emitEvent('employee_task_completed', 'gemini_pro_reviewer', {
          jobId: job.id,
          status: 'COMPLETED',
          progress: 100,
          message: `QA review completed: ${approvedTotal} approved, ${correctedTotal} corrected, ${rejectedTotal} rejected`
        });
      }
    } else {
      this.setStageState(state, 'gemini_pro_reviewer', 'CANCELLED', 'Cancelled by user');
      this.setStageState(state, 'chatgpt_reviewer', 'CANCELLED', 'Cancelled by user');
    }
  }

  /**
   * Approve and apply a validated timestamp proposal to the job's cues (resolved by stable subtitleId).
   */
  public async approveTimestampProposal(jobId: string, proposalId: string) {
    const job = this.translationService.getJob(jobId);
    const state = this.jobStates.get(jobId);
    if (!job || !state) throw new NotFoundException('Job workforce state not found');
    const prop = state.timestampProposals.find((p) => p.id === proposalId);
    if (!prop) throw new NotFoundException('Timestamp proposal not found');

    const version = job.cuesVersion;
    const maxDurationSec = await this.cacheMediaDurationSec(job);
    if (job.inputType === 'video' && !maxDurationSec)
      throw new ConflictException('Cannot verify the media duration. Restore the source and retry.');
    if (job !== this.translationService.getJob(jobId) || state !== this.jobStates.get(jobId) ||
        version !== job.cuesVersion || this.activeJobRuns.has(jobId) || prop.status !== 'proposed')
      throw new ConflictException('Review is active or this proposal has changed. Refresh before approving.');
    const located = findCueByStableId(job.cues, prop.subtitleId, prop.cueIndex);
    if (!located) throw new NotFoundException('Subtitle cue not found');
    const { cue, arrayIndex } = located;
    const stableId = getStableCueId(cue, arrayIndex + 1);

    const check = validateTimestampProposal(job.cues, arrayIndex, prop.proposedStartMs, prop.proposedEndMs, {
      reason: prop.reason,
      evidence: prop.evidence,
      maxDurationSec
    });
    if (!check.valid) {
      prop.status = 'rejected';
      prop.validationError = check.error;
      prop.decidedAt = new Date().toISOString();
      this.persistJobState(state);
      throw new BadRequestException(check.error || 'Timestamp proposal failed deterministic validation');
    }

    if (cue.locked || cue.humanApproved || cue.startMs !== prop.originalStartMs || cue.endMs !== prop.originalEndMs)
      throw new ConflictException('Protected cue or outdated timing proposal.');
    const next = job.cues.slice();
    next[arrayIndex] = {
      ...cue, startMs: prop.proposedStartMs, endMs: prop.proposedEndMs,
      startTime: formatMsToSrtTime(prop.proposedStartMs), endTime: formatMsToSrtTime(prop.proposedEndMs)
    };
    this.translationService.updateCues(jobId, next, { actor: 'system', allowTimestampChanges: true });
    prop.status = 'accepted';
    prop.decidedAt = new Date().toISOString();
    this.runDeterministicQa(job, state, maxDurationSec);
    this.recomputeWorkflowOutcome(state, { humanActed: true });
    this.persistJobState(state);

    this.emitEvent('qa_approval_updated', 'gemini_pro_reviewer', {
      jobId,
      message: `Approved timestamp correction for cue #${stableId}`
    });
    return { ok: true, proposal: prop, remainingTimestampIssues: state.timestampIssues.length };
  }

  public rejectTimestampProposal(jobId: string, proposalId: string) {
    const state = this.jobStates.get(jobId);
    if (!state) throw new NotFoundException('Job workforce state not found');
    const prop = state.timestampProposals.find((p) => p.id === proposalId);
    if (!prop) throw new NotFoundException('Timestamp proposal not found');
    if (this.activeJobRuns.has(jobId) || prop.status !== 'proposed')
      throw new ConflictException('Review is active or this proposal has already been decided.');
    prop.status = 'rejected';
    prop.decidedAt = new Date().toISOString();
    this.recomputeWorkflowOutcome(state, { humanActed: true });
    this.persistJobState(state);
    return { ok: true, proposal: prop };
  }

  private findingBelongsToBatch(batch: BatchRecord, finding: TranslationQaFinding): boolean {
    if (finding.subtitleId !== undefined && Array.isArray(batch.cueIds) && batch.cueIds.length > 0) {
      return batch.cueIds.includes(finding.subtitleId);
    }
    return finding.cueIndex >= batch.startCueIndex && finding.cueIndex <= batch.endCueIndex;
  }

  /**
   * Human approves a QA finding's suggested Khmer correction and locks it against silent overwrites.
   * Resolves the target cue by stable original subtitleId (never relies solely on array position).
   */
  public approveAllTranslationFindings(jobId: string) {
    const job = this.translationService.getJob(jobId);
    const state = this.jobStates.get(jobId);
    if (!job || !state) throw new NotFoundException('Job workforce state not found');
    if (this.activeJobRuns.has(jobId)) throw new ConflictException('Review still running');
    const qaOpts = this.buildDeterministicQaOptions(job);
    const seenCues = new Set<number>();
    let approvedCount = 0;
    let skippedCount = 0;

    // Prefer ChatGPT final QA suggestions over earlier Gemini Pro findings when both exist for the same cue.
    const pending = state.translationFindings.filter((f) => isFindingPendingHumanApproval(f));
    pending.sort((a, b) => Number(b.agent === 'chatgpt_reviewer') - Number(a.agent === 'chatgpt_reviewer'));

    for (const finding of pending) {
      const located = findCueByStableId(job.cues, finding.subtitleId, finding.cueIndex);
      if (!located) {
        skippedCount++;
        continue;
      }
      const { cue, arrayIndex } = located;
      const stableId = getStableCueId(cue, arrayIndex + 1);
      finding.subtitleId = stableId;
      if (seenCues.has(stableId) || cue.locked || cue.humanApproved) {
        finding.reverted = true;
        continue;
      }
      if (finding.originalChinese && finding.originalChinese !== cue.text) {
        skippedCount++;
        continue;
      }
      const textToApply = (finding.suggestedKhmer || cue.translatedText || '').trim();
      if (!textToApply || textToApply.length > 4000 || !detectTranslationIssues(cue.text, textToApply, 'km', qaOpts).ok) {
        // Keep current valid translatedText if suggestion fails deterministic QA, otherwise skip
        const fallback = String(cue.translatedText || '').trim();
        if (!fallback || !detectTranslationIssues(cue.text, fallback, 'km', qaOpts).ok) {
          skippedCount++;
          continue;
        }
        applyHumanApproval(cue, fallback, 'Human batch-approved current translation');
      } else {
        applyHumanApproval(cue, textToApply, `Human batch-approved ${finding.agent || 'QA'} suggestion`);
      }
      finding.applied = true;
      finding.reverted = false;
      finding.humanApproved = true;
      seenCues.add(stableId);
      approvedCount++;
      for (const other of state.translationFindings) {
        if (other !== finding && other.subtitleId === stableId && !other.humanApproved) {
          other.reverted = true;
        }
      }
      this.translationService.library?.remember(job, cue);
    }

    for (const batch of state.batches) {
      if (batch.stage === 'changes_requested') {
        const stillUnresolved = state.translationFindings.some(
          (f) => this.findingBelongsToBatch(batch, f) && isFindingPendingHumanApproval(f)
        );
        if (!stillUnresolved) {
          batch.stage = 'approved';
          batch.updatedAt = new Date().toISOString();
        }
      }
    }

    this.recomputeWorkflowOutcome(state, { humanActed: true });
    this.translationService.updateCues(jobId, job.cues, { actor: 'system' });
    this.persistJobState(state);
    this.emitEvent('qa_approval_updated', 'gemini_pro_reviewer', {
      jobId,
      status: 'APPROVED',
      message: `Human batch-approved ${approvedCount} Translation QA suggestion(s)${skippedCount ? ` (${skippedCount} skipped)` : ''}`
    });
    return { ok: true, approvedCount, skippedCount, state };
  }

  public approveTranslationFinding(jobId: string, findingId: string, edited?: string) {
    const job = this.translationService.getJob(jobId);
    const state = this.jobStates.get(jobId);
    if (!job || !state) throw new NotFoundException('Job workforce state not found');
    const finding = state.translationFindings.find((f) => f.id === findingId);
    if (!finding) throw new NotFoundException('Translation QA finding not found');
    const located = findCueByStableId(job.cues, finding.subtitleId, finding.cueIndex);
    if (!located) throw new NotFoundException('Subtitle cue not found');
    const { cue, arrayIndex } = located;
    const stableId = getStableCueId(cue, arrayIndex + 1);
    finding.subtitleId = stableId;

    if (cue.locked || cue.humanApproved) throw new ConflictException('Protected subtitle');
    if (finding.originalChinese && finding.originalChinese !== cue.text)
      throw new ConflictException('The Chinese source changed. Run a fresh review.');
    if (this.activeJobRuns.has(jobId)) throw new ConflictException('Review still running');
    const textToApply = typeof edited === 'string' ? edited.trim() : finding.suggestedKhmer || cue.translatedText || '';
    if (!textToApply || textToApply.length > 4000 || !detectTranslationIssues(cue.text,textToApply,'km',this.buildDeterministicQaOptions(job)).ok)
      throw new BadRequestException('Correct invalid text before approving');
    applyHumanApproval(cue, textToApply, `Human approved ${finding.agent || 'QA'} suggestion`);
    finding.applied = true;
    finding.reverted = false;
    finding.humanApproved = true;
    // One explicit human decision establishes the final wording for the line.
    for (const other of state.translationFindings) {
      if (other!==finding && other.subtitleId===stableId && !other.humanApproved) other.reverted=true;
    }

    for (const batch of state.batches) {
      if (this.findingBelongsToBatch(batch, finding) && batch.stage === 'changes_requested') {
        const stillUnresolved = state.translationFindings.some(
          (f) => this.findingBelongsToBatch(batch, f) && isFindingPendingHumanApproval(f)
        );
        if (!stillUnresolved) {
          batch.stage = 'approved';
          batch.updatedAt = new Date().toISOString();
        }
      }
    }

    this.recomputeWorkflowOutcome(state, { humanActed: true });
    this.translationService.updateCues(jobId, job.cues, { actor: 'system' });
    this.translationService.library?.remember(job,cue);
    this.persistJobState(state);
    this.emitEvent('qa_approval_updated', 'gemini_pro_reviewer', {
      jobId,
      message: `Human approved Khmer correction for cue #${stableId}`
    });
    return { ok: true, finding };
  }

  /**
   * Human reverts a QA finding back to the original draft Khmer translation.
   * Resolves the target cue by stable original subtitleId (never relies solely on array position).
   */
  public revertTranslationFinding(jobId: string, findingId: string) {
    const job = this.translationService.getJob(jobId);
    const state = this.jobStates.get(jobId);
    if (!job || !state) throw new NotFoundException('Job workforce state not found');
    const finding = state.translationFindings.find((f) => f.id === findingId);
    if (!finding) throw new NotFoundException('Translation QA finding not found');
    const located = findCueByStableId(job.cues, finding.subtitleId, finding.cueIndex);
    if (!located) throw new NotFoundException('Subtitle cue not found');
    const { cue, arrayIndex } = located;
    const stableId = getStableCueId(cue, arrayIndex + 1);
    finding.subtitleId = stableId;

    if (cue.locked || cue.humanApproved || this.activeJobRuns.has(jobId)) throw new ConflictException('Protected or busy subtitle');
    const restored = finding.applied && cue.translatedText===finding.suggestedKhmer
      ? finding.originalKhmer || cue.originalTranslation || cue.translatedText : cue.translatedText;
    applyHumanApproval(cue, restored, 'Human rejected correction');
    finding.applied = false;
    finding.reverted = true;
    finding.humanApproved = true;
    // One explicit human decision establishes the final wording for the line.
    for (const other of state.translationFindings) {
      if (other!==finding && other.subtitleId===stableId && !other.humanApproved) other.reverted=true;
    }

    for (const batch of state.batches) {
      if (this.findingBelongsToBatch(batch, finding) && batch.stage === 'changes_requested') {
        const stillUnresolved = state.translationFindings.some(
          (f) => this.findingBelongsToBatch(batch, f) && isFindingPendingHumanApproval(f)
        );
        if (!stillUnresolved) {
          batch.stage = 'approved';
          batch.updatedAt = new Date().toISOString();
        }
      }
    }

    this.recomputeWorkflowOutcome(state, { humanActed: true });
    this.translationService.updateCues(jobId, job.cues, { actor: 'system' });
    this.translationService.library?.remember(job,cue);
    this.persistJobState(state);
    this.emitEvent('qa_approval_updated', 'gemini_pro_reviewer', {
      jobId,
      message: `Reverted cue #${stableId} back to original draft translation`
    });
    return { ok: true, finding, restoredKhmer: restored };
  }
}
