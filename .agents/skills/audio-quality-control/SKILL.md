---
name: audio-quality-control
description: >-
  Guides audio engineering QA for Donghua localization: vocal removal and SFX/BGM
  preservation (vocalRemover.js), voiceover track assembly and soft-knee mixing
  (subBurner.js), overlapping voice-track diagnosis (validateAudioSegments), and
  digital clipping detection (analyzeWavClipping). Use when diagnosing overlapping
  dubbed voices, clipping/distortion, or SFX/BGM bleed.
---

# Audio Quality Control & Mixing Skill

Ensure clean SFX/BGM preservation, zero overlapping dubbed voice tracks, and zero digital clipping before final video export.

## Activation Conditions

Activate this skill when the user asks to:
- Diagnose or fix overlapping dubbed voice tracks or audio-to-subtitle drift.
- Investigate audio clipping, distortion, or excessive speed-up in Khmer dubbing.
- Debug vocal removal, SFX/BGM preservation, or voiceover mixing (`vocalRemover.js`, `subBurner.js`, `qualityControl.js`).

## Implemented Audio Pipeline & QA Checks

1. **Vocal Removal & SFX/BGM Preservation (`backend/src/engine/vocalRemover.js`)**:
   - `detectAiSeparator`: Checks if an optional local AI stem separator (e.g. Demucs) is installed.
   - `extractCleanSfxTrack`: Uses AI stem separation when available, otherwise falls back to stereo/5.1 DSP center-channel attenuation + Silero VAD crossfading (`detectSileroVadIntervals`, `measureStereoSideRatio`) to preserve BGM and sound effects.
2. **Voiceover Assembly & Mixing (`backend/src/engine/subBurner.js`)**:
   - `buildVoiceoverWavTrack`: Places fitted PCM segments with >= `45ms` inter-speaker gap.
   - `mixVoiceoverWithSfx`: Mixes Khmer voiceover with the clean SFX/BGM bed using soft-knee limiting to avoid hard clipping.
3. **Deterministic Audio QA (`backend/src/engine/qualityControl.js`)**:
   - `validateAudioSegments`: Detects overlapping dubbed segments, missing segments, excessive speed-up ratios, and subtitle-to-audio timing drift.
   - `analyzeWavClipping`: Inspects WAV PCM samples for digital clipping / peak saturation and verifies WAV readability.

## Mandatory Constraints

- You MUST run `validateAudioSegments` and `analyzeWavClipping` before approving a dubbed audio mix for final export.
- You MUST NOT ship a dubbed mix with overlapping voice segments or severe digital clipping.
- Clearly report whether SFX separation used an installed AI stem separator or the DSP + Silero VAD fallback.

## Completion Criteria

- WAV track is readable, non-empty, and passes `analyzeWavClipping`.
- `validateAudioSegments` reports zero overlapping voice tracks and aligned audio placements.
