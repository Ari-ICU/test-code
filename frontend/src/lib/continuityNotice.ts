export type ContinuityReviewStatus =
  | 'skipped'
  | 'completed_no_changes'
  | 'completed_with_edits'
  | 'failed';

export interface ContinuityReviewSummary {
  status: ContinuityReviewStatus;
  reviewed?: number;
  updated?: number;
  boundaries?: number;
  error?: string;
}

export const CONTINUITY_FAILED_MESSAGE =
  'Subtitles are ready. The continuity check couldn’t finish. Review names and forms of address where video segments join.';

export function getContinuityWarningMessage(
  review?: ContinuityReviewSummary | null
): string | null {
  if (review?.status === 'failed') {
    return CONTINUITY_FAILED_MESSAGE;
  }
  return null;
}
