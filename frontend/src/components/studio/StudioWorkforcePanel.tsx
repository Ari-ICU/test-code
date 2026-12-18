'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Layers,
  Play,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Square,
  X
} from 'lucide-react';
import { Progress } from '@/components/ui/progress';

export type BrowserConnectionState = 'STARTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
export type AccountAuthState =
  | 'UNKNOWN'
  | 'CHECKING'
  | 'SIGNED_IN'
  | 'SIGNED_OUT'
  | 'SESSION_EXPIRED'
  | 'ERROR';
export type SubscriptionType = 'FREE' | 'PRO' | 'PLUS' | 'ULTRA' | 'WORKSPACE' | 'UNKNOWN';
export type SubscriptionVerificationState = 'VERIFIED' | 'UNVERIFIED' | 'CHECKING' | 'FAILED';
export type ModelAvailabilityState = 'AVAILABLE' | 'UNAVAILABLE' | 'UNKNOWN';
export type DerivedEmployeeStatus =
  | 'INITIALIZING'
  | 'SLEEPING'
  | 'READY'
  | 'BUSY'
  | 'WAITING_FOR_SIGN_IN'
  | 'WAITING_FOR_MODEL'
  | 'OFFLINE'
  | 'ERROR';

export interface AccountRuntimeStatusData {
  accountId: string;
  provider: 'gemini' | 'chatgpt';
  debugPort: number;
  googleAccountIndex?: number;
  sharedBrowser: boolean;
  browserStatus: BrowserConnectionState;
  browserMessage?: string | null;
  authStatus: AccountAuthState;
  emailMasked: string | null;
  subscriptionType: SubscriptionType;
  subscriptionPlan: string;
  subscriptionLabel: string;
  subscriptionVerification: SubscriptionVerificationState;
  modelAvailability: ModelAvailabilityState;
  selectedModel: string | null;
  selectedModelName: string | null;
  selectedModelLabel: string | null;
  modelVerified: boolean;
  modelDetectionStatus: string;
  sessionHealth: string;
  lastError: string | null;
  statusReason: string | null;
}

export type EmployeeStatus =
  | 'IDLE'
  | 'CONNECTING'
  | 'WORKING'
  | 'REVIEWING'
  | 'COMPLETED'
  | 'ERROR'
  | 'PAUSED'
  | 'WAITING'
  | 'UNAVAILABLE';

export type ModelTier = 'PRO' | 'STANDARD' | 'UNKNOWN';
export type VerificationSource = 'LIVE' | 'CACHE' | 'UNVERIFIED';

export interface EmployeeCardData {
  workerId: 'gemini_translator' | 'gemini_pro_reviewer' | 'chatgpt_reviewer';
  name: string;
  role: string;
  configuredModel: string;
  actualModel: string | null;
  actualModelName?: string | null;
  modelTier?: ModelTier;
  verificationSource?: VerificationSource;
  verifiedAt?: string | null;
  isExplicitFallback?: boolean;
  requestedModel?: string | null;
  observedModel?: string | null;
  configWarning?: string | null;
  connectionStatus: 'connected' | 'disconnected' | 'unavailable';
  status: EmployeeStatus;
  currentTask: string | null;
  currentJobId: string | null;
  currentBatchIndex: number | null;
  totalBatches: number;
  progress: number;
  completedCount: number;
  failedCount: number;
  approvedLines: number;
  rejectedLines: number;
  correctedLines: number;
  timestampIssuesFound: number;
  lastActivity: string | null;
  lastError: string | null;
  unavailableReason: string | null;
  sessionHealth?: string;
  modelDetectionStatus?: string;
  retryCount?: number;
  browserStatus?: BrowserConnectionState;
  authStatus?: AccountAuthState;
  subscriptionType?: SubscriptionType;
  subscriptionVerification?: SubscriptionVerificationState;
  modelAvailability?: ModelAvailabilityState;
  derivedStatus?: DerivedEmployeeStatus;
  statusReason?: string | null;
}

export interface DiscoveredModelOption {
  value: string;
  label: string;
  name: string;
  description?: string;
  badge?: string;
  tier?: ModelTier;
  isPro?: boolean;
  verificationSource?: VerificationSource;
  verifiedAt?: string | null;
}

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

export interface DetectionSnapshotData {
  account: {
    accountId: string;
    debugPort?: number | null;
    signedIn: boolean;
    sessionExpired: boolean;
    emailMasked: string | null;
    plan: GoogleSubscriptionPlan;
    planLabel: string;
    savedPlanLabel?: string;
    planVerified: boolean;
    verificationSource: 'visible_account_subscription' | 'none';
    visibleEvidence?: string | null;
    lastCheckedAt: string;
  };
  models: {
    discovered: Array<
      DiscoveredModelOption & {
        visibleBadge?: string;
        availability: 'AVAILABLE' | 'LOCKED' | 'UNAVAILABLE';
        verificationState?:
          | 'DISCOVERED'
          | 'LOCKED'
          | 'AVAILABLE'
          | 'SELECTABLE'
          | 'SELECTION_VERIFIED'
          | 'CURRENTLY_SELECTED'
          | 'UNAVAILABLE';
        selectionVerified: boolean;
        reviewerEligible?: boolean;
        lastVerifiedAt?: string | null;
      }
    >;
    verifiedSelectable: Array<
      DiscoveredModelOption & {
        availability: 'AVAILABLE' | 'LOCKED' | 'UNAVAILABLE';
        selectionVerified: boolean;
      }
    >;
    proReviewerCandidates: Array<
      DiscoveredModelOption & {
        availability: 'AVAILABLE' | 'LOCKED' | 'UNAVAILABLE';
        selectionVerified: boolean;
      }
    >;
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
    reviewerMode: 'VERIFIED_ADVANCED' | 'STANDARD_REVIEW_FALLBACK' | 'UNAVAILABLE';
    reviewerReason: string | null;
  };
  source: string;
  status: DetectionOverallStatus;
  lastCheckedAt: string;
  error?: string | null;
}

