export const semanticDimensions = ['meaning','characters','terminology','completeness','culture'] as const;
export const languageDimensions = ['naturalness','grammar','emotion','readability'] as const;
export type ReviewScores = Partial<Record<typeof semanticDimensions[number] | typeof languageDimensions[number],number>>;

export interface StructuredReviewItem {
  id: number;
  approved: boolean;
  scores?: ReviewScores;
  category?: string;
  severity?: 'warning' | 'error';
  confidence?: number;
  correctedKhmer?: string;
  reason?: string;
  proposedStartMs?: number;
  proposedEndMs?: number;
  timestampEvidence?: string;
}

export type ReviewValidationErrorCode =
  | 'empty_response'
  | 'malformed_json'
  | 'invalid_schema'
  | 'missing_field'
  | 'invalid_type'
  | 'invalid_value'
  | 'invalid_timestamp'
  | 'unexpected_field'
  | 'duplicate_id'
  | 'unknown_id';

export interface ReviewValidationError {
  code: ReviewValidationErrorCode;
  field: string;
  subtitleId?: number;
  entryIndex?: number;
  message: string;
}

export interface ReviewValidationResult {
  ok: boolean;
  error?: 'empty_response' | 'malformed_json' | 'invalid_schema' | 'duplicate_id' | 'unknown_id';
  errorDetail?: string;
  validationErrors: ReviewValidationError[];
  reviewsById: Map<number, StructuredReviewItem>;
  duplicateIds: number[];
  unknownIds: number[];
  missingIds: number[];
}

const ALLOWED_TOP_LEVEL_REVIEW_FIELDS = new Set(['reviews']);
const ALLOWED_REVIEW_ITEM_FIELDS = new Set([
  'id',
  'approved',
  'scores', 'category', 'severity', 'confidence',
  'correctedKhmer',
  'reason',
  'proposedStartMs',
  'proposedEndMs',
  'timestampEvidence'
]);

export type RevisionAgent = 'translator' | 'gemini_pro_reviewer' | 'chatgpt_reviewer' | 'human';

export interface CueRevisionEntry {
  agent: RevisionAgent;
  subtitleId?: number;
  text: string;
  reason?: string;
  timestamp: string;
}

/**
 * Resolve a cue's canonical stable subtitle ID without collapsing it to its current array index.
 */
export function getStableCueId(cue: any, fallbackId = 1): number {
  const candidates = [cue?.originalId, cue?.subtitleId, cue?.originalIndex, cue?.index];
  for (const val of candidates) {
    const n = Number(val);
    if (Number.isInteger(n) && n > 0) return n;
  }
  const fb = Number(fallbackId);
  return Number.isInteger(fb) && fb > 0 ? fb : 1;
}

/**
 * Ensure stable subtitle identity fields exist on a cue without altering its original ID or timestamps.
 */
export function ensureStableCueIdentity(cue: any, fallbackId?: number): number {
  const stableId = getStableCueId(cue, fallbackId ?? 1);
  if (cue && typeof cue === 'object') {
    if (!Number.isInteger(Number(cue.originalId)) || Number(cue.originalId) <= 0) {
      cue.originalId = stableId;
    }
    if (!Number.isInteger(Number(cue.subtitleId)) || Number(cue.subtitleId) <= 0) {
      cue.subtitleId = stableId;
    }
    if (!Number.isInteger(Number(cue.index)) || Number(cue.index) <= 0) {
      cue.index = stableId;
    }
  }
  return stableId;
}

/**
 * Locate a subtitle cue by its stable original subtitleId (including mergedFromIds lineage),
 * falling back to array position ONLY when subtitleId is absent (legacy persisted jobs).
 */
export function findCueByStableId(
  cues: any[],
  subtitleId?: number | null,
  fallbackCueIndex?: number
): { cue: any; arrayIndex: number } | null {
  if (!Array.isArray(cues) || cues.length === 0) return null;
  const targetId = subtitleId !== undefined && subtitleId !== null ? Number(subtitleId) : NaN;
  if (Number.isInteger(targetId) && targetId > 0) {
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (!c) continue;
      if (getStableCueId(c, i + 1) === targetId) {
        return { cue: c, arrayIndex: i };
      }
    }
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (Array.isArray(c?.mergedFromIds) && c.mergedFromIds.map(Number).includes(targetId)) {
        return { cue: c, arrayIndex: i };
      }
    }
    return null;
  }
  if (
    typeof fallbackCueIndex === 'number' &&
    Number.isInteger(fallbackCueIndex) &&
    fallbackCueIndex >= 0 &&
    fallbackCueIndex < cues.length &&
    cues[fallbackCueIndex]
  ) {
    return { cue: cues[fallbackCueIndex], arrayIndex: fallbackCueIndex };
  }
  return null;
}

