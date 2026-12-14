---
name: donghua-localization
description: >-
  Guides professional Chinese-to-Khmer Donghua video localization in this repository,
  covering word-level ASR and VAD alignment, contextual Xianxia/cultivation translation
  with glossary enforcement, episode-wide speaker diarization, emotion-aware Khmer voice
  dubbing, non-truncating pitch-preserving time-stretching, forced subtitle alignment,
  SFX/BGM preservation, and automated pre-export Quality Control. Use this skill when
  modifying, debugging, or running the Donghua translation, subtitle sync, or Khmer
  dubbing pipeline.
---

# Donghua Localization & Audio Synchronization Skill

This skill documents the end-to-end Chinese-to-Khmer Donghua localization pipeline in `backend/src/engine/` and `backend/src/translation/`. Always prioritize **translation accuracy, natural Khmer dialogue, and speech-locked synchronization** over processing speed.

## Core Pipeline Map

| Stage | Module | Responsibility |
| :--- | :--- | :--- |
| 1. Audio/Video Probe & Chunking | `backend/src/engine/videoPipeline.js` | `probeVideoFile`, `splitVideoMediaIntoChunks` |
| 2. Word-Level ASR + Silero VAD | `backend/src/engine/whisperAligner.js` | `extractVoiceTimeline` (`whisper-cli -ojf -sow`), `parseWhisperJsonWithWords`, `refineWhisperCuesWithVad` |
| 3. Hardsub OCR & Master Anchors | `backend/src/engine/hardsubAligner.js`, `videoPipeline.js` | `extractHardsubTimeline`, `buildMasterChunkAnchors` |
| 4. Episode Glossary & Contextual Translation | `backend/src/engine/videoPipeline.js`, `khmerUtils.js` | `extractEpisodeGlossaryViaBrowser`, `buildAnchorLockedChunkPrompt`, `ensureAllCuesTranslated`, `normalizeKhmerUnicode` |
| 5. Speaker Diarization & Emotion Detection | `backend/src/engine/speakerDiarizer.js`, `voiceCloner.js` | `clusterSpeakers`, `detectCueEmotion`, `extractCueVoiceProfiles` |
| 6. Emotion-Aware Khmer Dubbing | `backend/src/engine/voiceCloner.js`, `voxcpmTts.js` | `synthesizeNaturalHumanVoice` (`edge-tts`), `synthesizeVoxcpm` (`VoxCPM2`), `cloneVoiceToCharacterProfile` |
| 7. Vocal Removal & SFX/BGM Preservation | `backend/src/engine/vocalRemover.js` | `extractCleanSfxTrack` (AI stem or stereo/5.1 DSP + Silero VAD crossfade) |
| 8. Non-Truncating Sync, Forced Alignment & Mixing | `backend/src/engine/subBurner.js` | `decodeMp3ToFittedPcm`, `buildVoiceoverWavTrack`, `alignCuesToDubbedPlacements`, `mixVoiceoverWithSfx`, `burnSubtitlesIntoVideo` |
| 9. Automated Pre-Export Quality Control | `backend/src/engine/qualityControl.js` | `autoRepairCuesForExport`, `analyzeWavClipping`, `runFullQualityControl` |
| 10. NestJS Orchestration & Endpoints | `backend/src/translation/translation.service.ts`, `translation.controller.ts` | Job lifecycle, TTS cache, `POST /api/jobs/:jobId/quality-check`, export & muxing |

## Mandatory Engineering Rules

### 1. Accurate, Natural Khmer Donghua Translation
- Never translate word-for-word when it produces stiff Khmer. Adapt pronouns and tone to speaker hierarchy (elder/master vs disciple, rival vs ally).
- Always transliterate Chinese character names, clans, sects, and locations into pure Khmer Unicode script (zero Latin Pinyin leaks inside Khmer dialogue).
- Use authentic cultivation terminology (`仙` -> `អមតៈ`, `修士` -> `អ្នកហាត់វិជ្ជា`, `法宝` -> `អាវុធទិព្វ`, `雷仙殿` -> `វិមានរន្ទះ`, etc.).
- Always supply bidirectional dialogue context (`previousCues` and `nextCues`) and the episode glossary (`episodeGlossary`) across batches and chunks.
- Capture optional `|| EMO:` (`angry|sad|excited|surprised|whisper|serious|neutral`) and `|| SPK:` tags in anchor-locked responses.

### 2. Independent Speech Synchronization & Forced Alignment
- **Never** blindly reuse original embedded or external subtitle timestamps. Always run `alignMovieCuesWithVoice` (Whisper word-level timestamps + Silero VAD) to anchor dialogue to actual speech boundaries.
- After synthesizing Khmer voiceover, always force-align exported/burned subtitles to the actual placed dubbed Khmer audio boundaries (`alignCuesToDubbedPlacements`) so audio and subtitles stay locked without drift or overlap.

### 3. Consistent Speaker Identity & Natural Voice Dubbing
- Always run episode-wide speaker diarization (`extractCueVoiceProfiles` -> `clusterSpeakers`) before dubbing so each `speakerId` keeps a locked gender, canonical F0 register, and vocal timbre across the entire episode.
- Pass per-cue `emotion` into both `edge-tts` (`--rate`, `--pitch`, `--volume`) and `VoxCPM2` (`buildVoxcpmInstruct`).
- **Never** hard-truncate synthesized speech PCM (`pcm.subarray`). Borrow adjacent silence gaps and use pitch-preserving `atempo` with at least `45ms` separation between speakers.
- Always mix dubbed dialogue with the vocal-removed SFX/BGM track using soft-knee limiting (`mixVoiceoverWithSfx`) to prevent digital clipping.

### 4. Automated Pre-Export Quality Control
Before exporting any video or subtitle file, run `autoRepairCuesForExport` and `runFullQualityControl` (or call `POST /api/jobs/:jobId/quality-check`) to verify:
1. Clean Khmer Unicode and zero CJK/Thai/Lao/meta-label leaks.
2. Consistent glossary character names and cultivation terms.
3. Non-overlapping, valid subtitle durations.
4. No consecutive duplicate or missing dialogue bursts.
5. Zero dubbed audio overlaps and tight audio-to-subtitle alignment.
6. Zero digital audio clipping (`analyzeWavClipping`).
7. Single locked gender and consistent voice identity per `speakerId`.

## Verification Procedure

After any change to the localization pipeline, run the full backend test suite and TypeScript build:

```bash
cd backend && npm test && npm run build
```

Verify that `test_parser.js` passes all checks (parser, Khmer Unicode, word-level ASR, speaker diarization, emotion detection, forced alignment, QC gate, vocal removal, and burn-in) and `tsc` exits with code `0`.
