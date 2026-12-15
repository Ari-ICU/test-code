export interface StructuredReviewItem {
  id: number;
  approved: boolean;
  correctedKhmer?: string;
  reason?: string;
  proposedStartMs?: number;
  proposedEndMs?: number;
  timestampEvidence?: string;
}

export interface ReviewValidationResult {
  ok: boolean;
  error?: 'empty_response' | 'malformed_json' | 'invalid_schema' | 'duplicate_id' | 'unknown_id';
  errorDetail?: string;
  reviewsById: Map<number, StructuredReviewItem>;
  duplicateIds: number[];
  unknownIds: number[];
  missingIds: number[];
}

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

/**
 * Strictly validate structured reviewer JSON output:
 * - Rejects malformed JSON
 * - Rejects duplicate subtitle IDs
 * - Rejects unknown / invented subtitle IDs
 * - Tracks missing subtitle IDs
 */
export function validateStructuredReviewOutput(
  rawText: string,
  expectedIds: number[]
): ReviewValidationResult {
  const reviewsById = new Map<number, StructuredReviewItem>();
  const expectedSet = new Set(expectedIds);

  if (!rawText || !String(rawText).trim()) {
    return {
      ok: false,
      error: 'empty_response',
      errorDetail: 'Reviewer returned an empty response',
      reviewsById,
      duplicateIds: [],
      unknownIds: [],
      missingIds: [...expectedIds]
    };
  }

  const jsonSlice = extractJsonPayload(rawText);
  if (!jsonSlice) {
    return {
      ok: false,
      error: 'malformed_json',
      errorDetail: 'Could not locate a JSON object in reviewer response',
      reviewsById,
      duplicateIds: [],
      unknownIds: [],
      missingIds: [...expectedIds]
    };
  }

  let parsed: any;
  try {
    parsed = JSON.parse(jsonSlice);
  } catch (err: any) {
    return {
      ok: false,
      error: 'malformed_json',
      errorDetail: `JSON parse failed: ${err?.message || 'invalid JSON'}`,
      reviewsById,
      duplicateIds: [],
      unknownIds: [],
      missingIds: [...expectedIds]
    };
  }

  if (!parsed || !Array.isArray(parsed.reviews)) {
    return {
      ok: false,
      error: 'invalid_schema',
      errorDetail: 'Expected top-level {"reviews": [...]} array',
      reviewsById,
      duplicateIds: [],
      unknownIds: [],
      missingIds: [...expectedIds]
    };
  }

  const duplicateIds: number[] = [];
  const unknownIds: number[] = [];

  for (const item of parsed.reviews) {
    if (!item || typeof item !== 'object') {
      return {
        ok: false,
        error: 'invalid_schema',
        errorDetail: 'Review entry must be a JSON object',
        reviewsById,
        duplicateIds,
        unknownIds,
        missingIds: [...expectedIds]
      };
    }
    const id = Number(item.id);
    if (!Number.isInteger(id) || !expectedSet.has(id)) {
      unknownIds.push(Number.isFinite(id) ? id : -1);
      continue;
    }
    if (reviewsById.has(id)) {
      duplicateIds.push(id);
      continue;
    }
    reviewsById.set(id, {
      id,
      approved: item.approved === true,
      correctedKhmer: typeof item.correctedKhmer === 'string' ? item.correctedKhmer.trim() : undefined,
      reason: typeof item.reason === 'string' ? item.reason.trim() : undefined,
      proposedStartMs: item.proposedStartMs !== undefined ? Number(item.proposedStartMs) : undefined,
      proposedEndMs: item.proposedEndMs !== undefined ? Number(item.proposedEndMs) : undefined,
      timestampEvidence: typeof item.timestampEvidence === 'string' ? item.timestampEvidence.trim() : undefined
    });
  }

  const missingIds = expectedIds.filter((id) => !reviewsById.has(id));

  if (duplicateIds.length > 0) {
    return {
      ok: false,
      error: 'duplicate_id',
      errorDetail: `Duplicate review ID(s): ${duplicateIds.join(', ')}`,
      reviewsById,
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
      reviewsById,
      duplicateIds,
      unknownIds,
      missingIds
    };
  }

  return {
    ok: true,
    reviewsById,
    duplicateIds,
    unknownIds,
    missingIds
  };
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

  if (cue.humanApproved) {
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
    const failedBatches = batches.filter((b) => b?.stage === 'failed');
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
