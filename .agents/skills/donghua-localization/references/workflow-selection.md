# Workflow & Multi-Skill Selection Matrix

Use this matrix to select the minimal set of specialist skills for a user request.

| User Request Pattern | Primary Skill | Collaborating Skills |
| :--- | :--- | :--- |
| "Translate these Chinese Donghua subtitles into Khmer" | `chinese-khmer-translation` | `donghua-glossary`, `khmer-subtitle-qa` |
| "Explain this Xianxia cultivation term / standardize character names" | `donghua-glossary` | `chinese-khmer-translation` |
| "Fix subtitle timing / sync subtitles to speech" | `subtitle-alignment` | `khmer-subtitle-qa` |
| "Review Khmer grammar, Unicode, and subtitle quality" | `khmer-subtitle-qa` | `chinese-khmer-translation`, `donghua-glossary` |
| "Assign consistent voices / separate speakers across the episode" | `speaker-diarization` | `khmer-voice-dubbing` |
| "Generate Khmer voiceover dubbing" | `khmer-voice-dubbing` | `speaker-diarization`, `subtitle-alignment`, `audio-quality-control` |
| "Diagnose overlapping voice tracks, clipping, or BGM bleed" | `audio-quality-control` | `khmer-voice-dubbing`, `subtitle-alignment` |
| "Validate a final exported MP4 / MKV / SRT before release" | `video-export-qa` | `khmer-subtitle-qa`, `audio-quality-control` |
| "Run or debug the full video-to-Khmer-dubbed-video pipeline" | `donghua-localization` | All relevant specialist skills in stage order |
