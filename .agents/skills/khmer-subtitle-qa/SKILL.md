---
name: khmer-subtitle-qa
description: >-
  Audits Khmer Donghua subtitles with configurable QA rules separating blocking
  errors from warnings, deterministic Unicode/script checks from AI linguistic
  review, sound-effect handling, intentional overlaps, and reviewer confidence.
  Use when reviewing Khmer grammar, auditing subtitle quality, or fixing Khmer
  text defects.
---

# Khmer Subtitle Quality Assurance Skill

Run configurable two-layer QA separating deterministic checks from AI linguistic review. You MUST NOT claim a subtitle is linguistically accurate or natural merely because deterministic Unicode validation passes.

## Activation Conditions

Activate this skill when the user asks to:
- Review Khmer grammar, naturalness, pronouns, or translation accuracy in subtitles.
- Check for broken Khmer Unicode, CJK/Thai/Lao/Pinyin leaks, missing lines, duplicate cues, or reading-speed issues.
- Run or debug `detectTranslationIssues`, `autoRepairCuesForExport`, `runFullQualityControl`, or `POST /api/jobs/:jobId/quality-check`.

## Configurable QA Policy

1. **Blocking Errors vs Warnings**:
   - **Blocking Errors** (MUST block export): corrupt/negative/inverted timestamps, missing translations on spoken cues, CJK/Thai/Lao script leaks, broken Khmer Unicode clusters, malformed SRT/VTT syntax.
   - **Warnings** (SHOULD be reviewed, MAY be overridden): reading-speed spikes, long lines, minor phrasing polish, justified dual-speaker overlaps.
2. **Configurable Reading-Speed Thresholds**: Default reading-speed threshold is `28` Khmer chars/sec (`auditCuesTimestampQa` in `timestamp-validator.ts`); callers MAY configure stricter (e.g., `20`–`24` cps for slow drama) or relaxed thresholds for rapid combat bursts.
3. **Intentional Overlapping Cues**: Unintended overlaps MUST be flagged, while justified simultaneous dual-speaker or on-screen sign overlaps MAY be explicitly permitted when marked/approved.
4. **Sound Effects Handled Separately**: Non-verbal sound effects (`isSoundEffectCue` in `khmerUtils.js`) MUST be evaluated separately from spoken dialogue so valid SFX tags are not flagged as missing dialogue or reading-speed defects.

## Two-Layer QA Workflow

### Layer 1 — Deterministic Validation (Authoritative Gate)
1. Normalize Khmer Unicode (`normalizeKhmerUnicode`, `cleanTranslatedSubtitleText`).
2. Run `detectTranslationIssues`, `parseGlossaryEntries`, `runFullQualityControl` (`qualityControl.js`), and `validateSrtContent` / `validateVttContent` (`subtitleParser.js`).
3. Run `auditCuesTimestampQa` (`timestamp-validator.ts`) for timing structure and reading speed.

### Layer 2 — AI Linguistic Review
1. Evaluate grammar, naturalness, pronouns, character names, and meaning fidelity against the 15-point rubric (`references/subtitle-quality-rubric.md`).
2. Track reviewer confidence (e.g., `high | medium | low` or explicit `UNAVAILABLE` when no verified reviewer ran) and verify every AI-suggested correction with `detectTranslationIssues` before applying.

## Failure Recovery

- Apply deterministic fixes via `autoRepairCuesForExport` for structural defects; re-translate or manually polish cues that fail linguistic review.

## References

- Unicode & script leak validation details: [unicode-validation.md](references/unicode-validation.md)
- 15-point Khmer subtitle QA rubric: [subtitle-quality-rubric.md](references/subtitle-quality-rubric.md)

## Completion Criteria

- Layer 1 (deterministic) and Layer 2 (linguistic + reviewer confidence) results are reported separately.
- Zero unresolved blocking errors remain before export.
