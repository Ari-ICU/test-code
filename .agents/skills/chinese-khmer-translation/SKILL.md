---
name: chinese-khmer-translation
description: >-
  Specializes in context-aware Chinese-to-Khmer Donghua dialogue translation.
  Handles natural spoken Cambodian Khmer, hierarchical pronoun selection (master-disciple,
  elders, family, rivals), emotional/combat/sarcastic tone, and bidirectional batch
  context without inventing dialogue or leaking Pinyin/English. Use when translating
  Chinese Donghua subtitles into Khmer, refining translation prompts, or polishing
  stiff Khmer dialogue.
---

# Chinese-to-Khmer Donghua Translation Skill

Produce natural, spoken Cambodian Khmer dialogue faithful to the Chinese source, character relationships, and dramatic tone.

## Activation Conditions

Activate this skill when the user asks to:
- Translate Chinese Donghua subtitles or dialogue lines into Khmer.
- Improve Khmer naturalness, pronoun hierarchy, or tone in translated cues.
- Update translation prompts or batch translation parsing in `backend/src/engine/videoPipeline.js` or `backend/src/workforce/workforce.service.ts`.

## Mandatory Rules

1. **Preserve Meaning Over Literalism**: You MUST preserve the original meaning and story details. You MUST NOT translate word-for-word when it produces stiff or unnatural Khmer.
2. **No Invented Dialogue**: You MUST NOT invent lines, merge unrelated cues, drop cues, or alter subtitle cue IDs (`[1]..[N]`).
3. **Pure Khmer Script**: You MUST transliterate Chinese proper names, sects, and locations into pure Khmer Unicode script. You MUST NOT leave unnecessary English or Latin Pinyin inside Khmer dialogue.
4. **Glossary Enforcement**: You MUST follow approved glossary entries (see `donghua-glossary`) consistently across every batch and episode.
5. **Hierarchy & Pronoun Accuracy**: You MUST select Cambodian Khmer pronouns matching speaker rank, age, intimacy, and hostility (see `references/translation-style.md`).
6. **Bidirectional Context**: Batch prompts SHOULD supply `previousCues`, `nextCues`, and `episodeGlossary` (`mergeMovieContextWithGlossary`, `translateSubtitleCuesViaBrowser`).
7. **Emotion & Speaker Metadata**: When anchor-locked mode is used (`parseAnchorLockedChunkResponse`), preserve optional `|| EMO:` (`angry|sad|excited|surprised|whisper|serious|neutral`) and `|| SPK:` tags.

## Workflow

1. Load approved series/episode glossary via `donghua-glossary`.
2. Inspect surrounding context (`previousCues`, `nextCues`) to identify speaker, listener, relationship, and emotional state.
3. Translate each numbered line into concise, spoken Khmer suitable for subtitle reading speed (see `references/dialogue-examples.md`).
4. Preserve sound effects (`isSoundEffectCue` in `khmerUtils.js`) without inventing spoken dialogue for non-verbal cues.
5. Normalize output via `cleanTranslatedSubtitleText` and `normalizeKhmerUnicode` (`backend/src/engine/khmerUtils.js`).
6. Hand off completed drafts to `khmer-subtitle-qa` for deterministic + linguistic verification.

## Implementation References

- `backend/src/engine/videoPipeline.js`: `getTranslationStyleGuide`, `translateSubtitleCuesViaBrowser`, `ensureAllCuesTranslated`, `polishSubtitlesViaBrowser`, `mergeMovieContextWithGlossary`
- `backend/src/engine/subtitleParser.js`: `parseBatchTranslationResponse`
- `backend/src/engine/khmerUtils.js`: `normalizeKhmerUnicode`, `cleanTranslatedSubtitleText`, `isSoundEffectCue`
- Style guide & pronoun matrix: [translation-style.md](references/translation-style.md)
- Annotated examples: [dialogue-examples.md](references/dialogue-examples.md)

## Completion Criteria

- 100% of input cue IDs have valid Khmer translations (zero dropped or shifted lines).
- Pronouns, tone, and proper names are consistent with context and glossary.
- Zero unwanted CJK, Thai, Lao, or Latin Pinyin leaks remain in Khmer dialogue.
