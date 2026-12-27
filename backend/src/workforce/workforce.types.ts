import {
  ClassifiedModel,
  ModelDiscoverySource,
  ModelTier,
  VerificationSource
} from './model-classifier';
import { GeminiDetectionResult } from './gemini-account-detection.service';

export type { ModelDiscoverySource, ModelTier, VerificationSource, GeminiDetectionResult };

export type EmployeeId = 'gemini_translator' | 'gemini_pro_reviewer' | 'chatgpt_reviewer';

export type EmployeeRole = 'Translator' | 'Senior QA Reviewer' | 'ChatGPT Final QA';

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

export interface AccountRuntimeStatus {
  accountId: string;
  provider: 'gemini' | 'chatgpt';
  debugPort: number;
  googleAccountIndex?: number;
  sharedBrowser: boolean;
  browserStatus: BrowserConnectionState;
  browserMessage?: string | null;
  authStatus: AccountAuthState;
  emailMasked: string | null;
  accountKey: string | null;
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
  availableModels: string[];
  proModelAvailable: boolean;
  proModel: string | null;
  proModelName: string | null;
  sessionHealth: string;
  lastBrowserUpdateAt: string | null;
  lastAuthUpdateAt: string | null;
  lastModelUpdateAt: string | null;
  lastError: string | null;
  statusReason: string | null;
}

export type EmployeeStatus =
  | 'IDLE'
  | 'CONNECTING'
  | 'WORKING'
  | 'REVIEWING'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'SKIPPED'
  | 'ERROR'
  | 'PAUSED'
  | 'WAITING'
  | 'UNAVAILABLE';

export type BatchStage =
  | 'waiting'
  | 'translating'
  | 'translation_completed'
  | 'reviewing'
  | 'changes_requested'
  | 'rechecking'
  | 'approved'
  | 'failed';

export type DiscoveredModel = ClassifiedModel;

export interface WorkforceModelConfig {
  translatorModel: string;
  reviewerModel: string;
  explicitFallbackModel: string | null;
  explicitFallbackSelectedByUser?: boolean;
  explicitFallbackSelectedAt?: string | null;
}

export interface EmployeeState {
  workerId: EmployeeId;
  name: string;
  role: EmployeeRole;
  configuredModel: string;
  actualModel: string | null;
  actualModelName: string | null;
  modelTier: ModelTier;
  verificationSource: VerificationSource;
  verifiedAt: string | null;
  isExplicitFallback: boolean;
  requestedModel: string | null;
  observedModel: string | null;
  configWarning: string | null;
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
  missingLines?: number;
  missingReviewIds?: number[];
  timestampIssuesFound: number;
  lastActivity: string | null;
  lastError: string | null;
  unavailableReason: string | null;
  sessionHealth?: string;
  modelDetectionStatus?: string;
  retryCount?: number;
  // Separated authoritative status dimensions
  browserStatus?: BrowserConnectionState;
  authStatus?: AccountAuthState;
  subscriptionType?: SubscriptionType;
  subscriptionVerification?: SubscriptionVerificationState;
  modelAvailability?: ModelAvailabilityState;
  derivedStatus?: DerivedEmployeeStatus;
  statusReason?: string | null;
}

export interface ReviewResult {
  status: 'running' | 'completed' | 'failed' | 'skipped';
  retries: number;
  approved?: number;
  corrected?: number;
  suggested?: number;
  rejected?: number;
  missing?: number;
  error?: string;
}

export interface BatchRecord {
  pendingRecheck?: boolean;
  // V5.2: stable per-batch translator prompt key persisted in workforce_state.json
  // so a resumed run never replays a prompt that may already have been submitted.
  translationKey?: string;
  geminiReview?: ReviewResult;
  chatgptReview?: ReviewResult;
  batchIndex: number;
  totalBatches: number;
  startCueIndex: number;
  endCueIndex: number;
  cueIds: number[];
  stage: BatchStage;
  reviewedByChatGpt?: boolean;
  translatedCount: number;
  approvedCount: number;
  rejectedCount: number;
  correctedCount: number;
  missingReviewCount?: number;
  missingReviewIds?: number[];
  timestampIssuesCount: number;
  lastError: string | null;
  updatedAt: string;
}

export type StageOutcomeStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'SKIPPED'
  | 'PARTIAL'
  | 'WAITING_FOR_APPROVAL'
  | 'CANCELLED';

