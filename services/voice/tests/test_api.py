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
