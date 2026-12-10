import io
import wave

from fastapi.testclient import TestClient

from djarr_voice.app import app

client = TestClient(app)


def test_engines_listed():
    body = client.get("/engines").json()
    assert set(body) >= {"piper", "kokoro", "tone"}
    assert body["tone"]["available"] is True


def test_tone_engine_returns_wav():
    res = client.post("/synthesize", json={"text": "hello there", "engine": "tone", "voice": "x"})
    assert res.status_code == 200
    assert res.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(res.content)) as wav:
        assert wav.getnchannels() == 1
        assert wav.getnframes() > 0


def test_unknown_engine_is_rejected():
    res = client.post("/synthesize", json={"text": "hi", "engine": "nope", "voice": "x"})
    assert res.status_code == 400


def test_kokoro_refuses_languages_it_cannot_speak():
    res = client.post("/synthesize", json={"text": "Hallo", "engine": "kokoro", "voice": "af_heart", "lang": "de"})
    assert res.status_code == 400
    assert "does not speak" in res.json()["detail"]


def _wav(seconds: float, rate: int, freq: float, channels: int = 1) -> bytes:
    import numpy as np

    t = np.arange(int(seconds * rate)) / rate
    x = (0.5 * np.sin(2 * np.pi * freq * t) * 32767).astype("<i2")
    if channels == 2:
        x = np.repeat(x, 2)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(x.tobytes())
    return buf.getvalue()


def test_bed_is_mixed_under_the_voice(tmp_path, monkeypatch):
    monkeypatch.setenv("STATION_AUDIO_DIR", str(tmp_path))
    (tmp_path / "beds").mkdir()
    bed = tmp_path / "beds" / "bed.wav"
    bed.write_bytes(_wav(0.5, 44100, 220, channels=2))  # short, stereo, different rate: looped and resampled
    plain = client.post("/synthesize", json={"text": "hello there", "engine": "tone", "voice": "x"})
    mixed = client.post("/synthesize", json={"text": "hello there", "engine": "tone", "voice": "x", "bed": str(bed)})
    assert mixed.status_code == 200
    with wave.open(io.BytesIO(plain.content)) as a, wave.open(io.BytesIO(mixed.content)) as b:
        assert b.getframerate() == a.getframerate()
        extra = (b.getnframes() - a.getnframes()) / a.getframerate()
    assert abs(extra - 2.0) < 0.05  # 0.8 s lead-in + 1.2 s tail


def test_bed_outside_station_audio_is_ignored(tmp_path, monkeypatch):
    monkeypatch.setenv("STATION_AUDIO_DIR", str(tmp_path / "audio"))
    outside = tmp_path / "secret.wav"
    outside.write_bytes(_wav(0.2, 22050, 440))
    plain = client.post("/synthesize", json={"text": "hi", "engine": "tone", "voice": "x"})
    res = client.post("/synthesize", json={"text": "hi", "engine": "tone", "voice": "x", "bed": str(outside)})
    assert res.status_code == 200
    assert res.content == plain.content


def test_chatterbox_gets_a_kokoro_made_reference(tmp_path, monkeypatch):
    import base64

    import httpx

    from djarr_voice import engines

    monkeypatch.setattr(engines, "MODELS_DIR", tmp_path)
    cb = engines.ChatterboxEngine(engines.KokoroEngine())
    cb.url = "http://chatterbox:8030"
    made: list = []
    monkeypatch.setattr(cb.kokoro, "synthesize", lambda req: made.append(req) or b"REFWAV")
    sent: dict = {}

    def fake_post(url, json, timeout):
        sent.update(json)
        return httpx.Response(200, content=b"SPEECH")

    monkeypatch.setattr(engines.httpx, "post", fake_post)
    req = engines.SpeechRequest(text="Guten Abend", voice="af_heart", lang="de")
    assert cb.synthesize(req) == b"SPEECH"
    assert base64.b64decode(sent["reference"]) == b"REFWAV"
    assert sent["lang"] == "de"
    # Kokoro has no German, so the reference is English, and it's made once.
    assert made[0].lang == "en"
    cb.synthesize(req)
    assert len(made) == 1
    assert (tmp_path / "refs" / "kokoro-v2-af_heart-en.wav").exists()