/**
 * Safely extract a JSON payload from raw model output, including Markdown code fences.
 */
export function extractJsonPayload(rawText: string): string | null {
  const raw = String(rawText || '').trim();
  if (!raw) return null;

  // Prefer fenced ```json ... ``` or ``` ... ``` blocks if present
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : raw;

  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) {
    return null;
  }
  return candidate.slice(firstBrace, lastBrace + 1);
}

function describeJsType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Strictly validate an already-parsed structured reviewer JSON payload against the documented schema.
 * - Rejects non-object/null/array entries and unexpected properties
 * - Rejects missing required fields and wrong JavaScript types without coercion
 * - Rejects NaN, Infinity, negative, incomplete, or inverted timestamp proposals
 * - Rejects duplicate subtitle IDs and unknown/invented subtitle IDs
 * - Tracks missing subtitle IDs without marking them approved
 * - Returns an empty reviewsById map whenever validation fails so callers never apply partial invalid data
 */
export function validateStructuredReviewPayload(
  parsed: unknown,
  expectedIds: number[],
  requireDetails = false
): ReviewValidationResult {
  const expectedSet = new Set(expectedIds);

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err: ReviewValidationError = {
      code: 'invalid_schema',
      field: '$',
      message: `Expected top-level JSON object {"reviews": [...]} (got ${describeJsType(parsed)})`
    };
    return {
      ok: false,
      error: 'invalid_schema',
      errorDetail: err.message,
      validationErrors: [err],
      reviewsById: new Map(),
      duplicateIds: [],
      unknownIds: [],
      missingIds: [...expectedIds]
    };
  }

  const topLevel = parsed as Record<string, unknown>;
  const topLevelErrors: ReviewValidationError[] = [];

  for (const key of Object.keys(topLevel)) {
    if (!ALLOWED_TOP_LEVEL_REVIEW_FIELDS.has(key)) {
      topLevelErrors.push({
        code: 'unexpected_field',
        field: key,
        message: `Unexpected top-level field "${key}" in reviewer response`
      });
    }
  }

  if (!hasOwn(topLevel, 'reviews') || !Array.isArray(topLevel.reviews)) {
    topLevelErrors.push({
      code: 'invalid_schema',
      field: 'reviews',
      message: 'Expected top-level {"reviews": [...]} array'
    });
  }

  if (topLevelErrors.length > 0) {
    return {
      ok: false,
      error: 'invalid_schema',
      errorDetail: topLevelErrors.map((e) => e.message).join('; '),
      validationErrors: topLevelErrors,
      reviewsById: new Map(),
      duplicateIds: [],
      unknownIds: [],
      missingIds: [...expectedIds]
    };
  }

  const rawReviews = topLevel.reviews as unknown[];
  const reviewsById = new Map<number, StructuredReviewItem>();
  const seenIds = new Set<number>();
  const duplicateIds: number[] = [];
  const unknownIds: number[] = [];
  const schemaErrors: ReviewValidationError[] = [];
  const idErrors: ReviewValidationError[] = [];

  for (let entryIndex = 0; entryIndex < rawReviews.length; entryIndex++) {
    const rawItem = rawReviews[entryIndex];
    if (rawItem === null || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      schemaErrors.push({
        code: 'invalid_schema',
        field: `reviews[${entryIndex}]`,
        entryIndex,
        message: `Review entry at reviews[${entryIndex}] must be a JSON object (got ${describeJsType(rawItem)})`
      });
      continue;
    }

    const item = rawItem as Record<string, unknown>;
    const entrySchemaErrorsStart = schemaErrors.length;

    // 1. Validate required field: id (must be a finite integer number — no string coercion)
    let validId: number | undefined;
    if (!hasOwn(item, 'id') || item.id === undefined) {
      schemaErrors.push({
        code: 'missing_field',
        field: 'id',
        entryIndex,
        message: `Missing required field "id" at reviews[${entryIndex}]`
      });
    } else if (typeof item.id !== 'number') {
      schemaErrors.push({
        code: 'invalid_type',
        field: 'id',
        entryIndex,
        message: `Field "id" at reviews[${entryIndex}] must be an integer number (got ${describeJsType(item.id)})`
      });
    } else if (!Number.isFinite(item.id) || !Number.isInteger(item.id)) {
      schemaErrors.push({
        code: 'invalid_value',
        field: 'id',
        entryIndex,
        message: `Field "id" at reviews[${entryIndex}] must be a finite integer (got ${String(item.id)})`
      });
    } else {
      validId = item.id;
    }

    const targetLabel = validId !== undefined ? `subtitle #${validId}` : `reviews[${entryIndex}]`;
    const idMeta = validId !== undefined ? { subtitleId: validId } : {};

    // 2. Reject unexpected properties not part of the documented reviewer schema
    for (const key of Object.keys(item)) {
      if (!ALLOWED_REVIEW_ITEM_FIELDS.has(key)) {
        schemaErrors.push({
          code: 'unexpected_field',
          field: key,
          ...idMeta,
          entryIndex,
          message: `Unexpected review field "${key}" on ${targetLabel}`
        });
      }
    }

    // 3. Validate required field: approved (must be an actual boolean — no coercion)
    if (!hasOwn(item, 'approved') || item.approved === undefined) {
      schemaErrors.push({
        code: 'missing_field',
        field: 'approved',
        ...idMeta,
        entryIndex,
        message: `Missing required field "approved" on ${targetLabel}`
      });
    } else if (typeof item.approved !== 'boolean') {
      schemaErrors.push({
        code: 'invalid_type',
        field: 'approved',
        ...idMeta,
        entryIndex,
        message: `Field "approved" on ${targetLabel} must be a boolean (got ${describeJsType(item.approved)})`
      });
    }

    if (requireDetails && item.correctedKhmer && (!item.category || !item.severity ||
        typeof item.reason !== 'string' || !item.reason.trim() || !hasOwn(item,'confidence'))) {
      schemaErrors.push({code:'missing_field',field:'correctedKhmer',...idMeta,entryIndex,
        message:'Correction needs category, severity, reason and confidence'});
    }
    const dimensions:readonly string[] = [...semanticDimensions,...languageDimensions];
    if (hasOwn(item,'scores') && (!item.scores || typeof item.scores !== 'object' || Array.isArray(item.scores)
      || Object.entries(item.scores).some(([key,value])=>!dimensions.includes(key) ||
        typeof value !== 'number' || !Number.isInteger(value) || value<1 || value>5))) {
      schemaErrors.push({code:'invalid_value',field:'scores',...idMeta,entryIndex,message:'Invalid rubric scores'});
    }
    if (hasOwn(item,'confidence') && (typeof item.confidence !== 'number' || !Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1)) {
      schemaErrors.push({code:'invalid_value',field:'confidence',...idMeta,entryIndex,message:'Confidence must be between 0 and 1'});
    }
    if (hasOwn(item,'severity') && (item.severity !== 'warning' && item.severity !== 'error')) {
      schemaErrors.push({code:'invalid_value',field:'severity',...idMeta,entryIndex,message:'Invalid review severity'});
    }
    // 4. Validate optional string fields
    for (const strField of ['correctedKhmer', 'reason', 'category', 'timestampEvidence'] as const) {
      if (hasOwn(item, strField) && item[strField] !== undefined) {
        if (typeof item[strField] !== 'string') {
          schemaErrors.push({
            code: 'invalid_type',
            field: strField,
            ...idMeta,
            entryIndex,
            message: `Field "${strField}" on ${targetLabel} must be a string (got ${describeJsType(item[strField])})`
          });
        }
      }
    }

    // 5. Validate optional timestamp proposal fields (finite numbers, non-negative, complete pair, end > start)
    const hasStart = hasOwn(item, 'proposedStartMs') && item.proposedStartMs !== undefined;
    const hasEnd = hasOwn(item, 'proposedEndMs') && item.proposedEndMs !== undefined;
    let validStartMs: number | undefined;
    let validEndMs: number | undefined;

    if (hasStart) {
      if (typeof item.proposedStartMs !== 'number') {
        schemaErrors.push({
          code: 'invalid_type',
          field: 'proposedStartMs',
          ...idMeta,
          entryIndex,
          message: `Field "proposedStartMs" on ${targetLabel} must be a finite number (got ${describeJsType(item.proposedStartMs)})`
        });
      } else if (!Number.isFinite(item.proposedStartMs)) {
        schemaErrors.push({
          code: 'invalid_value',
          field: 'proposedStartMs',
          ...idMeta,
          entryIndex,
          message: `Field "proposedStartMs" on ${targetLabel} must be a finite number (got ${String(item.proposedStartMs)})`
        });
      } else if (item.proposedStartMs < 0) {
        schemaErrors.push({
          code: 'invalid_timestamp',
          field: 'proposedStartMs',
          ...idMeta,
          entryIndex,
          message: `Field "proposedStartMs" on ${targetLabel} must be >= 0 (got ${item.proposedStartMs})`
        });
      } else {
        validStartMs = item.proposedStartMs;
      }
    }

    if (hasEnd) {
      if (typeof item.proposedEndMs !== 'number') {
        schemaErrors.push({
          code: 'invalid_type',
          field: 'proposedEndMs',
          ...idMeta,
          entryIndex,
          message: `Field "proposedEndMs" on ${targetLabel} must be a finite number (got ${describeJsType(item.proposedEndMs)})`
        });
      } else if (!Number.isFinite(item.proposedEndMs)) {
        schemaErrors.push({
          code: 'invalid_value',
          field: 'proposedEndMs',
          ...idMeta,
          entryIndex,
          message: `Field "proposedEndMs" on ${targetLabel} must be a finite number (got ${String(item.proposedEndMs)})`
        });
      } else if (item.proposedEndMs < 0) {
        schemaErrors.push({
          code: 'invalid_timestamp',
          field: 'proposedEndMs',
          ...idMeta,
          entryIndex,
          message: `Field "proposedEndMs" on ${targetLabel} must be >= 0 (got ${item.proposedEndMs})`
        });
      } else {
        validEndMs = item.proposedEndMs;
      }
    }

    if (hasStart !== hasEnd) {
      const missingField = hasStart ? 'proposedEndMs' : 'proposedStartMs';
      schemaErrors.push({
        code: 'invalid_timestamp',
        field: missingField,
        ...idMeta,
        entryIndex,
        message: `Incomplete timestamp proposal on ${targetLabel}: both "proposedStartMs" and "proposedEndMs" must be provided together`
      });
    } else if (validStartMs !== undefined && validEndMs !== undefined && validEndMs <= validStartMs) {
      schemaErrors.push({
        code: 'invalid_timestamp',
        field: 'proposedEndMs',
        ...idMeta,
        entryIndex,
        message: `Invalid timestamp proposal on ${targetLabel}: proposedEndMs (${validEndMs}) must be greater than proposedStartMs (${validStartMs})`
      });
    }

    // 6. Validate ID membership & uniqueness
    if (validId !== undefined) {
      if (!expectedSet.has(validId)) {
        unknownIds.push(validId);
        idErrors.push({
          code: 'unknown_id',
          field: 'id',
          subtitleId: validId,
          entryIndex,
          message: `Unknown/invented subtitle ID #${validId} at reviews[${entryIndex}]`
        });
        continue;
      }
      if (seenIds.has(validId)) {
        duplicateIds.push(validId);
        idErrors.push({
          code: 'duplicate_id',
          field: 'id',
          subtitleId: validId,
          entryIndex,
          message: `Duplicate review entry for subtitle ID #${validId} at reviews[${entryIndex}]`
        });
        continue;
      }
      seenIds.add(validId);

      const entryHasSchemaError = schemaErrors.length > entrySchemaErrorsStart;
      if (!entryHasSchemaError) {
        reviewsById.set(validId, {
          id: validId,
          approved: item.approved as boolean,
          scores: item.scores as ReviewScores,
          category: typeof item.category === 'string' ? item.category.trim() : undefined,
          severity: item.severity === 'warning' || item.severity === 'error' ? item.severity : undefined,
          confidence: typeof item.confidence === 'number' ? item.confidence : undefined,
          correctedKhmer: typeof item.correctedKhmer === 'string' ? item.correctedKhmer.trim() : undefined,
          reason: typeof item.reason === 'string' ? item.reason.trim() : undefined,
          proposedStartMs: validStartMs,
          proposedEndMs: validEndMs,
          timestampEvidence: typeof item.timestampEvidence === 'string' ? item.timestampEvidence.trim() : undefined
        });
      }
    }
  }

  const missingIds = expectedIds.filter((id) => !seenIds.has(id));
  const validationErrors = [...schemaErrors, ...idErrors];

  if (schemaErrors.length > 0) {
    return {
      ok: false,
      error: 'invalid_schema',
      errorDetail: schemaErrors.map((e) => e.message).join('; '),
      validationErrors,
      reviewsById: new Map(),
      duplicateIds,
      unknownIds,
      missingIds: [...expectedIds]
    };
  }

  if (duplicateIds.length > 0) {
    return {
      ok: false,
      error: 'duplicate_id',
      errorDetail: `Duplicate review ID(s): ${duplicateIds.join(', ')}`,
      validationErrors,
      reviewsById: new Map(),
      duplicateIds,
      unknownIds,
      missingIds
    };
  }

  if (unknownIds.length > 0) {
    return {
      ok: false,
      error: 'unknown_id',
      errorDetail: `Unknown/invented subtitle ID(s): ${unknownIds.join(', ')}`,
      validationErrors,
      reviewsById: new Map(),
      duplicateIds,
      unknownIds,
      missingIds
    };
  }

  return {
    ok: true,
    validationErrors: [],
    reviewsById,
    duplicateIds: [],
    unknownIds: [],
    missingIds
  };
}

