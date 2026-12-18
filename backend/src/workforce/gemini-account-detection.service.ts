import { Injectable } from '@nestjs/common';
import { BrowserAccountSubscriptionResult, BrowserService } from '../browser/browser.service';
import { WsHubService } from '../events/ws-hub.service';
import {
  classifyModel,
  mapDiscoverySourceToVerificationSource,
  modelsMatch,
  ModelDiscoverySource,
  ModelTier,
  VerificationSource
} from './model-classifier';

export type GoogleSubscriptionPlan =
  | 'FREE'
  | 'GOOGLE_AI_PLUS'
  | 'GOOGLE_AI_PRO'
  | 'GOOGLE_AI_ULTRA'
  | 'WORKSPACE_OR_ORGANIZATION'
  | 'UNKNOWN';

export type DetectionOverallStatus =
  | 'CONNECTING'
  | 'DETECTING'
  | 'VERIFIED'
  | 'READY'
  | 'PARTIALLY_READY'
  | 'UNKNOWN'
  | 'UNAVAILABLE'
  | 'ERROR';

export type ModelVerificationState =
  | 'DISCOVERED'
  | 'LOCKED'
  | 'AVAILABLE'
  | 'SELECTABLE'
  | 'SELECTION_VERIFIED'
  | 'CURRENTLY_SELECTED'
  | 'UNAVAILABLE';

export type ReviewerMode =
  | 'VERIFIED_ADVANCED'
  | 'STANDARD_REVIEW_FALLBACK'
  | 'UNAVAILABLE';

export type DiagnosticEventType =
  | 'ACCOUNT_DETECTED'
  | 'SUBSCRIPTION_VERIFIED'
  | 'SUBSCRIPTION_UNKNOWN'
  | 'MODEL_DISCOVERY_STARTED'
  | 'MODEL_DISCOVERY_COMPLETED'
  | 'MODEL_SELECTION_STARTED'
  | 'MODEL_SELECTION_VERIFIED'
  | 'MODEL_SELECTION_FAILED'
  | 'WORKER_ASSIGNED'
  | 'WORKER_UNAVAILABLE'
  | 'ACCOUNT_SESSION_EXPIRED';

export interface DiagnosticEventRecord {
  type: DiagnosticEventType;
  accountId: string;
  timestamp: string;
  details: Record<string, any>;
}

export interface DetectedModelInfo {
  value: string;
  name: string;
  label: string;
  description?: string;
  visibleBadge?: string;
  badge?: string;
  availability: 'AVAILABLE' | 'LOCKED' | 'UNAVAILABLE';
  verificationState: ModelVerificationState;
  selectionVerified: boolean;
  tier: ModelTier;
  reviewerEligible: boolean;
  isPro: boolean;
  verificationSource: VerificationSource;
  lastVerifiedAt: string | null;
  verifiedAt: string | null;
  selected?: boolean;
}

export interface AccountDetectionInfo {
  accountId: string;
  debugPort: number | null;
  signedIn: boolean;
  sessionExpired: boolean;
  emailMasked: string | null;
  accountKey?: string | null;
  plan: GoogleSubscriptionPlan;
  planLabel: string;
  savedPlanLabel?: string;
  planVerified: boolean;
  verificationSource: 'visible_account_subscription' | 'none';
  visibleEvidence?: string | null;
  lastCheckedAt: string;
}

export interface GeminiDetectionResult {
  account: AccountDetectionInfo;
  models: {
    discovered: DetectedModelInfo[];
    verifiedSelectable: DetectedModelInfo[];
    proReviewerCandidates: DetectedModelInfo[];
  };
  capabilities: {
    standardTranslation: boolean;
    advancedReview: boolean;
    standardReviewFallbackAvailable: boolean;
  };
  recommended: {
    translatorModel: string | null;
    translatorModelName: string | null;
    reviewerModel: string | null;
    reviewerModelName: string | null;
    reviewerMode: ReviewerMode;
    reviewerReason: string | null;
  };
  source: ModelDiscoverySource;
  status: DetectionOverallStatus;
  lastCheckedAt: string;
  error?: string | null;
}

/**
 * Every probe method is strictly account-scoped so Account A's browser session
 * can NEVER leak into Account B's detection or model selection.
 */
