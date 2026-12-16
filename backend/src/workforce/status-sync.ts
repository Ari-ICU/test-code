import {
  AccountAuthState,
  AccountRuntimeStatus,
  BrowserConnectionState,
  DerivedEmployeeStatus,
  ModelAvailabilityState,
  SubscriptionType,
  SubscriptionVerificationState
} from './workforce.types';

export interface BrowserLifecyclePatch {
  provider?: 'gemini' | 'chatgpt';
  debugPort?: number;
  googleAccountIndex?: number;
  sharedBrowser?: boolean;
  browserStatus: BrowserConnectionState;
  browserMessage?: string | null;
  error?: string | null;
  timestamp?: string;
}

export interface AccountAuthPatch {
  authStatus: AccountAuthState;
  emailMasked?: string | null;
  accountKey?: string | null;
  sessionHealth?: string;
  statusReason?: string | null;
  error?: string | null;
  forceInvalidate?: boolean;
  timestamp?: string;
}

export interface ModelVerificationPatch {
  subscriptionType?: SubscriptionType;
  subscriptionPlan?: string;
  subscriptionLabel?: string;
  subscriptionVerification?: SubscriptionVerificationState;
  modelAvailability?: ModelAvailabilityState;
  selectedModel?: string | null;
  selectedModelName?: string | null;
  selectedModelLabel?: string | null;
  modelVerified?: boolean;
  modelDetectionStatus?: string;
  availableModels?: string[];
  proModelAvailable?: boolean;
  proModel?: string | null;
  proModelName?: string | null;
  statusReason?: string | null;
  error?: string | null;
  forceInvalidate?: boolean;
  timestamp?: string;
}

export interface DeriveEmployeeStatusInput {
  browserStatus: BrowserConnectionState;
  authStatus: AccountAuthState;
  modelAvailability: ModelAvailabilityState;
  isBusy?: boolean;
  isSleeping?: boolean;
  sessionHealth?: string;
  statusReason?: string | null;
  lastError?: string | null;
}

export function normalizeSubscriptionType(rawPlan: string | null | undefined): SubscriptionType {
  const p = String(rawPlan || '').toUpperCase().trim();
  if (p === 'GOOGLE_AI_PRO' || p === 'PRO') return 'PRO';
  if (p === 'GOOGLE_AI_PLUS' || p === 'PLUS') return 'PLUS';
  if (p === 'GOOGLE_AI_ULTRA' || p === 'ULTRA') return 'ULTRA';
  if (p === 'WORKSPACE_OR_ORGANIZATION' || p === 'WORKSPACE') return 'WORKSPACE';
  if (p === 'FREE') return 'FREE';
  return 'UNKNOWN';
}

export function formatSubscriptionDisplayLabel(
  provider: 'gemini' | 'chatgpt',
  subType: SubscriptionType,
  rawLabel?: string | null
): string {
  if (rawLabel && !/^unknown$/i.test(rawLabel.trim())) {
    return rawLabel.trim();
  }
  if (provider === 'chatgpt') {
    switch (subType) {
      case 'PRO':
        return 'ChatGPT Pro';
      case 'PLUS':
        return 'ChatGPT Plus';
      case 'WORKSPACE':
        return 'ChatGPT Team/Enterprise';
      case 'FREE':
        return 'ChatGPT Free';
      default:
        return 'Unknown';
    }
  }
  switch (subType) {
    case 'PRO':
      return 'Google AI Pro';
    case 'PLUS':
      return 'Google AI Plus';
    case 'ULTRA':
      return 'Google AI Ultra';
    case 'WORKSPACE':
      return 'Google Workspace';
    case 'FREE':
      return 'Google AI Free';
    default:
      return 'Unknown';
  }
}

export function createInitialAccountRuntimeStatus(params: {
  accountId: string;
  provider: 'gemini' | 'chatgpt';
  debugPort: number;
  googleAccountIndex?: number;
  sharedBrowser?: boolean;
}): AccountRuntimeStatus {
  return {
    accountId: params.accountId,
    provider: params.provider,
    debugPort: params.debugPort,
    ...(typeof params.googleAccountIndex === 'number'
      ? { googleAccountIndex: params.googleAccountIndex }
      : {}),
    sharedBrowser:
      params.sharedBrowser !== undefined ? params.sharedBrowser : params.provider === 'gemini',
    browserStatus: 'DISCONNECTED',
    browserMessage: null,
    authStatus: 'UNKNOWN',
    emailMasked: null,
    accountKey: null,
    subscriptionType: 'UNKNOWN',
    subscriptionPlan: 'UNKNOWN',
    subscriptionLabel: 'Unknown',
    subscriptionVerification: 'UNVERIFIED',
    modelAvailability: 'UNKNOWN',
    selectedModel: null,
    selectedModelName: null,
    selectedModelLabel: null,
    modelVerified: false,
    modelDetectionStatus: 'UNKNOWN',
    availableModels: [],
    proModelAvailable: false,
    proModel: null,
    proModelName: null,
    sessionHealth: 'disconnected',
    lastBrowserUpdateAt: null,
    lastAuthUpdateAt: null,
    lastModelUpdateAt: null,
    lastError: null,
    statusReason: null
  };
}