/**
 * Strictly validate structured reviewer JSON output:
 * - Rejects empty / malformed JSON
 * - Strictly validates field types, required fields, timestamp proposals, and rejects unexpected properties
 * - Rejects duplicate subtitle IDs
 * - Rejects unknown / invented subtitle IDs
 * - Tracks missing subtitle IDs without marking them approved
 */
export function validateStructuredReviewOutput(
  rawText: string,
  expectedIds: number[],
  requireDetails = false
): ReviewValidationResult {
  if (!rawText || !String(rawText).trim()) {
    const err: ReviewValidationError = {
      code: 'empty_response',
      field: '$',
      message: 'Reviewer returned an empty response'
    };
    return {
      ok: false,
      error: 'empty_response',
      errorDetail: err.message,
      validationErrors: [err],
      reviewsById: new Map(),
      duplicateIds: [],
      unknownIds: [],
      missingIds: [...expectedIds]
    };
  }

  const jsonSlice = extractJsonPayload(rawText);
  if (!jsonSlice) {
    const err: ReviewValidationError = {
      code: 'malformed_json',
      field: '$',
      message: 'Could not locate a JSON object in reviewer response'
    };
    return {
      ok: false,
      error: 'malformed_json',
      errorDetail: err.message,
      validationErrors: [err],
      reviewsById: new Map(),
      duplicateIds: [],
      unknownIds: [],
      missingIds: [...expectedIds]
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonSlice);
  } catch (err: any) {
    const detail = `JSON parse failed: ${err?.message || 'invalid JSON'}`;
    const vErr: ReviewValidationError = {
      code: 'malformed_json',
      field: '$',
      message: detail
    };
    return {
      ok: false,
      error: 'malformed_json',
      errorDetail: detail,
      validationErrors: [vErr],
      reviewsById: new Map(),
      duplicateIds: [],
      unknownIds: [],
      missingIds: [...expectedIds]
    };
  }

  return validateStructuredReviewPayload(parsed, expectedIds, requireDetails);
}

