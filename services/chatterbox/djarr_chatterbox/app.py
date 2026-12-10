"""HTTP API for djarr's Chatterbox voice.

POST /synthesize  {"text", "lang", "speed"?, "reference"? (base64 WAV), "delivery"? (calm|natural|lively)} -> audio/wav
GET  /health

The voice sidecar sends the reference clip, so this service holds no voices
of its own. Set CHATTERBOX_FAKE=1 to run without models (tests, CI).
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import io
import logging
import os
import wave
from typing import Literal

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .models import ChatterboxBackend, FakeBackend, Speech, add_filler_beats

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
app = FastAPI(title="djarr chatterbox")

backend = FakeBackend() if os.environ.get("CHATTERBOX_FAKE") == "1" else ChatterboxBackend()
# One render at a time: the model isn't built for parallel calls and a small box has one GPU (or none).
_gate = asyncio.Semaphore(1)


class SynthesizeBody(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    lang: str = "en"
    speed: float = Field(default=1.0, ge=0.5, le=2.0)
    reference: str | None = None
    delivery: Literal["calm", "natural", "lively"] = "natural"


def to_wav(samples: np.ndarray, rate: int) -> bytes:
    pcm = (np.clip(samples, -1.0, 1.0) * 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm.tobytes())
    return buf.getvalue()


def change_speed(samples: np.ndarray, speed: float) -> np.ndarray:
    # Time-stretching is what makes a voice sound robotic, so small tweaks are skipped.
    if abs(speed - 1.0) < 0.12 or samples.size == 0:
        return samples
    import librosa

    return librosa.effects.time_stretch(samples, rate=speed)


@app.get("/health")
def health() -> dict:
    return {"ok": True, **backend.status()}


@app.post("/synthesize")
async def synthesize(body: SynthesizeBody) -> Response:
    reference = None
    if body.reference:
        try:
            reference = base64.b64decode(body.reference, validate=True)
        except (binascii.Error, ValueError) as err:
            raise HTTPException(400, "reference must be a base64 WAV") from err
    speech = Speech(text=add_filler_beats(body.text, body.lang), lang=body.lang, reference=reference, delivery=body.delivery)
    async with _gate:
        try:
            samples = await asyncio.to_thread(backend.speak, speech)
            samples = await asyncio.to_thread(change_speed, samples, body.speed)
        except ValueError as err:
            raise HTTPException(400, str(err)) from err
        except Exception as err:  # model download or inference failure
            logging.exception("chatterbox failed")
            raise HTTPException(502, f"chatterbox failed: {err}") from err
    return Response(content=to_wav(samples, backend.sample_rate), media_type="audio/wav")