/**
 * Pure transition: apply Chrome/CDP browser connection lifecycle update ONLY.
 * Never overwrites verified account authentication or model verification metadata
 * during transient connection transitions (STARTING / CONNECTED).
 */
export function applyBrowserLifecycleUpdate(
  prev: AccountRuntimeStatus,
  patch: BrowserLifecyclePatch
): AccountRuntimeStatus {
  const nowIso = patch.timestamp || new Date().toISOString();
  const next: AccountRuntimeStatus = {
    ...prev,
    provider: patch.provider ?? prev.provider,
    debugPort: patch.debugPort ?? prev.debugPort,
    ...(typeof patch.googleAccountIndex === 'number'
      ? { googleAccountIndex: patch.googleAccountIndex }
      : {}),
    sharedBrowser: patch.sharedBrowser ?? prev.sharedBrowser,
    browserStatus: patch.browserStatus,
    browserMessage: patch.browserMessage !== undefined ? patch.browserMessage : prev.browserMessage,
    lastBrowserUpdateAt: nowIso
  };

  if (patch.browserStatus === 'ERROR') {
    next.lastError = patch.error || patch.browserMessage || prev.lastError || 'Browser connection error';
    next.statusReason = next.lastError;
    next.sessionHealth = 'disconnected';
  } else if (patch.browserStatus === 'DISCONNECTED') {
    next.sessionHealth = 'disconnected';
    if (patch.browserMessage) {
      next.statusReason = patch.browserMessage;
    }
  } else if (patch.browserStatus === 'STARTING') {
    next.lastError = null;
    next.statusReason = patch.browserMessage || 'Initializing Chrome browser...';
  } else if (patch.browserStatus === 'CONNECTED') {
    next.lastError = null;
    if (prev.sessionHealth === 'disconnected') {
      next.sessionHealth = 'healthy';
    }
    if (prev.authStatus === 'UNKNOWN') {
      next.statusReason = 'Browser connected — verifying account sign-in...';
    }
  }

  return next;
}

/**
 * Pure transition: apply account authentication update.
 * - Genuine session change (different accountKey) or SIGNED_OUT / SESSION_EXPIRED invalidates
 *   stale subscription & model verification fields.
 * - A temporary UNKNOWN update does NOT clobber a previously verified SIGNED_IN state unless
 *   forceInvalidate is set or the browser is disconnected.
 */
