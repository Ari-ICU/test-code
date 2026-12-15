# Whisper Word-Level ASR, Silero VAD & Hardsub Alignment

## Actual Implemented Modules

- **Word-Level ASR (`backend/src/engine/whisperAligner.js`)**:
  - `extractVoiceTimeline`: Runs `whisper-cli -ojf -sow` for word-level timestamps.
  - `parseWhisperJsonWithWords`: Parses Whisper JSON output preserving word timing.
  - `refineWhisperCuesWithVad`: Trims/snaps cue boundaries to Silero VAD speech intervals.
  - `getChunkVoiceAnchors` / `snapChunkCuesToVoiceAnchors`: Anchors chunked cues to detected speech.
- **Hardsub OCR (`backend/src/engine/hardsubAligner.js`)**:
  - `ensureHardsubOcrBinary`: Compiles/locates `hardsub_ocr.swift` on macOS.
  - `extractHardsubTimeline` / `alignChunkWithHardsubs`: Extracts burned-in Chinese subtitle frames and locks cues to on-screen timing while filtering ad watermarks (`hasHardsubAdWatermark`, `isLikelyOcrNoiseSegment`).
- **Voice Alignment Entry (`backend/src/engine/videoPipeline.js`)**:
  - `alignMovieCuesWithVoice`: Orchestrates voice-anchored alignment on demand (`POST /api/jobs/:jobId/align-voice`).
- **Dubbed Forced Alignment (`backend/src/engine/subBurner.js`)**:
  - `alignCuesToDubbedPlacements`: Re-anchors exported/burned subtitle cues to exact placed dubbed Khmer audio windows.
