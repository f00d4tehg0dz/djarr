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

# auto: Turbo on a GPU (better), Nano on a CPU (fast enough there).
EN_MODEL = os.environ.get("CHATTERBOX_EN_MODEL", "auto")  # auto | nano | turbo | multilingual
MTL_MODEL = os.environ.get("CHATTERBOX_MTL_MODEL", "v3")
DEVICE = os.environ.get("CHATTERBOX_DEVICE", "auto")  # auto | cpu | cuda | xpu | mps
# Longer chunks keep the read flowing; each new chunk restarts the model's intonation.
MAX_CHUNK = int(os.environ.get("CHATTERBOX_MAX_CHUNK", "400"))
GAP_SECONDS = 0.12

# The Multilingual model's languages.
LANGUAGES = {
    "ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "it", "ja",
    "ko", "ms", "nl", "no", "pl", "pt", "ru", "sv", "sw", "tr", "zh",
}


def base_lang(lang: str) -> str:
    return lang.lower().split("-")[0].split("_")[0]


def cpu_threads(default_max: int = 4) -> int:
    """Cores for one line: CHATTERBOX_THREADS, else up to 4 (less under a CPU limit)."""
    try:
        wanted = int(os.environ.get("CHATTERBOX_THREADS", "0"))
    except ValueError:
        wanted = 0
    if wanted > 0:
        return wanted
    try:
        cores = len(os.sched_getaffinity(0))
    except AttributeError:
        cores = os.cpu_count() or 1
    try:
        quota, period = Path("/sys/fs/cgroup/cpu.max").read_text().split()[:2]
        if quota != "max":
            cores = min(cores, max(1, int(int(quota) / int(period))))
    except (OSError, ValueError):
        pass
    return max(1, min(default_max, cores))


def gpu_files() -> dict:
    """What the container can see of an Intel/AMD GPU: /dev/dri and whether we may open it."""
    dri = Path("/dev/dri")
    if not dri.exists():
        return {"dri": [], "render_ok": False}
    names = sorted(p.name for p in dri.iterdir())
    render = [dri / n for n in names if n.startswith("renderD")]
    return {"dri": names, "render_ok": any(os.access(r, os.R_OK | os.W_OK) for r in render)}


def _available(device: str) -> tuple[bool, str]:
    """Can torch use this device? (yes/no, and why not)."""
    try:
        import torch

        if device == "cuda":
            return torch.cuda.is_available(), "torch sees no NVIDIA GPU"
        if device == "mps":
            return torch.backends.mps.is_available(), "no Apple GPU here"
        if device == "xpu":
            if not hasattr(torch, "xpu"):
                return False, "this image's PyTorch has no Intel GPU support (use djarr-chatterbox-xpu)"
            if torch.xpu.is_available():
                return True, ""
            gpu = gpu_files()
            if not gpu["dri"]:
                return False, "there's no /dev/dri in the container, so the GPU isn't passed in (add devices: /dev/dri:/dev/dri)"
            if not gpu["render_ok"]:
                return False, f"/dev/dri is there ({', '.join(gpu['dri'])}) but this user can't open the render node"
            return False, f"/dev/dri is there ({', '.join(gpu['dri'])}) but Intel's driver found no GPU on it"
    except Exception as err:  # a broken driver shouldn't take the voice down
        return False, f"checking the GPU failed: {err}"
    return True, ""


def pick_device() -> tuple[str, str | None]:
    """The device to run on, and a warning if we couldn't use the one asked for."""
    if DEVICE == "cpu":
        return "cpu", None
    if DEVICE != "auto":
        ok, why = _available(DEVICE)
        if ok:
            return DEVICE, None
        # Slow beats silent: run on the CPU and say so in the system check.
        log.warning("CHATTERBOX_DEVICE=%s but %s. Running on the CPU instead.", DEVICE, why)
        return "cpu", f"Asked for {DEVICE.upper()} but {why}. Running on the CPU for now."
    for device in ("cuda", "xpu"):
        if _available(device)[0]:
            return device, None
    return "cpu", None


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