def test_chatterbox_uses_your_own_clip(tmp_path, monkeypatch):
    import base64

    import httpx

    from djarr_voice import engines

    monkeypatch.setattr(engines, "MODELS_DIR", tmp_path)
    (tmp_path / "refs").mkdir()
    (tmp_path / "refs" / "me.wav").write_bytes(b"MYVOICE")
    cb = engines.ChatterboxEngine(engines.KokoroEngine())
    cb.url = "http://chatterbox:8030"
    sent: dict = {}
    monkeypatch.setattr(
        engines.httpx, "post", lambda url, json, timeout: sent.update(json) or httpx.Response(200, content=b"OK")
    )
    cb.synthesize(engines.SpeechRequest(text="hi", voice="me", lang="en"))
    assert base64.b64decode(sent["reference"]) == b"MYVOICE"


def test_chatterbox_down_falls_back_to_kokoro(tmp_path, monkeypatch):
    import httpx
    import pytest

    from djarr_voice import engines

    monkeypatch.setattr(engines, "MODELS_DIR", tmp_path)
    (tmp_path / "refs").mkdir()
    (tmp_path / "refs" / "me.wav").write_bytes(b"MYVOICE")
    cb = engines.ChatterboxEngine(engines.KokoroEngine())
    cb.url = "http://chatterbox:8030"

    def down(*a, **k):
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(engines.httpx, "post", down)
    read: list = []
    monkeypatch.setattr(cb.kokoro, "synthesize", lambda req: read.append(req) or b"KOKORO")
    assert cb.synthesize(engines.SpeechRequest(text="hi", voice="me", lang="en")) == b"KOKORO"
    assert read[-1].voice == "af_heart"
    assert cb.reachable() is False
    with pytest.raises(RuntimeError):
        cb.synthesize(engines.SpeechRequest(text="Hallo", voice="me", lang="de"))


def test_sound_cues_only_reach_chatterbox(monkeypatch):
    from djarr_voice import engines

    seen: list = []
    monkeypatch.setattr(engines.ENGINES["tone"], "synthesize", lambda req: seen.append(req.text) or b"RIFF")
    res = client.post("/synthesize", json={"text": "Ha [laugh] okay, here we go [sigh].", "engine": "tone", "voice": "x"})
    assert res.status_code == 200
    assert seen[-1] == "Ha okay, here we go ."
    assert engines.strip_tags("[Clear Throat] Morning!") == "Morning!"


def test_voice_library_lists_kokoro_and_your_clips(tmp_path, monkeypatch):
    import base64

    import numpy as np

    from djarr_voice import engines

    monkeypatch.setattr(engines, "MODELS_DIR", tmp_path)
    body = client.get("/voices").json()
    michael = next(v for v in body["kokoro"] if v["id"] == "am_michael")
    assert michael == {"id": "am_michael", "name": "Michael", "lang": "en", "accent": "American English", "gender": "male", "kind": "kokoro"}
    assert {v["lang"] for v in body["kokoro"]} >= {"en", "es", "fr", "ja", "pt", "it", "hi", "zh"}
    assert body["clips"] == []
    assert body["builtin"][0]["id"] == "chatterbox-own"

    stereo = np.zeros((24000 * 30, 2), dtype=np.float32)
    wav = engines.float_to_wav(stereo.reshape(-1), 48000)  # 2x frames at 48k mono = 30 s
    res = client.put("/voices/clips/my-voice", json={"audio": base64.b64encode(wav).decode()})
    assert res.status_code == 200
    assert res.json() == {"id": "my-voice", "seconds": 20.0}
    clips = client.get("/voices").json()["clips"]
    assert clips == [{"id": "my-voice", "name": "My Voice", "seconds": 20.0, "kind": "clip"}]

    short = engines.float_to_wav(np.zeros(24000, dtype=np.float32), 24000)
    assert client.put("/voices/clips/short", json={"audio": base64.b64encode(short).decode()}).status_code == 400
    assert client.put("/voices/clips/Bad%20Name", json={"audio": base64.b64encode(wav).decode()}).status_code == 400
    assert client.put("/voices/clips/x", json={"audio": base64.b64encode(b"nope").decode()}).status_code == 400
    assert client.delete("/voices/clips/my-voice").status_code == 200
    assert client.delete("/voices/clips/my-voice").status_code == 404


