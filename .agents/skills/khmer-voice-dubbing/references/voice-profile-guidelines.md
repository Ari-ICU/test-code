# Khmer Voice Profile & Prosody Guidelines

Actual implementation: `backend/src/engine/speakerDiarizer.js` (`EMOTION_PROSODY`, `getEmotionProsody`, `buildVoxcpmInstruct`), `backend/src/engine/voiceCloner.js`, and `backend/src/engine/voxcpmTts.js`.

## Default Edge TTS Khmer Voices

- Male speaker cluster: `km-KH-PisethNeural`
- Female speaker cluster: `km-KH-SreymomNeural`
- Prosody modulation (`--rate`, `--pitch`, `--volume`) is driven by `getEmotionProsody(emotion)` plus subtle per-speaker F0 offset so distinct characters sound distinguishable even within the same gender.

## Optional VoxCPM2 Setup

- Check availability via `isVoxcpmAvailable()` (`backend/.venv-voxcpm/bin/python` + `backend/scripts/voxcpm_worker.py`).
- Install command (Apple Silicon MLX): `cd backend && npm run setup:voxcpm`.
- Uses `buildVoxcpmInstruct(emotion, gender)` to guide emotional delivery.
- If unavailable or worker fails, fall back cleanly to `edge-tts` rather than failing the episode.

## Time-Stretching Guardrails

- Trim leading/trailing TTS silence via `trimPcmSilence`.
- Borrow unused silence between cues before speeding up speech.
- Use chained `atempo` filters (`buildAtempoChain`) to preserve pitch and intelligibility.
