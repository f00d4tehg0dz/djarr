"""Text-to-speech engines for the djarr voice sidecar.

Each engine turns text into 16-bit mono WAV bytes. Models are downloaded on
first use into MODELS_DIR and cached there, so the image stays small and an
offline install works once the models are in place.
"""

from __future__ import annotations

import io
import logging
import os
import threading
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import httpx
import numpy as np

log = logging.getLogger("djarr.voice")

MODELS_DIR = Path(os.environ.get("MODELS_DIR", "/models"))
KOKORO_MODEL_URL = os.environ.get(
    "KOKORO_MODEL_URL",
    "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
)
KOKORO_VOICES_URL = os.environ.get(
    "KOKORO_VOICES_URL",
    "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
)


@dataclass
class SpeechRequest:
    text: str
    voice: str
    lang: str
    speed: float = 1.0


class Engine(Protocol):
    name: str

    def available(self) -> bool: ...

    def synthesize(self, req: SpeechRequest) -> bytes: ...


def float_to_wav(samples: np.ndarray, sample_rate: int) -> bytes:
    pcm = np.clip(samples, -1.0, 1.0)
    pcm = (pcm * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm.tobytes())
    return buf.getvalue()


def _download(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    log.info("downloading %s", url)
    with httpx.stream("GET", url, follow_redirects=True, timeout=600) as resp:
        resp.raise_for_status()
        with open(tmp, "wb") as fh:
            for chunk in resp.iter_bytes(1 << 20):
                fh.write(chunk)
    tmp.rename(dest)


class PiperEngine:
    """Piper: very light, CPU only, the widest language coverage."""

    name = "piper"

    def __init__(self) -> None:
        self._voices: dict[str, object] = {}
        self._lock = threading.Lock()

    def available(self) -> bool:
        try:
            import piper_tts  # noqa: F401
        except ImportError:
            return False
        return True

    def _load(self, voice: str):
        from piper_tts import PiperVoice
        from piper_tts.download_voices import download_voice

        with self._lock:
            if voice in self._voices:
                return self._voices[voice]
            target = MODELS_DIR / "piper"
            model = target / f"{voice}.onnx"
            if not model.exists():
                target.mkdir(parents=True, exist_ok=True)
                download_voice(voice, target)
            loaded = PiperVoice.load(str(model))
            self._voices[voice] = loaded
            return loaded

    def synthesize(self, req: SpeechRequest) -> bytes:
        from piper_tts import SynthesisConfig

        voice = self._load(req.voice)
        config = SynthesisConfig(length_scale=1.0 / max(req.speed, 0.1))
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wav:
            voice.synthesize_wav(req.text, wav, syn_config=config)
        return buf.getvalue()


class KokoroEngine:
    """Kokoro (82M): the most natural local voice, 9 languages."""

    name = "kokoro"

    # Kokoro's own language codes, keyed by the BCP-47 tags djarr uses.
    LANGS = {
        "en": "en-us",
        "en-us": "en-us",
        "en-gb": "en-gb",
        "es": "es",
        "fr": "fr-fr",
        "hi": "hi",
        "it": "it",
        "pt": "pt-br",
        "pt-br": "pt-br",
        "ja": "ja",
        "zh": "cmn",
    }

    def __init__(self) -> None:
        self._model = None
        self._lock = threading.Lock()

    def available(self) -> bool:
        try:
            import kokoro_onnx  # noqa: F401
        except ImportError:
            return False
        return True

    def supports(self, lang: str) -> bool:
        return lang.lower() in self.LANGS

    def _load(self):
        from kokoro_onnx import Kokoro

        with self._lock:
            if self._model is None:
                model = MODELS_DIR / "kokoro" / "kokoro-v1.0.onnx"
                voices = MODELS_DIR / "kokoro" / "voices-v1.0.bin"
                if not model.exists():
                    _download(KOKORO_MODEL_URL, model)
                if not voices.exists():
                    _download(KOKORO_VOICES_URL, voices)
                self._model = Kokoro(str(model), str(voices))
            return self._model

    def synthesize(self, req: SpeechRequest) -> bytes:
        lang = self.LANGS.get(req.lang.lower())
        if lang is None:
            raise ValueError(f"kokoro does not speak {req.lang}")
        samples, sample_rate = self._load().create(
            req.text, voice=req.voice, speed=req.speed, lang=lang
        )
        return float_to_wav(samples, sample_rate)


class ToneEngine:
    """A test engine: a short beep instead of speech. Used in CI and demos."""

    name = "tone"

    def available(self) -> bool:
        return True

    def synthesize(self, req: SpeechRequest) -> bytes:
        rate = 22050
        seconds = min(0.25 + len(req.text) / 40.0, 6.0)
        t = np.linspace(0, seconds, int(rate * seconds), endpoint=False)
        return float_to_wav(0.2 * np.sin(2 * np.pi * 660 * t), rate)


ENGINES: dict[str, Engine] = {
    engine.name: engine for engine in (PiperEngine(), KokoroEngine(), ToneEngine())
}