# Sound cues the English models (Turbo, Nano) perform. Multilingual would read them aloud.
SOUND_TAGS = ("laugh", "chuckle", "sigh", "gasp", "clear throat", "cough", "groan", "sniff", "shush")
_TAG = re.compile(r"\[([^\]]{1,40})\]")

# How much life goes into the read: (exaggeration, cfg_weight, temperature).
# Turbo and Nano only use the temperature.
DELIVERY = {
    "calm": (0.35, 0.5, 0.7),
    "natural": (0.5, 0.45, 0.8),
    "lively": (0.75, 0.3, 0.9),
}


# Chatterbox has no pause control (it reads "…" as a comma), so djarr's
# scripts mark real pauses and we cut the line there and add silence.
# CHATTERBOX_PAUSE_SCALE stretches or shrinks all of them (1.5 = half as long again).
PAUSE_SCALE = max(0.0, float(os.environ.get("CHATTERBOX_PAUSE_SCALE", "1.0")))
PAUSES = {
    "short pause": 0.4,
    "short beat": 0.4,
    "pause": 0.8,
    "beat": 0.8,
    "long pause": 1.5,
    "long beat": 1.5,
}
MAX_STACKED_PAUSE = 3.0
_PAUSE = re.compile(r"\[\s*((?:short|long)\s+(?:pause|beat)|pause|beat)\s*\]", re.I)


def split_pauses(text: str) -> list[tuple[str, float]]:
    """Cut text at [short pause]/[pause]/[long pause]: (words, seconds of silence after them)."""
    out: list[tuple[str, float]] = []
    pieces = _PAUSE.split(text)
    # pieces = [text, tag, text, tag, text, ...]
    for i in range(0, len(pieces), 2):
        words = " ".join(pieces[i].split())
        after = PAUSES[" ".join(pieces[i + 1].lower().split())] * PAUSE_SCALE if i + 1 < len(pieces) else 0.0
        if words:
            out.append((words, round(after, 3)))
        elif out:
            # Two pauses in a row, or one straight after another: add them up, capped.
            out[-1] = (out[-1][0], round(min(out[-1][1] + after, MAX_STACKED_PAUSE * max(PAUSE_SCALE, 1.0)), 3))
    if out:
        out[-1] = (out[-1][0], 0.0)  # trailing pause: the show adds its own gap between lines
    return out


# Fillers people stop around. When a script has one with no pause marker after
# it (small models forget), we add the beat ourselves, so "Um, I don't know"
# gets a real hesitation instead of being read straight through.
#   hesitations: the "um"s; a short beat after them wherever they are
#   thinking: "let me think"; a proper pause after them
#   markers: "well", "so"; a short beat, but only when they start a sentence
FILLERS: dict[str, dict[str, tuple[str, ...]]] = {
    "en": {
        "hesitations": ("um", "umm", "uh", "uhh", "uhm", "er", "erm", "hmm", "hm", "mm"),
        "thinking": ("let me think", "let me see", "let's see", "how do i put this", "how do i say this", "what's the word", "where do i start", "where do i even start"),
        "markers": ("well", "you know", "i mean"),
    },
    "es": {
        "hesitations": ("eh", "ehh", "em", "mmm"),
        "thinking": ("déjame pensar", "a ver", "cómo te lo digo", "cómo decirlo", "por dónde empiezo"),
        "markers": ("este", "bueno", "pues", "o sea"),
    },
    "fr": {
        "hesitations": ("euh", "heu", "hum", "bah", "ben"),
        "thinking": ("laisse-moi réfléchir", "voyons", "comment dire", "comment te dire", "par où commencer"),
        "markers": ("bon", "enfin", "tu vois", "tu sais"),
    },
    "pt": {
        "hesitations": ("hum", "hmm", "éh", "ahn"),
        "thinking": ("deixa eu pensar", "deixe-me pensar", "vamos ver", "como é que eu digo", "como dizer", "por onde começo"),
        "markers": ("tipo", "bem", "olha", "quer dizer"),
    },
    "de": {
        "hesitations": ("äh", "ähm", "öhm", "hm", "hmm", "em"),
        "thinking": ("lass mich überlegen", "mal sehen", "wie sag ich das", "wie soll ich sagen", "wo fang ich an"),
        "markers": ("naja", "na ja", "tja", "weißt du", "ich meine"),
    },
    "ja": {
        "hesitations": ("えっと", "ええと", "えーと", "えー", "あの", "あのー", "その", "うーん", "んー"),
        "thinking": ("なんて言うか", "何て言うか", "どう言えばいいか", "そうですね", "そうだなあ", "そうだな"),
        "markers": ("まあ", "なんか"),
    },
}
FILLER_BEATS = os.environ.get("CHATTERBOX_FILLER_BEATS", "on").lower() not in ("0", "off", "false", "no")
MAX_FILLER_BEATS = 2
# A filler only counts when something you'd pause on comes right after it.
_AFTER = r"(?:\.\.\.|…|,|、|—|–|\.|。|\?|？)"
_SENTENCE_END = re.compile(r"(?:^|[.!?。！？…]\s*)$")


