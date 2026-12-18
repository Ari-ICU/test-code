# Quality assurance

Use the QA list to jump to a segment. Automated errors prevent approval or final release. Warnings require editorial attention. Stage-specific issue lists appear with each segment and in prior revisions.

| Dimension | Evidence |
| --- | --- |
| Meaning and completeness | Room 102 compares against Chinese. Inspect missing, added or inverted information. Non-Han sources or explicit missing evidence remain unverified. |
| Khmer grammar, dialogue and literary quality | Room 103 and the human checklist. Inspect narrative voice and emotion independently. |
| Terms, names and address | Scoped approved spellings and pronouns generate possible conflicts. Check alternatives in context. |
| Numbers and repetition | Compare Arabic and Khmer numeral strings. Repeated target with different source receives a warning. Check Chinese number words manually. |
| Unicode and script | Missing text, replacement characters, common invalid coeng sequences, Han residue and absent Khmer letters block approval. Review Latin and other mixed scripts. |
| Subtitle timing | Reject invalid windows and warn on overlap, more than two lines or more than 18 Khmer grapheme units per second. Calibrate this heuristic with viewers. |
| Continuity | Preserve section and paragraph order. Compare neighboring lines and preceding summaries. Check breaks and transitions by reading each chapter. |

A proposal from Room 103 leaves the prior text intact pending a fresh semantic decision. Human edits invalidate that line's prior review. Every release requires locked approvals. The project SRT and VTT serializers verify output against expected cue count, numeric IDs, millisecond timestamps and protected text. Inspect ASS centisecond rounding, layout, clipping and glyph rendering. Inspect MP4 and MKV audio synchronization and chapter transitions in a player.

No deterministic rule guarantees meaning. Pure numeral, foreign and non-dialogue lines can need editorial adaptation under the Khmer gate. Recognition conflicts and model issues require listening or source inspection. A passing fixture set is not a translation accuracy score.
