---
name: donghua-glossary
description: >-
  Manages persistent Chinese-to-Khmer Donghua glossaries across batches and episodes,
  covering character names, nicknames, sects, clans, locations, cultivation realms,
  techniques, weapons, titles, and relationships. Enforces conflict detection so
  approved Khmer entries are never silently overwritten. Use when extracting,
  explaining, standardizing, or auditing Xianxia/cultivation terms and character names.
---

# Donghua Persistent Glossary Skill

Maintain a single, consistent Chinese-to-Khmer terminology source of truth across batches and episodes of the same series.

## Activation Conditions

Activate this skill when the user asks to:
- Explain or translate a Xianxia / Wuxia / cultivation term.
- Fix inconsistent character names, sect names, titles, or cultivation realms across cues or episodes.
- Build, merge, or audit an episode/series glossary (`extractEpisodeGlossaryViaBrowser`, `parseEpisodeGlossaryResponse`, `parseGlossaryEntries`).

## Supported Glossary Categories

Every glossary record SHOULD capture:
- `sourceZh` (original Chinese term)
- `approvedKhmer` (approved pure Khmer Unicode translation/transliteration)
- `category` (`character | nickname | sect_clan | location | realm | technique | weapon | title | relationship`)
- `aliases` (optional alternative spellings / nicknames)
- `notes` (optional relationship or usage context)

## Mandatory Persistence & Conflict Protocol

1. **Persist Across Batches & Episodes**: Reuse the series/episode glossary in every batch prompt (`mergeMovieContextWithGlossary`) so names never drift between chunks or episodes.
2. **Never Silently Overwrite**: You MUST NOT silently overwrite an existing approved glossary entry when a new batch or episode proposes a different Khmer spelling.
3. **Conflict Resolution Workflow**:
   1. **Detect**: Compare candidate term (`sourceZh` or alias) against existing approved entries (`parseGlossaryEntries` in `qualityControl.js`).
   2. **Compare Context**: Check whether the conflict is a true homonym/different entity or an inconsistent spelling of the same entity.
   3. **Preserve Default**: Keep the existing approved Khmer translation by default.
   4. **Report for Review**: Surface the conflict (`sourceZh`, existing approved Khmer, proposed Khmer, cue reference) so the user can approve or reject any change.

## Implementation References

- `backend/src/engine/videoPipeline.js`: `extractEpisodeGlossaryViaBrowser`, `parseEpisodeGlossaryResponse`, `mergeMovieContextWithGlossary`
- `backend/src/engine/qualityControl.js`: `parseGlossaryEntries`, `runFullQualityControl`
- Cultivation terminology reference: [cultivation-terminology.md](references/cultivation-terminology.md)
- Character naming & transliteration rules: [character-name-rules.md](references/character-name-rules.md)

## Completion Criteria

- All recurring characters, sects, realms, techniques, and artifacts have a single approved Khmer form.
- Zero Latin Pinyin leaks in approved Khmer values (original Chinese stays in `sourceZh` metadata only).
- Any terminology conflict is explicitly reported rather than silently overwritten.
