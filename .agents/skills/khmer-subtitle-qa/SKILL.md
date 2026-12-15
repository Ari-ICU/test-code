---
name: khmer-subtitle-qa
description: >-
  Audits Khmer Donghua subtitles using both deterministic validators (Unicode
  integrity, CJK/Thai/Lao/Pinyin leak checks, missing/duplicate lines, duration,
  overlaps, glossary compliance) and AI-based linguistic review (Khmer grammar,
  naturalness, pronoun consistency, character names). Explicitly separates
  deterministic checks from linguistic quality. Use when reviewing Khmer subtitles,
  running quality checks, or fixing subtitle defects.
---

# Khmer Subtitle Quality Assurance Skill

Combine deterministic structural/script validation with linguistic review. You MUST NOT claim a subtitle is linguistically natural or accurate merely because deterministic Unicode validation passes.

## Activation Conditions

Activate this skill when the user asks to:
- Review Khmer grammar, naturalness, pronouns, or translation accuracy in subtitles.
- Check for broken Khmer Unicode, CJK/Thai/Lao/English leaks, missing lines, or duplicate cues.
- Run or debug `detectTranslationIssues`, `autoRepairCuesForExport`, `runFullQualityControl`, or `POST /api/jobs/:jobId/quality-check`.

## Two-Layer QA Workflow

### Layer 1 — Deterministic Validation (Authoritative Gate)
Run deterministic checks first (`khmerUtils.js`, `subtitleParser.js`, `qualityControl.js`, `timestamp-validator.ts`):
1. Normalize Khmer Unicode (`normalizeKhmerUnicode`, `cleanTranslatedSubtitleText`).
2. Detect script leaks (`CJK_KANA_HANGUL_RE`, `FOREIGN_SE_ASIA_RE`), empty lines, duplicate consecutive cues, and meta-label leaks via `detectTranslationIssues`.
3. Validate glossary term presence (`parseGlossaryEntries`, `runFullQualityControl`).
4. Validate SRT/VTT syntax, overlaps, reading speed, and duration bounds (`validateSrtContent`, `auditCuesTimestampQa`).
5. Respect SFX exemptions (`isSoundEffectCue`) so sound-effect cues are not falsely flagged.

### Layer 2 — AI Linguistic Review (Requires Verified Reviewer or Explicit Fallback)
When Layer 1 passes (or alongside deterministic findings), evaluate linguistic quality using `references/subtitle-quality-rubric.md`:
- Natural spoken Cambodian Khmer grammar and flow.
- Consistent speaker-listener pronouns and rank hierarchy.
- Character name and cultivation term consistency across cues.
- Contextual accuracy against the Chinese source (no mistranslations or invented lines).
- Subtitle readability and concise line length for on-screen reading speed.

## Mandatory Constraints

- You MUST report Layer 1 (deterministic) and Layer 2 (linguistic) results separately.
- You MUST NOT mark linguistic QA as passed if no reviewer actually evaluated the Khmer meaning and grammar.
- Any AI-suggested correction MUST pass `detectTranslationIssues` before being applied (matches `workforce.service.ts`).

## References

- Unicode & script leak validation details: [unicode-validation.md](references/unicode-validation.md)
- 15-point Khmer subtitle QA rubric: [subtitle-quality-rubric.md](references/subtitle-quality-rubric.md)

## Completion Criteria

- Zero Layer 1 blocking errors (Unicode, leaks, missing/duplicate lines, overlaps, malformed SRT/VTT).
- Linguistic findings categorized clearly (grammar, pronoun, terminology, accuracy, readability) with exact cue numbers.
