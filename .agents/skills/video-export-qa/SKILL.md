---
name: video-export-qa
description: >-
  Runs final pre-export and post-export verification for Donghua Translation Studio
  outputs (SRT, VTT, softsub MKV, burned-in MP4, and 9:16 reels). Enforces the
  automated Quality Control gate (autoRepairCuesForExport, runFullQualityControl,
  POST /api/jobs/:jobId/quality-check) and verifies exported media streams via
  probeVideoFile and validateSrtContent/validateVttContent. Use when validating
  or troubleshooting final exported videos or subtitle files.
---

# Video & Subtitle Export QA Skill

Verify that every exported subtitle or video release passes deterministic quality gates and stream integrity checks before delivery.

## Activation Conditions

Activate this skill when the user asks to:
- Validate a final exported MP4, softsub MKV, SRT, VTT, or 9:16 reel.
- Run or troubleshoot `POST /api/jobs/:jobId/quality-check`, `POST /api/jobs/:jobId/mux-video`, `burnSubtitlesIntoVideo`, or `muxSubtitlesIntoVideo`.
- Diagnose missing subtitle tracks, broken Khmer font rendering on burned-in MP4, or corrupt video exports.

## Pre-Export Gate (Mandatory Before Export)

1. Run `autoRepairCuesForExport` and `runFullQualityControl` (`backend/src/engine/qualityControl.js`) — or `POST /api/jobs/:jobId/quality-check`.
2. Confirm:
   - Zero blocking Khmer Unicode, CJK/Thai/Lao leak, or missing-line errors.
   - Zero negative, inverted, or overlapping subtitle timestamps (`auditCuesTimestampQa`).
   - If dubbed audio is included: `validateAudioSegments` and `analyzeWavClipping` both pass.
3. Block export if blocking QC errors remain; report exact failing cue numbers or audio checks.

## Post-Export Verification

1. **SRT / VTT Exports**: Verify file exists, non-zero byte size, and passes `validateSrtContent` / `validateVttContent` (`backend/src/engine/subtitleParser.js`).
2. **Softsub MKV (`muxSubtitlesIntoVideo`)**: Run `probeVideoFile` (`videoPipeline.js`) to confirm video stream, audio stream, and embedded subtitle track are present and duration matches source.
3. **Burned-in MP4 (`burnSubtitlesIntoVideo` / `sub_renderer.swift`)**: Run `probeVideoFile` to confirm valid MP4 container, non-zero duration, and intact audio/video streams; note that visual Khmer shaping inspection on macOS uses `sub_renderer.swift` (CoreText) when available.

## Completion Criteria

- Pre-export `runFullQualityControl` returns zero blocking errors.
- Exported artifact exists on disk, has non-zero size, and passes format/stream validation.
- Verification results are reported accurately as `PASS`, `FAIL`, `BLOCKED`, or `NOT TESTED`.
