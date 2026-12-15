---
name: donghua-glossary
description: >-
  Manages versioned, persistent Chinese-to-Khmer Donghua glossaries across series
  and episodes, supporting approved vs pending terms, episode overrides, conflict
  detection, explicit user approval, and import/export formats. Use when
  extracting, explaining, standardizing, or auditing Xianxia/cultivation terms
  and character names.
---

# Donghua Persistent Glossary Skill

Maintain versioned, consistent Chinese-to-Khmer terminology across episodes of the same series while preventing silent overwrites.

## Activation Conditions

Activate this skill when the user asks to:
- Explain or translate a Xianxia / Wuxia / cultivation term.
- Fix inconsistent character names, sect names, titles, or cultivation realms across cues or episodes.
- Build, merge, version, import/export, or audit a series/episode glossary.

## Glossary Hierarchy & Versioning Model

1. **Series-Level Glossary (Base)**: Canonical approved terms shared across all episodes of a series.
2. **Episode-Level Overrides**: Scoped overrides for episode-specific aliases, temporary titles, or newly introduced terms without mutating the series base until approved.
3. **Approval States**: Track every entry as `approved` or `pending` (`sourceZh`, `approvedKhmer`, `category`, `aliases`, `status`, `version`, `updatedAt`).
4. **Version History**: Record version increments (`v1`, `v2`, ...) with timestamp, previous value, new value, and reason whenever an approved term changes.
5. **Import & Export Formats**: Support structured interchange in **JSON** (canonical with metadata/history), **CSV** (spreadsheet review), and **Markdown tables** (human review).

> **Implementation Status Note**: Currently implemented in code are per-job extraction and compliance checks (`extractEpisodeGlossaryViaBrowser`, `parseEpisodeGlossaryResponse`, `mergeMovieContextWithGlossary` in `videoPipeline.js`; `parseGlossaryEntries` in `qualityControl.js`). Series-level persistence, version history logs, and CSV/JSON import-export are defined here as the target workflow specification and are not yet persisted by a dedicated backend database table.

## Mandatory Conflict Resolution Protocol

1. **Detect**: Compare incoming candidate terms against existing `approved` entries (`parseGlossaryEntries`).
2. **Compare Context**: Distinguish true homonyms/different entities from spelling drift.
3. **Preserve Approved Default**: You MUST preserve the existing `approved` Khmer translation by default; new conflicting proposals MUST enter as `pending`.
4. **Explicit User Approval**: You MUST obtain explicit user approval before changing any `approved` glossary entry.

## Failure Recovery

- If a batch drifts from an approved glossary entry, revert the drifting cue to the approved Khmer term and log the discrepancy in Translation QA rather than overwriting the glossary.

## References

- Cultivation terminology reference: [cultivation-terminology.md](references/cultivation-terminology.md)
- Character naming & transliteration rules: [character-name-rules.md](references/character-name-rules.md)

## Completion Criteria

- All recurring characters, sects, realms, techniques, and artifacts have a single approved Khmer form.
- Any conflict with an approved entry is surfaced as `pending` for explicit user approval.
