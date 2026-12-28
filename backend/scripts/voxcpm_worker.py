#!/usr/bin/env python3
"""
Persistent VoxCPM2 (MLX 8-bit) Khmer TTS worker.

Protocol (JSON lines):
  stdin : {"id": "...", "text": "...", "gender": "male|female", "out": "/abs/path.wav", "instruct": "..."(optional)}
  stdout: {"id": "...", "ok": true, "out": "...", "durationSec": 1.23} | {"id": "...", "ok": false, "error": "..."}
On startup prints {"ready": true, "model": "..."} once the model is loaded.
"""
import json
import os
import sys
import traceback

MODEL_ID = os.environ.get("VOXCPM_MODEL", "mlx-community/VoxCPM2-8bit")

VOICE_DESIGN = {
    "male": "A warm, expressive Cambodian male Donghua storyteller with natural human tone, lively emotional inflection, clear pronunciation, and engaging pacing",
    "female": "A warm, expressive Cambodian female Donghua storyteller with natural human tone, lively emotional inflection, clear pronunciation, and engaging pacing",
}

REF_STYLE_INSTRUCT = {
    "male": "Expressive Cambodian Donghua storyteller, natural human tone with warm rise-and-fall intonation, lively emotional emphasis, and smooth conversational pacing",
    "female": "Expressive Cambodian Donghua storyteller, natural human tone with warm rise-and-fall intonation, lively emotional emphasis, and smooth conversational pacing",
}


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    try:
        import numpy as np
        import soundfile as sf
        from mlx_audio.tts.utils import load
    except Exception as e:  # pragma: no cover
        emit({"ready": False, "error": f"import failed: {e}"})
        return 1

    try:
        model = load(MODEL_ID)
    except Exception as e:
        emit({"ready": False, "error": f"model load failed: {e}"})
        return 1

    emit({"ready": True, "model": MODEL_ID, "sampleRate": int(model.sample_rate)})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            text = str(req.get("text") or "").strip()
            out_path = req.get("out")
            if not text or not out_path:
                raise ValueError("text and out are required")
            gender = "female" if req.get("gender") == "female" else "male"
            ref_audio = req.get("refAudio") or req.get("ref_audio")
            ref_text = req.get("refText") or req.get("ref_text")
            has_ref = bool(ref_audio and os.path.isfile(str(ref_audio)))
            clean_ref_text = str(ref_text).strip() if ref_text else ""
            # Only use English voice-design `instruct` when NOT cloning from a reference voice,
            # because VoxCPM2 prepends `({instruct})` directly onto the Khmer text and corrupts
            # Khmer pronunciation/pacing when combined with reference audio.
            instruct = None if has_ref else (req.get("instruct") or VOICE_DESIGN[gender])

            gen_kwargs = {
                "text": text,
                "inference_timesteps": int(req.get("steps") or 16),
                "cfg_value": float(req.get("cfg") or 2.0),
            }
            if has_ref:
                gen_kwargs["ref_audio"] = str(ref_audio)
                gen_kwargs["warmup_patches"] = 2
                if clean_ref_text:
                    # VoxCPM2 ignores `ref_text`; continuation/alignment requires `prompt_audio` + `prompt_text`.
                    gen_kwargs["prompt_audio"] = str(ref_audio)
                    gen_kwargs["prompt_text"] = clean_ref_text
            if instruct:
                gen_kwargs["instruct"] = instruct

            chunks = []
            sr = int(model.sample_rate)
            for result in model.generate(**gen_kwargs):
                chunks.append(np.array(result.audio, dtype=np.float32).reshape(-1))
                sr = int(getattr(result, "sample_rate", sr) or sr)
            if not chunks:
                raise RuntimeError("VoxCPM2 produced no audio")
            audio = np.concatenate(chunks)
            sf.write(out_path, audio, sr)
            emit({"id": req_id, "ok": True, "out": out_path, "durationSec": round(len(audio) / sr, 3)})
        except Exception as e:
            emit({"id": req_id, "ok": False, "error": str(e), "trace": traceback.format_exc()[-800:]})
    return 0


if __name__ == "__main__":
    sys.exit(main())
