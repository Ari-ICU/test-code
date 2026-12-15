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

export type ReviewerMode =
  | 'VERIFIED_ADVANCED'
  | 'STANDARD_REVIEW_FALLBACK'
  | 'UNAVAILABLE';

export interface DetectedModelInfo {
  value: string;
  name: string;
  label: string;
  description?: string;
  visibleBadge?: string;
  badge?: string;
  availability: 'AVAILABLE' | 'LOCKED' | 'UNAVAILABLE';
  selectionVerified: boolean;
  tier: ModelTier;
  isPro: boolean;
  verificationSource: VerificationSource;
  lastVerifiedAt: string | null;
  verifiedAt: string | null;
  selected?: boolean;
}

export interface AccountDetectionInfo {
  accountId: string;
  signedIn: boolean;
  sessionExpired: boolean;
  emailMasked: string | null;
  accountKey?: string | null;
  plan: GoogleSubscriptionPlan;
  planLabel: string;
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

export interface DetectionProbe {
  getAccountSubscriptionInfo: (accountId?: string) => Promise<BrowserAccountSubscriptionResult>;
  getAvailableModels: (refresh?: boolean) => Promise<{
    models: any[];
    allModels?: any[];
    currentModel: string | null;
    source: string;
    verifiedAt?: string | null;
  }>;
  switchModel?: (
    model: string,
    accountId?: string
  ) => Promise<{
    success: boolean;
    verified?: boolean;
    model: string;
    observedModel?: string | null;
    observedLabel?: string | null;
    error?: string | null;
  }>;
}

const PAID_SUBSCRIPTION_PLANS = new Set<GoogleSubscriptionPlan>([
  'GOOGLE_AI_PLUS',
  'GOOGLE_AI_PRO',
  'GOOGLE_AI_ULTRA',
  'WORKSPACE_OR_ORGANIZATION'
]);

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
  private lastResult: GeminiDetectionResult | null = null;
  private isDetecting = false;

  constructor(
    private readonly browserService: BrowserService,
    private readonly wsHub: WsHubService
  ) {}

  public getLastResult(): GeminiDetectionResult | null {
    return this.lastResult;
  }

  public isCurrentlyDetecting(): boolean {
    return this.isDetecting;
  }

  private getDefaultProbe(): DetectionProbe {
    return {
      getAccountSubscriptionInfo: (accountId = 'acc_primary') =>
        this.browserService.getAccountSubscriptionInfo(accountId),
      getAvailableModels: (refresh = true) => this.browserService.getAvailableModels(refresh),
      switchModel: (model: string, accountId = 'acc_primary') =>
        this.browserService.switchModel(model, accountId)
    };
  }

  /**
   * Perform independent account subscription detection and live model discovery,
   * then classify capabilities and automatically recommend Translator & Reviewer models.
   */
  public async detect(options: {
    refresh?: boolean;
    verifySelection?: boolean;
    accountId?: string;
    autoStandardFallback?: boolean;
    probeOverride?: DetectionProbe;
    publishEvent?: boolean;
  } = {}): Promise<GeminiDetectionResult> {
    const probe = options.probeOverride || this.getDefaultProbe();
    const accountId = options.accountId || 'acc_primary';
    const nowIso = new Date().toISOString();
    this.isDetecting = true;

    try {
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
        signedIn: Boolean(rawAcc.signedIn),
        sessionExpired: Boolean(rawAcc.sessionExpired),
        emailMasked: rawAcc.emailMasked ?? null,
        accountKey: rawAcc.accountKey ?? null,
        plan: rawAcc.plan || 'UNKNOWN',
        planLabel: formatSubscriptionPlanLabel(rawAcc.plan || 'UNKNOWN'),
        planVerified: Boolean(rawAcc.planVerified),
        verificationSource:
          rawAcc.verificationSource === 'visible_account_subscription'
            ? 'visible_account_subscription'
            : 'none',
        visibleEvidence: rawAcc.visibleEvidence ?? null,
        lastCheckedAt: rawAcc.lastCheckedAt || nowIso
      };

      // If session expired or not signed in, return UNAVAILABLE without fabricating models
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
        this.lastResult = unavailableRes;
        if (options.publishEvent !== false) {
          this.wsHub.broadcast('workforce_detection_updated', unavailableRes);
        }
        return unavailableRes;
      }

