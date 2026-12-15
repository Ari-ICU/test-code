# Khmer Unicode & Script Leak Validation

Actual implementation: `backend/src/engine/khmerUtils.js` and `backend/src/engine/qualityControl.js`.

## Deterministic Checks Implemented

1. **Khmer Unicode Normalization (`normalizeKhmerUnicode`)**:
   - Fixes broken coeng (`្`) / vowel / diacritic ordering and normalizes invisible whitespace/control characters.
2. **Script Leak Detection (`detectTranslationIssues`)**:
   - `CJK_KANA_HANGUL_RE`: Flags untranslated Chinese, Japanese, or Korean characters leaking into Khmer output.
   - `FOREIGN_SE_ASIA_RE`: Flags unwanted Thai or Lao script characters.
   - Detects LLM meta-labels (`TRANSLATION:`, `[1]`, markdown fences, explanatory notes) via `cleanTranslatedSubtitleText`.
3. **Missing & Duplicate Cues**:
   - Flags empty `translatedText` on non-SFX cues and consecutive identical duplicate dialogue bursts (`runFullQualityControl`).
4. **SFX Exemption (`isSoundEffectCue`)**:
   - Preserves valid sound-effect tags (e.g., `[សំឡេងរន្ទះ]`, `(ដកដង្ហើមធំ)`) without falsely flagging them as missing dialogue.