export function applyAccountAuthUpdate(
  prev: AccountRuntimeStatus,
  patch: AccountAuthPatch
): AccountRuntimeStatus {
  const nowIso = patch.timestamp || new Date().toISOString();
  const accountChanged = Boolean(
    patch.accountKey && prev.accountKey && patch.accountKey !== prev.accountKey
  );
  const explicitlySignedOut =
    patch.authStatus === 'SIGNED_OUT' || patch.authStatus === 'SESSION_EXPIRED';

  // Protect verified auth from transient UNKNOWN flickers while browser remains connected
  if (
    patch.authStatus === 'UNKNOWN' &&
    !patch.forceInvalidate &&
    prev.authStatus === 'SIGNED_IN' &&
    prev.browserStatus === 'CONNECTED'
  ) {
    return {
      ...prev,
      lastAuthUpdateAt: nowIso
    };
  }

  const next: AccountRuntimeStatus = {
    ...prev,
    authStatus: patch.authStatus,
    emailMasked:
      patch.emailMasked !== undefined
        ? patch.emailMasked
        : explicitlySignedOut
        ? null
        : prev.emailMasked,
    accountKey:
      patch.accountKey !== undefined
        ? patch.accountKey
        : explicitlySignedOut
        ? null
        : prev.accountKey,
    sessionHealth:
      patch.sessionHealth !== undefined
        ? patch.sessionHealth
        : patch.authStatus === 'SIGNED_IN'
        ? 'healthy'
        : patch.authStatus === 'SIGNED_OUT' || patch.authStatus === 'SESSION_EXPIRED'
        ? 'login_required'
        : prev.sessionHealth,
    lastAuthUpdateAt: nowIso
  };

  if (patch.error !== undefined) {
    next.lastError = patch.error;
  } else if (patch.authStatus === 'SIGNED_IN') {
    next.lastError = null;
  }

  if (patch.statusReason !== undefined) {
    next.statusReason = patch.statusReason;
  } else if (patch.authStatus === 'SESSION_EXPIRED') {
    next.statusReason = 'Session expired — please sign in again';
  } else if (patch.authStatus === 'SIGNED_OUT') {
    next.statusReason = 'Waiting for account sign-in';
  }

  if (accountChanged || explicitlySignedOut || patch.forceInvalidate) {
    next.subscriptionType = 'UNKNOWN';
    next.subscriptionPlan = 'UNKNOWN';
    next.subscriptionLabel = 'Unknown';
    next.subscriptionVerification = 'UNVERIFIED';
    next.modelAvailability = 'UNKNOWN';
    next.selectedModel = null;
    next.selectedModelName = null;
    next.selectedModelLabel = null;
    next.modelVerified = false;
    next.modelDetectionStatus = 'UNKNOWN';
    next.availableModels = [];
    next.proModelAvailable = false;
    next.proModel = null;
    next.proModelName = null;
  }

  return next;
}

/**
 * Pure transition: apply subscription & model verification update.
 * - Never infers subscription type from browser connectivity.
 * - Never lets a transient UNKNOWN value overwrite previously verified subscription or model
 *   data while the same authenticated session remains connected (unless forceInvalidate or FAILED/UNAVAILABLE).
 */
export function applyModelVerificationUpdate(
  prev: AccountRuntimeStatus,
  patch: ModelVerificationPatch
): AccountRuntimeStatus {
  const nowIso = patch.timestamp || new Date().toISOString();
  const sameActiveSession = prev.browserStatus === 'CONNECTED' && prev.authStatus === 'SIGNED_IN';
  const next: AccountRuntimeStatus = {
    ...prev,
    lastModelUpdateAt: nowIso
  };

  // 1. Subscription type & verification
  if (patch.subscriptionType !== undefined || patch.subscriptionVerification !== undefined) {
    const incomingType = patch.subscriptionType ?? prev.subscriptionType;
    const incomingVer = patch.subscriptionVerification ?? prev.subscriptionVerification;
    const isTransientUnknownSub =
      incomingType === 'UNKNOWN' &&
      incomingVer !== 'FAILED' &&
      !patch.forceInvalidate &&
      sameActiveSession &&
      prev.subscriptionVerification === 'VERIFIED' &&
      prev.subscriptionType !== 'UNKNOWN';

    if (!isTransientUnknownSub) {
      next.subscriptionType = incomingType;
      next.subscriptionPlan = patch.subscriptionPlan ?? incomingType;
      next.subscriptionVerification = incomingVer;
      next.subscriptionLabel = formatSubscriptionDisplayLabel(
        prev.provider,
        incomingType,
        patch.subscriptionLabel
      );
    }
  }

  // 2. Model availability & verified selection
  if (patch.modelAvailability !== undefined) {
    const isTransientUnknownModel =
      patch.modelAvailability === 'UNKNOWN' &&
      !patch.forceInvalidate &&
      sameActiveSession &&
      prev.modelAvailability === 'AVAILABLE' &&
      (prev.modelVerified || prev.availableModels.length > 0);

    if (!isTransientUnknownModel) {
      next.modelAvailability = patch.modelAvailability;
      if (patch.selectedModel !== undefined) next.selectedModel = patch.selectedModel;
      if (patch.selectedModelName !== undefined) next.selectedModelName = patch.selectedModelName;
      if (patch.selectedModelLabel !== undefined) next.selectedModelLabel = patch.selectedModelLabel;
      if (patch.modelVerified !== undefined) next.modelVerified = patch.modelVerified;
      if (patch.modelDetectionStatus !== undefined) {
        next.modelDetectionStatus = patch.modelDetectionStatus;
      }
      if (patch.availableModels !== undefined) {
        next.availableModels = [...patch.availableModels];
      }
      if (patch.proModelAvailable !== undefined) next.proModelAvailable = patch.proModelAvailable;
      if (patch.proModel !== undefined) next.proModel = patch.proModel;
      if (patch.proModelName !== undefined) next.proModelName = patch.proModelName;
    }
  } else {
    if (patch.selectedModel !== undefined) next.selectedModel = patch.selectedModel;
    if (patch.selectedModelName !== undefined) next.selectedModelName = patch.selectedModelName;
    if (patch.selectedModelLabel !== undefined) next.selectedModelLabel = patch.selectedModelLabel;
    if (patch.modelVerified !== undefined) next.modelVerified = patch.modelVerified;
    if (patch.modelDetectionStatus !== undefined) {
      next.modelDetectionStatus = patch.modelDetectionStatus;
    }
    if (patch.availableModels !== undefined) next.availableModels = [...patch.availableModels];
    if (patch.proModelAvailable !== undefined) next.proModelAvailable = patch.proModelAvailable;
    if (patch.proModel !== undefined) next.proModel = patch.proModel;
    if (patch.proModelName !== undefined) next.proModelName = patch.proModelName;
  }

  if (patch.error !== undefined) {
    next.lastError = patch.error;
  }
  if (patch.statusReason !== undefined) {
    next.statusReason = patch.statusReason;
  }

  return next;
}

