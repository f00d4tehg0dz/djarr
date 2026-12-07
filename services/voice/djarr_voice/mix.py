"""Mix a music bed under a rendered voice clip.

The bed comes in a little before the voice, sits under it at the chosen
level, and fades out just after the voice ends, the way a radio link
sounds when the presenter talks over a bed.
"""

from __future__ import annotations

import io
import os
import wave
from pathlib import Path

import numpy as np

LEAD_S = 0.8
TAIL_S = 1.2


def read_wav(data: bytes) -> tuple[np.ndarray, int]:
    """Decode a PCM WAV into mono float32 in [-1, 1]."""
    with wave.open(io.BytesIO(data)) as w:
        rate, channels, width = w.getframerate(), w.getnchannels(), w.getsampwidth()
        raw = w.readframes(w.getnframes())
    if width == 2:
        x = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    elif width == 1:
        x = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    elif width == 4:
        x = np.frombuffer(raw, dtype="<i4").astype(np.float32) / 2147483648.0
    elif width == 3:
        b = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
        ints = (b[:, 0].astype(np.int32) | (b[:, 1].astype(np.int32) << 8) | (b[:, 2].astype(np.int32) << 16))
        ints = np.where(ints & 0x800000, ints - 0x1000000, ints)
        x = ints.astype(np.float32) / 8388608.0
    else:
        raise ValueError(f"unsupported WAV sample width {width}")
    if channels > 1:
        x = x.reshape(-1, channels).mean(axis=1)
    return x, rate


def resample(x: np.ndarray, src: int, dst: int) -> np.ndarray:
    if src == dst or len(x) == 0:
        return x
    n = int(round(len(x) * dst / src))
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)


def to_wav(x: np.ndarray, rate: int) -> bytes:
    pcm = (np.clip(x, -1.0, 1.0) * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def mix_bed(voice_wav: bytes, bed_wav: bytes, level_db: float = -18.0) -> bytes:
    voice, rate = read_wav(voice_wav)
    bed, bed_rate = read_wav(bed_wav)
    bed = resample(bed, bed_rate, rate)
    lead, tail = int(LEAD_S * rate), int(TAIL_S * rate)
    total = lead + len(voice) + tail
    if len(bed) == 0:
        return voice_wav
    bed = np.tile(bed, int(np.ceil(total / len(bed))))[:total]
    # Normalise the bed's peak so the level setting means the same for every file.
    peak = float(np.max(np.abs(bed))) or 1.0
    bed = bed / peak
    gain = np.full(total, 10 ** (level_db / 20), dtype=np.float32)
    # Up-front the bed is 6 dB louder, then dips as the voice starts.
    pre = 10 ** ((level_db + 6) / 20)
    gain[:lead] = np.linspace(0.0, pre, lead) if lead else gain[:lead]
    dip = min(int(0.3 * rate), len(voice))
    gain[lead : lead + dip] = np.linspace(pre, 10 ** (level_db / 20), dip)
    gain[-tail:] = np.linspace(10 ** (level_db / 20), 0.0, tail)
    out = bed * gain
    out[lead : lead + len(voice)] += voice
    return to_wav(out, rate)


def bed_path(requested: str) -> Path:
    """Only files inside the station-audio folder may be used as beds."""
    root = Path(os.environ.get("STATION_AUDIO_DIR", "/station-audio")).resolve()
    p = Path(requested).resolve()
    if root not in p.parents or p.suffix.lower() != ".wav" or not p.is_file():
        raise ValueError("bed must be a .wav file inside the station-audio folder")
    return p