def test_chatterbox_gets_the_delivery(tmp_path, monkeypatch):
    import httpx

    from djarr_voice import engines

    monkeypatch.setattr(engines, "MODELS_DIR", tmp_path)
    (tmp_path / "refs").mkdir()
    (tmp_path / "refs" / "me.wav").write_bytes(b"MYVOICE")
    cb = engines.ChatterboxEngine(engines.KokoroEngine())
    cb.url = "http://chatterbox:8030"
    sent: dict = {}
    monkeypatch.setattr(engines.httpx, "post", lambda url, json, timeout: sent.update(json) or httpx.Response(200, content=b"OK"))
    cb.synthesize(engines.SpeechRequest(text="hi [chuckle]", voice="me", lang="en", delivery="lively"))
    assert sent["delivery"] == "lively"
    assert sent["text"] == "hi [chuckle]"


def test_chatterbox_own_voice_needs_no_clip(tmp_path, monkeypatch):
    import httpx

    from djarr_voice import engines

    monkeypatch.setattr(engines, "MODELS_DIR", tmp_path)
    cb = engines.ChatterboxEngine(engines.KokoroEngine())
    cb.url = "http://chatterbox:8030"
    monkeypatch.setattr(cb.kokoro, "synthesize", lambda req: (_ for _ in ()).throw(AssertionError("no kokoro clip needed")))
    sent: dict = {}
    monkeypatch.setattr(engines.httpx, "post", lambda url, json, timeout: sent.update(json) or httpx.Response(200, content=b"OK"))
    assert cb.synthesize(engines.SpeechRequest(text="hi", voice="chatterbox-own", lang="en")) == b"OK"
    assert sent["reference"] is None


def test_engines_report_chatterbox_device(monkeypatch):
    from djarr_voice import engines

    cb = engines.ENGINES["chatterbox"]
    monkeypatch.setattr(cb, "url", "http://chatterbox:8030")
    monkeypatch.setattr(cb, "_up", (0.0, False))

    class Res:
        status_code = 200

        def json(self):
            return {"ok": True, "device": "xpu"}

    monkeypatch.setattr(engines.httpx, "get", lambda *a, **k: Res())
    body = client.get("/engines").json()
    assert body["chatterbox"]["reachable"] is True
    assert body["chatterbox"]["device"] == "xpu"


def test_other_engines_drop_pauses():
    from djarr_voice.engines import strip_tags

    assert strip_tags("Well. [pause] Okay [long pause] then [laugh] yes. Um, [short pause] no.") == "Well. Okay then yes. Um, no."


def test_preview_without_fallback_says_why_chatterbox_failed(tmp_path, monkeypatch):
    import httpx

    from djarr_voice import engines

    monkeypatch.setattr(engines, "MODELS_DIR", tmp_path)
    (tmp_path / "refs").mkdir()
    (tmp_path / "refs" / "me.wav").write_bytes(b"MYVOICE")
    cb = engines.ENGINES["chatterbox"]
    monkeypatch.setattr(cb, "url", "http://chatterbox:8030")
    monkeypatch.setattr(
        engines.httpx,
        "post",
        lambda *a, **k: httpx.Response(502, json={"detail": "chatterbox failed: Audio prompt must be longer than 5 seconds!"}),
    )
    res = client.post("/synthesize", json={"text": "hi", "engine": "chatterbox", "voice": "me", "fallback": False})
    assert res.status_code == 503
    assert "longer than 5 seconds" in res.json()["detail"]

    def down(*a, **k):
        raise httpx.ConnectError("refused")

    monkeypatch.setattr(engines.httpx, "post", down)
    res = client.post("/synthesize", json={"text": "hi", "engine": "chatterbox", "voice": "me", "fallback": False})
    assert res.status_code == 503
    assert "Can't reach Chatterbox" in res.json()["detail"]
