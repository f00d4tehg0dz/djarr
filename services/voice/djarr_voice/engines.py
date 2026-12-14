"""Text-to-speech engines for the djarr voice sidecar.

Each engine turns text into 16-bit mono WAV bytes. Models are downloaded on
first use into MODELS_DIR and cached there, so the image stays small and an
offline install works once the models are in place.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import os
import re
import threading
import time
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


def cpu_threads(env: str = "VOICE_THREADS", default_max: int = 4) -> int:
    """How many cores one line of speech may use.

    onnxruntime and torch default to every core on the host, and a container
    sees all of them (its CPU limit doesn't count). On a big NAS that meant
    Kokoro spreading each line over 16+ busy-spinning threads. A few cores
    read a line nearly as fast. Set VOICE_THREADS to change it.
    """
    try:
        wanted = int(os.environ.get(env, "0"))
    except ValueError:
        wanted = 0
    if wanted > 0:
        return wanted
    try:
        cores = len(os.sched_getaffinity(0))
    except AttributeError:
        cores = os.cpu_count() or 1
    # A Docker CPU limit (cpus:) shows up as a cgroup quota, not as fewer cores.
    try:
        quota, period = Path("/sys/fs/cgroup/cpu.max").read_text().split()[:2]
        if quota != "max":
            cores = min(cores, max(1, int(int(quota) / int(period))))
    except (OSError, ValueError):
        pass
    return max(1, min(default_max, cores))


def onnx_session(model: Path):
    """An onnxruntime session on the CPU that keeps to cpu_threads() and
    doesn't spin idle threads between steps."""
    import onnxruntime as rt

    opts = rt.SessionOptions()
    opts.intra_op_num_threads = cpu_threads()
    opts.inter_op_num_threads = 1
    opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
    opts.add_session_config_entry("session.inter_op.allow_spinning", "0")
    return rt.InferenceSession(str(model), sess_options=opts, providers=["CPUExecutionProvider"])


@dataclass
class SpeechRequest:
    text: str
    voice: str
    lang: str
    speed: float = 1.0
    # How much life Chatterbox puts into it: calm | natural | lively. Other engines ignore it.
    delivery: str = "natural"
    # False: if Chatterbox can't do it, say why instead of quietly using Kokoro.
    # Previews use this, so you never audition Kokoro's stand-in by mistake.
    fallback: bool = True


class ChatterboxUnavailable(RuntimeError):
    """Chatterbox couldn't read the line and the caller asked for no stand-in."""


# Sound cues Chatterbox's English models perform ("[laugh]"). Every other
# engine would read them out, so they come out before it sees the text.
# Sound cues and pauses only Chatterbox acts on; every other engine drops them.
SOUND_TAG = re.compile(r"\s*\[\s*(?:laugh|chuckle|sigh|gasp|clear throat|cough|groan|sniff|shush|(?:short|long)\s+(?:pause|beat)|pause|beat)\s*\]\s*", re.I)


def strip_tags(text: str) -> str:
    return re.sub(r"\s{2,}", " ", SOUND_TAG.sub(" ", text)).strip()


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
            # Piper builds its session with onnxruntime's defaults (all cores); swap in ours.
            loaded.session = onnx_session(model)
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
                self._model = Kokoro.from_session(onnx_session(model), str(voices))
            return self._model

    def synthesize(self, req: SpeechRequest) -> bytes:
        lang = self.LANGS.get(req.lang.lower())
        if lang is None:
            raise ValueError(f"kokoro does not speak {req.lang}")
        samples, sample_rate = self._load().create(
            req.text, voice=req.voice, speed=req.speed, lang=lang
        )
        return float_to_wav(samples, sample_rate)


# A few seconds of ordinary speech for Chatterbox to copy a voice from. Only
# used when the reference is made with Kokoro, in the languages Kokoro speaks.
REFERENCE_LINES = {
    # About 15 seconds with questions, an exclamation and an aside: Chatterbox copies
    # the rhythm as well as the voice, so a flat clip makes a flat copy.
    "en": "Oh, hey! Good to have you with us tonight. So, quick question... have you ever had a song stuck in your head for a whole week? "
    "Yeah. That's me right now. Honestly, it's a little embarrassing. Anyway, here it is, and I think you're going to love it.",
    "es": "Hola, qué bueno tenerte por aquí. Te dejo una canción que llevo toda la semana escuchando, y creo que te va a encantar tanto como a mí.",
    "fr": "Salut, ça fait plaisir de vous avoir avec nous. Voici une chanson que j'écoute en boucle toute la semaine, et je pense qu'elle va vous plaire autant qu'à moi.",
    "pt": "Oi, que bom ter você com a gente. Aqui vai uma música que eu ouvi a semana inteira, e acho que você vai gostar tanto quanto eu.",
    "it": "Ciao, che bello averti con noi. Ecco una canzone che ascolto da tutta la settimana, e credo che ti piacerà quanto piace a me.",
    "ja": "こんにちは、来てくれてありがとう。今週ずっと聴いている曲を紹介します。きっとあなたも気に入ると思います。",
    "hi": "नमस्ते, आपका साथ पाकर अच्छा लगा। यह गाना मैं पूरे हफ्ते सुन रहा हूँ, और मुझे लगता है आपको भी बहुत पसंद आएगा।",
    "zh": "你好，很高兴你能来。这首歌我听了一整个星期，我想你也会和我一样喜欢它。",
}


BUILTIN_VOICE = "chatterbox-own"


class ChatterboxEngine:
    """Chatterbox (Resemble AI, MIT): the most realistic voice djarr has.

    Runs in its own container (CHATTERBOX_URL). The voice name is either a clip
    you put in /models/refs/<name>.wav (a voice you have the right to use), or
    a Kokoro voice, which we render once as the reference and keep. If the
    Chatterbox service is down, Kokoro reads the line instead.
    """

    name = "chatterbox"

    def __init__(self, kokoro: "KokoroEngine") -> None:
        self.url = os.environ.get("CHATTERBOX_URL", "").rstrip("/")
        self.kokoro = kokoro
        self._lock = threading.Lock()
        self._up: tuple[float, bool] = (0.0, False)
        # What the Chatterbox service said it runs on: cpu, cuda or xpu.
        self.device: str | None = None
        # Set when Chatterbox couldn't use the GPU it was asked for and fell back to the CPU.
        self.device_warning: str | None = None

    def available(self) -> bool:
        return bool(self.url) or self.kokoro.available()

    def reachable(self) -> bool:
        if not self.url:
            return False
        checked, up = self._up
        if time.monotonic() - checked < 30:
            return up
        try:
            res = httpx.get(f"{self.url}/health", timeout=3)
            up = res.status_code == 200
            if up:
                try:
                    info = res.json()
                    self.device = info.get("device")
                    self.device_warning = info.get("warning")
                except ValueError:
                    self.device, self.device_warning = None, None
        except httpx.HTTPError:
            up = False
        self._up = (time.monotonic(), up)
        return up

    def reference(self, voice: str, lang: str) -> bytes:
        refs = MODELS_DIR / "refs"
        own = refs / f"{voice}.wav"
        if own.exists():
            return own.read_bytes()
        base = lang.lower().split("-")[0]
        ref_lang = base if base in REFERENCE_LINES and self.kokoro.supports(base) else "en"
        made = refs / f"kokoro-v2-{voice}-{ref_lang}.wav"
        with self._lock:
            if not made.exists():
                audio = self.kokoro.synthesize(
                    SpeechRequest(text=REFERENCE_LINES[ref_lang], voice=voice, lang=ref_lang)
                )
                refs.mkdir(parents=True, exist_ok=True)
                tmp = made.with_suffix(".part")
                tmp.write_bytes(audio)
                tmp.rename(made)
            return made.read_bytes()

    def synthesize(self, req: SpeechRequest) -> bytes:
        problem = "CHATTERBOX_URL isn't set on the voice container, so Chatterbox isn't in use."
        if self.url:
            try:
                # Chatterbox's own voice is a real recording that ships with the model: no clip needed.
                ref = None if req.voice == BUILTIN_VOICE else self.reference(req.voice, req.lang)
                resp = httpx.post(
                    f"{self.url}/synthesize",
                    json={
                        "text": req.text,
                        "lang": req.lang,
                        "speed": req.speed,
                        "delivery": req.delivery,
                        "reference": base64.b64encode(ref).decode() if ref else None,
                    },
                    timeout=600,
                )
                if resp.status_code == 200:
                    self._up = (time.monotonic(), True)
                    return resp.content
                log.warning("chatterbox answered %s: %s", resp.status_code, resp.text[:200])
                try:
                    detail = resp.json().get("detail")
                except ValueError:
                    detail = None
                problem = f"Chatterbox answered {resp.status_code}: {detail or resp.text[:200]}"
            except httpx.HTTPError as err:
                self._up = (time.monotonic(), False)
                log.warning("chatterbox unreachable (%s), using kokoro", err)
                problem = f"Can't reach Chatterbox at {self.url} ({err})."
        if not req.fallback:
            raise ChatterboxUnavailable(problem)
        if not self.kokoro.supports(req.lang):
            raise RuntimeError(f"chatterbox isn't reachable and kokoro does not speak {req.lang}")
        # A clip of your own is no use to Kokoro; it reads with its default voice instead.
        voice = req.voice
        if voice == BUILTIN_VOICE or (MODELS_DIR / "refs" / f"{voice}.wav").exists():
            voice = os.environ.get("CHATTERBOX_FALLBACK_VOICE", "af_heart")
        return self.kokoro.synthesize(SpeechRequest(text=strip_tags(req.text), voice=voice, lang=req.lang, speed=req.speed))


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


_kokoro = KokoroEngine()
ENGINES: dict[str, Engine] = {
    engine.name: engine
    for engine in (PiperEngine(), _kokoro, ChatterboxEngine(_kokoro), ToneEngine())
}


# --- The voice library -------------------------------------------------------

# Kokoro v1.0's voices. The first letter is the language/accent, the second
# the voice's gender; the rest is its name.
KOKORO_VOICES = [
    "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river",
    "af_sarah", "af_sky", "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx",
    "am_puck", "am_santa", "bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george",
    "bm_lewis", "ef_dora", "em_alex", "em_santa", "ff_siwis", "hf_alpha", "hf_beta", "hm_omega", "hm_psi",
    "if_sara", "im_nicola", "jf_alpha", "jf_gongitsune", "jf_nezumi", "jf_tebukuro", "jm_kumo", "pf_dora",
    "pm_alex", "pm_santa", "zf_xiaobei", "zf_xiaoni", "zf_xiaoxiao", "zf_xiaoyi", "zm_yunjian", "zm_yunxi",
    "zm_yunxia", "zm_yunyang",
]
KOKORO_ACCENTS = {
    "a": ("en", "American English"), "b": ("en", "British English"), "e": ("es", "Spanish"), "f": ("fr", "French"),
    "h": ("hi", "Hindi"), "i": ("it", "Italian"), "j": ("ja", "Japanese"), "p": ("pt", "Brazilian Portuguese"),
    "z": ("zh", "Mandarin"),
}
REF_NAME = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
REF_MAX_SECONDS = 20


def kokoro_voice_info(voice_id: str) -> dict:
    lang, accent = KOKORO_ACCENTS.get(voice_id[0], ("en", "English"))
    return {
        "id": voice_id,
        "name": voice_id.split("_", 1)[-1].replace("_", " ").title(),
        "lang": lang,
        "accent": accent,
        "gender": "female" if voice_id[1:2] == "f" else "male",
        "kind": "kokoro",
    }


def list_voices() -> dict:
    refs_dir = MODELS_DIR / "refs"
    refs = []
    if refs_dir.exists():
        for f in sorted(refs_dir.glob("*.wav")):
            if f.stem.startswith("kokoro-"):
                continue  # our own cached references
            try:
                with wave.open(str(f)) as w:
                    seconds = round(w.getnframes() / w.getframerate(), 1)
            except (wave.Error, EOFError):
                continue
            clip = {"id": f.stem, "name": f.stem.replace("-", " ").replace("_", " ").title(), "seconds": seconds, "kind": "clip"}
            meta = clip_meta(f.stem)
            if meta:
                # Imported voices carry a name, language, gender, age and tags for casting.
                clip.update({k: meta[k] for k in CLIP_META_KEYS if meta.get(k) not in (None, "", [])})
            refs.append(clip)
    builtin = {"id": BUILTIN_VOICE, "name": "Chatterbox's own voice", "kind": "builtin"}
    return {"kokoro": [kokoro_voice_info(v) for v in KOKORO_VOICES], "clips": refs, "builtin": [builtin]}


CLIP_META_KEYS = ("name", "role", "description", "lang", "gender", "age", "tags", "origin", "author", "source", "page")


def clip_meta(stem: str) -> dict:
    """The name, language and tags kept next to a clip (refs/<name>.json), if any."""
    path = MODELS_DIR / "refs" / f"{stem}.json"
    if not path.exists():
        return {}
    try:
        meta = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return meta if isinstance(meta, dict) else {}


def save_clip(name: str, audio: bytes) -> dict:
    """Keep a reference clip for Chatterbox: mono 16-bit WAV, at most 20 seconds."""
    if not REF_NAME.match(name) or name.startswith("kokoro-") or name == BUILTIN_VOICE:
        raise ValueError("Use a short name: lowercase letters, numbers, - and _.")
    try:
        with wave.open(io.BytesIO(audio)) as w:
            channels, width, rate, frames = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.readframes(w.getnframes())
    except (wave.Error, EOFError) as err:
        raise ValueError("That isn't a WAV file.") from err
    if width != 2:
        raise ValueError("Send 16-bit WAV audio.")
    samples = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768
    if channels > 1:
        samples = samples.reshape(-1, channels).mean(axis=1)
    seconds = len(samples) / rate
    if seconds < 6:
        raise ValueError("The clip is too short; use 6 to 20 seconds of clear speech.")
    samples = samples[: rate * REF_MAX_SECONDS]
    dest = MODELS_DIR / "refs" / f"{name}.wav"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(float_to_wav(samples, rate))
    # A clip of your own replaces whatever an import said about this name.
    dest.with_suffix(".json").unlink(missing_ok=True)
    return {"id": name, "seconds": round(len(samples) / rate, 1)}


def delete_clip(name: str) -> bool:
    if not REF_NAME.match(name) or name.startswith("kokoro-"):
        return False
    path = MODELS_DIR / "refs" / f"{name}.wav"
    if not path.exists():
        return False
    path.unlink()
    (MODELS_DIR / "refs" / f"{name}.json").unlink(missing_ok=True)
    return True
