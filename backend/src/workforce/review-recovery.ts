import { validateStructuredReviewOutput, ReviewValidationResult } from './review-validator';

export function reviewFormat(dimensions: readonly string[]) {
  const scores = Object.fromEntries(dimensions.map(key => [key, 5]));
  return 'Return only valid JSON. Use one flat object per ID. Put the replacement string in correctedKhmer with reason, category, severity and confidence on that same object. Never use correction or corrections fields. Example shapes (use actual IDs and ratings): ' +
    JSON.stringify({ reviews: [
      { id: 1, approved: true, scores },
      { id: 2, approved: false, correctedKhmer: '<Khmer text>', reason: '<reason>', category: 'meaning', severity: 'error', confidence: 0.9, scores }
    ] }) + '\n';
}

// Only a completed, unusable reply permits new submissions. Never recursively
// split or expose a partial result to the code that writes cue revisions.
export async function recoverReview(
  raw: string, items: {id: number}[], requireDetails: boolean,
  guard: () => void, submit: (items: {id: number}[], part: number) => Promise<string>
): Promise<ReviewValidationResult> {
  const initial = validateStructuredReviewOutput(raw, items.map(item => item.id), requireDetails);
  const retryableSchema = initial.error === 'invalid_schema' && initial.validationErrors.length > 0 &&
    initial.validationErrors.every(error => error.field === 'scores' ||
      (error.code === 'unexpected_field' && (error.field === 'correction' || error.field === 'corrections')));
  if (!retryableSchema && initial.error !== 'malformed_json' && initial.error !== 'empty_response') return initial;

  const size = Math.ceil(items.length / 2);
  const reviewsById: ReviewValidationResult['reviewsById'] = new Map();
  for (let start = 0; start < items.length; start += size) {
    guard();
    const group = items.slice(start, start + size);
    const reply = await submit(group, start / size + 1);
    guard();
    const result = validateStructuredReviewOutput(reply, group.map(item => item.id), requireDetails);
    if (!result.ok) return result;
    if (result.missingIds.length) {
      return { ...initial, errorDetail: 'Incomplete retry. Missing IDs ' + result.missingIds.join(', ') };
    }
    for (const [id, review] of result.reviewsById) reviewsById.set(id, review);
  }
  return { ok: true, reviewsById, missingIds: [], duplicateIds: [], unknownIds: [], validationErrors: [] };
}
