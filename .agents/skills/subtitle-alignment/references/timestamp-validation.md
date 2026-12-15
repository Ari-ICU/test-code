# Deterministic Timestamp Validation Rules

Authoritative implementation: `backend/src/workforce/timestamp-validator.ts` and `backend/src/engine/subtitleParser.js`.

## Hard Validation Bounds (`validateTimestampProposal`)

- `startMs >= 0` and `endMs >= 0` (no negative timestamps).
- `endMs > startMs` (no inverted timestamps).
- `250ms <= (endMs - startMs) <= 12000ms` (minimum/maximum cue duration).
- `proposedStartMs >= prevCue.endMs` and `proposedEndMs <= nextCue.startMs` (zero overlap with neighbors).
- Non-empty `reason` or `evidence` string is REQUIRED for every AI or manual timestamp proposal.
- `proposedEndMs <= maxDurationSec * 1000 + 500` when media duration is known.

## Reading Speed & Audit (`auditCuesTimestampQa`)

- Flags cues exceeding `28` Khmer characters/second (`reading_speed` warning).
- Detects `negative`, `inverted`, `overlap`, `too_short`, `too_long`, `out_of_order`, and `reading_speed` issues.
- Generates deterministic repair proposals awaiting explicit user approval (`approveTimestampProposal` / `rejectTimestampProposal`).