def _filler_pattern(words: tuple[str, ...]) -> re.Pattern:
    alts = "|".join(re.escape(w) for w in sorted(words, key=len, reverse=True))
    # Not glued to a word on the left (so "also" isn't "so"), punctuation on the right.
    return re.compile(rf"(?<![^\s,、。！？…「\"'¿¡.!?—–])({alts}){_AFTER}+(?!\s*\[)", re.I)


_FILLER_RES = {
    lang: {kind: _filler_pattern(words) for kind, words in kinds.items()} for lang, kinds in FILLERS.items()
}
_FILLER_START = {
    lang: re.compile(
        r"\s*(?:" + "|".join(re.escape(w) for kind in kinds.values() for w in sorted(kind, key=len, reverse=True)) + r")(?![\w'])",
        re.I,
    )
    for lang, kinds in FILLERS.items()
}


def add_filler_beats(text: str, lang: str) -> str:
    """Put a pause after fillers the script didn't already pause on."""
    lang = base_lang(lang)
    if not FILLER_BEATS or lang not in _FILLER_RES:
        return text
    found: list[tuple[int, str]] = []  # (end of the filler's punctuation, pause tag)
    for kind, pattern in _FILLER_RES[lang].items():
        for m in pattern.finditer(text):
            if kind == "markers" and not _SENTENCE_END.search(text[: m.start()]):
                continue
            rest = text[m.end():]
            # Nothing after it, or another filler straight after: the beat goes after the last one.
            if not rest.strip() or _FILLER_START[lang].match(rest):
                continue
            found.append((m.end(), "pause" if kind == "thinking" else "short pause"))
    # Overlaps ("let me think" also ends in a word): keep the stronger beat per spot.
    by_spot: dict[int, str] = {}
    for end, tag in found:
        if by_spot.get(end) != "pause":
            by_spot[end] = tag
    out = text
    for end, tag in sorted(by_spot.items())[:MAX_FILLER_BEATS][::-1]:
        out = f"{out[:end]} [{tag}]{out[end:]}"
    return out


def clean_tags(text: str, keep: bool) -> str:
    """Keep known sound cues (lowercased) for models that perform them; drop all others."""

    def swap(m: re.Match) -> str:
        tag = " ".join(m.group(1).lower().split())
        return f"[{tag}]" if keep and tag in SOUND_TAGS else " "

    return " ".join(_TAG.sub(swap, text).split())


@dataclass
class Speech:
    text: str
    lang: str
    reference: bytes | None = None  # a WAV of the voice to speak in
    delivery: str = "natural"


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