/**
 * Initialize separated translation-protection fields on a subtitle cue without mutating timestamps or IDs.
 */
export function ensureCueProtectionFields(cue: any, fallbackId?: number): void {
  if (!cue || typeof cue !== 'object') return;
  const stableId = ensureStableCueIdentity(cue, fallbackId);
  if (cue.originalChinese === undefined) {
    cue.originalChinese = String(cue.text || '');
  }
  if (cue.originalTranslation === undefined) {
    cue.originalTranslation = String(cue.translatedText || '');
  }
  if (cue.finalTranslation === undefined) {
    cue.finalTranslation = String(cue.translatedText || '');
  }
  if (!Array.isArray(cue.revisionHistory)) {
    cue.revisionHistory = cue.originalTranslation
      ? [
          {
            agent: 'translator' as RevisionAgent,
            subtitleId: stableId,
            text: cue.originalTranslation,
            reason: 'Initial translation draft',
            timestamp: new Date().toISOString()
          }
        ]
      : [];
  } else {
    for (const entry of cue.revisionHistory) {
      if (entry && typeof entry === 'object' && entry.subtitleId === undefined) {
        entry.subtitleId = stableId;
      }
    }
  }
}

/**
 * Record an agent's suggestion while preserving originalChinese, originalTranslation,
 * geminiSuggestion, chatgptSuggestion, approvedCorrection, and finalTranslation separately.
 * Never overwrites human-approved translations unless explicitly authorized.
 */