export interface DetectionProbe {
  getAccountSubscriptionInfo: (accountId: string) => Promise<BrowserAccountSubscriptionResult>;
  getAvailableModels: (
    accountId: string,
    refresh?: boolean
  ) => Promise<{
    models: any[];
    allModels?: any[];
    currentModel: string | null;
    source: string;
    verifiedAt?: string | null;
  }>;
  switchModel?: (
    accountId: string,
    model: string
  ) => Promise<{
    success: boolean;
    verified?: boolean;
    model: string;
    observedModel?: string | null;
    observedLabel?: string | null;
    error?: string | null;
  }>;
  getSelectedModel?: (
    accountId: string
  ) => Promise<{
    found: boolean;
    rawText: string | null;
    normalizedValue: string | null;
  }>;
}

export function formatSubscriptionPlanLabel(plan: GoogleSubscriptionPlan): string {
  switch (plan) {
    case 'FREE':
      return 'Free';
    case 'GOOGLE_AI_PLUS':
      return 'Google AI Plus';
    case 'GOOGLE_AI_PRO':
      return 'Google AI Pro';
    case 'GOOGLE_AI_ULTRA':
      return 'Google AI Ultra';
    case 'WORKSPACE_OR_ORGANIZATION':
      return 'Google Workspace / Org';
    case 'UNKNOWN':
    default:
      return 'Unknown';
  }
}

@Injectable()
export class GeminiAccountDetectionService {
  private readonly lastResultsByAccount = new Map<string, GeminiDetectionResult>();
  private readonly inFlightByAccount = new Map<string, Promise<GeminiDetectionResult>>();
  private readonly diagnosticLog: DiagnosticEventRecord[] = [];
  private lastPrimaryAccountId = 'acc_primary';

  constructor(
    private readonly browserService: BrowserService,
    private readonly wsHub: WsHubService
  ) {}

  public getLastResult(accountId?: string): GeminiDetectionResult | null {
    const id = accountId || this.lastPrimaryAccountId;
    return this.lastResultsByAccount.get(id) || null;
  }

  public getAllAccountResults(): Record<string, GeminiDetectionResult> {
    const out: Record<string, GeminiDetectionResult> = {};
    for (const [k, v] of this.lastResultsByAccount.entries()) {
      out[k] = v;
    }
    return out;
  }

  public getDiagnosticEvents(limit = 100): DiagnosticEventRecord[] {
    return this.diagnosticLog.slice(-limit);
  }

  public isCurrentlyDetecting(accountId?: string): boolean {
    if (accountId) return this.inFlightByAccount.has(accountId);
    return this.inFlightByAccount.size > 0;
  }

  private emitDiagnostic(
    type: DiagnosticEventType,
    accountId: string,
    details: Record<string, any> = {},
    publish = true
  ) {
    const record: DiagnosticEventRecord = {
      type,
      accountId,
      timestamp: new Date().toISOString(),
      details
    };
    this.diagnosticLog.push(record);
    if (this.diagnosticLog.length > 250) {
      this.diagnosticLog.shift();
    }
    if (publish) {
      this.wsHub.broadcast('workforce_diagnostic', record);
    }
  }

  private getDefaultProbe(): DetectionProbe {
    return {
      getAccountSubscriptionInfo: (accountId: string) =>
        this.browserService.getAccountSubscriptionInfo(accountId),
      getAvailableModels: (accountId: string, refresh = true) =>
        this.browserService.getAvailableModelsForAccount(accountId, refresh),
      switchModel: (accountId: string, model: string) =>
        this.browserService.switchModel(model, accountId),
      getSelectedModel: (accountId: string) =>
        this.browserService.getSelectedModel(accountId)
    };
  }

  /**
   * Perform independent, account-isolated subscription detection and live model discovery.
   * Prevents concurrent detection jobs for the same accountId.
   */
  public async detect(options: {
    refresh?: boolean;
    verifySelection?: boolean;
    accountId?: string;
    autoStandardFallback?: boolean;
    explicitFallbackModel?: string | null;
    probeOverride?: DetectionProbe;
    publishEvent?: boolean;
  } = {}): Promise<GeminiDetectionResult> {
    const accountId = options.accountId || 'acc_primary';
    // Deduplicate concurrent detection calls for the same account
    const existing = this.inFlightByAccount.get(accountId);
    if (existing && !options.probeOverride) {
      return existing;
    }

    const promise = this._detectInternal(accountId, options);
    this.inFlightByAccount.set(accountId, promise);
    try {
      return await promise;
    } finally {
      this.inFlightByAccount.delete(accountId);
    }
  }