export interface TranslatorPoolMemberData {
  accountId: string;
  workerName: string;
  emailMasked: string;
  debugPort: number;
  plan: string;
  planLabel: string;
  planVerified: boolean;
  actualModel: string | null;
  actualModelName: string | null;
  modelTier: ModelTier;
  verificationSource: VerificationSource;
  connectionStatus: 'connected' | 'disconnected' | 'unavailable';
  status: EmployeeStatus;
  currentTask: string | null;
  currentBatchIndex: number | null;
  totalBatches: number;
  progress: number;
  completedCount: number;
  failedCount: number;
  lastActivity: string | null;
  lastError: string | null;
  googleAccountIndex?: number;
  browserStatus?: BrowserConnectionState;
  authStatus?: AccountAuthState;
  subscriptionType?: SubscriptionType;
  subscriptionVerification?: SubscriptionVerificationState;
  modelAvailability?: ModelAvailabilityState;
  derivedStatus?: DerivedEmployeeStatus;
  statusReason?: string | null;
}

export interface WorkforceSnapshotData {
  employees: {
    gemini_translator: EmployeeCardData;
    gemini_pro_reviewer: EmployeeCardData;
    chatgpt_reviewer?: EmployeeCardData;
  };
  translatorWorkers?: TranslatorPoolMemberData[];
  chatgptReviewers?: Array<{
    accountId: string;
    emailMasked: string;
    debugPort: number;
    status: string;
    ready: boolean;
    plan?: string;
    planLabel?: string;
    planVerified?: boolean;
    selectedModel?: string | null;
    selectedModelLabel?: string | null;
    modelVerified?: boolean;
    modelDetectionStatus?: string;
    sessionHealth?: string;
    browserStatus?: BrowserConnectionState;
    authStatus?: AccountAuthState;
    subscriptionType?: SubscriptionType;
    subscriptionVerification?: SubscriptionVerificationState;
    modelAvailability?: ModelAvailabilityState;
    derivedStatus?: DerivedEmployeeStatus;
    statusReason?: string | null;
  }>;
  accountStatuses?: Record<string, AccountRuntimeStatusData>;
  modelConfig: {
    translatorModel: string;
    reviewerModel: string;
    explicitFallbackModel: string | null;
    explicitFallbackSelectedByUser?: boolean;
    explicitFallbackSelectedAt?: string | null;
  };
  discoveredModels: DiscoveredModelOption[];
  fallbackSuggestions?: DiscoveredModelOption[];
  modelDiscoverySource: 'live' | 'cache' | 'fallback' | 'none' | string;
  lastVerifiedAt?: string | null;
  configWarnings?: string[];
  detection?: DetectionSnapshotData | null;
  activeJobId: string | null;
  jobs: Record<
    string,
    {
      jobId: string;
      fileName: string;
      approvalStatus: string;
      workflowStage?:string;
      warnings?:string[];
      linguisticEstimates?: Record<string,Record<string,number>>;
      startedAt?:string;
      updatedAt?:string;
      stageStates?:Record<string,{status:string}>;
      batches: Array<{
        batchIndex: number;
        totalBatches: number;
        startCueIndex: number;
        endCueIndex: number;
        stage: string;
        translatedCount: number;
        approvedCount: number;
        rejectedCount: number;
        correctedCount: number;
        timestampIssuesCount: number;
        lastError: string | null;
      }>;
      translationFindings: Array<{
        id: string;
        cueIndex: number;
        severity: string;
        category: string;
        message: string;
        originalChinese: string;
        originalKhmer: string;
        subtitleId?:number;
        confidence?:number;
        errorCategory?:string;
        humanApproved?:boolean;
        reverted?:boolean;
        suggestedKhmer?: string;
        applied: boolean;
      }>;
      timestampIssues: Array<{
        cueIndex: number;
        severity: string;
        type: string;
        message: string;
        startMs: number;
        endMs: number;
      }>;
      timestampProposals: Array<{
        id: string;
        cueIndex: number;
        originalStartMs: number;
        originalEndMs: number;
        proposedStartMs: number;
        proposedEndMs: number;
        reason: string;
        evidence: string;
        status: 'proposed' | 'accepted' | 'rejected';
        validationError?: string;
      }>;
    }
  >;
  activityLog: Array<{
    id: string;
    timestamp: string;
    event: string;
    workerId: string;
    role: string;
    model: string | null;
    status: string;
    message: string;
  }>;
}

/**
 * Visual states per spec:
 * - Green: connected and verified
 * - Blue: working
 * - Purple: verified Pro reviewer
 * - Amber: fallback or unverified
 * - Red: unavailable or error
 * - Gray: idle
 */
export function normalizeClientModelSlug(raw: string | null | undefined): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Match a saved model identifier (e.g. "4-neon" or "Neon") against discovered live model options
 * using the same canonical normalization and short-name rules as the backend classifier.
 */
export function resolveMatchedModelValue(
  savedValue: string | null | undefined,
  options: DiscoveredModelOption[]
): string {
  const reqNorm = normalizeClientModelSlug(savedValue);
  if (!reqNorm || !Array.isArray(options) || options.length === 0) return '';

  const stripThinking = (s: string) => s.replace(/-(?:low|medium|high|minimal)$/, '');
  const stripVersion = (s: string) => s.replace(/^\d+(?:\.\d+)?-/, '');
  const hasVersion = (s: string) => /^\d+(?:\.\d+)?-/.test(s);
  const reqBase = stripThinking(reqNorm);

  const matchesCandidate = (cand: string | null | undefined): boolean => {
    const obsNorm = normalizeClientModelSlug(cand);
    if (!obsNorm) return false;
    const obsBase = stripThinking(obsNorm);
    if (obsNorm === reqNorm || obsBase === reqBase) return true;
    if (hasVersion(reqBase) !== hasVersion(obsBase)) {
      const rShort = stripVersion(reqBase);
      const oShort = stripVersion(obsBase);
      if (rShort.length >= 3 && rShort === oShort) return true;
    }
    return false;
  };

  const exact = options.find((m) => m.value === savedValue || normalizeClientModelSlug(m.value) === reqNorm);
  if (exact) return exact.value;
  const fuzzy = options.find((m) => matchesCandidate(m.value) || matchesCandidate(m.name));
  return fuzzy ? fuzzy.value : '';
}

export function formatModelOptionLabel(
  m: DiscoveredModelOption,
  opts?: { suffix?: string }
): string {
  const desc = m.description ? ` — ${m.description}` : '';
  const suffix = opts?.suffix ? ` (${opts.suffix})` : m.tier && m.tier !== 'UNKNOWN' ? ` (${m.tier})` : '';
  return `${m.name}${desc}${suffix}`;
}

