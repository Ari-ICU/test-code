---
name: chinese-khmer-translation
description: >-
  Specializes in context-aware Chinese-to-Khmer Donghua dialogue translation with
  configurable localization rules. Handles natural spoken Cambodian Khmer,
  hierarchical pronouns, formal/informal/historical/fantasy/modern registers,
  approved acronyms or intentional English, and bidirectional batch context.
  Use when translating Chinese Donghua subtitles into Khmer, refining prompts,
  or polishing stiff Khmer dialogue.
---

# Chinese-to-Khmer Donghua Translation Skill

Produce natural, spoken Cambodian Khmer dialogue faithful to the Chinese source, speaker hierarchy, and genre register.

## Activation Conditions

Activate this skill when the user asks to:
- Translate Chinese Donghua subtitles or dialogue lines into Khmer.
- Improve Khmer naturalness, register, pronoun hierarchy, or tone in translated cues.
- Update translation prompts or batch translation parsing in `backend/src/engine/videoPipeline.js` or `backend/src/workforce/workforce.service.ts`.

## Configurable Localization Rules

1. **Natural Cambodian Khmer Default**: Natural spoken Cambodian Khmer MUST remain the default target register. You MUST NOT translate word-for-word when it produces stiff or unnatural Khmer.
2. **Distinguish Content Categories**: Explicitly separate:
   - **Character & Proper Names**: Preserve approved pure-Khmer transliterations from `donghua-glossary`.
   - **Titles & Honorifics**: Adapt naturally to Khmer rank order (`ព្រឹទ្ធាចារ្យ វ៉ាង`, `លោកគ្រូ`).
   - **Cultivation / World Terminology**: Follow approved series/episode glossary terms consistently.
   - **Spoken Dialogue**: Prioritize natural spoken rhythm, concise subtitle length, and emotional fidelity.
3. **Allowed Non-Khmer Exceptions**:
   - You MAY preserve approved Latin acronyms, official brand/system names, or technical codes (e.g., `VIP`, `AI`, `SSR`, `HP`) when configured or standard in context.
   - You SHOULD preserve intentional English dialogue in modern/hybrid Donghua when the source character deliberately speaks English.
   - You MUST avoid unnecessary Latin Pinyin inside Khmer dialogue.
4. **Genre & Register Adaptation**: Support `formal`, `informal`, `historical`, `fantasy` (Xianxia/Xuanhuan), and `modern` dialogue styles (`TRANSLATION_STYLES` / `getTranslationStyleGuide` in `videoPipeline.js`), with context-sensitive pronoun selection (see `references/translation-style.md`).
5. **No Invented or Dropped Lines**: You MUST NOT invent dialogue, merge unrelated cues, or alter subtitle cue IDs (`[1]..[N]`).
6. **Bidirectional Context**: Batch prompts SHOULD supply `previousCues`, `nextCues`, and `episodeGlossary` (`mergeMovieContextWithGlossary`, `translateSubtitleCuesViaBrowser`).

## Workflow

1. Load approved series/episode glossary via `donghua-glossary` and select the matching genre register.
2. Inspect `previousCues` and `nextCues` to determine speaker hierarchy, tone, and register.
3. Translate each numbered cue into natural spoken Khmer (see `references/dialogue-examples.md`), preserving sound effects (`isSoundEffectCue`) without inventing spoken lines.
4. Normalize output via `cleanTranslatedSubtitleText` and `normalizeKhmerUnicode` (`backend/src/engine/khmerUtils.js`).
5. Hand off drafts to `khmer-subtitle-qa` for deterministic + linguistic QA.

## Failure Recovery

- If a batch returns missing IDs or script leaks, retry only the failed batch (`ensureAllCuesTranslated`) and verify model selection before re-submitting.

## Implementation References

- `backend/src/engine/videoPipeline.js`: `TRANSLATION_STYLES`, `getTranslationStyleGuide`, `translateSubtitleCuesViaBrowser`, `ensureAllCuesTranslated`, `polishSubtitlesViaBrowser`, `mergeMovieContextWithGlossary`
- `backend/src/engine/subtitleParser.js`: `parseBatchTranslationResponse`
- `backend/src/engine/khmerUtils.js`: `normalizeKhmerUnicode`, `cleanTranslatedSubtitleText`, `isSoundEffectCue`
- Style guide & pronoun matrix: [translation-style.md](references/translation-style.md)
- Annotated examples: [dialogue-examples.md](references/dialogue-examples.md)

## Completion Criteria

- 100% of input cue IDs have valid Khmer translations (zero dropped or shifted lines).
- Pronouns, register, approved names, and allowed acronyms/English exceptions match context and glossary.
- Zero unnecessary Pinyin or CJK/Thai/Lao leaks remain.