  private async _detectInternal(
    accountId: string,
    options: {
      refresh?: boolean;
      verifySelection?: boolean;
      autoStandardFallback?: boolean;
      explicitFallbackModel?: string | null;
      probeOverride?: DetectionProbe;
      publishEvent?: boolean;
    }
  ): Promise<GeminiDetectionResult> {
    const probe = options.probeOverride || this.getDefaultProbe();
    const publish = options.publishEvent !== false;
    const nowIso = new Date().toISOString();

    // PROCESS 1: Independent Google Account & Subscription Detection
    let rawAcc: BrowserAccountSubscriptionResult;
    try {
      rawAcc = await probe.getAccountSubscriptionInfo(accountId);
    } catch (err: any) {
      rawAcc = {
        accountId,
        signedIn: false,
        sessionExpired: false,
        emailMasked: null,
        accountKey: null,
        plan: 'UNKNOWN',
        planVerified: false,
        verificationSource: 'none',
        visibleEvidence: err?.message || 'Account inspection failed',
        lastCheckedAt: nowIso
      };
    }

    const account: AccountDetectionInfo = {
      accountId: rawAcc.accountId || accountId,
      debugPort: typeof rawAcc.debugPort === 'number' ? rawAcc.debugPort : null,
      signedIn: Boolean(rawAcc.signedIn),
      sessionExpired: Boolean(rawAcc.sessionExpired),
      emailMasked: rawAcc.emailMasked ?? null,
      accountKey: rawAcc.accountKey ?? null,
      plan: rawAcc.plan || 'UNKNOWN',
      planLabel: formatSubscriptionPlanLabel(rawAcc.plan || 'UNKNOWN'),
      savedPlanLabel: rawAcc.savedPlan ? formatSubscriptionPlanLabel(rawAcc.savedPlan) : undefined,
      planVerified: Boolean(rawAcc.signedIn && !rawAcc.sessionExpired && rawAcc.planVerified && rawAcc.plan && rawAcc.plan !== 'UNKNOWN'),
      verificationSource:
        rawAcc.verificationSource === 'visible_account_subscription'
          ? 'visible_account_subscription'
          : 'none',
      visibleEvidence: rawAcc.visibleEvidence ?? null,
      lastCheckedAt: rawAcc.lastCheckedAt || nowIso
    };

    if (account.sessionExpired) {
      this.emitDiagnostic('ACCOUNT_SESSION_EXPIRED', account.accountId, {
        evidence: account.visibleEvidence
      }, publish);
    } else if (account.signedIn) {
      this.emitDiagnostic('ACCOUNT_DETECTED', account.accountId, {
        emailMasked: account.emailMasked,
        plan: account.plan
      }, publish);
      if (account.planVerified && account.plan !== 'UNKNOWN') {
        this.emitDiagnostic('SUBSCRIPTION_VERIFIED', account.accountId, {
          plan: account.plan,
          planLabel: account.planLabel
        }, publish);
      } else {
        this.emitDiagnostic('SUBSCRIPTION_UNKNOWN', account.accountId, {
          evidence: account.visibleEvidence
        }, publish);
      }
    }

    if (account.sessionExpired || !account.signedIn) {
      const reason = account.sessionExpired
        ? 'Gemini browser session expired — please sign in to Google again.'
        : account.visibleEvidence || 'No signed-in Gemini browser session detected.';
      const unavailableRes: GeminiDetectionResult = {
        account,
        models: { discovered: [], verifiedSelectable: [], proReviewerCandidates: [] },
        capabilities: {
          standardTranslation: false,
          advancedReview: false,
          standardReviewFallbackAvailable: false
        },
        recommended: {
          translatorModel: null,
          translatorModelName: null,
          reviewerModel: null,
          reviewerModelName: null,
          reviewerMode: 'UNAVAILABLE',
          reviewerReason: reason
        },
        source: 'none',
        status: 'UNAVAILABLE',
        lastCheckedAt: nowIso,
        error: account.sessionExpired ? reason : null
      };
      this.lastResultsByAccount.set(account.accountId, unavailableRes);
      this.emitDiagnostic('WORKER_UNAVAILABLE', account.accountId, { reason }, publish);
      if (publish) {
        this.wsHub.broadcast('workforce_detection_updated', unavailableRes);
      }
      return unavailableRes;
    }

    // PROCESS 2: Independent Live Model Picker Discovery (strictly for this accountId)
    this.emitDiagnostic('MODEL_DISCOVERY_STARTED', account.accountId, {
      refresh: options.refresh !== false
    }, publish);

    let rawModelsRes: {
      models: any[];
      allModels?: any[];
      currentModel: string | null;
      source: string;
      verifiedAt?: string | null;
    };
    try {
      rawModelsRes = await probe.getAvailableModels(account.accountId, options.refresh !== false);
    } catch (err: any) {
      const errMsg = err?.message || 'Failed to read live Gemini model picker';
      const errRes: GeminiDetectionResult = {
        account,
        models: { discovered: [], verifiedSelectable: [], proReviewerCandidates: [] },
        capabilities: {
          standardTranslation: false,
          advancedReview: false,
          standardReviewFallbackAvailable: false
        },
        recommended: {
          translatorModel: null,
          translatorModelName: null,
          reviewerModel: null,
          reviewerModelName: null,
          reviewerMode: 'UNAVAILABLE',
          reviewerReason: errMsg
        },
        source: 'none',
        status: 'ERROR',
        lastCheckedAt: nowIso,
        error: errMsg
      };
      this.lastResultsByAccount.set(account.accountId, errRes);
      this.emitDiagnostic('WORKER_UNAVAILABLE', account.accountId, { reason: errMsg }, publish);
      if (publish) {
        this.wsHub.broadcast('workforce_detection_updated', errRes);
      }
      return errRes;
    }

    const rawSource = String(rawModelsRes?.source || 'none').toLowerCase();
    const source: ModelDiscoverySource =
      rawSource === 'live' || rawSource === 'cache' || rawSource === 'fallback'
        ? (rawSource as ModelDiscoverySource)
        : 'none';
    const isLiveOrCache = source === 'live' || source === 'cache';
    const verifiedAt = isLiveOrCache ? (rawModelsRes.verifiedAt || nowIso) : null;
    const verSource: VerificationSource = mapDiscoverySourceToVerificationSource(source);

    const sourceList =
      Array.isArray(rawModelsRes?.allModels) && rawModelsRes.allModels.length > 0
        ? rawModelsRes.allModels
        : Array.isArray(rawModelsRes?.models)
        ? rawModelsRes.models
        : [];

    const seen = new Set<string>();
    const discovered: DetectedModelInfo[] = [];

    if (isLiveOrCache) {
      for (const item of sourceList) {
        // Strictly classify model capability from explicit live badge/metadata ONLY.
        // Never promote to PRO based on account plan or model name!
        const base = classifyModel(item, { source, verifiedAt });
        if (!base.value || seen.has(base.value)) continue;
        seen.add(base.value);

        const isLocked =
          Boolean(item.locked) ||
          String(item.availability || '').toUpperCase() === 'LOCKED';
        const isExplicitUnavailable =
          String(item.availability || '').toUpperCase() === 'UNAVAILABLE';
        const availability: 'AVAILABLE' | 'LOCKED' | 'UNAVAILABLE' = isLocked
          ? 'LOCKED'
          : isExplicitUnavailable
          ? 'UNAVAILABLE'
          : 'AVAILABLE';

        const isCurrent = Boolean(
          !isLocked &&
            (item.selected ||
              (rawModelsRes.currentModel &&
                modelsMatch(rawModelsRes.currentModel, base.value, base.name)))
        );

        const isSelectionVerified = availability === 'AVAILABLE' && Boolean(item.selectionVerified || isCurrent);
        const verificationState: ModelVerificationState = isLocked
          ? 'LOCKED'
          : isExplicitUnavailable
          ? 'UNAVAILABLE'
          : isCurrent
          ? 'CURRENTLY_SELECTED'
          : isSelectionVerified
          ? 'SELECTION_VERIFIED'
          : 'AVAILABLE';

        // Subscription tier, model capability, model access, and reviewer eligibility are separate:
        // Only classify a model as advanced reviewer eligible when explicit live evidence establishes
        // PRO/advanced capability (tier === 'PRO') AND the model is unlocked/available.
        const reviewerEligible = availability === 'AVAILABLE' && base.tier === 'PRO';

        discovered.push({
          value: base.value,
          name: base.name,
          label: base.label,
          description: base.description,
          visibleBadge: item.visibleBadge || base.badge,
          badge: base.badge,
          availability,
          verificationState,
          selectionVerified: isSelectionVerified,
          tier: base.value === 'auto' && base.tier === 'UNKNOWN' ? 'STANDARD' : base.tier,
          reviewerEligible,
          isPro: base.tier === 'PRO',
          verificationSource: verSource,
          lastVerifiedAt: verifiedAt,
          verifiedAt,
          selected: isCurrent
        });
      }
    }

    this.emitDiagnostic('MODEL_DISCOVERY_COMPLETED', account.accountId, {
      source,
      discoveredCount: discovered.length,
      availableCount: discovered.filter((m) => m.availability === 'AVAILABLE').length,
      lockedCount: discovered.filter((m) => m.availability === 'LOCKED').length
    }, publish);

    let verifiedSelectable = discovered.filter((m) => m.availability === 'AVAILABLE');
    let proReviewerCandidates = verifiedSelectable.filter((m) => m.reviewerEligible);

    // Optional safe selection verification: switch -> read back -> compare exact match
    if (options.verifySelection && probe.switchModel && proReviewerCandidates.length > 0) {
      const candidate = proReviewerCandidates[0];
      if (!candidate.selectionVerified) {
        this.emitDiagnostic('MODEL_SELECTION_STARTED', account.accountId, {
          requestedModel: candidate.value
        }, publish);
        try {
          const sw = await probe.switchModel(account.accountId, candidate.value);
          let observedModel = sw?.observedModel || sw?.model || null;
          let observedLabel = sw?.observedLabel || null;
          let readBackOk = Boolean(
            sw && sw.success && sw.verified === true && modelsMatch(candidate.value, observedModel, observedLabel)
          );

          if (sw?.success && typeof probe.getSelectedModel === 'function') {
            const after = await probe.getSelectedModel(account.accountId);
            observedModel = after?.normalizedValue || observedModel;
            observedLabel = after?.rawText || observedLabel;
            readBackOk = Boolean(after?.found && modelsMatch(candidate.value, after.normalizedValue, after.rawText));
          }

          if (readBackOk) {
            candidate.selectionVerified = true;
            candidate.verificationState = 'SELECTION_VERIFIED';
            this.emitDiagnostic('MODEL_SELECTION_VERIFIED', account.accountId, {
              requestedModel: candidate.value,
              observedModel
            }, publish);
          } else {
            candidate.selectionVerified = false;
            candidate.availability = 'UNAVAILABLE';
            candidate.verificationState = 'UNAVAILABLE';
            candidate.reviewerEligible = false;
            proReviewerCandidates = proReviewerCandidates.filter((m) => m.value !== candidate.value);
            verifiedSelectable = verifiedSelectable.filter((m) => m.value !== candidate.value);
            this.emitDiagnostic('MODEL_SELECTION_FAILED', account.accountId, {
              requestedModel: candidate.value,
              observedModel,
              error: sw?.error || 'Observed model did not match requested model'
            }, publish);
          }
        } catch (err: any) {
          candidate.selectionVerified = false;
          candidate.availability = 'UNAVAILABLE';
          candidate.verificationState = 'UNAVAILABLE';
          candidate.reviewerEligible = false;
          proReviewerCandidates = proReviewerCandidates.filter((m) => m.value !== candidate.value);
          verifiedSelectable = verifiedSelectable.filter((m) => m.value !== candidate.value);
          this.emitDiagnostic('MODEL_SELECTION_FAILED', account.accountId, {
            requestedModel: candidate.value,
            error: err?.message || 'Switch threw an error'
          }, publish);
        }
      }
    }

    // Automatic Translator assignment (never blocked by UNKNOWN subscription)
    const reviewerValues = new Set(proReviewerCandidates.map((m) => m.value));
    const translatorModelObj =
      verifiedSelectable.find((m) => m.value === 'auto') ||
      verifiedSelectable.find((m) => !reviewerValues.has(m.value) && m.tier === 'STANDARD') ||
      verifiedSelectable.find((m) => !reviewerValues.has(m.value)) ||
      verifiedSelectable[0] ||
      null;

    // Automatic Reviewer assignment (strictly requires verified reviewerEligible candidate)
    let reviewerModelObj: DetectedModelInfo | null = null;
    let reviewerMode: ReviewerMode = 'UNAVAILABLE';
    let reviewerReason: string | null = null;

    const matchedExplicitFallback = options.explicitFallbackModel
      ? verifiedSelectable.find((m) => modelsMatch(options.explicitFallbackModel, m.value, m.name)) || null
      : null;

    if (proReviewerCandidates.length > 0) {
      reviewerModelObj = proReviewerCandidates[0];
      reviewerMode = 'VERIFIED_ADVANCED';
      this.emitDiagnostic('WORKER_ASSIGNED', account.accountId, {
        worker: 'gemini_pro_reviewer',
        model: reviewerModelObj.value,
        mode: reviewerMode
      }, publish);
    } else if (matchedExplicitFallback) {
      reviewerModelObj = matchedExplicitFallback;
      reviewerMode = 'STANDARD_REVIEW_FALLBACK';
      reviewerReason = `Explicit Standard Review Fallback selected (${reviewerModelObj.name}) — not verified as an explicit PRO-badged model.`;
      this.emitDiagnostic('WORKER_ASSIGNED', account.accountId, {
        worker: 'gemini_pro_reviewer',
        model: reviewerModelObj.value,
        mode: reviewerMode
      }, publish);
    } else if (options.autoStandardFallback && verifiedSelectable.length > 0) {
      reviewerModelObj =
        verifiedSelectable.find((m) => !translatorModelObj || m.value !== translatorModelObj.value) ||
        verifiedSelectable[0];
      reviewerMode = 'STANDARD_REVIEW_FALLBACK';
      reviewerReason = `No verified advanced reviewer model available for ${account.planLabel} account; using STANDARD REVIEW FALLBACK (${reviewerModelObj.name}).`;
      this.emitDiagnostic('WORKER_ASSIGNED', account.accountId, {
        worker: 'gemini_pro_reviewer',
        model: reviewerModelObj.value,
        mode: reviewerMode
      }, publish);
    } else {
      reviewerModelObj = null;
      reviewerMode = 'UNAVAILABLE';
      reviewerReason =
        verifiedSelectable.length === 0
          ? 'No selectable Gemini models found in the connected browser.'
          : `No independently verified advanced reviewer model available (Account plan: ${account.planLabel}${
              account.planVerified ? ', verified' : ', unverified'
            }; selectable models: ${verifiedSelectable.map((m) => `${m.name} [${m.tier}]`).join(', ')}).`;
      this.emitDiagnostic('WORKER_UNAVAILABLE', account.accountId, {
        worker: 'gemini_pro_reviewer',
        reason: reviewerReason
      }, publish);
    }

    if (translatorModelObj) {
      this.emitDiagnostic('WORKER_ASSIGNED', account.accountId, {
        worker: 'gemini_translator',
        model: translatorModelObj.value
      }, publish);
    }

    const standardTranslation = Boolean(translatorModelObj);
    const advancedReview = reviewerMode === 'VERIFIED_ADVANCED';
    const standardReviewFallbackAvailable = !advancedReview && verifiedSelectable.length > 0;

    const status: DetectionOverallStatus =
      standardTranslation && advancedReview
        ? 'READY'
        : standardTranslation
        ? 'PARTIALLY_READY'
        : 'UNAVAILABLE';

    const result: GeminiDetectionResult = {
      account,
      models: {
        discovered,
        verifiedSelectable,
        proReviewerCandidates
      },
      capabilities: {
        standardTranslation,
        advancedReview,
        standardReviewFallbackAvailable
      },
      recommended: {
        translatorModel: translatorModelObj ? translatorModelObj.value : null,
        translatorModelName: translatorModelObj ? translatorModelObj.name : null,
        reviewerModel: reviewerModelObj ? reviewerModelObj.value : null,
        reviewerModelName: reviewerModelObj ? reviewerModelObj.name : null,
        reviewerMode,
        reviewerReason
      },
      source,
      status,
      lastCheckedAt: nowIso,
      error: null
    };

    this.lastResultsByAccount.set(account.accountId, result);
    if (publish) {
      this.wsHub.broadcast('workforce_detection_updated', result);
    }
    return result;
  }

  public hasStateChanged(prev: GeminiDetectionResult | null, next: GeminiDetectionResult): boolean {
    if (!prev) return true;
    if (prev.account.accountId !== next.account.accountId) return true;
    if (prev.account.accountKey !== next.account.accountKey) return true;
    if (prev.account.plan !== next.account.plan) return true;
    if (prev.account.signedIn !== next.account.signedIn) return true;
    if (prev.status !== next.status) return true;
    const prevModels = prev.models.verifiedSelectable.map((m) => `${m.value}:${m.tier}`).join(',');
    const nextModels = next.models.verifiedSelectable.map((m) => `${m.value}:${m.tier}`).join(',');
    return prevModels !== nextModels;
  }
}
