"""Loads Chatterbox models on demand and turns text into speech.

English uses Nano (110M, fine on a CPU) unless CHATTERBOX_EN_MODEL says
otherwise; every other language uses the Multilingual model (23 languages).
Models download from Hugging Face on first use into HF_HOME and stay loaded.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import tempfile
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np

log = logging.getLogger("djarr.chatterbox")

EN_MODEL = os.environ.get("CHATTERBOX_EN_MODEL", "nano")  # nano | turbo | multilingual
MTL_MODEL = os.environ.get("CHATTERBOX_MTL_MODEL", "v3")
DEVICE = os.environ.get("CHATTERBOX_DEVICE", "auto")  # auto | cpu | cuda | xpu | mps
MAX_CHUNK = int(os.environ.get("CHATTERBOX_MAX_CHUNK", "280"))
GAP_SECONDS = 0.12

# The Multilingual model's languages.
LANGUAGES = {
    "ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "it", "ja",
    "ko", "ms", "nl", "no", "pl", "pt", "ru", "sv", "sw", "tr", "zh",
}


def base_lang(lang: str) -> str:
    return lang.lower().split("-")[0].split("_")[0]


def pick_device() -> str:
    if DEVICE != "auto":
        return DEVICE
    import torch

    if torch.cuda.is_available():
        return "cuda"
    if hasattr(torch, "xpu") and torch.xpu.is_available():
        return "xpu"
    return "cpu"


def split_text(text: str, limit: int = MAX_CHUNK) -> list[str]:
    """Split into sentence-sized chunks; Chatterbox gets shaky on long input."""
    text = " ".join(text.split())
    if len(text) <= limit:
        return [text] if text else []
    sentences = re.split(r"(?<=[.!?。！？])\s+", text)
    chunks: list[str] = []
    current = ""
    for sentence in sentences:
        while len(sentence) > limit:
            cut = sentence.rfind(" ", 0, limit)
            cut = cut if cut > limit // 2 else limit
            pieces = [sentence[:cut].strip(), sentence[cut:].strip()]
            if current:
                chunks.append(current)
                current = ""
            chunks.append(pieces[0])
            sentence = pieces[1]
        if current and len(current) + 1 + len(sentence) > limit:
            chunks.append(current)
            current = sentence
        else:
            current = f"{current} {sentence}".strip()
    if current:
        chunks.append(current)
    return [c for c in chunks if c]


@dataclass
class Speech:
    text: str
    lang: str
    reference: bytes | None = None  # a WAV of the voice to speak in
    exaggeration: float = 0.5


class Backend(Protocol):
    sample_rate: int

    def speak(self, speech: Speech) -> np.ndarray: ...

    def status(self) -> dict: ...


def _to_device(model, device: str):
    """Chatterbox only maps checkpoints to the CPU for cpu/mps; on an Intel
    GPU we load on the CPU and move the parts over ourselves."""
    for part in ("t3", "s3gen", "ve"):
        setattr(model, part, getattr(model, part).to(device))
    model.device = device
    if getattr(model, "conds", None) is not None:
        model.conds = model.conds.to(device)
    return model


class ChatterboxBackend:
    def __init__(self) -> None:
        self.device = pick_device()
        self.sample_rate = 24000
        self._models: dict[str, object] = {}
        self._lock = threading.Lock()
        self._refs: dict[str, str] = {}
        self._refs_dir = Path(tempfile.mkdtemp(prefix="djarr-refs-"))

    def _which(self, lang: str) -> str:
        if lang == "en" and EN_MODEL in ("nano", "turbo"):
            return EN_MODEL
        return "multilingual"

    def _load(self, which: str):
        with self._lock:
            if which in self._models:
                return self._models[which]
            load_on = "cpu" if self.device == "xpu" else self.device
            log.info("loading chatterbox %s on %s", which, self.device)
            if which in ("nano", "turbo"):
                from chatterbox.tts_turbo import ChatterboxTurboTTS

                model = ChatterboxTurboTTS.from_pretrained(device=load_on, nano=which == "nano")
            else:
                from chatterbox.mtl_tts import ChatterboxMultilingualTTS

                model = ChatterboxMultilingualTTS.from_pretrained(device=load_on, t3_model=MTL_MODEL)
            if load_on != self.device:
                model = _to_device(model, self.device)
            self.sample_rate = model.sr
            self._models[which] = model
            return model

    def _ref_path(self, reference: bytes) -> str:
        key = hashlib.sha1(reference).hexdigest()[:16]
        path = self._refs.get(key)
        if path is None:
            path = str(self._refs_dir / f"{key}.wav")
            Path(path).write_bytes(reference)
            self._refs[key] = path
        return path

    def speak(self, speech: Speech) -> np.ndarray:
        lang = base_lang(speech.lang)
        if lang not in LANGUAGES:
            raise ValueError(f"chatterbox does not speak {speech.lang}")
        which = self._which(lang)
        model = self._load(which)
        ref = self._ref_path(speech.reference) if speech.reference else None
        gap = np.zeros(int(self.sample_rate * GAP_SECONDS), dtype=np.float32)
        parts: list[np.ndarray] = []
        for i, chunk in enumerate(split_text(speech.text)):
            # The reference only needs reading once per request.
            prompt = ref if i == 0 else None
            if which == "multilingual":
                wav = model.generate(
                    chunk,
                    language_id=lang,
                    audio_prompt_path=prompt,
                    exaggeration=speech.exaggeration,
                    # A voice from another language carries its accent over; less
                    # guidance keeps the target language's own sound.
                    cfg_weight=0.5 if lang == "en" else 0.3,
                )
            else:
                wav = model.generate(chunk, audio_prompt_path=prompt)
            if parts:
                parts.append(gap)
            parts.append(wav.squeeze(0).numpy().astype(np.float32))
        return np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)

    def status(self) -> dict:
        return {
            "device": self.device,
            "english": EN_MODEL,
            "multilingual": MTL_MODEL,
            "loaded": sorted(self._models),
            "languages": sorted(LANGUAGES),
        }


class FakeBackend:
    """A stand-in for tests and CI: a tone whose length follows the text."""

    sample_rate = 24000

    def __init__(self) -> None:
        self.calls: list[Speech] = []

    def speak(self, speech: Speech) -> np.ndarray:
        if base_lang(speech.lang) not in LANGUAGES:
            raise ValueError(f"chatterbox does not speak {speech.lang}")
        self.calls.append(speech)
        seconds = min(0.3 + len(speech.text) / 30.0, 8.0)
        t = np.arange(int(self.sample_rate * seconds)) / self.sample_rate
        return (0.2 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)

    def status(self) -> dict:
        return {"device": "fake", "english": "fake", "multilingual": "fake", "loaded": [], "languages": sorted(LANGUAGES)}
