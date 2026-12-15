---
name: donghua-localization
description: >-
  Main orchestrator for end-to-end Chinese-to-Khmer Donghua localization in this
  repository. Coordinates the 11-stage quality-gated pipeline across source probing,
  subtitle extraction, glossary preparation, translation, Khmer QA, conditional
  timestamp alignment, speaker diarization, Khmer dubbing, audio mixing, and final
  export verification. Use when orchestrating full episodes, debugging multi-stage
  localization issues, or modifying pipeline coordination in backend/src/engine/,
  backend/src/translation/, or backend/src/workforce/.
---

# Donghua Localization Orchestrator

This skill orchestrates the full Chinese-to-Khmer Donghua localization workflow. Delegate deep domain tasks to the specialist skills in `.agents/skills/` rather than duplicating their rules here.

## Activation Conditions

Activate this skill when the user requests:
- End-to-end Donghua episode localization (video or SRT import through final export).
- Multi-stage pipeline debugging or architecture changes across `backend/src/engine/`, `backend/src/translation/`, or `backend/src/workforce/`.
- Stage-gate verification or coordination between translation, alignment, dubbing, and export.

For single-domain tasks, route directly to the matching specialist skill (see `references/workflow-selection.md`).

## Specialist Skills

| Skill | Responsibility |
| :--- | :--- |
| `chinese-khmer-translation` | Context-aware Chinese-to-Khmer dialogue translation, pronouns, tone, and natural phrasing |
| `donghua-glossary` | Persistent cross-episode terminology, character names, and conflict resolution |
| `subtitle-alignment` | Conditional timestamp synchronization, Whisper/VAD alignment, and dubbed forced alignment |
| `khmer-subtitle-qa` | Deterministic Unicode/leak/timing checks + AI linguistic quality rubric |
| `speaker-diarization` | Episode-wide speaker clustering, locked gender/timbre, and emotion tagging |
| `khmer-voice-dubbing` | Emotion-aware Khmer TTS (`edge-tts` / optional `VoxCPM2`), non-truncating `atempo` |
| `audio-quality-control` | Vocal removal, SFX/BGM preservation, voiceover mixing, overlap & clipping checks |
| `video-export-qa` | Pre-export QC gate, softsub MKV / burned-in MP4 / SRT / VTT verification |

## Core Orchestration Workflow

1. **Identify Entry Point**: Determine whether the input is a raw video (starts at STAGE 1) or an existing SRT/VTT (starts at STAGE 1 → STAGE 2 parse).
2. **Enforce Stage Gates**: Execute stages in order (STAGE 1 → STAGE 11). You MUST NOT advance to a later stage when a required earlier stage has failed. See `references/stage-quality-gates.md`.
3. **Preserve Valid Artifacts**:
   - You MUST NOT blindly overwrite valid, already-synchronized subtitle timestamps without timing evidence.
   - You MUST NOT silently overwrite approved glossary entries when conflicts occur.
   - You MUST NOT hard-truncate synthesized Khmer speech audio.
4. **Separate Deterministic vs AI Checks**: Deterministic validators (`khmerUtils.js`, `subtitleParser.js`, `timestamp-validator.ts`, `qualityControl.js`) remain authoritative over AI suggestions.
5. **Verify Before Completion**: Run `cd backend && npm test && npm run build` after any pipeline code change.

## References

- Verified module & export map: [pipeline-map.md](references/pipeline-map.md)
- Multi-skill routing matrix: [workflow-selection.md](references/workflow-selection.md)
- 11-stage quality gates (inputs, preconditions, checks, recovery): [stage-quality-gates.md](references/stage-quality-gates.md)

## Completion Criteria

- Every required stage gate through the requested target stage has passed.
- Any stage failure reports the exact failing gate, root cause, and recovery action.
- No fabricated functions, unverified live model claims, or unverified export passes are reported.