export function getStatusBadgeClasses(
  status: EmployeeStatus,
  opts?: {
    isVerifiedPro?: boolean;
    isFallbackOrUnverified?: boolean;
    isConnectedAndVerified?: boolean;
  }
): { pill: string; dot: string } {
  switch (status) {
    case 'ERROR':
    case 'UNAVAILABLE':
      return { pill: 'bg-red-500/15 text-red-300 border-red-500/35', dot: 'bg-red-400' };
    case 'WORKING':
    case 'CONNECTING':
      return { pill: 'bg-blue-500/15 text-blue-300 border-blue-500/35', dot: 'bg-blue-400 animate-pulse' };
    case 'REVIEWING':
      if (opts?.isVerifiedPro) {
        return { pill: 'bg-purple-500/15 text-purple-300 border-purple-500/35', dot: 'bg-purple-400 animate-pulse' };
      }
      return { pill: 'bg-blue-500/15 text-blue-300 border-blue-500/35', dot: 'bg-blue-400 animate-pulse' };
    case 'COMPLETED':
      return { pill: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35', dot: 'bg-emerald-400' };
    case 'PAUSED':
    case 'WAITING':
      return { pill: 'bg-zinc-600/20 text-zinc-300 border-zinc-500/35', dot: 'bg-zinc-400' };
    case 'IDLE':
    default:
      if (opts?.isFallbackOrUnverified) {
        return { pill: 'bg-amber-500/15 text-amber-300 border-amber-500/35', dot: 'bg-amber-400' };
      }
      if (opts?.isVerifiedPro) {
        return { pill: 'bg-purple-500/15 text-purple-300 border-purple-500/35', dot: 'bg-purple-400' };
      }
      if (opts?.isConnectedAndVerified) {
        return { pill: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35', dot: 'bg-emerald-400' };
      }
      return { pill: 'bg-zinc-700/30 text-zinc-400 border-zinc-600/40', dot: 'bg-zinc-500' };
  }
}

export function getTierBadgeClasses(tier: ModelTier | undefined, isExplicitFallback?: boolean): string {
  if (isExplicitFallback) {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/35';
  }
  switch (tier) {
    case 'PRO':
      return 'bg-purple-500/20 text-purple-200 border-purple-500/40';
    case 'STANDARD':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';
    case 'UNKNOWN':
    default:
      return 'bg-amber-500/15 text-amber-300 border-amber-500/35';
  }
}

export function getVerificationBadgeClasses(source: VerificationSource | undefined): string {
  switch (source) {
    case 'LIVE':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';
    case 'CACHE':
      return 'bg-blue-500/15 text-blue-300 border-blue-500/35';
    case 'UNVERIFIED':
    default:
      return 'bg-amber-500/15 text-amber-300 border-amber-500/35';
  }
}

function getBatchStageLabel(stage: string): { label: string; cls: string } {
  switch (stage) {
    case 'translating':
      return { label: 'Translating', cls: 'bg-blue-500/15 text-blue-300 border-blue-500/35' };
    case 'translation_completed':
      return { label: 'Translation completed', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' };
    case 'reviewing':
      return { label: 'Reviewing', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/35' };
    case 'changes_requested':
      return { label: 'Changes requested', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/35' };
    case 'rechecking':
      return { label: 'Rechecking', cls: 'bg-purple-500/15 text-purple-300 border-purple-500/35' };
    case 'approved':
      return { label: 'Approved', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' };
    case 'failed':
      return { label: 'Failed', cls: 'bg-red-500/15 text-red-300 border-red-500/35' };
    default:
      return { label: 'Waiting', cls: 'bg-zinc-700/30 text-zinc-400 border-zinc-600/40' };
  }
}

function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return 'Never';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  } catch (_) {
    return iso;
  }
}

interface StudioWorkforcePanelProps {
  snapshot: WorkforceSnapshotData | null;
  currentJobId: string | null;
  cuesCount: number;
  jobRunning: boolean;
  busy: boolean;
  onClose: () => void;
  onVerifyModels: () => void;
  onUpdateConfig: (cfg: {
    translatorModel?: string;
    reviewerModel?: string;
    explicitFallbackModel?: string | null;
  }) => void;
  onStartPipeline: () => void;
  onStartVideoTranslate: () => void;
  onRunReviewerOnly: () => void;
  onRetryFailed: () => void;
  onCancelPipeline: () => void;
  onFinding: (id:string,action:'approve'|'revert',edited?:string)=>void;
  onApproveProposal: (proposalId: string) => void;
  onRejectProposal: (proposalId: string) => void;
}

export function StudioWorkforcePanel({
  snapshot,
  currentJobId,
  cuesCount,
  jobRunning,
  busy,
  onClose,
  onVerifyModels,
  onUpdateConfig,
  onStartPipeline,
  onStartVideoTranslate,
  onRunReviewerOnly,
  onRetryFailed,
  onCancelPipeline,
  onFinding, onApproveProposal,
  onRejectProposal
}: StudioWorkforcePanelProps) {
  const [activeTab, setActiveTab] = useState<'queue' | 'translation_qa' | 'timestamp_qa' | 'activity'>('queue');
  const [showModelConfig, setShowModelConfig] = useState(false);

  const translator = snapshot?.employees?.gemini_translator;
  const reviewer = snapshot?.employees?.gemini_pro_reviewer;
  const jobState = currentJobId ? snapshot?.jobs?.[currentJobId] : undefined;
  const isRunning =
    translator?.status === 'WORKING' ||
    reviewer?.status === 'REVIEWING' ||
    jobState?.approvalStatus === 'in_progress';

  const discoveredModels = snapshot?.discoveredModels || [];
  const fallbackSuggestions = snapshot?.fallbackSuggestions || [];
  const proModels = discoveredModels.filter((m) => (m.tier || (m.isPro ? 'PRO' : 'UNKNOWN')) === 'PRO');
  const nonProModels = discoveredModels.filter((m) => (m.tier || (m.isPro ? 'PRO' : 'UNKNOWN')) !== 'PRO');

  const transTier: ModelTier = translator?.modelTier || 'UNKNOWN';
  const transVerSource: VerificationSource = translator?.verificationSource || 'UNVERIFIED';
  const transConnectedVerified =
    translator?.connectionStatus === 'connected' && (transVerSource === 'LIVE' || transVerSource === 'CACHE');

  const revTier: ModelTier = reviewer?.modelTier || 'UNKNOWN';
  const revVerSource: VerificationSource = reviewer?.verificationSource || 'UNVERIFIED';
  const revIsExplicitFallback = Boolean(reviewer?.isExplicitFallback);
  const revIsVerifiedPro =
    !revIsExplicitFallback &&
    revTier === 'PRO' &&
    reviewer?.connectionStatus === 'connected' &&
    (revVerSource === 'LIVE' || revVerSource === 'CACHE');

  const transStyle = getStatusBadgeClasses(translator?.status || 'IDLE', {
    isConnectedAndVerified: transConnectedVerified,
    isFallbackOrUnverified: transVerSource === 'UNVERIFIED' && Boolean(translator?.actualModel)
  });

  const revStyle = getStatusBadgeClasses(reviewer?.status || 'IDLE', {
    isVerifiedPro: revIsVerifiedPro,
    isFallbackOrUnverified: revIsExplicitFallback || (revVerSource === 'UNVERIFIED' && Boolean(reviewer?.actualModel)),
    isConnectedAndVerified: !revIsExplicitFallback && revIsVerifiedPro
  });

  const translatorCardBorder =
    translator?.status === 'ERROR' || translator?.status === 'UNAVAILABLE'
      ? 'border-red-500/40'
      : translator?.status === 'WORKING'
      ? 'border-blue-500/40'
      : transConnectedVerified
      ? 'border-emerald-500/35'
      : 'border-[#2a2e37]';

  const reviewerCardBorder =
    reviewer?.status === 'ERROR' || reviewer?.status === 'UNAVAILABLE'
      ? 'border-red-500/40'
      : revIsExplicitFallback
      ? 'border-amber-500/45'
      : revIsVerifiedPro
      ? 'border-purple-500/45'
      : reviewer?.status === 'REVIEWING'
      ? 'border-blue-500/40'
      : 'border-[#2a2e37]';

  const reviewerCompletedCount =
    (reviewer?.approvedLines ?? 0) + (reviewer?.correctedLines ?? 0) + (reviewer?.completedCount ?? 0);
  const reviewerFailedCount = (reviewer?.rejectedLines ?? 0) + (reviewer?.failedCount ?? 0);

  return (
    <aside className="w-full lg:w-[430px] xl:w-[470px] flex-shrink-0 bg-[#181a1f] border-t lg:border-t-0 lg:border-l border-[#2a2e37] flex flex-col overflow-hidden">
      {/* Header */}
      <div className="h-9 px-3 border-b border-[#2a2e37] bg-[#15171c] flex items-center justify-between gap-2 flex-shrink-0">
        <div className="flex items-center gap-2">
          <Bot className="w-3.5 h-3.5 text-amber-400" />
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-200">
            AI Workforce
          </span>
          {jobState?.approvalStatus && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#1f2229] border border-[#2a2e37] text-zinc-300 capitalize">
              {jobState.approvalStatus.replace(/_/g, ' ')}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Link
            href="/workforce"
            title="Open Full Animated AI Workforce Office Page"
            className="inline-flex items-center gap-1 h-6 px-2 rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] text-[10px] font-medium text-amber-300"
          >
            <ExternalLink className="w-3 h-3" />
            Office
          </Link>
          <button
            type="button"
            onClick={onVerifyModels}
            disabled={busy}
            title="Discover and verify live models from connected Gemini browser"
            className="inline-flex items-center gap-1 h-6 px-2 rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] text-[10px] font-medium text-zinc-200 disabled:opacity-40"
          >
            <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
            Verify Models
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close AI Workforce panel"
            className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-[#262a33]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
        <div className="space-y-1.5">
          {([
            ['101','Gemini Web','Chinese → Khmer',translator,'bg-emerald-950 text-emerald-200'],
            ['102','Gemini Pro Web','Chinese meaning verification',reviewer,'bg-blue-950 text-blue-200'],
            ['103','ChatGPT Web','Khmer proofreading',snapshot?.employees.chatgpt_reviewer,'bg-violet-950 text-violet-200']
          ] as const).map(([room,provider,title,worker,color])=>{
            const assigned=worker?.currentJobId===currentJobId;
            const health=worker?.sessionHealth || worker?.derivedStatus || worker?.connectionStatus;
            const stage=worker && jobState?.stageStates?.[worker.workerId]?.status;
            return <div key={room} className={'rounded-md p-2.5 '+color}>
              <div className="flex justify-between text-[10px] uppercase tracking-wide"><span>Room {room} · {provider}</span><span>{health || 'Offline'}</span></div>
              <div className="flex justify-between mt-1"><b className="text-white">{title}</b><span>{assigned?worker?.status:stage || 'Waiting'} {assigned?worker?.progress+'%':''}</span></div>
              {assigned && <div className="text-[10px] mt-1">{worker?.completedCount} completed · {worker?.failedCount} failed · {worker?.retryCount || 0} retries</div>}
              {assigned && worker?.lastError && <p className="text-red-200">{worker.lastError}</p>}
            </div>;
          })}
          {jobState?.warnings?.map((message,i)=><p key={i} className="text-amber-300 px-1">{message}</p>)}
          {jobState && <p className="text-zinc-400 px-1">{jobState.workflowStage} · {jobState.batches.filter(b=>b.stage==='failed').length} failed · {jobState.batches.filter(b=>b.stage!=='approved' && b.stage!=='failed').length} pending batches · {jobState.timestampIssues.length} timing issues
            {jobState.startedAt && jobState.updatedAt && ' · '+Math.max(0,Math.floor((Date.parse(jobState.updatedAt)-Date.parse(jobState.startedAt))/1000))+' s'}
          </p>}
        </div>

        {/* Action Controls */}
        <div className="space-y-1.5">
          {jobRunning && cuesCount === 0 && (
            <div className="rounded bg-amber-500/10 border border-amber-500/30 px-2.5 py-1.5 text-[10px] text-amber-200">
              Extracting dialogue from video... AI Workforce review will be ready as soon as subtitle lines appear.
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {!isRunning ? (
              <>
                <button
                  type="button"
                  onClick={() => (cuesCount > 0 ? onStartPipeline() : onStartVideoTranslate())}
                  disabled={!currentJobId || busy || jobRunning}
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded bg-amber-500 hover:bg-amber-400 text-black font-semibold text-[11px] disabled:opacity-40 transition-colors"
                >
                  <Play className="w-3 h-3 fill-current" />
                  {cuesCount > 0 ? 'Run Full Pipeline' : 'Extract & Translate Video'}
                </button>
                <button
                  type="button"
                  onClick={onRunReviewerOnly}
                  disabled={!currentJobId || busy || jobRunning || cuesCount === 0}
                  title={
                    cuesCount === 0
                      ? 'Load an SRT or finish video translation first'
                      : 'Run Gemini Pro Reviewer on current draft'
                  }
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] text-zinc-200 font-medium text-[11px] disabled:opacity-40 transition-colors"
                >
                  <ShieldCheck className="w-3 h-3 text-purple-400" />
                  Review Drafts
                </button>
                <button
                  type="button"
                  onClick={onRetryFailed}
                  disabled={!currentJobId || busy || jobRunning || cuesCount === 0}
                  className="inline-flex items-center gap-1 h-7 px-2 rounded bg-[#1f2229] hover:bg-[#262a33] border border-[#2a2e37] text-zinc-300 text-[11px] disabled:opacity-40 transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  Retry Failed
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={onCancelPipeline}
                className="inline-flex items-center gap-1.5 h-7 px-3 rounded bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-300 font-medium text-[11px]"
              >
                <Square className="w-3 h-3 fill-current" />
                Cancel Workforce Run
              </button>
            )}
          </div>
        </div>

        {/* Employee 1 Card: Gemini Translator */}
        <div
          data-testid="employee-card-translator"
          className={`rounded-lg bg-[#121316] border ${translatorCardBorder} p-3 space-y-2`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <Cpu className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                <span className="text-xs font-semibold text-zinc-100">
                  {translator?.name || 'Gemini Translator'}
                </span>
              </div>
              <div className="text-[10px] text-zinc-500 mt-0.5">
                Role: <span className="text-zinc-300">{translator?.role || 'Translator'}</span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap mt-1">
                <span className="text-[10px] text-zinc-500">Model:</span>
                <span
                  data-testid="translator-actual-model"
                  className="font-mono text-[10px] text-zinc-100 bg-[#181a1f] px-1.5 py-0.5 rounded border border-[#232730]"
                >
                  {translator?.actualModelName || translator?.actualModel || 'Not verified'}
                </span>
                <span
                  data-testid="translator-tier-badge"
                  className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getTierBadgeClasses(transTier)}`}
                >
                  {transTier}
                </span>
                <span
                  data-testid="translator-source-badge"
                  className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getVerificationBadgeClasses(transVerSource)}`}
                >
                  {transVerSource}
                </span>
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-semibold flex-shrink-0 ${transStyle.pill}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${transStyle.dot}`} />
              {translator?.status || 'IDLE'}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5 text-[10px] bg-[#181a1f] rounded p-2 border border-[#232730]">
            <div>
              <span className="text-zinc-500 block">Connection</span>
              <span
                className={
                  translator?.connectionStatus === 'connected'
                    ? 'text-emerald-400'
                    : translator?.connectionStatus === 'unavailable'
                    ? 'text-red-400'
                    : 'text-zinc-400'
                }
              >
                {translator?.connectionStatus || 'disconnected'}
              </span>
            </div>
            <div>
              <span className="text-zinc-500 block">Completed</span>
              <span className="font-mono text-zinc-200">{translator?.completedCount ?? 0} lines</span>
            </div>
            <div>
              <span className="text-zinc-500 block">Failed</span>
              <span className={`font-mono ${(translator?.failedCount || 0) > 0 ? 'text-red-400' : 'text-zinc-400'}`}>
                {translator?.failedCount ?? 0}
              </span>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-zinc-400">
              <span className="truncate">{translator?.currentTask || 'Idle — waiting for translation job'}</span>
              <span className="font-mono text-zinc-300 ml-2">{translator?.progress ?? 0}%</span>
            </div>
            <Progress value={translator?.progress ?? 0} />
          </div>

          <div className="flex items-center justify-between text-[10px] text-zinc-500">
            <span>
              Batch:{' '}
              {translator?.currentBatchIndex !== null && translator?.currentBatchIndex !== undefined
                ? `${translator.currentBatchIndex + 1}/${translator.totalBatches || 1}`
                : 'None'}
            </span>
            <span>Last: {formatShortTime(translator?.lastActivity)}</span>
          </div>

          {translator?.configWarning && (
            <div className="rounded bg-amber-500/10 border border-amber-500/30 px-2 py-1.5 text-[10px] text-amber-200 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0 mt-0.5" />
              <span>{translator.configWarning}</span>
            </div>
          )}

          {translator?.lastError && (
            <div className="rounded bg-red-500/10 border border-red-500/30 px-2 py-1.5 text-[10px] text-red-300 space-y-1">
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
                <span>{translator.lastError}</span>
              </div>
              {translator.requestedModel && (
                <div className="font-mono text-[9px] text-red-200/80 pl-5">
                  Requested: {translator.requestedModel} · Observed: {translator.observedModel || 'none'}
                </div>
              )}
              <div className="pl-5">
                <button
                  type="button"
                  onClick={onVerifyModels}
                  disabled={busy}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-200 text-[9px]"
                >
                  <RefreshCw className="w-2.5 h-2.5" />
                  Retry Verification
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Employee 2 Card: Gemini Pro Reviewer */}
        <div
          data-testid="employee-card-reviewer"
          className={`rounded-lg bg-[#121316] border ${reviewerCardBorder} p-3 space-y-2`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <ShieldCheck
                  className={`w-3.5 h-3.5 flex-shrink-0 ${
                    revIsVerifiedPro
                      ? 'text-purple-400'
                      : revIsExplicitFallback
                      ? 'text-amber-400'
                      : 'text-red-400'
                  }`}
                />
                <span className="text-xs font-semibold text-zinc-100">
                  {reviewer?.name || 'Gemini Pro Reviewer'}
                </span>
                {revIsExplicitFallback && (
                  <span
                    data-testid="reviewer-fallback-badge"
                    className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/50 text-amber-200 text-[9px] font-bold uppercase tracking-wide"
                  >
                    STANDARD FALLBACK
                  </span>
                )}
              </div>
              <div className="text-[10px] text-zinc-500 mt-0.5">
                Role: <span className="text-zinc-300">{reviewer?.role || 'Senior QA Reviewer'}</span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap mt-1">
                <span className="text-[10px] text-zinc-500">Model:</span>
                <span
                  data-testid="reviewer-actual-model"
                  className="font-mono text-[10px] text-zinc-100 bg-[#181a1f] px-1.5 py-0.5 rounded border border-[#232730]"
                >
                  {reviewer?.actualModelName || reviewer?.actualModel || 'Unavailable'}
                </span>
                <span
                  data-testid="reviewer-tier-badge"
                  className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getTierBadgeClasses(revTier, revIsExplicitFallback)}`}
                >
                  {revTier}
                </span>
                <span
                  data-testid="reviewer-source-badge"
                  className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${getVerificationBadgeClasses(revVerSource)}`}
                >
                  {revVerSource}
                </span>
              </div>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-semibold flex-shrink-0 ${revStyle.pill}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${revStyle.dot}`} />
              {reviewer?.status || 'IDLE'}
            </span>
          </div>

          <div className="grid grid-cols-5 gap-1 text-[10px] bg-[#181a1f] rounded p-2 border border-[#232730]">
            <div>
              <span className="text-zinc-500 block">Conn</span>
              <span
                className={
                  reviewer?.connectionStatus === 'connected'
                    ? revIsExplicitFallback
                      ? 'text-amber-300'
                      : 'text-emerald-400'
                    : 'text-red-400'
                }
              >
                {reviewer?.connectionStatus || 'unavailable'}
              </span>
            </div>
            <div>
              <span className="text-zinc-500 block">Approved</span>
              <span className="font-mono text-emerald-400">{reviewer?.approvedLines ?? 0}</span>
            </div>
            <div>
              <span className="text-zinc-500 block">Corrected</span>
              <span className="font-mono text-amber-300">{reviewer?.correctedLines ?? 0}</span>
            </div>
            <div>
              <span className="text-zinc-500 block">Failed</span>
              <span className={`font-mono ${reviewerFailedCount > 0 ? 'text-red-400' : 'text-zinc-400'}`}>
                {reviewerFailedCount}
              </span>
            </div>
            <div>
              <span className="text-zinc-500 block">Timing</span>
              <span className="font-mono text-purple-300">{reviewer?.timestampIssuesFound ?? 0}</span>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-zinc-400">
              <span className="truncate">
                {reviewer?.currentTask ||
                  (reviewer?.status === 'UNAVAILABLE'
                    ? 'Unavailable — no verified Gemini Pro model'
                    : 'Idle — waiting for completed translation batch')}
              </span>
              <span className="font-mono text-zinc-300 ml-2">{reviewer?.progress ?? 0}%</span>
            </div>
            <Progress value={reviewer?.progress ?? 0} />
          </div>

          <div className="flex items-center justify-between text-[10px] text-zinc-500">
            <span>
              Batch:{' '}
              {reviewer?.currentBatchIndex !== null && reviewer?.currentBatchIndex !== undefined
                ? `${reviewer.currentBatchIndex + 1}/${reviewer.totalBatches || 1}`
                : 'None'}{' '}
              · Done: {reviewerCompletedCount}
            </span>
            <span>Last: {formatShortTime(reviewer?.lastActivity)}</span>
          </div>

          {reviewer?.configWarning && (
            <div className="rounded bg-amber-500/10 border border-amber-500/30 px-2 py-1.5 text-[10px] text-amber-200 flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 flex-shrink-0 mt-0.5" />
              <span>{reviewer.configWarning}</span>
            </div>
          )}

          {reviewer?.unavailableReason && (
            <div
              className={`rounded px-2.5 py-2 space-y-1.5 text-[10px] ${
                revIsExplicitFallback
                  ? 'bg-amber-500/10 border border-amber-500/35 text-amber-200'
                  : 'bg-red-500/10 border border-red-500/35 text-red-200'
              }`}
            >
              <div className="flex items-start gap-1.5">
                <ShieldAlert
                  className={`w-3.5 h-3.5 flex-shrink-0 mt-0.5 ${
                    revIsExplicitFallback ? 'text-amber-400' : 'text-red-400'
                  }`}
                />
                <span>{reviewer.unavailableReason}</span>
              </div>
              {revIsExplicitFallback && (
                <div className="text-[9px] text-amber-300/90 pl-5">
                  Explicitly selected by user as STANDARD FALLBACK — not verified Gemini Pro.
                </div>
              )}
            </div>
          )}

          {reviewer?.lastError && (
            <div className="rounded bg-red-500/10 border border-red-500/30 px-2 py-1.5 text-[10px] text-red-300 space-y-1">
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
                <span>{reviewer.lastError}</span>
              </div>
              {reviewer.requestedModel && (
                <div className="font-mono text-[9px] text-red-200/80 pl-5">
                  Requested: {reviewer.requestedModel} · Observed: {reviewer.observedModel || 'none'}
                </div>
              )}
              <div className="pl-5">
                <button
                  type="button"
                  onClick={onVerifyModels}
                  disabled={busy}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/20 hover:bg-red-500/30 border border-red-500/40 text-red-200 text-[9px]"
                >
                  <RefreshCw className="w-2.5 h-2.5" />
                  Retry Verification
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Automatic Google Account & Detection Summary */}
        {snapshot?.detection && (
          <div className="rounded-lg bg-[#121316] border border-[#2a2e37] p-2.5 space-y-1.5 text-[10px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold uppercase tracking-wider text-zinc-300">
                Google Account
              </span>
              <span
                className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase ${
                  snapshot.detection.status === 'READY' || snapshot.detection.status === 'VERIFIED'
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                    : snapshot.detection.status === 'PARTIALLY_READY'
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                    : snapshot.detection.status === 'ERROR' || snapshot.detection.status === 'UNAVAILABLE'
                    ? 'bg-red-500/15 text-red-300 border-red-500/35'
                    : 'bg-blue-500/15 text-blue-300 border-blue-500/35'
                }`}
              >
                {snapshot.detection.status}
              </span>
            </div>
            <div className="flex items-center justify-between text-zinc-300">
              <span className="font-mono text-zinc-200">
                {snapshot.detection.account.emailMasked || (snapshot.detection.account.signedIn ? 'Signed in' : 'Not signed in')}
              </span>
              <span className="font-semibold text-zinc-100">
                {snapshot.detection.account.savedPlanLabel || snapshot.detection.account.planLabel}{' '}
                <span className={snapshot.detection.account.planVerified ? 'text-emerald-400' : 'text-amber-300'}>
                  ({snapshot.detection.account.planVerified ? 'Verified' : snapshot.detection.account.savedPlanLabel ? 'Last seen' : 'Plan not visible'})
                </span>
              </span>
            </div>
          </div>
        )}

        {/* Optional Manual Override Section (collapsed by default — automatic detection handles normal operation) */}
        <div className="rounded-lg bg-[#121316] border border-[#2a2e37] overflow-hidden">
          <button
            type="button"
            onClick={() => setShowModelConfig((v) => !v)}
            className="w-full px-3 py-2 flex items-center justify-between bg-[#15171c] hover:bg-[#1a1d24] text-[10px] font-semibold uppercase tracking-wider text-zinc-300"
          >
            <span className="inline-flex items-center gap-1.5">
              <Settings2 className="w-3.5 h-3.5 text-zinc-400" />
              Model Configuration
            </span>
            <span className="text-[9px] font-normal normal-case text-zinc-400">
              Source:{' '}
              <span className="font-mono text-zinc-200 uppercase">
                {snapshot?.modelDiscoverySource || 'none'}
              </span>
              {snapshot?.lastVerifiedAt ? ` · ${formatShortTime(snapshot.lastVerifiedAt)}` : ''}
            </span>
          </button>

          {showModelConfig && (
            <div className="p-3 space-y-2.5 border-t border-[#2a2e37] text-[10px]">
              {discoveredModels.length === 0 && (
                <div className="rounded bg-amber-500/10 border border-amber-500/30 px-2 py-1.5 text-amber-200 space-y-1">
                  <div>
                    No live models discovered from the connected Gemini browser yet. Click{' '}
                    <strong>Verify Models</strong> to inspect the live picker.
                  </div>
                  {fallbackSuggestions.length > 0 && (
                    <div className="text-[9px] text-amber-300/80">
                      Unverified static suggestions (not confirmed available):{' '}
                      {fallbackSuggestions.map((m) => m.name).join(', ')}
                    </div>
                  )}
                </div>
              )}

              {/* 1. Translator Model */}
              <div className="space-y-1">
                <label className="block text-zinc-400 font-medium">
                  Draft Translator Model (Live Discovered)
                </label>
                <select
                  aria-label="Translator model"
                  value={resolveMatchedModelValue(snapshot?.modelConfig?.translatorModel, discoveredModels)}
                  disabled={busy || discoveredModels.length === 0}
                  onChange={(e) => onUpdateConfig({ translatorModel: e.target.value })}
                  className="w-full h-7 rounded bg-[#181a1f] border border-[#2a2e37] px-2 text-[10px] text-zinc-200 disabled:opacity-50"
                >
                  <option value="">Automatic (best available standard model)</option>
                  {discoveredModels.map((m) => (
                    <option key={m.value} value={m.value}>
                      {formatModelOptionLabel(m)}
                      {m.badge ? ` · ${m.badge}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* 2. Verified Pro Reviewer Model */}
              <div className="space-y-1">
                <label className="block text-zinc-400 font-medium">
                  Pro Reviewer Model (Verified PRO Badge Only)
                </label>
                <select
                  aria-label="Pro reviewer model"
                  value={resolveMatchedModelValue(snapshot?.modelConfig?.reviewerModel, proModels)}
                  disabled={busy || proModels.length === 0}
                  onChange={(e) => onUpdateConfig({ reviewerModel: e.target.value })}
                  className="w-full h-7 rounded bg-[#181a1f] border border-[#2a2e37] px-2 text-[10px] text-zinc-200 disabled:opacity-50"
                >
                  {proModels.length === 0 ? (
                    <option value="">No model with an explicit PRO badge in live picker</option>
                  ) : (
                    <>
                      <option value="">Automatic (first verified PRO model)</option>
                      {proModels.map((m) => (
                        <option key={m.value} value={m.value}>
                          {formatModelOptionLabel(m, { suffix: `PRO · ${m.verificationSource || 'LIVE'}` })}
                        </option>
                      ))}
                    </>
                  )}
                </select>
              </div>

              {/* 3. Explicit Reviewer Fallback */}
              <div className="space-y-1">
                <label className="block text-zinc-400 font-medium">
                  Reviewer Fallback Model (Explicit Selection)
                </label>
                <select
                  aria-label="Explicit standard-model fallback"
                  value={resolveMatchedModelValue(
                    snapshot?.modelConfig?.explicitFallbackModel,
                    nonProModels.length > 0 ? nonProModels : discoveredModels
                  )}
                  disabled={busy || discoveredModels.length === 0}
                  onChange={(e) => onUpdateConfig({ explicitFallbackModel: e.target.value || null })}
                  className="w-full h-7 rounded bg-[#181a1f] border border-[#2a2e37] px-2 text-[10px] text-zinc-200 disabled:opacity-50"
                >
                  <option value="">Automatic (require verified PRO badge)</option>
                  {(nonProModels.length > 0 ? nonProModels : discoveredModels).map((m) => (
                    <option key={m.value} value={m.value}>
                      {formatModelOptionLabel(m, { suffix: 'Standard Fallback' })}
                    </option>
                  ))}
                </select>
                <p className="text-[9px] text-zinc-500">
                  Runs Pass 1 QA with this model as <span className="text-amber-300">STANDARD FALLBACK</span> without
                  falsely claiming a verified PRO badge.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Sub-Tabs: Batch Queue | Translation QA | Timestamp QA | Activity */}
        <div className="flex items-center gap-1 border-b border-[#2a2e37] pb-2 text-[10px]">
          {(
            [
              { id: 'queue', label: `Queue (${jobState?.batches?.length || 0})`, icon: Layers },
              {
                id: 'translation_qa',
                label: `Trans QA (${jobState?.translationFindings?.length || 0})`,
                icon: CheckCircle2
              },
              {
                id: 'timestamp_qa',
                label: `Timing QA (${jobState?.timestampIssues?.length || 0})`,
                icon: Clock
              },
              { id: 'activity', label: 'Activity', icon: Activity }
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded font-medium transition-colors ${
                  activeTab === t.id
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : 'bg-[#1f2229] text-zinc-400 hover:text-zinc-200 border border-transparent'
                }`}
              >
                <Icon className="w-3 h-3" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Tab Content */}
        {activeTab === 'queue' && (
          <div className="space-y-1.5">
            {jobState?.batches?.length ? (
              jobState.batches.map((b) => {
                const st = getBatchStageLabel(b.stage);
                return (
                  <div
                    key={b.batchIndex}
                    className="rounded bg-[#121316] border border-[#2a2e37] px-2.5 py-2 flex items-center justify-between gap-2 text-[11px]"
                  >
                    <div>
                      <div className="font-medium text-zinc-200">
                        Batch #{b.batchIndex + 1}{' '}
                        <span className="font-mono text-[10px] text-zinc-500">
                          (Lines {b.startCueIndex + 1}-{b.endCueIndex + 1})
                        </span>
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        Draft: {b.translatedCount} · Approved: {b.approvedCount} · Corrected: {b.correctedCount}
                      </div>
                    </div>
                    <span className={`px-2 py-0.5 rounded border text-[10px] font-medium ${st.cls}`}>
                      {st.label}
                    </span>
                  </div>
                );
              })
            ) : (
              <p className="text-[11px] text-zinc-500 py-4 text-center">
                No active batches yet. Click Run Full Pipeline or Review Drafts.
              </p>
            )}
          </div>
        )}

        {activeTab === 'translation_qa' && (
          <div className="space-y-1.5">
            {jobState?.linguisticEstimates && <details className="text-[11px] p-2 text-zinc-400">
              <summary className="cursor-pointer">AI review estimates · 1–5</summary>
              {Object.entries(jobState.linguisticEstimates).map(([id,scores])=><p key={id} className="py-2">
                #{id} · {Object.entries(scores).map(([key,value])=>key+' '+value).join(' · ')}
              </p>)}
              {!Object.keys(jobState.linguisticEstimates).length && <p>No scores returned</p>}
            </details>}
            {jobState?.translationFindings?.length ? (
              jobState.translationFindings.map((f) => (
                <div key={f.id} className="rounded bg-[#121316] border border-[#2a2e37] p-2.5 space-y-1 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[10px] text-amber-300">Cue #{f.subtitleId ?? f.cueIndex + 1}</span>
                    <span className={`text-[10px] ${f.applied ? 'text-emerald-400' : 'text-red-400'}`}>
                      {f.humanApproved ? (f.reverted?'Rejected':'Approved') : f.applied ? 'Applied' : 'Needs Review'}
                    </span>
                  </div>
                  <div className="text-zinc-400 text-[10px]">{f.message}</div>
                  <p>{f.originalChinese}</p>
                  <p className="text-zinc-400">{f.originalKhmer}</p>
                  <p>{f.errorCategory || f.category} · {f.severity} · AI estimate {typeof f.confidence==='number'?Math.round(f.confidence*100)+'%':'unavailable'}</p>
                  {f.suggestedKhmer && (
                    <div className="font-khmer text-zinc-100 bg-[#181a1f] rounded px-2 py-1 border border-[#232730]">
                      {f.suggestedKhmer}
                    </div>
                  )}
                  {!f.humanApproved && !isRunning && <form className="space-y-1" onSubmit={e=>{
                    e.preventDefault();
                    onFinding(f.id,'approve',String(new FormData(e.currentTarget).get('edited')));
                  }}>
                    <textarea name="edited" className="w-full bg-zinc-900 p-1" aria-label="Edit correction" defaultValue={f.suggestedKhmer || f.originalKhmer}/>
                    <button disabled={busy} className="text-emerald-300">Accept</button>
                    <button disabled={busy} className="ml-4 text-red-300" type="button" onClick={()=>onFinding(f.id,'revert')}>Reject</button>
                  </form>}
                </div>
              ))
            ) : (
              <p className="text-[11px] text-zinc-500 py-4 text-center">
                No translation QA findings recorded for this job.
              </p>
            )}
          </div>
        )}

        {activeTab === 'timestamp_qa' && (
          <div className="space-y-2">
            {jobState?.timestampProposals?.length ? (
              jobState.timestampProposals.map((p) => (
                <div key={p.id} className="rounded bg-[#121316] border border-[#2a2e37] p-2.5 space-y-1.5 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[10px] text-purple-300">
                      Cue #{p.cueIndex + 1} Timing Proposal
                    </span>
                    <span className="text-[10px] capitalize text-zinc-400">{p.status}</span>
                  </div>
                  <div className="font-mono text-[10px] text-zinc-300">
                    {p.originalStartMs}ms-{p.originalEndMs}ms -&gt; {p.proposedStartMs}ms-{p.proposedEndMs}ms
                  </div>
                  <div className="text-[10px] text-zinc-400">{p.reason}</div>
                  {p.validationError && <div className="text-[10px] text-red-400">{p.validationError}</div>}
                  {p.status === 'proposed' && (
                    <div className="flex items-center gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => onApproveProposal(p.id)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-[10px]"
                      >
                        <Check className="w-3 h-3" />
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => onRejectProposal(p.id)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-700/40 hover:bg-zinc-700/60 border border-zinc-600/50 text-zinc-300 text-[10px]"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))
            ) : (
              <p className="text-[11px] text-zinc-500 py-4 text-center">
                No timestamp correction proposals for this job.
              </p>
            )}
          </div>
        )}

        {activeTab === 'activity' && (
          <div className="space-y-1 font-mono text-[10px]">
            {snapshot?.activityLog?.length ? (
              [...snapshot.activityLog]
                .reverse()
                .slice(0, 25)
                .map((ev) => (
                  <div key={ev.id} className="rounded bg-[#121316] border border-[#232730] px-2 py-1.5 space-y-0.5">
                    <div className="flex items-center justify-between text-zinc-500">
                      <span>{ev.event}</span>
                      <span>{formatShortTime(ev.timestamp)}</span>
                    </div>
                    <div className="text-zinc-300 font-sans text-[11px]">{ev.message}</div>
                  </div>
                ))
            ) : (
              <p className="text-[11px] text-zinc-500 py-4 text-center font-sans">
                No workforce activity recorded yet.
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
