"""Bounded in-memory WAV → local MLX Whisper. No audio file is written."""
import base64
import io
import json
from pathlib import Path
import wave

import numpy as np

ROOT = Path(__file__).resolve().parent
_model_path = None


def decode_audio(encoded):
    try:
        data = base64.b64decode(encoded, validate=True)
        if len(data) > 640_100:
            raise ValueError("Audio exceeds 20 seconds")
        with wave.open(io.BytesIO(data), "rb") as wav:
            if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate(), wav.getcomptype()) != (1, 2, 16000, "NONE"):
                raise ValueError("Expected mono 16 kHz 16-bit PCM WAV")
            if not 4800 <= wav.getnframes() <= 320000:
                raise ValueError("Record between 0.3 and 20 seconds")
            expected = wav.getnframes() * 2
            raw = wav.readframes(wav.getnframes())
            if len(raw) != expected:
                raise ValueError("Truncated audio")
        audio = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
        if np.sqrt(np.mean(audio**2)) < 0.002:
            raise ValueError("No clear audio detected; check the microphone and try again")
        return audio
    except (wave.Error, EOFError, ValueError) as exc:
        raise ValueError(str(exc) or "Invalid WAV audio") from exc


def transcribe(audio, language="auto"):
    import mlx_whisper
    from huggingface_hub import snapshot_download
    global _model_path
    if _model_path is None:
        spec = json.loads((ROOT / "asr-model.json").read_text())
        _model_path = snapshot_download(spec["repo"], revision=spec["revision"],
                                       allow_patterns=["config.json", "weights.npz", "weights.safetensors"], max_workers=2)
    path = _model_path
    result = mlx_whisper.transcribe(
        audio, path_or_hf_repo=path, language=None if language == "auto" else language,
        task="transcribe", temperature=0.0, condition_on_previous_text=False,
        no_speech_threshold=0.6, verbose=None,
    )
    return {"text": result["text"].strip()[:1000], "language": result.get("language", language)}


def unload():
    import sys
    module = sys.modules.get("mlx_whisper.transcribe")
    if module is not None:
        module.ModelHolder.model = None
        module.ModelHolder.model_path = None
