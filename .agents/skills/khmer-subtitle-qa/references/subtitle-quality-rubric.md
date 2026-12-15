# 15-Point Khmer Subtitle Quality Rubric

| # | Dimension | Layer | Pass Criteria |
| :--- | :--- | :--- | :--- |
| 1 | Khmer Unicode Integrity | Deterministic | Zero broken clusters, stray coengs, or control chars (`normalizeKhmerUnicode`) |
| 2 | CJK Leakage | Deterministic | Zero Chinese/Japanese/Korean characters in Khmer text |
| 3 | Thai/Lao Leakage | Deterministic | Zero Thai/Lao characters in Khmer text |
| 4 | English/Pinyin Leakage | Deterministic + AI | Zero unnecessary Latin Pinyin or English words in Khmer dialogue |
| 5 | Missing Translations | Deterministic | Every spoken cue has non-empty Khmer text |
| 6 | Duplicate Subtitles | Deterministic | No unintended consecutive duplicate lines |
| 7 | Cue Ordering & Overlaps | Deterministic | Strictly non-overlapping, monotonically ordered cues |
| 8 | Duration Bounds | Deterministic | `250ms`–`12000ms` per cue (`timestamp-validator.ts`) |
| 9 | Reading Speed & Line Length | Deterministic + AI | <= 28 Khmer chars/sec; concise 1–2 line subtitle presentation |
| 10 | Glossary Compliance | Deterministic + AI | Approved Khmer terms used consistently (`parseGlossaryEntries`) |
| 11 | Character Name Consistency | Deterministic + AI | Same pure-Khmer transliteration across every cue and episode |
| 12 | Meaning Fidelity | AI Linguistic | Accurate to Chinese source with zero invented or omitted plot details |
| 13 | Grammar & Naturalness | AI Linguistic | Natural spoken Cambodian Khmer, not stiff word-for-word calques |
| 14 | Pronoun Consistency | AI Linguistic | Pronouns match speaker hierarchy and stay consistent across scenes |
| 15 | Tone & Personality | AI Linguistic | Preserves combat intensity, respect, humor, sarcasm, or grief |