export type WorkflowStageStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'WAITING_FOR_BROWSER'
  | 'REVIEWING'
  | 'QA_CHECKING'
  | 'WAITING_FOR_APPROVAL'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'SKIPPED'
  | 'FAILED'
  | 'CANCELLED';

export interface StageStateDetail {
  status: StageOutcomeStatus;
  reason?: string | null;
  updatedAt: string;
}

export interface WorkflowStageStates {
  gemini_translator: StageStateDetail;
  gemini_pro_reviewer: StageStateDetail;
  chatgpt_reviewer: StageStateDetail;
  deterministic_qa: StageStateDetail;
  human_approval: StageStateDetail;
}

export interface TranslationQaFinding {
  id: string;
  cueIndex: number;
  subtitleId?: number;
  severity: 'error' | 'warning';
  category: string;
  errorCategory?: string;
  confidence?: number | null;
  agent?: 'gemini_pro_reviewer' | 'chatgpt_reviewer' | 'deterministic_qa' | 'human';
  message: string;
  originalChinese: string;
  originalKhmer: string;
  suggestedKhmer?: string;
  applied: boolean;
  reverted?: boolean;
  humanApproved?: boolean;
  timestamp: string;
}

export interface TimestampIssue {
  cueIndex: number;
  subtitleId?: number;
  severity: 'error' | 'warning';
  type:
    | 'negative'
    | 'inverted'
    | 'overlap'
    | 'too_short'
    | 'too_long'
    | 'reading_speed'
    | 'out_of_order'
    | 'duplicate'
    | 'exceeds_media_duration';
  message: string;
  startMs: number;
  endMs: number;
}

export interface TimestampProposal {
  id: string;
  cueIndex: number;
  subtitleId?: number;
  originalStartMs: number;
  originalEndMs: number;
  proposedStartMs: number;
  proposedEndMs: number;
  reason: string;
  evidence: string;
  source: 'reviewer_ai' | 'deterministic_qa';
  status: 'proposed' | 'accepted' | 'rejected';
  validationError?: string;
  createdAt: string;
  decidedAt?: string;
}

export interface WorkforceActivityEntry {
  id: string;
  timestamp: string;
  event: string;
  workerId: EmployeeId | 'system';
  role: EmployeeRole | 'System';
  model: string | null;
  jobId: string | null;
  batchIndex: number | null;
  status: EmployeeStatus | string;
  progress: number;
  message: string;
}

export interface MissingReviewSummary {
  count: number;
  subtitleIds: number[];
  byAgent: {
    gemini_pro_reviewer: number[];
    chatgpt_reviewer: number[];
  };
}

export interface JobWorkforceState {
  adaptiveReview?: boolean;
  reviewCacheKey?: string;
  resuming?: boolean;
  enableChatGptQa?: boolean;
  allowGeminiOnlyCompletion?: boolean;
  jobId: string;
  fileName: string;
  linguisticEstimates?: Record<string,import('./review-validator').ReviewScores>;
  cuesVersion?: number;
  startedAt?: string;
  approvalStatus: 'pending' | 'in_progress' | 'changes_requested' | 'approved' | 'failed' | 'cancelled';
  workflowStage?: WorkflowStageStatus;
  stageStates?: WorkflowStageStates;
  missingReviewSummary?: MissingReviewSummary;
  warnings?: string[];
  batches: BatchRecord[];
  translationFindings: TranslationQaFinding[];
  timestampIssues: TimestampIssue[];
  timestampProposals: TimestampProposal[];
  updatedAt: string;
}

export interface TranslatorPoolMember {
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

export interface WorkforceSnapshot {
  runtime?: { rssMiB: number; queuedJobs: number; activeIds: string[] };
  employees: {
    gemini_translator: EmployeeState;
    gemini_pro_reviewer: EmployeeState;
    chatgpt_reviewer: EmployeeState;
  };
  translatorWorkers: TranslatorPoolMember[];
  chatgptReviewers?: Array<{
    accountId: string;
    agentName?: string;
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
  accountStatuses?: Record<string, AccountRuntimeStatus>;
  modelConfig: WorkforceModelConfig;
  discoveredModels: DiscoveredModel[];
  fallbackSuggestions: DiscoveredModel[];
  modelDiscoverySource: ModelDiscoverySource;
  lastVerifiedAt: string | null;
  configWarnings: string[];
  detection: GeminiDetectionResult | null;
  activeJobId: string | null;
  jobs: Record<string, JobWorkforceState>;
  activityLog: WorkforceActivityEntry[];
}
