import { extractJsonPayload, validateStructuredReviewPayload, validateStructuredReviewOutput, ReviewValidationResult } from './review-validator';

export function reviewFormat(dimensions: readonly string[]) {
  const scores = Object.fromEntries(dimensions.map(key => [key, 5]));
  return 'Return only valid JSON. Use one flat object per ID. Put the replacement string in correctedKhmer with reason, category, severity and confidence on that same object. Never use correction or corrections fields. Example shapes (use actual IDs and ratings): ' +
    JSON.stringify({ reviews: [
      { id: 1, approved: true, scores },
      { id: 2, approved: false, correctedKhmer: '<Khmer text>', reason: '<reason>', category: 'meaning', severity: 'error', confidence: 0.9, scores }
    ] }) + '\n';
}

function repairHint(result: ReviewValidationResult): string | undefined {
  if (result.error === 'malformed_json' || result.error === 'empty_response') {
    return 'The last reply was unreadable. Return one JSON object with double-quoted keys and strings. No comments, trailing commas or Markdown.';
  }
  if (result.error !== 'invalid_schema' || !result.validationErrors.length) return;
  const repairable = result.validationErrors.every(e => e.field === 'scores' ||
    (e.code === 'unexpected_field' && (e.field === 'correction' || e.field === 'corrections')));
  if (!repairable) return;
  return 'The last reply used the wrong fields. Write the full Khmer line as a string in correctedKhmer. Keep reason, category, severity and confidence beside it. Use only the listed scores with integer values 1 to 5.';
}

// Retry only completed replies with a known formatting error. Split at most
// twice, keeping valid sibling groups private until every expected ID passes.
export async function recoverReview(
  raw: string, items: {id: number}[], requireDetails: boolean,
  guard: () => void, submit: (items: {id: number}[], part: number, hint: string) => Promise<string>,
  dimensions?: readonly string[],
  report?: (reason:string) => void
): Promise<ReviewValidationResult> {
  if (dimensions) return recoverCompactReview(raw, items, requireDetails, guard, submit, dimensions, report);
  const initial = validateStructuredReviewOutput(raw, items.map(item => item.id), requireDetails);
  const hint = repairHint(initial);
  if (!hint || !items.length) return initial;

  const reviewsById: ReviewValidationResult['reviewsById'] = new Map();
  let requests = 0;
  const split = (group: typeof items) => {
    const mid = Math.ceil(group.length / 2);
    return [group.slice(0, mid), group.slice(mid)].filter(part => part.length);
  };
  const pending = split(items).map(group => ({group, hint, depth: 1}));
  while (pending.length) {
    const task = pending.shift()!;
    const ids = task.group.map(item => item.id);
    guard();
    const reply = await submit(task.group, ++requests, task.hint + ' Review exactly these IDs once each: ' + ids.join(', ') + '.');
    guard();
    const result = validateStructuredReviewOutput(reply, ids, requireDetails);
    if (!result.ok) {
      const nextHint = repairHint(result);
      if (!nextHint || task.depth >= 2 || ids.length === 1) return result;
      pending.unshift(...split(task.group).map(group => ({group, hint: nextHint, depth: 2})));
      continue;
    }
    if (result.missingIds.length) {
      return { ...initial, errorDetail: 'Incomplete retry. Missing IDs ' + result.missingIds.join(', ') };
    }
    for (const [id, review] of result.reviewsById) reviewsById.set(id, review);
  }
  return { ok: true, reviewsById, missingIds: [], duplicateIds: [], unknownIds: [], validationErrors: [] };
}

// V8 uses short score arrays on the wire. Expand them only with the rubric
// from the current pass, then run the same strict validator as legacy JSON.
export function compactReviewFormat(dimensions: readonly string[]) {
  const ones = dimensions.map(() => 5);
  const low = dimensions.map((_, i) => (i === 0 ? 2 : 4));
  return 'Return ONLY raw JSON {"reviews":[...]} with NO markdown code fences and one flat object per ID. ' +
    'Use scores as an integer array (1–5) in this order: ' + dimensions.join(', ') + '. ' +
    'Example approval (omit optional fields, no nulls): ' + JSON.stringify({ id: 1, approved: true, scores: ones }) + '. ' +
    'Example change: ' + JSON.stringify({
      id: 2, approved: false, correctedKhmer: '<Khmer text>', reason: '<short reason>',
      category: 'meaning', severity: 'error', confidence: 0.9, scores: low
    }) + '. ' +
    'Rules: severity must be "error" or "warning"; confidence must be a number 0.0 to 1.0; never use correction/corrections or extra keys.\n';
}

