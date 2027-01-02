# Workflow & Multi-Skill Selection Matrix

Use this matrix to select the minimal set of specialist skills for a user request.

| User Request Pattern | Primary Skill | Collaborating Skills |
| :--- | :--- | :--- |
| "Translate these Chinese Donghua subtitles into Khmer" | `chinese-khmer-translation` | `donghua-glossary`, `khmer-subtitle-qa` |
| "Explain this Xianxia cultivation term / standardize character names" | `donghua-glossary` | `chinese-khmer-translation` |
| "Fix subtitle timing / sync subtitles to speech" | `subtitle-alignment` | `khmer-subtitle-qa` |
| "Review Khmer grammar, Unicode, and subtitle quality" | `khmer-subtitle-qa` | `chinese-khmer-translation`, `donghua-glossary` |
| "Validate a final exported MP4 / MKV / SRT / 9:16 reel before release" | `video-export-qa` | `khmer-subtitle-qa` |
| "Run or debug the full Chinese-to-Khmer localization pipeline" | `donghua-localization` | All relevant specialist skills in stage order |
