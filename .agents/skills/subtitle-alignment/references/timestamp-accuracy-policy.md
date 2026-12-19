# Real-Time Subtitle Timestamp Accuracy & Synchronization Policy

Governing policy for every translation, QA, alignment, dubbing, and export stage.
The original media timeline is the single source of truth.

## 1. Timestamp integrity

- Treat original media timestamps as the authoritative timing source.
- Never invent, estimate, or hallucinate timestamps.
- Preserve original start and end timestamps unless verified timing evidence requires correction.
- Never change timestamps because the Khmer translation is longer or shorter.
- Never use AI processing time, response time, or system clock time as subtitle timestamps.
- Enforcement: AI reviewers may only emit `proposedStartMs` / `proposedEndMs` suggestions with
  `timestampEvidence`; `validateTimestampProposal` (`backend/src/workforce/timestamp-validator.ts`)
  rejects suggestions with empty reason/evidence and deterministic QA never applies them without
  explicit human approval (`approveTimestampProposal`).

## 2. Real-time synchronization

- Subtitles must display when dialogue begins and disappear when it ends, without cumulative drift,
  at millisecond precision, under seek/pause/resume/speed changes.
- Enforcement: cues are stored as integer `startMs`/`endMs` (`backend/src/engine/subtitleParser.js`);
  exports format them losslessly (`HH:MM:SS,mmm` for SRT, `HH:MM:SS.mmm` for VTT). Dubbed outputs are
  force-aligned to placed Khmer audio boundaries (`alignCuesToDubbedPlacements`), never to synthesis
  or processing wall-clock time.

## 3. Timestamp validation

Every segment is validated by `auditCuesTimestampQa` and `validateSubtitleContent`:

- Start time non-negative (`negative` / invalid-number error).
- End time strictly greater than start (`inverted` error).
- Chronological order (`out_of_order` error).
- Unintended overlaps (`overlap` error; justified dual-speaker/on-screen-sign overlaps may be
  human-approved and preserved).
- Duplicate segments (`duplicate` warning when an exact time window AND normalized text repeat an
  earlier cue; simultaneous cues with different text are intentional dialogue and stay unflagged).
- Missing/invalid timestamps (`negative` covers non-finite values).
- Never exceed original media duration (`exceeds_media_duration` error when ffprobe duration is
  cached for the job; proposals are likewise capped by `maxDurationSec`).

## 4. Translation pipeline protection

- Preserve segment IDs: stable cue identity via `getStableCueId`; strict batch parsing
  (`parseBatchTranslationResponse`) rejects shifted, duplicated, or unknown IDs wholesale.
- Preserve original ordering and exact `startMs`/`endMs`: translation and linguistic QA mutate only
  `translatedText`. Review prompts forbid timestamp edits; timestamp changes flow exclusively
  through validated, human-approved proposals.
- Never merge/split/remove/reorder segments without explicit authorization.

## 5. Timestamp correction

- Compare against verified audio alignment or original media timing only.
- Correct only the affected cue; preserve all unaffected timestamps.
- Never apply a global offset without verified evidence (per-cue proposals only;
  `shiftCuesWithOffset` is reserved for chunk remuxing back into the full movie timeline).
- Without reliable timing evidence, retain the original timestamp and flag the cue for review.

## 6. Output requirements

- SRT: `HH:MM:SS,mmm`; WebVTT: `HH:MM:SS.mmm`; internal storage: integer milliseconds.
- Preserve all segment IDs and timing metadata; return only requested structured output; never
  embed explanations inside subtitle content (batch-ID/label stripping via `stripLeadingBatchId`
  and `cleanTranslatedSubtitleText`).

## Final rule

Translation quality must never compromise timestamp accuracy. The original media timeline is the
single source of truth.