def keep_float32(model):
    """Turbo/Nano scale the reference by a numpy float64 gain. Under numpy 2
    that turns the clip into float64 and the model fails with "expected
    scalar type Double but found Float", so hand it back as float32."""
    norm = getattr(model, "norm_loudness", None)
    if norm is None or getattr(norm, "_djarr_f32", False):
        return model

    def norm_f32(wav, sr, *args, **kwargs):
        return np.asarray(norm(wav, sr, *args, **kwargs), dtype=np.float32)

    norm_f32._djarr_f32 = True
    model.norm_loudness = norm_f32
    return model


class ChatterboxBackend:
    def __init__(self) -> None:
        self.device, self.warning = pick_device()
        # torch uses every core on the host by default, which on a big NAS
        # starves everything else while a line is read. CHATTERBOX_THREADS
        # changes it (default 4, or fewer if the container has a CPU limit).
        try:
            import torch

            torch.set_num_threads(cpu_threads())
        except Exception as err:  # never worth losing the voice over
            log.warning("couldn't set torch threads: %s", err)
        log.info("chatterbox will run on %s; /dev/dri: %s", self.device, gpu_files())
        self.sample_rate = 24000
        self._models: dict[str, object] = {}
        self._lock = threading.Lock()
        self._refs: dict[str, str] = {}
        # Each model's own voice (conds.pt), kept so a clip never sticks to it.
        self._own: dict[str, object] = {}
        self._refs_dir = Path(tempfile.mkdtemp(prefix="djarr-refs-"))

    def _which(self, lang: str) -> str:
        if lang != "en" or EN_MODEL == "multilingual":
            return "multilingual"
        if EN_MODEL == "auto":
            return "nano" if self.device == "cpu" else "turbo"
        return EN_MODEL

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
            model = keep_float32(model)
            self.sample_rate = model.sr
            self._own[which] = getattr(model, "conds", None)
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
        if ref is None and self._own.get(which) is not None:
            # generate() keeps the last clip's voice in model.conds; with no clip,
            # go back to the model's own voice instead of whoever spoke last.
            model.conds = self._own[which]
        exaggeration, cfg, temperature = DELIVERY.get(speech.delivery, DELIVERY["natural"])
        gap = np.zeros(int(self.sample_rate * GAP_SECONDS), dtype=np.float32)
        parts: list[np.ndarray] = []
        first = True
        for words, pause in split_pauses(speech.text):
            text = clean_tags(words, keep=which != "multilingual")
            for chunk in split_text(text):
                # The reference only needs reading once per request.
                prompt = ref if first else None
                first = False
                if which == "multilingual":
                    wav = model.generate(
                        chunk,
                        language_id=lang,
                        audio_prompt_path=prompt,
                        exaggeration=exaggeration,
                        # A voice from another language carries its accent over; less
                        # guidance keeps the target language's own sound.
                        cfg_weight=cfg if lang == "en" else min(cfg, 0.3),
                        temperature=temperature,
                    )
                else:
                    wav = model.generate(chunk, audio_prompt_path=prompt, temperature=temperature)
                if parts and parts[-1] is not gap and parts[-1].any():
                    parts.append(gap)
                parts.append(wav.squeeze(0).numpy().astype(np.float32))
            if pause and parts:
                parts.append(np.zeros(int(self.sample_rate * pause), dtype=np.float32))
        return np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)

    def status(self) -> dict:
        return {
            "device": self.device,
            "wanted": DEVICE,
            "warning": self.warning,
            "english": self._which("en"),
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
        parts: list[np.ndarray] = []
        for words, pause in split_pauses(speech.text) or [("", 0.0)]:
            seconds = min(0.3 + len(words) / 30.0, 8.0)
            t = np.arange(int(self.sample_rate * seconds)) / self.sample_rate
            parts.append((0.2 * np.sin(2 * np.pi * 440 * t)).astype(np.float32))
            if pause:
                parts.append(np.zeros(int(self.sample_rate * pause), dtype=np.float32))
        return np.concatenate(parts)

    def status(self) -> dict:
        return {"device": "fake", "english": "fake", "multilingual": "fake", "loaded": [], "languages": sorted(LANGUAGES)}
