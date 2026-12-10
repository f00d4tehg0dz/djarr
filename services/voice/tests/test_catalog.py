import json
from pathlib import Path

import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient

from djarr_voice import catalog, engines
from djarr_voice.app import app

client = TestClient(app)
TONE = (Path(__file__).parent / "fixtures" / "tone-2s.mp3").read_bytes()


@pytest.fixture
def models(tmp_path, monkeypatch):
    monkeypatch.setattr(engines, "MODELS_DIR", tmp_path)
    return tmp_path


def fake_client(seen: list) -> httpx.Client:
    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(str(req.url))
        return httpx.Response(200, content=TONE, headers={"content-type": "audio/mpeg"})

    return httpx.Client(transport=httpx.MockTransport(handler))


def speech(rate: int, seconds: float, lead: float = 1.0) -> np.ndarray:
    t = np.arange(int(seconds * rate)) / rate
    tone = 0.5 * np.sin(2 * np.pi * 220 * t).astype(np.float32)
    pad = np.zeros(int(lead * rate), dtype=np.float32)
    return np.concatenate([pad, tone, pad])


def test_manifest_is_sane():
    data = catalog.load()
    ids = [v["id"] for v in data["voices"]]
    assert len(ids) == len(set(ids))
    assert all(engines.REF_NAME.match(i) for i in ids)
    assert all(v["origin"] in catalog.ORIGINS for v in data["voices"])
    oliver = next(v for v in data["voices"] if v["id"] == "vc-oliver")
    assert oliver["role"] == "Science explainer"
    assert oliver["gender"] == "male" and oliver["age"] == "young" and oliver["lang"] == "en"
    assert "educational" in oliver["tags"]
    assert oliver["audio"] == "https://catalog.vcp.name/audio/74010df61b9f6af4ec5a8bbe23b07c91.mp3"
    # Clones of real people and famous characters are left out.
    titles = " ".join(v["title"].lower() for v in data["voices"])
    for name in ("musk", "goku", "miku", "smash", "wolff", "traore"):
        assert name not in titles


def test_decodes_mp3():
    samples, rate = catalog.decode_mp3(TONE)
    assert rate == 24000
    assert 1.8 < len(samples) / rate < 2.3
    assert np.abs(samples).max() > 0.1


def test_trim_drops_silence_and_caps_at_20s():
    rate = 16000
    out = catalog.trim(speech(rate, 25), rate)
    assert len(out) == rate * 20
    out = catalog.trim(speech(rate, 12, lead=2), rate)
    assert 12 <= len(out) / rate < 12.4


def test_import_saves_clip_and_tags(models, monkeypatch):
    monkeypatch.setattr(catalog, "decode_mp3", lambda data: (speech(24000, 15), 24000))
    seen: list = []
    out = catalog.import_voices(ids=["vc-oliver"], client=fake_client(seen))
    assert out["imported"] == 1 and not out["failed"]
    assert seen == ["https://catalog.vcp.name/audio/74010df61b9f6af4ec5a8bbe23b07c91.mp3"]
    meta = json.loads((models / "refs" / "vc-oliver.json").read_text())
    assert meta["name"] == "Oliver" and meta["origin"] == "voicecreator"

    clips = client.get("/voices").json()["clips"]
    oliver = next(c for c in clips if c["id"] == "vc-oliver")
    assert oliver["name"] == "Oliver"
    assert oliver["role"] == "Science explainer"
    assert oliver["gender"] == "male" and oliver["lang"] == "en"
    assert "educational" in oliver["tags"]
    assert 14.5 < oliver["seconds"] <= 15.5

    # A second run leaves it alone.
    again = catalog.import_voices(ids=["vc-oliver"], client=fake_client(seen))
    assert again["already"] == 1 and len(seen) == 1

    # Deleting the clip takes its tags with it.
    assert client.delete("/voices/clips/vc-oliver").status_code == 200
    assert not (models / "refs" / "vc-oliver.json").exists()


def test_default_import_is_voice_creator_only(models, monkeypatch):
    monkeypatch.setattr(catalog, "decode_mp3", lambda data: (speech(24000, 10), 24000))
    seen: list = []
    out = catalog.import_voices(client=fake_client(seen))
    own = [v for v in catalog.load()["voices"] if v["origin"] == "voicecreator"]
    assert out["imported"] == len(own)
    assert all("catalog.vcp.name" in u for u in seen)


def test_too_short_sample_is_refused(models):
    out = catalog.import_voices(ids=["vc-walter"], client=fake_client([]))
    assert out["imported"] == 0
    assert "only" in out["failed"][0]["error"]
    assert not (models / "refs" / "vc-walter.wav").exists()


def test_catalog_endpoint_marks_installed(models):
    (models / "refs").mkdir()
    (models / "refs" / "vc-lily.wav").write_bytes(engines.float_to_wav(speech(16000, 6), 16000))
    body = client.get("/voices/catalog").json()
    lily = next(v for v in body["voices"] if v["id"] == "vc-lily")
    assert lily["installed"] is True
    assert next(v for v in body["voices"] if v["id"] == "vc-oliver")["installed"] is False
    assert body["skipped"] > 0


def test_own_upload_replaces_imported_tags(models):
    (models / "refs").mkdir()
    (models / "refs" / "vc-lily.json").write_text(json.dumps({"name": "Lily"}))
    engines.save_clip("vc-lily", engines.float_to_wav(speech(16000, 6), 16000))
    assert not (models / "refs" / "vc-lily.json").exists()
