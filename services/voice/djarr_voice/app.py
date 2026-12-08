"""HTTP API for the voice sidecar.

POST /synthesize  {"text", "engine", "voice", "lang", "speed", "bed"?, "bed_level_db"?} -> audio/wav
GET  /engines     which engines are installed (and whether Chatterbox is up)
GET  /health
"""

from __future__ import annotations

import asyncio
import logging
import os

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .engines import ENGINES, SpeechRequest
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
    return out


@app.post("/synthesize")
async def synthesize(body: SynthesizeBody) -> Response:
    engine = ENGINES.get(body.engine)
    if engine is None or not engine.available():
        raise HTTPException(400, f"engine {body.engine!r} is not available")
    req = SpeechRequest(text=body.text, voice=body.voice, lang=body.lang, speed=body.speed)
    async with _gate:
        try:
            audio = await asyncio.to_thread(engine.synthesize, req)
        except ValueError as err:
            raise HTTPException(400, str(err)) from err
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