      // PROCESS 2: Independent Live Model Picker Discovery
      let rawModelsRes: {
        models: any[];
        allModels?: any[];
        currentModel: string | null;
        source: string;
        verifiedAt?: string | null;
      };
      try {
        rawModelsRes = await probe.getAvailableModels(options.refresh !== false);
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
        this.lastResult = errRes;
        if (options.publishEvent !== false) {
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
            item.selected ||
              (rawModelsRes.currentModel &&
                modelsMatch(rawModelsRes.currentModel, base.value, base.name))
          );

          discovered.push({
            value: base.value,
            name: base.name,
            label: base.label,
            description: base.description,
            visibleBadge: item.visibleBadge || base.badge,
            badge: base.badge,
            availability,
            selectionVerified: availability === 'AVAILABLE' && Boolean(item.selectionVerified || isCurrent),
            tier: base.tier,
            isPro: base.isPro,
            verificationSource: verSource,
            lastVerifiedAt: verifiedAt,
            verifiedAt,
            selected: isCurrent
          });
        }
      }

      // Build selectable list (only unlocked AVAILABLE models)
      let verifiedSelectable = discovered.filter((m) => m.availability === 'AVAILABLE');

      // Identify advanced reviewer candidates independently from model name guesses:
      // 1. Any selectable model with an explicit live PRO badge (tier === 'PRO')
      // 2. OR when account plan is independently verified as a paid tier (Pro/Ultra/Plus/Workspace)
      //    AND the live picker unlocks non-auto models beyond Auto -> highest unlocked non-auto model
      const explicitProSelectable = verifiedSelectable.filter((m) => m.tier === 'PRO');
      const nonAutoSelectable = verifiedSelectable.filter((m) => m.value !== 'auto');

      let proReviewerCandidates: DetectedModelInfo[] = [...explicitProSelectable];
      if (
        proReviewerCandidates.length === 0 &&
        account.planVerified &&
        PAID_SUBSCRIPTION_PLANS.has(account.plan) &&
        nonAutoSelectable.length > 0
      ) {
        // Highest-capability unlocked model on the verified paid account (no hardcoded model name!)
        const topUnlocked = nonAutoSelectable[nonAutoSelectable.length - 1];
        // Mark its tier as PRO only because both account plan AND unlocked picker access are verified
        // (never classify an account as Ultra from this!)
        topUnlocked.tier = 'PRO';
        topUnlocked.isPro = true;
        proReviewerCandidates = [topUnlocked];
      }

      // Optional safe selection probe for reviewer candidate when requested
      if (options.verifySelection && probe.switchModel && proReviewerCandidates.length > 0) {
        const candidate = proReviewerCandidates[0];
        if (!candidate.selectionVerified) {
          try {
            const sw = await probe.switchModel(candidate.value, account.accountId);
            const swOk = Boolean(
              sw &&
                sw.success &&
                (sw.verified !== false) &&
                modelsMatch(candidate.value, sw.observedModel || sw.model, sw.observedLabel)
            );
            if (swOk) {
              candidate.selectionVerified = true;
            } else {
              candidate.selectionVerified = false;
              candidate.availability = 'UNAVAILABLE';
              proReviewerCandidates = proReviewerCandidates.filter((m) => m.value !== candidate.value);
              verifiedSelectable = verifiedSelectable.filter((m) => m.value !== candidate.value);
            }
          } catch (_) {
            candidate.selectionVerified = false;
            candidate.availability = 'UNAVAILABLE';
            proReviewerCandidates = proReviewerCandidates.filter((m) => m.value !== candidate.value);
            verifiedSelectable = verifiedSelectable.filter((m) => m.value !== candidate.value);
          }
        }
      }

      // Automatically select the best fast/stable model for Translator
      // Never block translation just because account.plan === 'UNKNOWN'!
      const reviewerValues = new Set(proReviewerCandidates.map((m) => m.value));
      const translatorModelObj =
        verifiedSelectable.find((m) => m.value === 'auto') ||
        verifiedSelectable.find((m) => !reviewerValues.has(m.value) && m.tier === 'STANDARD') ||
        verifiedSelectable.find((m) => !reviewerValues.has(m.value)) ||
        verifiedSelectable[0] ||
        null;

      if (translatorModelObj && translatorModelObj.value === 'auto' && translatorModelObj.tier === 'UNKNOWN') {
        translatorModelObj.tier = 'STANDARD';
      }

      // Automatically configure Reviewer
      let reviewerModelObj: DetectedModelInfo | null = null;
      let reviewerMode: ReviewerMode = 'UNAVAILABLE';
      let reviewerReason: string | null = null;

      if (proReviewerCandidates.length > 0) {
        reviewerModelObj = proReviewerCandidates[0];
        reviewerMode = 'VERIFIED_ADVANCED';
      } else if (options.autoStandardFallback && verifiedSelectable.length > 0) {
        // Prefer a different selectable model than translator if available, otherwise translator's model
        reviewerModelObj =
          verifiedSelectable.find((m) => !translatorModelObj || m.value !== translatorModelObj.value) ||
          verifiedSelectable[0];
        reviewerMode = 'STANDARD_REVIEW_FALLBACK';
        reviewerReason = `No verified advanced Pro reviewer model available for ${account.planLabel} account; using STANDARD REVIEW FALLBACK (${reviewerModelObj.name}).`;
      } else {
        reviewerModelObj = null;
        reviewerMode = 'UNAVAILABLE';
        reviewerReason =
          verifiedSelectable.length === 0
            ? 'No selectable Gemini models found in the connected browser.'
            : `No verified advanced reviewer model available (Account plan: ${account.planLabel}${
                account.planVerified ? ', verified' : ', unverified'
              }; selectable models: ${verifiedSelectable.map((m) => m.name).join(', ')}).`;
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

      this.lastResult = result;
      if (options.publishEvent !== false) {
        this.wsHub.broadcast('workforce_detection_updated', result);
      }
      return result;
    } finally {
      this.isDetecting = false;
    }
  }

  public hasStateChanged(prev: GeminiDetectionResult | null, next: GeminiDetectionResult): boolean {
    if (!prev) return true;
    if (prev.account.accountKey !== next.account.accountKey) return true;
    if (prev.account.plan !== next.account.plan) return true;
    if (prev.account.signedIn !== next.account.signedIn) return true;
    if (prev.status !== next.status) return true;
    const prevModels = prev.models.verifiedSelectable.map((m) => `${m.value}:${m.tier}`).join(',');
    const nextModels = next.models.verifiedSelectable.map((m) => `${m.value}:${m.tier}`).join(',');
    return prevModels !== nextModels;
  }
}