/**
 * Authoritative deterministic mapping from separate status dimensions to Workforce Employee status.
 *
 * Truth table:
 * - DISCONNECTED + any + any                   -> OFFLINE
 * - ERROR        + any + any                   -> ERROR
 * - STARTING     + any + any                   -> INITIALIZING
 * - CONNECTED    + ERROR + any                 -> ERROR
 * - CONNECTED    + SIGNED_OUT/SESSION_EXPIRED  -> WAITING_FOR_SIGN_IN
 * - CONNECTED    + UNKNOWN/CHECKING            -> INITIALIZING
 * - CONNECTED    + SIGNED_IN + UNAVAILABLE     -> WAITING_FOR_MODEL
 * - CONNECTED    + SIGNED_IN + UNKNOWN         -> INITIALIZING
 * - CONNECTED    + SIGNED_IN + AVAILABLE       -> BUSY (if active) | SLEEPING (if sleeping) | READY
 */
export function deriveEmployeeStatus(input: DeriveEmployeeStatusInput): {
  status: DerivedEmployeeStatus;
  reason: string;
} {
  if (input.browserStatus === 'DISCONNECTED') {
    return {
      status: 'OFFLINE',
      reason: input.statusReason || 'Browser is disconnected'
    };
  }
  if (input.browserStatus === 'ERROR') {
    return {
      status: 'ERROR',
      reason: input.lastError || input.statusReason || 'Browser connection error'
    };
  }
  if (input.browserStatus === 'STARTING') {
    return {
      status: 'INITIALIZING',
      reason: input.statusReason || 'Starting Chrome browser...'
    };
  }

  // Browser is CONNECTED
  if (input.authStatus === 'ERROR') {
    return {
      status: 'ERROR',
      reason: input.lastError || input.statusReason || 'Account authentication check failed'
    };
  }
  if (input.authStatus === 'SIGNED_OUT' || input.authStatus === 'SESSION_EXPIRED') {
    return {
      status: 'WAITING_FOR_SIGN_IN',
      reason:
        input.statusReason ||
        (input.authStatus === 'SESSION_EXPIRED'
          ? 'Session expired — please sign in again'
          : 'Browser connected — waiting for account sign-in')
    };
  }
  if (input.authStatus === 'CHECKING' || input.authStatus === 'UNKNOWN') {
    return {
      status: 'INITIALIZING',
      reason: input.statusReason || 'Checking account sign-in status...'
    };
  }

  // Browser is CONNECTED and account is SIGNED_IN
  if (input.sessionHealth === 'challenge_required') {
    return {
      status: 'WAITING_FOR_SIGN_IN',
      reason: input.statusReason || 'Human verification / challenge required in browser'
    };
  }
  if (input.sessionHealth === 'rate_limited') {
    return {
      status: 'ERROR',
      reason: input.statusReason || 'Account is temporarily rate-limited'
    };
  }
  if (input.modelAvailability === 'UNAVAILABLE') {
    return {
      status: 'WAITING_FOR_MODEL',
      reason: input.statusReason || 'Required model is unavailable for this signed-in account'
    };
  }
  if (input.modelAvailability === 'UNKNOWN') {
    return {
      status: 'INITIALIZING',
      reason: input.statusReason || 'Verifying model availability...'
    };
  }

  if (input.isBusy) {
    return {
      status: 'BUSY',
      reason: input.statusReason || 'Processing active task'
    };
  }
  if (input.isSleeping) {
    return {
      status: 'SLEEPING',
      reason: input.statusReason || 'Ready — sleeping until next task'
    };
  }
  return {
    status: 'READY',
    reason: input.statusReason || 'All requirements satisfied'
  };
}

