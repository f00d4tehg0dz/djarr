"""Custom voices: Voice Creator's public voice library as Chatterbox reference clips.

catalogs/voicecreator.json is a snapshot of the names, tags and sample links
on https://voicecreator.pro/voices. Importing downloads each sample into this
install's /models/refs as <id>.wav (mono, at most 20 seconds) next to an
<id>.json with its name, language and tags, so the talk channel can cast by
tag ("educational", "documentary", ...). The audio itself never ships with djarr.
"""

from __future__ import annotations

import json
import logging
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import numpy as np

from . import engines
from .engines import REF_MAX_SECONDS, REF_NAME, float_to_wav

log = logging.getLogger("djarr.voice.catalog")

CATALOG_FILE = Path(__file__).parent / "catalogs" / "voicecreator.json"
ORIGINS = ("voicecreator", "community")
# Chatterbox copies a voice best from 10 to 20 seconds of clean speech.
# Chatterbox Turbo and Nano refuse a clip of 5 seconds or less.
MIN_SECONDS = 6.0


def load() -> dict:
    return json.loads(CATALOG_FILE.read_text(encoding="utf-8"))


def refs_dir() -> Path:
    return engines.MODELS_DIR / "refs"


def meta_for(entry: dict) -> dict:
    keep = ("name", "role", "title", "description", "lang", "gender", "age", "tags", "collections", "origin", "author", "page")
    meta = {k: entry.get(k) for k in keep}
    meta["source"] = "voicecreator.pro"
    meta["source_url"] = entry.get("audio")
    return meta


def listing() -> dict:
    data = load()
    refs = refs_dir()
    voices = [{**meta_for(v), "id": v["id"], "installed": (refs / f"{v['id']}.wav").exists()} for v in data["voices"]]
    return {"source": data["source"], "fetched": data["fetched"], "skipped": data.get("skipped", 0), "voices": voices}


def decode_mp3(data: bytes) -> tuple[np.ndarray, int]:
    """MP3 bytes to mono float samples. miniaudio is a small wheel, no ffmpeg needed."""
    import miniaudio

    # 24 kHz is what Chatterbox works at; it would resample anything else anyway.
    snd = miniaudio.decode(data, output_format=miniaudio.SampleFormat.FLOAT32, nchannels=1, sample_rate=24000)
    return np.asarray(snd.samples, dtype=np.float32), snd.sample_rate


def trim(samples: np.ndarray, rate: int) -> np.ndarray:
    """Drop the silence at either end, then keep the first 20 seconds."""
    if not len(samples):
        return samples
    win = max(1, rate // 50)  # 20 ms
    usable = len(samples) // win * win
    if usable:
        rms = np.sqrt(np.mean(samples[:usable].reshape(-1, win) ** 2, axis=1))
        loud = np.nonzero(rms > max(0.01, rms.max() * 0.05))[0]
        if len(loud):
            start = max(0, loud[0] - 5) * win  # keep 100 ms of lead-in
            end = min(len(samples), (loud[-1] + 6) * win)
            samples = samples[start:end]
    samples = samples[: rate * REF_MAX_SECONDS]
    peak = float(np.max(np.abs(samples))) if len(samples) else 0.0
    if peak > 0.89:
        samples = samples * (0.89 / peak)
    return samples


def install(entry: dict, client: httpx.Client, force: bool = False) -> dict:
    vid = entry["id"]
    if not REF_NAME.match(vid):
        return {"id": vid, "ok": False, "error": "bad id"}
    refs = refs_dir()
    wav, meta = refs / f"{vid}.wav", refs / f"{vid}.json"
    if wav.exists() and not force:
        if not meta.exists():
            meta.write_text(json.dumps(meta_for(entry), ensure_ascii=False, indent=1), encoding="utf-8")
        return {"id": vid, "ok": True, "skipped": True}
    try:
        res = client.get(entry["audio"])
        res.raise_for_status()
        samples, rate = decode_mp3(res.content)
        samples = trim(samples, rate)
        seconds = len(samples) / rate
        if seconds < MIN_SECONDS:
            return {"id": vid, "ok": False, "error": f"sample is only {seconds:.1f}s"}
        refs.mkdir(parents=True, exist_ok=True)
        tmp = wav.with_suffix(".part")
        tmp.write_bytes(float_to_wav(samples, rate))
        tmp.rename(wav)
        meta.write_text(json.dumps(meta_for(entry), ensure_ascii=False, indent=1), encoding="utf-8")
        return {"id": vid, "ok": True, "seconds": round(seconds, 1)}
    except Exception as err:  # one bad sample never stops the rest
        log.warning("couldn't import %s: %s", vid, err)
        return {"id": vid, "ok": False, "error": str(err)[:200]}


def import_voices(
    ids: list[str] | None = None,
    origins: tuple[str, ...] = ("voicecreator",),
    force: bool = False,
    client: httpx.Client | None = None,
) -> dict:
    """Download the chosen voices. No ids = every voice from the chosen origins."""
    entries = load()["voices"]
    if ids:
        wanted = set(ids)
        entries = [v for v in entries if v["id"] in wanted]
    else:
        entries = [v for v in entries if v.get("origin") in origins]
    own = client is None
    client = client or httpx.Client(timeout=30, follow_redirects=True, headers={"user-agent": "djarr-voice"})
    try:
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda e: install(e, client, force), entries))
    finally:
        if own:
            client.close()
    return {
        "imported": sum(1 for r in results if r["ok"] and not r.get("skipped")),
        "already": sum(1 for r in results if r.get("skipped")),
        "failed": [r for r in results if not r["ok"]],
        "results": results,
    }