const SEVERITY_SYNONYMS: Record<string, 'error' | 'warning'> = {
  error: 'error',
  critical: 'error',
  major: 'error',
  high: 'error',
  severe: 'error',
  warning: 'warning',
  warn: 'warning',
  minor: 'warning',
  medium: 'warning',
  low: 'warning',
  info: 'warning',
  suggestion: 'warning',
  style: 'warning'
};

function describeValidationFailure(result: ReviewValidationResult): string {
  if (!result.ok) {
    const msgs = result.validationErrors
      .slice(0, 3)
      .map((e) => (e.subtitleId ? `#${e.subtitleId} ${e.message}` : e.message))
      .filter(Boolean);
    if (msgs.length) return msgs.join('; ');
    return result.errorDetail || result.error || 'invalid_schema';
  }
  if (result.missingIds.length) {
    return `Missing IDs: ${result.missingIds.join(', ')}`;
  }
  return 'Unknown validation failure';
}

function buildCompactRepairHint(lastResult: ReviewValidationResult, groupIds: number[]): string {
  const details = describeValidationFailure(lastResult);
  return (
    `Previous reply failed validation (${details}). ` +
    'Return ONLY raw JSON {"reviews":[...]} with NO markdown fences, NO extra keys, severity strictly "error" or "warning", ' +
    'confidence as a number 0.0–1.0, and integer scores 1–5. ' +
    'Review exactly these IDs once each: ' + groupIds.join(', ')
  );
}

// Some replies contain the requested records as a bare JSON array or wrap
// fenced JSON with brief prose. Decode the complete JSON envelope cleanly
// without ever extracting an inner object from a truncated array.
function parseJsonRelaxed(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    const cleaned = text.replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(cleaned);
  }
}

function compactPayload(raw: string) {
  const trimmed = String(raw || '').trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const body = fence ? fence[1].trim() : trimmed;
  if (body.startsWith('[')) {
    const rows = parseJsonRelaxed(body);
    return { reviews: rows };
  }
  const firstBracket = body.indexOf('[');
  const firstBrace = body.indexOf('{');
  if (firstBracket >= 0 && (firstBrace < 0 || firstBracket < firstBrace)) {
    const lastBracket = body.lastIndexOf(']');
    if (lastBracket > firstBracket) {
      const rows = parseJsonRelaxed(body.slice(firstBracket, lastBracket + 1));
      if (Array.isArray(rows)) return { reviews: rows };
    }
  }
  return parseJsonRelaxed(extractJsonPayload(body) || '');
}

function readCompact(raw: string, items: {id:number}[], details: boolean, dimensions: readonly string[]) {
  const ids = items.map(i => i.id);
  let parsed: any;
  try { parsed = compactPayload(raw); }
  catch {
    // Never extract an inner object from a truncated array.
    const code = raw?.trim() ? 'malformed_json' : 'empty_response';
    return {ok:false, error:code, errorDetail:'Expected a complete JSON review',
      validationErrors:[{code, field:'$', message:'Cannot decode review'}],
      reviewsById:new Map(), duplicateIds:[], unknownIds:[], missingIds:ids} as ReviewValidationResult;
  }
  if (Array.isArray(parsed?.reviews)) {
    const optionalNullableFields = [
      'correctedKhmer', 'reason', 'category', 'severity', 'confidence',
      'timestampEvidence', 'proposedStartMs', 'proposedEndMs'
    ];
    const optionalStringFields = ['correctedKhmer', 'reason', 'category', 'severity', 'timestampEvidence'];
    for (const row of parsed.reviews) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      // Normalize string `correction` alias to `correctedKhmer` when `correctedKhmer` is absent.
      if (typeof row.correction === 'string' && !('correctedKhmer' in row)) {
        row.correctedKhmer = row.correction;
        delete row.correction;
      }
      // Gemini Pro frequently emits null for omitted optional fields (e.g. correctedKhmer: null on approved rows).
      for (const field of optionalNullableFields) {
        if (row[field] === null) delete row[field];
      }
      if (row.approved === true) {
        for (const field of optionalStringFields) {
          if (typeof row[field] === 'string' && !row[field].trim()) delete row[field];
        }
      }
      if (typeof row.severity === 'string') {
        const mapped = SEVERITY_SYNONYMS[row.severity.trim().toLowerCase()];
        if (mapped) row.severity = mapped;
      }
      if (typeof row.confidence === 'number' && Number.isFinite(row.confidence) && row.confidence > 1 && row.confidence <= 100) {
        row.confidence = Math.round(row.confidence) / 100;
      }
      const scores = row?.scores;
      if (Array.isArray(scores) && scores.length === dimensions.length) {
        const allValidNums = scores.every((v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 5);
        row.scores = Object.fromEntries(
          dimensions.map((d, i) => [d, allValidNums ? Math.min(5, Math.max(1, Math.round(scores[i]))) : scores[i]])
        );
      } else if (scores && typeof scores === 'object' && !Array.isArray(scores)) {
        for (const [k, v] of Object.entries(scores)) {
          if (dimensions.includes(k) && typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 5 && !Number.isInteger(v)) {
            scores[k] = Math.min(5, Math.max(1, Math.round(v)));
          }
        }
      }
    }
  }
  return validateStructuredReviewPayload(parsed, ids, details);
}

