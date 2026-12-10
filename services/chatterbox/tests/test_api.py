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
        ("Well.", 0.8),
        ("Okay so", 1.5),
        ("here it is.", 0.0),
    ]
    assert split_pauses("Um, [short pause] I guess.") == [("Um,", 0.4), ("I guess.", 0.0)]
    assert split_pauses("[pause] Hi [long pause][long pause][pause] there") == [("Hi", 3.0), ("there", 0.0)]
    assert split_pauses("No pauses at all.") == [("No pauses at all.", 0.0)]
    short = client.post("/synthesize", json={"text": "Hi there. So.", "lang": "en"})
    long = client.post("/synthesize", json={"text": "Hi there. [long pause] So.", "lang": "en"})
    assert len(long.content) - len(short.content) > 24000 * 2 * 1.4


def test_fillers_get_a_beat_when_the_script_forgot_one():
    from djarr_chatterbox.models import add_filler_beats as beats

    assert beats("Um, I don't know.", "en") == "Um, [short pause] I don't know."
    assert beats("I was, uh... kind of hoping you'd call.", "en") == "I was, uh... [short pause] kind of hoping you'd call."
    assert beats("Let me think. Okay, yes.", "en") == "Let me think. [pause] Okay, yes."
    assert beats("Well, here's the thing.", "en") == "Well, [short pause] here's the thing."
    # A run of fillers gets one beat, after the last of them.
    assert beats("Well, um, it's complicated.", "en") == "Well, um, [short pause] it's complicated."
    # Already paused, mid-sentence "well", part of another word, or nothing after: left alone.
    assert beats("Um, [long pause] fine.", "en") == "Um, [long pause] fine."
    assert beats("That went well, honestly.", "en") == "That went well, honestly."
    assert beats("Drum, bass and a bit of hum, mostly.", "en") == "Drum, bass and a bit of hum, mostly."
    assert beats("I mean, um", "en") == "I mean, um"
    # Never more than two added in a line.
    assert beats("Um, a. Uh, b. Er, c.", "en").count("[") == 2
    # Other languages.
    assert beats("Eh, no sé.", "es") == "Eh, [short pause] no sé."
    assert beats("Euh, je sais pas.", "fr") == "Euh, [short pause] je sais pas."
    assert beats("Deixa eu pensar... acho que sim.", "pt") == "Deixa eu pensar... [pause] acho que sim."
    assert beats("Ähm, keine Ahnung.", "de") == "Ähm, [short pause] keine Ahnung."
    assert beats("えっと、わかりません。", "ja") == "えっと、 [short pause]わかりません。"
    assert beats("En todo esto, la verdad.", "es") == "En todo esto, la verdad."
    # Languages without a list are left as they are.
    assert beats("Um, hallo.", "nl") == "Um, hallo."


def test_filler_beats_reach_the_model():
    client.post("/synthesize", json={"text": "Um, so that happened.", "lang": "en"})
    assert backend.calls[-1].text == "Um, [short pause] so that happened."

def test_missing_gpu_falls_back_to_cpu_with_a_warning(monkeypatch):
    from djarr_chatterbox import models

    monkeypatch.setattr(models, "DEVICE", "xpu")
    monkeypatch.setattr(models, "_available", lambda d: (False, "there's no /dev/dri in the container"))
    device, warning = models.pick_device()
    assert device == "cpu"
    assert "XPU" in warning and "/dev/dri" in warning

    monkeypatch.setattr(models, "_available", lambda d: (True, ""))
    assert models.pick_device() == ("xpu", None)
    monkeypatch.setattr(models, "DEVICE", "cpu")
    assert models.pick_device() == ("cpu", None)


def test_gpu_files_reports_what_the_container_sees(tmp_path, monkeypatch):
    from djarr_chatterbox import models

    info = models.gpu_files()
    assert set(info) == {"dri", "render_ok"}


def test_reference_stays_float32_under_numpy_2():
    import numpy as np

    from djarr_chatterbox.models import keep_float32

    class Model:
        def norm_loudness(self, wav, sr, target_lufs=-27):
            return wav * np.float64(1.5)  # what pyloudnorm's gain does under numpy 2

    m = keep_float32(Model())
    out = m.norm_loudness(np.zeros(10, dtype=np.float32), 24000)
    assert out.dtype == np.float32
    assert keep_float32(m).norm_loudness is m.norm_loudness  # wraps once
