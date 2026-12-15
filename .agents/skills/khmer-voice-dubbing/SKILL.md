---
name: khmer-voice-dubbing
description: >-
  Guides emotion-aware Khmer voiceover synthesis using Edge TTS (implemented default)
  and optional local VoxCPM2 / voice-cloning backends, with non-truncating
  pitch-preserving time-stretching (atempo) and silence-gap borrowing. Clearly
  distinguishes implemented features from optional/experimental local setups.
  Use when generating Khmer dubbing, tuning voice prosody, or fixing truncated speech.
---

# Khmer Voice Dubbing Skill

Synthesize natural, emotion-aware Khmer voiceover while strictly avoiding hard-truncated dialogue and honestly stating backend capabilities.

## Activation Conditions

Activate this skill when the user asks to:
- Generate or debug Khmer voiceover dubbing for subtitles.
- Configure `edge-tts`, optional local `VoxCPM2`, or voice-profile prosody (`rate`, `pitch`, `volume`).
- Fix cut-off/truncated dubbed speech or unnatural playback speed.

## Implemented vs Optional / Experimental Backends

| Feature | Status in Repo | Module & Exports | Notes |
| :--- | :--- | :--- | :--- |
| **Edge TTS Khmer Voices** | **Implemented (Default)** | `voiceCloner.js` (`synthesizeNaturalHumanVoice`) | Uses Microsoft `edge-tts` Khmer voices (`km-KH-PisethNeural`, `km-KH-SreymomNeural`) with emotion prosody (`getEmotionProsody`) |
| **VoxCPM2 Local Khmer TTS** | **Optional (Requires Local Setup)** | `voxcpmTts.js` (`isVoxcpmAvailable`, `synthesizeVoxcpm`, `shutdownVoxcpm`) | Requires `npm run setup:voxcpm` (`backend/.venv-voxcpm` + `mlx-community/VoxCPM2-8bit` on Apple Silicon); falls back if unavailable |
| **Local Voice Cloning** | **Optional / Experimental** | `voiceCloner.js` (`detectLocalVoiceCloner`, `cloneVoiceToCharacterProfile`) | Depends on optional local cloner tooling; AI dubbing approximates vocal register/timbre and MUST NOT be promised as an exact replica of a real voice actor |
| **Non-Truncating Pitch-Preserving Sync** | **Implemented** | `subBurner.js` (`trimPcmSilence`, `buildAtempoChain`, `decodeMp3ToFittedPcm`) | Borrows adjacent silence gaps and chains `atempo` filters to fit dialogue without cutting words |

## Mandatory Constraints

1. **No Hard Truncation**: You MUST NOT hard-truncate synthesized Khmer speech PCM (`pcm.subarray`). Always borrow adjacent silence gaps first and apply pitch-preserving `atempo` (`decodeMp3ToFittedPcm`).
2. **Speaker Separation**: Maintain at least `45ms` separation between consecutive dubbed speaker segments (`buildVoiceoverWavTrack`).
3. **Emotion Propagation**: Pass each cue's normalized `emotion` into `getEmotionProsody` (`edge-tts`) or `buildVoxcpmInstruct` (`VoxCPM2`).
4. **Honest Capabilities**: Check `isVoxcpmAvailable()` / `detectLocalVoiceCloner()` before assuming optional local backends exist; never promise perfect actor voice cloning.

## References

- Voice profile & prosody guidelines: [voice-profile-guidelines.md](references/voice-profile-guidelines.md)

## Completion Criteria

- Every spoken Khmer cue produces a valid, non-empty, non-truncated audio segment.
- Dubbed cues are handed off to `subtitle-alignment` (`alignCuesToDubbedPlacements`) and `audio-quality-control`.
