---
name: speaker-diarization
description: >-
  Guides episode-wide speaker diarization, acoustic voice-profile clustering,
  single-gender-per-speaker locking, and per-cue emotion detection in
  backend/src/engine/speakerDiarizer.js and voiceCloner.js. Use when separating
  speakers, fixing voice-gender switches mid-episode, or tuning emotion tags
  before Khmer voice dubbing.
---

# Speaker Diarization & Emotion Analysis Skill

Maintain consistent speaker identities, locked vocal gender/F0 register, and accurate emotion metadata across an entire Donghua episode.

## Activation Conditions

Activate this skill when the user asks to:
- Assign or stabilize speaker IDs across an episode before dubbing.
- Fix a character's voice switching gender or timbre between scenes.
- Debug `clusterSpeakers`, `extractCueVoiceProfiles`, `detectCueEmotion`, or `speakerFeatureDistance`.

## Implemented Workflow

1. **Acoustic Profile Extraction**: Run `extractCueVoiceProfiles` (`backend/src/engine/voiceCloner.js`) using YIN pitch estimation (`estimateFramePitchYin`) and spectral embedding (`extractSpectralEmbedding` in `speakerDiarizer.js`).
2. **Episode-Wide Clustering**: Cluster cues via `clusterSpeakers` (`speakerDiarizer.js`) so recurring speakers map to a single canonical `speakerId` with a locked gender and canonical F0 register.
3. **Emotion Detection & Normalization**: Detect per-cue emotion via `detectCueEmotion` and normalize tags via `normalizeEmotionTag` against `VALID_EMOTIONS` (`angry`, `sad`, `excited`, `surprised`, `whisper`, `serious`, `neutral`).
4. **Consistency Audit**: Verify via `runFullQualityControl` (`qualityControl.js`) that no `speakerId` switches gender across the episode.

## Mandatory Constraints

- You MUST run episode-wide clustering (`extractCueVoiceProfiles` -> `clusterSpeakers`) before dubbing rather than guessing gender independently per cue.
- Each `speakerId` MUST keep a single locked gender across the episode.
- Unknown emotion strings MUST normalize cleanly to `neutral` (`normalizeEmotionTag`).

## Completion Criteria

- Every spoken cue has a valid `speakerId`, locked gender, and normalized `emotion` tag.
- Zero mid-episode gender flips for any `speakerId`.