export function recordAgentSuggestion(
  cue: any,
  params: {
    agent: 'gemini_pro_reviewer' | 'chatgpt_reviewer';
    suggestedKhmer: string;
    reason?: string;
    autoApply: boolean;
  }
): { applied: boolean; blockedByHumanApproval: boolean } {
  ensureCueProtectionFields(cue);
  const stableId = getStableCueId(cue);
  const nowIso = new Date().toISOString();

  if (params.agent === 'gemini_pro_reviewer') {
    cue.geminiSuggestion = params.suggestedKhmer;
  } else {
    cue.chatgptSuggestion = params.suggestedKhmer;
  }

  cue.revisionHistory.push({
    agent: params.agent,
    subtitleId: stableId,
    text: params.suggestedKhmer,
    reason: params.reason || undefined,
    timestamp: nowIso
  });

  if (cue.humanApproved || cue.locked) {
    return { applied: false, blockedByHumanApproval: true };
  }

  if (params.autoApply) {
    cue.translatedText = params.suggestedKhmer;
    cue.finalTranslation = params.suggestedKhmer;
    return { applied: true, blockedByHumanApproval: false };
  }

  return { applied: false, blockedByHumanApproval: false };
}

/**
 * Human approves a specific correction (locks it against silent agent overwrites).
 */
