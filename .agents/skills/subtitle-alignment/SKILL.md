---
name: subtitle-alignment
description: >-
  Guides conditional subtitle timing validation and speech synchronization for
  Donghua episodes. Preserves valid original timestamps unless evidence indicates
  sync drift, overlap, or duration defects; uses Whisper word-level ASR, Silero
  VAD, and hardsub OCR when alignment repair is warranted; and force-aligns dubbed
  subtitles to placed Khmer audio without hard-truncation. Use when fixing subtitle
  timing, drift, overlaps, or audio-subtitle sync.
---

# Subtitle Alignment & Conditional Sync Skill

Synchronize subtitles to actual speech only when evidence indicates a timing defect — never blindly overwrite already-accurate timestamps.

## Activation Conditions

Activate this skill when the user asks to:
- Fix subtitle timing, sync drift, overlapping cues, or too-short/too-long durations.
- Align subtitles to video speech using Whisper ASR, Silero VAD, or hardsub OCR.
- Force-align subtitles to dubbed Khmer voiceover audio.
- Debug `whisperAligner.js`, `hardsubAligner.js`, `timestamp-validator.ts`, or `alignCuesToDubbedPlacements`.

## Conditional Alignment Workflow (Subtitle-Only / Original Audio)

1. **Parse**: Parse original timestamps via `parseSubtitles` (`backend/src/engine/subtitleParser.js`).
2. **Validate Structure**: Check format, monotonicity, negative/inverted spans, overlaps, and reading speed via `auditCuesTimestampQa` (`backend/src/workforce/timestamp-validator.ts`).
3. **Inspect Sync**: Evaluate whether existing timestamps already match speech boundaries (e.g., hardsub-locked or verified SRT).
4. **Word-Level ASR (Conditional)**: When sync drift or missing timing is evidenced, run `extractVoiceTimeline` (`whisperAligner.js`).
5. **VAD Boundary Refinement (Conditional)**: Refine onset/offset boundaries with `refineWhisperCuesWithVad` (Silero VAD).
6. **Compare Before Mutating**: Compare original timestamps against detected speech boundaries; require explicit timing evidence before proposing shifts (`validateTimestampProposal`).
7. **Targeted Repair**: Repair only cues with evidenced sync errors, overlaps, or duration violations; preserve valid original timestamps whenever possible.
8. **Revalidate**: Confirm zero overlaps, zero negative/inverted timestamps, and valid duration bounds (`250ms`–`12000ms`).

## Dubbed Audio Forced Alignment Workflow

When exporting Khmer voiceover dubbing:
1. Synthesize Khmer audio without hard-truncating PCM (`decodeMp3ToFittedPcm` with pitch-preserving `atempo`).
2. Place dubbed segments with at least `45ms` separation between speakers (`buildVoiceoverWavTrack`).
3. Force-align exported/burned subtitles to the actual placed Khmer audio boundaries (`alignCuesToDubbedPlacements` in `subBurner.js`).
4. Verify zero overlaps and tight audio-subtitle lock via `validateAudioSegments` (`qualityControl.js`).

## Mandatory Constraints

- You MUST NOT allow AI reviewers to invent timestamp changes without timing/audio evidence (`validateTimestampProposal` rejects proposals with empty reason/evidence).
- Deterministic timing validation (`timestamp-validator.ts`) MUST remain authoritative over AI timestamp suggestions.
- You MUST NOT hard-truncate dubbed audio (`pcm.subarray`) to fit an old timestamp window.
- You MUST preserve original `startMs`/`endMs`, stable cue IDs, and cue ordering across every translation/QA stage; only `translatedText` may change.
- You MUST NOT apply global timestamp offsets without verified evidence; corrections are per-cue, evidence-backed, and human-approved.
- You MUST detect duplicate segments (identical window + text) and cues ending beyond the original media duration, while preserving intentional simultaneous dialogue (same window, different text).

## References

- Whisper ASR + Silero VAD + Hardsub workflow: [whisper-vad-workflow.md](references/whisper-vad-workflow.md)
- Deterministic timestamp validation rules: [timestamp-validation.md](references/timestamp-validation.md)
- Timestamp accuracy & synchronization policy: [timestamp-accuracy-policy.md](references/timestamp-accuracy-policy.md)

## Completion Criteria

- All cues are strictly ordered with `startMs >= 0`, `endMs > startMs`, and zero unintended overlaps.
- No cue ends beyond the original media duration, and duplicate segments are reported (never auto-removed).
- Valid original timestamps were preserved unless evidenced sync defects required repair.
- For dubbed outputs, subtitles are locked to placed Khmer audio boundaries.
