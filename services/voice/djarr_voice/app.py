"""HTTP API for the voice sidecar.

POST /synthesize  {"text", "engine", "voice", "lang", "speed", "bed"?, "bed_level_db"?} -> audio/wav
GET  /engines     which engines are installed (and whether Chatterbox is up)
GET  /voices      the voice library: Kokoro's voices and your own clips for Chatterbox
PUT  /voices/clips/{name}   {"audio": base64 WAV} keep a clip; DELETE removes it
GET  /health
"""

from __future__ import annotations

import asyncio
import logging
import os
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from . import engines as _engines
from .engines import ENGINES, SpeechRequest, strip_tags
from .mix import bed_path, mix_bed

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
app = FastAPI(title="djarr voice")

# One synthesis at a time keeps memory flat on small machines (a Pi, a NAS).
_gate = asyncio.Semaphore(int(os.environ.get("VOICE_CONCURRENCY", "1")))


class SynthesizeBody(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    engine: str = "piper"
    voice: str
    lang: str = "en"
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    delivery: Literal["calm", "natural", "lively"] = "natural"
    # False: fail with the reason rather than let Kokoro stand in for Chatterbox.
    fallback: bool = True
    # Optional music bed (a WAV in the station-audio folder) mixed under the voice.
    bed: str | None = None
    bed_level_db: float = Field(default=-18.0, ge=-40.0, le=0.0)


@app.get("/health")
def health() -> dict:
    return {"ok": True}


@app.get("/engines")
def engines() -> dict:
    out = {name: {"available": engine.available()} for name, engine in ENGINES.items()}
    chatterbox = ENGINES.get("chatterbox")
    if chatterbox is not None:
        # False means lines go to Kokoro until the Chatterbox service is back.
        out["chatterbox"]["reachable"] = chatterbox.reachable()
        # cpu, cuda or xpu, so the console can tell you if your GPU is in use.
        out["chatterbox"]["device"] = getattr(chatterbox, "device", None)
        out["chatterbox"]["warning"] = getattr(chatterbox, "device_warning", None)
    return out


@app.post("/synthesize")
async def synthesize(body: SynthesizeBody) -> Response:
    engine = ENGINES.get(body.engine)
    if engine is None or not engine.available():
        raise HTTPException(400, f"engine {body.engine!r} is not available")
    text = body.text if body.engine == "chatterbox" else strip_tags(body.text)
    if not text:
        raise HTTPException(400, "nothing to say")
    req = SpeechRequest(text=text, voice=body.voice, lang=body.lang, speed=body.speed, delivery=body.delivery, fallback=body.fallback)
    async with _gate:
        try:
            audio = await asyncio.to_thread(engine.synthesize, req)
        except ValueError as err:
            raise HTTPException(400, str(err)) from err
        except _engines.ChatterboxUnavailable as err:
            raise HTTPException(503, str(err)) from err
        except Exception as err:  # model download or inference failure
            logging.exception("synthesis failed")
            raise HTTPException(502, f"synthesis failed: {err}") from err
    if body.bed:
        try:
            bed = bed_path(body.bed).read_bytes()
            audio = await asyncio.to_thread(mix_bed, audio, bed, body.bed_level_db)
        except Exception as err:  # a bad bed never costs us the link
            logging.warning("bed skipped: %s", err)
    return Response(content=audio, media_type="audio/wav")


class ClipBody(BaseModel):
    audio: str = Field(min_length=1, max_length=8_000_000)


@app.get("/voices")
def voices() -> dict:
    return _engines.list_voices()


@app.put("/voices/clips/{name}")
def put_clip(name: str, body: ClipBody) -> dict:
    import base64
    import binascii

    try:
        audio = base64.b64decode(body.audio, validate=True)
    except (binascii.Error, ValueError) as err:
        raise HTTPException(400, "audio must be a base64 WAV") from err
    try:
        return _engines.save_clip(name, audio)
    except ValueError as err:
        raise HTTPException(400, str(err)) from err


class CatalogImport(BaseModel):
    # Leave ids empty to import every voice from the chosen origins.
    ids: list[str] = Field(default_factory=list, max_length=500)
    community: bool = False
    force: bool = False


@app.get("/voices/catalog")
def voice_catalog() -> dict:
    from . import catalog

    return catalog.listing()


@app.post("/voices/catalog/import")
async def voice_catalog_import(body: CatalogImport) -> dict:
    from . import catalog

    origins = ("voicecreator", "community") if body.community else ("voicecreator",)
    return await asyncio.to_thread(catalog.import_voices, body.ids or None, origins, body.force)


@app.delete("/voices/clips/{name}")
def delete_clip(name: str) -> dict:
    if not _engines.delete_clip(name):
        raise HTTPException(404, "no such clip")
    return {"ok": True}