export function applyHumanApproval(cue: any, approvedText: string, reason = 'Human approved'): void {
  ensureCueProtectionFields(cue);
  const stableId = getStableCueId(cue);
  cue.approvedCorrection = approvedText;
  cue.finalTranslation = approvedText;
  cue.translatedText = approvedText;
  cue.humanApproved = true;
  cue.revisionHistory.push({
    agent: 'human',
    subtitleId: stableId,
    text: approvedText,
    reason,
    timestamp: new Date().toISOString()
  });
}

export interface ExportSafetyEvaluation {
  allowed: boolean;
  blockingReasons: string[];
  warnings: string[];
  blockingErrorCount: number;
  warningCount: number;
  pendingHumanApprovalCount: number;
  failedBatchCount: number;
}

/**
 * Returns true if a QA finding still requires explicit human review/approval
 * (either unapplied, or an explicit rejection even when an AI correction candidate was proposed/applied).
 */
export function isFindingPendingHumanApproval(finding: {
  applied?: boolean;
  humanApproved?: boolean;
  reverted?: boolean;
  category?: string;
}): boolean {
  if (!finding) return false;
  if (finding.humanApproved || finding.reverted) return false;
  if (!finding.applied) return true;
  if (finding.category === 'reviewer_rejected') return true;
  return false;
}

/**
 * Returns true if a QA finding is an unresolved blocking error that must prevent export.
 */
export function isBlockingQaFinding(finding: {
  severity?: string;
  applied?: boolean;
  humanApproved?: boolean;
  reverted?: boolean;
  category?: string;
}): boolean {
  if (!finding) return false;
  if (finding.humanApproved || finding.reverted) return false;
  if (!finding.applied) {
    return (
      finding.severity === 'error' ||
      finding.category === 'reviewer_rejected' ||
      finding.category === 'invalid_correction' ||
      finding.category === 'deterministic_guard' ||
      finding.category === 'missing_review'
    );
  }
  // An explicit rejection (approved: false) remains unresolved until human approves or reverts it
  if (finding.category === 'reviewer_rejected') return true;
  return false;
}

