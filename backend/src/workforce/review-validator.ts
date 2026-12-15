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
  text: string;
  reason?: string;
  timestamp: string;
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
export function ensureCueProtectionFields(cue: any): void {
  if (!cue || typeof cue !== 'object') return;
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
            text: cue.originalTranslation,
            reason: 'Initial translation draft',
            timestamp: new Date().toISOString()
          }
        ]
      : [];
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
  const nowIso = new Date().toISOString();

  if (params.agent === 'gemini_pro_reviewer') {
    cue.geminiSuggestion = params.suggestedKhmer;
  } else {
    cue.chatgptSuggestion = params.suggestedKhmer;
  }

  cue.revisionHistory.push({
    agent: params.agent,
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
  cue.approvedCorrection = approvedText;
  cue.finalTranslation = approvedText;
  cue.translatedText = approvedText;
  cue.humanApproved = true;
  cue.revisionHistory.push({
    agent: 'human',
    text: approvedText,
    reason,
    timestamp: new Date().toISOString()
  });
}

/**
 * Revert a cue back to its original draft translation (supports undo / human override).
 */
export function revertCueToOriginal(cue: any, reason = 'Reverted to original draft'): string {
  ensureCueProtectionFields(cue);
  const original = String(cue.originalTranslation || cue.translatedText || '');
  cue.approvedCorrection = original;
  cue.finalTranslation = original;
  cue.translatedText = original;
  cue.humanApproved = true;
  cue.revisionHistory.push({
    agent: 'human',
    text: original,
    reason,
    timestamp: new Date().toISOString()
  });
  return original;
}