// Only salvage rows when the entire envelope and all identities are trustworthy.
// Do not expose any sibling results until every requested correction validates.
export async function recoverCompactReview(
  raw: string, items: {id:number}[], details: boolean,
  guard: () => void, submit: (items: {id:number}[], part:number, hint:string) => Promise<string>,
  dimensions: readonly string[],
  report?: (reason:string) => void
): Promise<ReviewValidationResult> {
  const result = readCompact(raw, items, details, dimensions);
  if (result.ok && !result.missingIds.length) return result;
  report?.(result.ok ? 'missing IDs: ' + result.missingIds.length :
    result.error + ' (' + result.validationErrors.map(e => e.code).slice(0,3).join(', ') + ')');
  if (result.error === 'unknown_id' || result.error === 'duplicate_id') return result;

  let rows: any[] = [];
  if (result.ok || result.error === 'invalid_schema') {
    try {
      const parsed = compactPayload(raw);
      if (Array.isArray(parsed?.reviews)) {
        const expected = new Set(items.map(i => i.id));
        if (parsed.reviews.some((row: any) => !expected.delete(row?.id))) return result;
        rows = parsed.reviews;
      }
    } catch {}
  }
  const accepted = new Map(result.reviewsById);
  if (!result.ok) {
    for (const row of rows) {
      const one = readCompact(JSON.stringify({reviews:[row]}), [row], details, dimensions);
      if (one.ok && one.reviewsById.has(row.id)) accepted.set(row.id, one.reviewsById.get(row.id)!);
    }
  }
  let pending = items.filter(i => !accepted.has(i.id));
  let part = 0;
  let lastResult = result;
  const maxRepairCalls = items.length > 10 ? 8 : 6;
  for (const limit of [10, 5, 1]) {
    if (!pending.length || part >= maxRepairCalls) break;
    const retry: typeof items = [];
    for (let i = 0; i < pending.length; i += limit) {
      if (part >= maxRepairCalls) break;
      const group = pending.slice(i, i + limit);
      const groupIds = group.map(g => g.id);
      guard();
      const reply = await submit(group, ++part, buildCompactRepairHint(lastResult, groupIds));
      guard();
      const next = readCompact(reply, group, details, dimensions);
      if (!next.ok || next.missingIds.length) {
        lastResult = next;
        report?.('repair ' + part + ': ' + (next.error || 'missing IDs: ' + next.missingIds.length));
      }
      if (!next.ok && (next.error === 'unknown_id' || next.error === 'duplicate_id')) return next;
      const repairedMap = new Map(next.reviewsById);
      if (!next.ok && next.error === 'invalid_schema') {
        try {
          const parsedNext = compactPayload(reply);
          if (Array.isArray(parsedNext?.reviews)) {
            const expectedGroup = new Set(groupIds);
            if (!parsedNext.reviews.some((r: any) => !expectedGroup.delete(r?.id))) {
              for (const row of parsedNext.reviews) {
                const one = readCompact(JSON.stringify({reviews:[row]}), [row], details, dimensions);
                if (one.ok && one.reviewsById.has(row.id)) repairedMap.set(row.id, one.reviewsById.get(row.id)!);
              }
            }
          }
        } catch {}
      }
      for (const item of group) {
        const valid = repairedMap.get(item.id);
        if (valid) accepted.set(item.id, valid);
        else retry.push(item);
      }
    }
    pending = retry;
  }
  if (accepted.size !== items.length) {
    const missing = items.filter(i => !accepted.has(i.id)).map(i => i.id);
    const reason = describeValidationFailure(lastResult);
    return {
      ...lastResult,
      ok: false,
      error: 'invalid_schema',
      errorDetail: `Incomplete review after bounded repair (${missing.length}/${items.length} missing; last error: ${reason})`,
      reviewsById: new Map(),
      missingIds: missing
    };
  }
  return {ok:true, reviewsById:accepted, missingIds:[], validationErrors:[], unknownIds:[], duplicateIds:[]};
}
