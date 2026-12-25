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
    'Rules: severity must be "error" or "warning"; confidence must be a number 0.0 to 1.0; do not echo input fields (chinese, khmer, startMs, endMs) or use correction/corrections.\n';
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

const APPROVED_NOOP_SEVERITIES = new Set(['none', 'ok', 'pass', 'n/a', 'na', '']);

const ECHOED_INPUT_FIELDS = [
  'chinese', 'khmer', 'startMs', 'endMs', 'proposedEditForVerification',
  'originalChinese', 'originalKhmer', 'source', 'translatedText', 'text'
];

const OPTIONAL_NULLABLE_FIELDS = [
  'correctedKhmer', 'reason', 'category', 'severity', 'confidence',
  'timestampEvidence', 'proposedStartMs', 'proposedEndMs'
];

const OPTIONAL_STRING_FIELDS = ['correctedKhmer', 'reason', 'category', 'severity', 'timestampEvidence'];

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
    'Return ONLY raw JSON {"reviews":[...]} with NO markdown fences, NO echoed input fields, ' +
    'severity strictly "error" or "warning", confidence as a number 0.0–1.0, and integer scores 1–5. ' +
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
    const cleaned = text
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(cleaned);
  }
}

function selectJsonCandidate(raw: string): string {
  const trimmed = String(raw || '').trim();
  const fences = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi)]
    .map((m) => m[1].trim())
    .filter(Boolean);
  if (!fences.length) {
    // Handle an unclosed leading ```json fence cleanly so bare arrays are still recognized.
    return trimmed.replace(/^```(?:json)?\s*/i, '').trim();
  }
  // Prefer the last fenced block containing "reviews", otherwise the last fenced block.
  for (let i = fences.length - 1; i >= 0; i--) {
    if (/"reviews"\s*:/.test(fences[i])) return fences[i];
  }
  return fences[fences.length - 1];
}

function compactPayload(raw: string) {
  const body = selectJsonCandidate(raw);
  if (!body) throw new Error('Empty payload');

  // 1. Bare JSON array at the root (e.g. `[{"id": 1, ...}]`, with optional trailing prose).
  //    Never fall through to object extraction if a root array is truncated.
  if (body.startsWith('[')) {
    const lastBracket = body.lastIndexOf(']');
    if (lastBracket > 0) {
      const rows = parseJsonRelaxed(body.slice(0, lastBracket + 1));
      if (Array.isArray(rows)) return { reviews: rows };
    }
    throw new Error('Malformed or truncated root JSON array');
  }

  // 2. Prefer `{...}` object extraction first so prose like "IDs [89, 90]: {"reviews":[...]}"
  //    never lets an inline bracket list hijack the JSON parser.
  const objSlice = extractJsonPayload(body);
  if (objSlice) {
    try {
      return parseJsonRelaxed(objSlice);
    } catch {
      // Fall through to bare array extraction if the object slice failed.
    }
  }

  // 3. Fallback: bare array embedded in prose (only when object extraction failed).
  const firstBracket = body.indexOf('[');
  const lastBracket = body.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    const rows = parseJsonRelaxed(body.slice(firstBracket, lastBracket + 1));
    if (Array.isArray(rows)) return { reviews: rows };
  }

  throw new Error('Cannot extract JSON payload');
}

function parseScoreValue(v: unknown): number | unknown {
  const n = typeof v === 'string' && /^\s*[1-5](?:\.\d+)?\s*$/.test(v) ? Number(v) : v;
  if (typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= 5) {
    return Math.min(5, Math.max(1, Math.round(n)));
  }
  return v;
}

function normalizeCompactRow(row: Record<string, any>, dimensions: readonly string[]) {
  // Drop echoed input fields from batchPayload so they never trigger unexpected_field.
  for (const field of ECHOED_INPUT_FIELDS) {
    if (field in row) delete row[field];
  }

  // Normalize common single-string aliases only when the canonical field is absent.
  if (!('correctedKhmer' in row)) {
    for (const alias of ['correction', 'revisedKhmer', 'fixedKhmer', 'suggestedKhmer']) {
      if (typeof row[alias] === 'string') {
        row.correctedKhmer = row[alias];
        delete row[alias];
        break;
      }
    }
  }
  if (!('reason' in row)) {
    for (const alias of ['explanation', 'comment']) {
      if (typeof row[alias] === 'string') {
        row.reason = row[alias];
        delete row[alias];
        break;
      }
    }
  }

  // Strip null/undefined for optional fields.
  for (const field of OPTIONAL_NULLABLE_FIELDS) {
    if (row[field] === null || row[field] === undefined) delete row[field];
  }

  if (row.approved === true) {
    for (const field of OPTIONAL_STRING_FIELDS) {
      if (typeof row[field] === 'string' && !row[field].trim()) delete row[field];
    }
    if (typeof row.severity === 'string' && APPROVED_NOOP_SEVERITIES.has(row.severity.trim().toLowerCase())) {
      delete row.severity;
    }
    if (typeof row.confidence === 'string' && !row.confidence.trim()) {
      delete row.confidence;
    }
  }

  if (typeof row.severity === 'string') {
    const mapped = SEVERITY_SYNONYMS[row.severity.trim().toLowerCase()];
    if (mapped) row.severity = mapped;
  }

  if (typeof row.confidence === 'string') {
    const cleaned = row.confidence.trim().replace(/%$/, '');
    if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
      const num = Number(cleaned);
      if (Number.isFinite(num)) row.confidence = num;
    }
  }
  if (typeof row.confidence === 'number' && Number.isFinite(row.confidence) && row.confidence > 1 && row.confidence <= 100) {
    row.confidence = Math.round(row.confidence) / 100;
  }

  const scores = row.scores;
  if (Array.isArray(scores) && scores.length === dimensions.length) {
    row.scores = Object.fromEntries(dimensions.map((d, i) => [d, parseScoreValue(scores[i])]));
  } else if (scores && typeof scores === 'object' && !Array.isArray(scores)) {
    for (const [k, v] of Object.entries(scores)) {
      if (dimensions.includes(k)) scores[k] = parseScoreValue(v);
    }
  }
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
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Array.isArray(parsed.reviews)) {
    // Strip harmless top-level wrapper keys (e.g. "notes", "summary") when "reviews" is present.
    if (Object.keys(parsed).length > 1) {
      parsed = { reviews: parsed.reviews };
    }
    for (const row of parsed.reviews) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      normalizeCompactRow(row, dimensions);
    }
  }
  return validateStructuredReviewPayload(parsed, ids, details);
}

function salvageValidRows(
  raw: string,
  expectedIds: number[],
  details: boolean,
  dimensions: readonly string[]
) {
  const salvaged = new Map<number, ReturnType<typeof validateStructuredReviewPayload>['reviewsById'] extends Map<number, infer V> ? V : never>();
  try {
    const parsed = compactPayload(raw);
    if (!Array.isArray(parsed?.reviews)) return salvaged;
    const expected = new Set(expectedIds);
    const seen = new Set<number>();
    for (const row of parsed.reviews) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      if (typeof row.id !== 'number' || !Number.isInteger(row.id)) continue;
      if (!expected.has(row.id) || seen.has(row.id)) continue;
      seen.add(row.id);
      const one = readCompact(JSON.stringify({ reviews: [row] }), [{ id: row.id }], details, dimensions);
      if (one.ok && one.reviewsById.has(row.id)) {
        salvaged.set(row.id, one.reviewsById.get(row.id)!);
      }
    }
  } catch {}
  return salvaged;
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

  const accepted = new Map(result.reviewsById);
  if (!result.ok && result.error === 'invalid_schema') {
    for (const [id, valid] of salvageValidRows(raw, items.map(i => i.id), details, dimensions)) {
      accepted.set(id, valid);
    }
  }

  let pending = items.filter(i => !accepted.has(i.id));
  let part = 0;
  let lastResult = result;
  const maxRepairCalls = items.length > 10 ? 8 : 6;
  let limit = Math.min(10, pending.length);

  while (pending.length && part < maxRepairCalls) {
    const chunkSize = Math.max(1, Math.min(limit, pending.length));
    const retry: typeof items = [];
    for (let i = 0; i < pending.length; i += chunkSize) {
      if (part >= maxRepairCalls) {
        retry.push(...pending.slice(i));
        break;
      }
      const group = pending.slice(i, i + chunkSize);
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
        for (const [id, valid] of salvageValidRows(reply, groupIds, details, dimensions)) {
          repairedMap.set(id, valid);
        }
      }
      for (const item of group) {
        const valid = repairedMap.get(item.id);
        if (valid) accepted.set(item.id, valid);
        else retry.push(item);
      }
    }
    pending = retry;
    if (chunkSize === 1) break;
    limit = chunkSize <= 2 ? 1 : Math.ceil(chunkSize / 2);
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
