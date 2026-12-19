import { validateStructuredReviewOutput, ReviewValidationResult } from './review-validator';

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
  guard: () => void, submit: (items: {id: number}[], part: number, hint: string) => Promise<string>
): Promise<ReviewValidationResult> {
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