/**
 * Evaluate whether a job is safe to export based on deterministic Quality Control
 * and AI Workforce QA / human-approval state.
 * Separates blocking errors & pending human approvals from non-blocking warnings.
 */
export function evaluateExportSafety(params: {
  qualityReport?: {
    passed?: boolean;
    errorCount?: number;
    warningCount?: number;
    issues?: Array<{ severity?: string; category?: string; message?: string }>;
  } | null;
  workforceState?: {
    workflowStage?: string;
    approvalStatus?: string;
    warnings?: string[];
    missingReviewSummary?: { count?: number; subtitleIds?: number[] };
    stageStates?: {
      gemini_pro_reviewer?: { status?: string; reason?: string | null };
      chatgpt_reviewer?: { status?: string; reason?: string | null };
      deterministic_qa?: { status?: string; reason?: string | null };
      human_approval?: { status?: string; reason?: string | null };
    };
    batches?: Array<{
      stage?: string;
      pendingRecheck?: boolean;
      batchIndex?: number;
      lastError?: string | null;
      missingReviewCount?: number;
      missingReviewIds?: number[];
    }>;
    translationFindings?: Array<{
      subtitleId?: number;
      severity?: string;
      category?: string;
      applied?: boolean;
      humanApproved?: boolean;
      reverted?: boolean;
      message?: string;
    }>;
    timestampProposals?: Array<{ status?: string }>;
  } | null;
}): ExportSafetyEvaluation {
  const blockingReasons: string[] = [];
  const warnings: string[] = [];
  let blockingErrorCount = 0;
  let warningCount = 0;
  let pendingHumanApprovalCount = 0;
  let failedBatchCount = 0;

  const qc = params.qualityReport;
  if (qc) {
    const qcErrors = Array.isArray(qc.issues)
      ? qc.issues.filter((it) => it?.severity === 'error')
      : [];
    const qcWarnings = Array.isArray(qc.issues)
      ? qc.issues.filter((it) => it?.severity === 'warning')
      : [];
    const errCount = Math.max(Number(qc.errorCount || 0), qcErrors.length);
    const warnCount = Math.max(Number(qc.warningCount || 0), qcWarnings.length);

    if (errCount > 0 || qc.passed === false) {
      blockingErrorCount += Math.max(1, errCount);
      const preview = qcErrors
        .slice(0, 3)
        .map((e) => e.message)
        .filter(Boolean)
        .join('; ');
      blockingReasons.push(
        `Deterministic QC found ${Math.max(1, errCount)} blocking error(s)${preview ? `: ${preview}` : ''}`
      );
    }
    if (warnCount > 0) {
      warningCount += warnCount;
      warnings.push(`Deterministic QC reported ${warnCount} non-blocking warning(s)`);
    }
  }

  const wf = params.workforceState;
  if (wf) {
    const batches = Array.isArray(wf.batches) ? wf.batches : [];
    const failedBatches = batches.filter((b) => b?.stage === 'failed' || b?.pendingRecheck);
    const changesRequestedBatches = batches.filter((b) => b?.stage === 'changes_requested');
    failedBatchCount = failedBatches.length;

    if (failedBatches.length > 0) {
      blockingErrorCount += failedBatches.length;
      const errDetail = failedBatches
        .slice(0, 2)
        .map((b) => b.lastError || `Batch #${(b.batchIndex ?? 0) + 1} failed`)
        .join('; ');
      blockingReasons.push(`${failedBatches.length} review batch(es) failed: ${errDetail}`);
    }

    const findings = Array.isArray(wf.translationFindings) ? wf.translationFindings : [];
    const blockingFindings = findings.filter((f) => isBlockingQaFinding(f));
    const pendingFindings = findings.filter((f) => isFindingPendingHumanApproval(f));
    const nonBlockingAppliedWarnings = findings.filter(
      (f) => f && f.severity === 'warning' && f.applied && !isBlockingQaFinding(f)
    );

    if (blockingFindings.length > 0) {
      blockingErrorCount += blockingFindings.length;
      blockingReasons.push(
        `${blockingFindings.length} unresolved blocking QA finding(s) must be approved, fixed, or reverted before export`
      );
    }

    const unresolvedMissingFindingIds = findings
      .filter((f) => f && f.category === 'missing_review' && !f.humanApproved && !f.reverted)
      .map((f) => f.subtitleId)
      .filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0);
    const summaryMissingIds = Array.isArray(wf.missingReviewSummary?.subtitleIds)
      ? wf.missingReviewSummary.subtitleIds.filter((id) => Number.isInteger(id) && id > 0)
      : [];
    const unresolvedMissingIds = [...new Set([...unresolvedMissingFindingIds, ...summaryMissingIds])];
    const unresolvedMissingCount = Math.max(
      unresolvedMissingIds.length,
      Number(wf.missingReviewSummary?.count || 0)
    );
    if (unresolvedMissingCount > 0 && unresolvedMissingFindingIds.length === 0) {
      blockingErrorCount += unresolvedMissingCount;
      blockingReasons.push(
        `${unresolvedMissingCount} required review ID(s) are missing${unresolvedMissingIds.length > 0 ? ` (IDs: ${unresolvedMissingIds.join(', ')})` : ''}`
      );
    }

    const pendingProposals = (Array.isArray(wf.timestampProposals) ? wf.timestampProposals : []).filter(
      (p) => p?.status === 'proposed'
    );

    pendingHumanApprovalCount = pendingFindings.length + pendingProposals.length;
    if (pendingProposals.length > 0) {
      blockingReasons.push(`${pendingProposals.length} pending timestamp proposal(s) awaiting human decision`);
    }
    if (changesRequestedBatches.length > 0 && blockingFindings.length === 0) {
      pendingHumanApprovalCount += changesRequestedBatches.length;
      blockingReasons.push(
        `${changesRequestedBatches.length} batch(es) still require human review (changes_requested)`
      );
    }

    if (wf.stageStates?.deterministic_qa?.status === 'FAILED' && blockingReasons.length === 0) {
      blockingErrorCount++;
      blockingReasons.push(
        wf.stageStates.deterministic_qa.reason || 'Deterministic QA stage failed'
      );
    }
    if (wf.workflowStage === 'FAILED' && blockingReasons.length === 0) {
      blockingErrorCount++;
      blockingReasons.push('Workflow failed — resolve failed stages before exporting');
    }
    if (
      (wf.stageStates?.human_approval?.status === 'WAITING_FOR_APPROVAL' ||
        wf.workflowStage === 'WAITING_FOR_APPROVAL') &&
      pendingHumanApprovalCount === 0 &&
      blockingReasons.length === 0
    ) {
      pendingHumanApprovalCount++;
      blockingReasons.push(
        wf.stageStates?.human_approval?.reason || 'Workflow is waiting for human approval before export'
      );
    }

    if (nonBlockingAppliedWarnings.length > 0) {
      warningCount += nonBlockingAppliedWarnings.length;
      warnings.push(`${nonBlockingAppliedWarnings.length} non-blocking AI phrasing polish note(s)`);
    }
    if (Array.isArray(wf.warnings) && wf.warnings.length > 0) {
      for (const w of wf.warnings) {
        if (w && !warnings.includes(w)) {
          warningCount++;
          warnings.push(w);
        }
      }
    }
  }

  return {
    allowed: blockingReasons.length === 0,
    blockingReasons,
    warnings,
    blockingErrorCount,
    warningCount,
    pendingHumanApprovalCount,
    failedBatchCount
  };
}

/**
 * Revert a cue back to its original draft translation (supports undo / human override).
 */
export function revertCueToOriginal(cue: any, reason = 'Reverted to original draft'): string {
  ensureCueProtectionFields(cue);
  const stableId = getStableCueId(cue);
  const original = String(cue.originalTranslation || cue.translatedText || '');
  cue.approvedCorrection = original;
  cue.finalTranslation = original;
  cue.translatedText = original;
  cue.humanApproved = true;
  cue.revisionHistory.push({
    agent: 'human',
    subtitleId: stableId,
    text: original,
    reason,
    timestamp: new Date().toISOString()
  });
  return original;
}