/**
 * Single authoritative per-account status store keyed strictly by accountId.
 * Guarantees strict isolation between Gemini accounts sharing port :9223 and
 * isolated ChatGPT accounts on port :9226.
 */
export class AccountStatusStore {
  private readonly states = new Map<string, AccountRuntimeStatus>();

  public ensureAccount(params: {
    accountId: string;
    provider: 'gemini' | 'chatgpt';
    debugPort: number;
    googleAccountIndex?: number;
    sharedBrowser?: boolean;
  }): AccountRuntimeStatus {
    const existing = this.states.get(params.accountId);
    if (existing) {
      if (existing.debugPort !== params.debugPort || existing.provider !== params.provider) {
        const updated: AccountRuntimeStatus = {
          ...existing,
          provider: params.provider,
          debugPort: params.debugPort,
          ...(typeof params.googleAccountIndex === 'number'
            ? { googleAccountIndex: params.googleAccountIndex }
            : {}),
          sharedBrowser:
            params.sharedBrowser !== undefined ? params.sharedBrowser : existing.sharedBrowser
        };
        this.states.set(params.accountId, updated);
        return updated;
      }
      return existing;
    }
    const initial = createInitialAccountRuntimeStatus(params);
    this.states.set(params.accountId, initial);
    return initial;
  }

  public get(accountId: string): AccountRuntimeStatus | null {
    const state = this.states.get(accountId);
    return state ? { ...state, availableModels: [...state.availableModels] } : null;
  }

  public getAll(): Record<string, AccountRuntimeStatus> {
    const out: Record<string, AccountRuntimeStatus> = {};
    for (const [id, st] of this.states.entries()) {
      out[id] = { ...st, availableModels: [...st.availableModels] };
    }
    return out;
  }

  public remove(accountId: string): void {
    this.states.delete(accountId);
  }

  public updateBrowser(
    accountId: string,
    patch: BrowserLifecyclePatch,
    defaults?: { provider: 'gemini' | 'chatgpt'; debugPort: number; googleAccountIndex?: number; sharedBrowser?: boolean }
  ): AccountRuntimeStatus {
    const prev =
      this.states.get(accountId) ||
      createInitialAccountRuntimeStatus({
        accountId,
        provider: patch.provider || defaults?.provider || 'gemini',
        debugPort: patch.debugPort || defaults?.debugPort || 9223,
        googleAccountIndex: patch.googleAccountIndex ?? defaults?.googleAccountIndex,
        sharedBrowser: patch.sharedBrowser ?? defaults?.sharedBrowser
      });
    const next = applyBrowserLifecycleUpdate(prev, patch);
    this.states.set(accountId, next);
    return { ...next, availableModels: [...next.availableModels] };
  }

  public updateAuth(
    accountId: string,
    patch: AccountAuthPatch,
    defaults?: { provider: 'gemini' | 'chatgpt'; debugPort: number; googleAccountIndex?: number; sharedBrowser?: boolean }
  ): AccountRuntimeStatus {
    const prev =
      this.states.get(accountId) ||
      createInitialAccountRuntimeStatus({
        accountId,
        provider: defaults?.provider || 'gemini',
        debugPort: defaults?.debugPort || 9223,
        googleAccountIndex: defaults?.googleAccountIndex,
        sharedBrowser: defaults?.sharedBrowser
      });
    const next = applyAccountAuthUpdate(prev, patch);
    this.states.set(accountId, next);
    return { ...next, availableModels: [...next.availableModels] };
  }

  public updateModel(
    accountId: string,
    patch: ModelVerificationPatch,
    defaults?: { provider: 'gemini' | 'chatgpt'; debugPort: number; googleAccountIndex?: number; sharedBrowser?: boolean }
  ): AccountRuntimeStatus {
    const prev =
      this.states.get(accountId) ||
      createInitialAccountRuntimeStatus({
        accountId,
        provider: defaults?.provider || 'gemini',
        debugPort: defaults?.debugPort || 9223,
        googleAccountIndex: defaults?.googleAccountIndex,
        sharedBrowser: defaults?.sharedBrowser
      });
    const next = applyModelVerificationUpdate(prev, patch);
    this.states.set(accountId, next);
    return { ...next, availableModels: [...next.availableModels] };
  }
}
