import base64
import io
import os
import wave

os.environ["CHATTERBOX_FAKE"] = "1"

from fastapi.testclient import TestClient  # noqa: E402

from djarr_chatterbox.app import app, backend  # noqa: E402
from djarr_chatterbox.models import split_text  # noqa: E402

client = TestClient(app)


def test_health_reports_languages():
    body = client.get("/health").json()
    assert body["ok"] is True
    assert {"en", "es", "fr", "pt", "de", "ja"} <= set(body["languages"])


def test_synthesize_returns_wav_and_passes_the_reference():
    ref = b"RIFF-not-really-a-wav"
    res = client.post(
        "/synthesize",
        json={"text": "Good evening, night owls.", "lang": "de", "reference": base64.b64encode(ref).decode()},
    )
    assert res.status_code == 200
    assert res.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(res.content)) as wav:
        assert wav.getframerate() == 24000
        assert wav.getnframes() > 0
    assert backend.calls[-1].reference == ref
    assert backend.calls[-1].lang == "de"


def test_unsupported_language_is_a_400():
    res = client.post("/synthesize", json={"text": "hola", "lang": "xx"})
    assert res.status_code == 400
    assert "does not speak" in res.json()["detail"]


def test_bad_reference_is_a_400():
    res = client.post("/synthesize", json={"text": "hi", "reference": "%%%"})
    assert res.status_code == 400


def test_split_text_keeps_sentences_under_the_limit():
    text = "One two three. " * 40 + "A" * 50 + " " + "word " * 120
    chunks = split_text(text, limit=100)
    assert all(len(c) <= 100 for c in chunks)
    assert " ".join(chunks).split() == text.split()
    assert split_text("Short one.") == ["Short one."]
    assert split_text("   ") == []


def test_sound_cues_survive_only_for_the_english_models():
    from djarr_chatterbox.models import clean_tags

    text = "Oh wow [Laugh] that's [sound effect: horn] wild [clear  throat] anyway."
    assert clean_tags(text, keep=True) == "Oh wow [laugh] that's wild [clear throat] anyway."
    assert clean_tags(text, keep=False) == "Oh wow that's wild anyway."


def test_delivery_is_passed_and_checked():
    res = client.post("/synthesize", json={"text": "Easy now.", "delivery": "calm"})
    assert res.status_code == 200
    assert backend.calls[-1].delivery == "calm"
    assert client.post("/synthesize", json={"text": "x", "delivery": "shouty"}).status_code == 422


def test_pauses_become_real_silence():
    from djarr_chatterbox.models import split_pauses

    assert split_pauses("Well. [pause] Okay so [long pause] here it is. [pause]") == [
        ("Well.", 0.5),
        ("Okay so", 1.0),
        ("here it is.", 0.0),
    ]
    assert split_pauses("[pause] Hi [pause][pause] there") == [("Hi", 1.0), ("there", 0.0)]
    assert split_pauses("No pauses at all.") == [("No pauses at all.", 0.0)]
    short = client.post("/synthesize", json={"text": "Hi there. So.", "lang": "en"})
    long = client.post("/synthesize", json={"text": "Hi there. [long pause] So.", "lang": "en"})
    assert len(long.content) - len(short.content) > 24000 * 2 * 0.9
