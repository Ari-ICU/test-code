---
name: speaker-diarization
description: >-
  Guides episode-wide speaker diarization, confidence-based acoustic voice-profile
  clustering, speaker identity tracking independent of perceived gender, conflict
  detection, and per-cue emotion detection in backend/src/engine/speakerDiarizer.js
  and voiceCloner.js. Use when separating speakers, resolving speaker identity
  conflicts, or tuning emotion tags before Khmer voice dubbing.
---

# Speaker Diarization & Emotion Analysis Skill

Maintain canonical speaker identities (`speakerId`), confidence-tracked acoustic profiles, and emotion metadata across an entire Donghua episode without conflating speaker identity, perceived gender, or emotion.

## Activation Conditions

Activate this skill when the user asks to:
- Assign, stabilize, or manually correct speaker IDs across an episode before dubbing.
- Diagnose speaker identity conflicts or voices switching timbre mid-episode.
- Debug `clusterSpeakers`, `extractCueVoiceProfiles`, `detectCueEmotion`, `extractSpectralEmbedding`, or `speakerFeatureDistance`.

## Implemented vs Target Profiling Workflow

1. **Acoustic Feature Extraction**: Run `extractCueVoiceProfiles` (`backend/src/engine/voiceCloner.js`) using YIN pitch estimation (`estimateFramePitchYin`) and multi-band spectral embeddings (`extractSpectralEmbedding` in `speakerDiarizer.js`).
2. **Confidence-Based Episode Clustering**: Cluster cues via `clusterSpeakers` (`speakerDiarizer.js`) using combined spectral + pitch distance (`speakerFeatureDistance`) — you MUST NOT merge two speakers based on pitch alone.
3. **Speaker Identity Independent of Gender**:
   - Track canonical `speakerId` independently from perceived gender.
   - Support `UNKNOWN` gender or `UNKNOWN` speaker classifications when audio is noisy, overlapping, or low-confidence.
   - Record matching confidence per cue assignment and flag low-confidence or conflicting assignments for review rather than forcing an unverified guess.
4. **Manual Corrections & Conflict Detection**:
   - Detect possible speaker identity conflicts (e.g., high spectral distance within the same `speakerId`, or inconsistent perceived gender across high-confidence cues) and surface them for review.
   - Manual user speaker overrides SHOULD take precedence over automatic clustering and persist across re-runs. *(Note: current `speakerDiarizer.js` performs automated acoustic clustering; explicit per-cue confidence scores and manual override persistence are target workflow extensions unless added to job cue metadata.)*
5. **Voice Identity vs Emotion Separation**:
   - Keep vocal identity (`speakerId`, canonical timbre/register) strictly separate from transient emotional delivery (`detectCueEmotion`, `normalizeEmotionTag` against `VALID_EMOTIONS`: `angry`, `sad`, `excited`, `surprised`, `whisper`, `serious`, `neutral`).

## Mandatory Constraints

- You MUST NOT merge distinct speakers based solely on pitch (F0).
- You MUST allow `UNKNOWN` classifications when acoustic evidence is insufficient.
- You MUST distinguish speaker identity from emotional prosody.
- Unknown emotion strings MUST normalize cleanly to `neutral` (`normalizeEmotionTag`).

## Failure Recovery

- If clustering merges distinct characters or flags identity conflicts, re-run with stricter `speakerFeatureDistance` thresholds or apply manual speaker assignments before STAGE 8 dubbing.

## Completion Criteria

- Every spoken cue has a canonical `speakerId` (or explicit `UNKNOWN`), normalized `emotion` tag, and no unresolved speaker identity conflicts.
