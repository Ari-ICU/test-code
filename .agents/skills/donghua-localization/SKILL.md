---
name: donghua-localization
description: >-
  Main orchestrator for end-to-end Chinese-to-Khmer Donghua localization in this
  repository. Coordinates the 11-stage quality-gated pipeline, intermediate
  artifact lifecycle, resume/retry recovery, and specialist skill routing across
  backend/src/engine/, backend/src/translation/, and backend/src/workforce/.
  Use when orchestrating full episodes, debugging multi-stage localization issues,
  or modifying pipeline coordination.
---

# Donghua Localization Orchestrator

This skill orchestrates the full Chinese-to-Khmer Donghua localization workflow. Delegate domain-specific work to the 8 specialist skills in `.agents/skills/` rather than duplicating their rules here.

## Activation Conditions

Activate this skill when the user requests:
- End-to-end Donghua episode localization (video or SRT import through final export).
- Multi-stage pipeline debugging, artifact resume/retry handling, or architecture changes across `backend/src/engine/`, `backend/src/translation/`, or `backend/src/workforce/`.
- Stage-gate verification across translation, alignment, dubbing, and export.

For single-domain tasks, route directly to the matching specialist skill (see `references/workflow-selection.md`).

## Specialist Skills

| Skill | Responsibility |
| :--- | :--- |
| `chinese-khmer-translation` | Context-aware Chinese-to-Khmer dialogue translation, register, pronouns, and allowed exceptions |
| `donghua-glossary` | Versioned series/episode terminology, approved vs pending terms, and conflict approval |
| `subtitle-alignment` | Conditional timestamp synchronization, Whisper/VAD alignment, and dubbed forced alignment |
| `khmer-subtitle-qa` | Configurable deterministic checks + AI linguistic quality rubric & reviewer confidence |
| `speaker-diarization` | Confidence-based speaker clustering, identity/gender separation, and emotion tagging |
| `khmer-voice-dubbing` | Emotion-aware Khmer TTS (`edge-tts` / optional `VoxCPM2`), non-truncating `atempo` |
| `audio-quality-control` | Vocal removal, SFX/BGM preservation, voiceover mixing, overlap & clipping checks |
| `video-export-qa` | Pre-export QC gate, softsub MKV / burned-in MP4 / SRT / VTT verification |

## Intermediate Artifact Lifecycle

Every pipeline stage SHOULD record a structured stage manifest containing:
- `jobId`, `episodeId`, `stageName`
- `inputArtifact`, `outputArtifact`
- `configVersion`, `glossaryVersion`
- `status` (`pending | running | completed | failed | invalidated`), `errorDetails`, `completedAt`

Lifecycle rules:
1. **Never Overwrite Source Files**: Original uploaded video and SRT/VTT source files MUST remain immutable; write all stage outputs to derived job directories (`backend/data/jobs/<jobId>/` or `data/outputs/`).
2. **Resume & Retry**: Support resuming after failure, retrying only failed stages/batches, and skipping valid completed stages.
3. **Downstream Invalidation**: When an upstream artifact changes (e.g., cues edited or glossary updated), invalidate dependent downstream artifacts (dubbed audio, mixed track, burned export) before re-exporting.

> **Implementation Status Note**: Currently implemented in `workforce.service.ts` are per-job persisted state (`backend/data/jobs/<jobId>/workforce_state.json`), batch-level retry (`retryOnlyFailed`), and skipping already-translated batches (`skipTranslationIfPresent`). Full per-stage manifest versioning (`episodeId`, `configVersion`, `glossaryVersion`) and automatic downstream invalidation across all 11 stages are target lifecycle standards not yet implemented as a unified manifest file.

## Core Orchestration Workflow

1. **Identify Entry Point**: Raw video starts at STAGE 1; existing SRT/VTT starts at STAGE 1 → STAGE 2 parse.
2. **Enforce Stage Gates**: Execute STAGE 1 → STAGE 11 in order. You MUST NOT execute a later stage when a required earlier stage has failed (see `references/stage-quality-gates.md`).
3. **Keep Deterministic Checks Authoritative**: Deterministic validators (`khmerUtils.js`, `subtitleParser.js`, `timestamp-validator.ts`, `qualityControl.js`) remain authoritative over AI suggestions.
4. **Verify Code Changes**: Run `cd backend && npm test && npm run build` after any pipeline code change.

## Failure Recovery

- On stage failure, halt downstream execution, record the failing stage and error details, fix the root cause, and retry from the failed stage without overwriting original inputs.

## References

- Verified module & export map: [pipeline-map.md](references/pipeline-map.md)
- Multi-skill routing matrix: [workflow-selection.md](references/workflow-selection.md)
- 11-stage quality gates (inputs, preconditions, checks, recovery): [stage-quality-gates.md](references/stage-quality-gates.md)

## Completion Criteria

- Every required stage gate through the requested target stage has passed.
- Original source files are untouched and any stage failure reports exact root cause and recovery steps.
