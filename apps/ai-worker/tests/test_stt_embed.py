from __future__ import annotations

import io
import math
import os
import tempfile
import wave
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

FIXTURE_WAV = Path(__file__).parent / "fixtures" / "russian_phrase.wav"
MODEL_CACHE_DIR = Path(tempfile.gettempdir()) / "elsync-ai-worker-models"
TEST_TOKEN = "test-ai-worker-secret-token"  # noqa: S105


def _cosine(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b, strict=True))


def _make_long_wav_bytes(duration_sec: int, sample_rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        # Нулевой PCM с нужной длительностью в заголовке WAV
        wf.writeframes(b"\x00\x00" * (sample_rate * duration_sec))
    return buf.getvalue()


def test_auth_token_required_for_stt_and_embed() -> None:
    cfg = Settings(ai_worker_token=TEST_TOKEN, models_dir=str(MODEL_CACHE_DIR))
    client = TestClient(create_app(cfg))

    stt_no_auth = client.post(
        "/stt",
        files={"file": ("phrase.wav", b"RIFF0000WAVE", "audio/wav")},
    )
    assert stt_no_auth.status_code == 401

    stt_bad_auth = client.post(
        "/stt",
        headers={"X-Ai-Worker-Token": "wrong-token"},
        files={"file": ("phrase.wav", b"RIFF0000WAVE", "audio/wav")},
    )
    assert stt_bad_auth.status_code == 401

    embed_bad_auth = client.post(
        "/embed",
        headers={"Authorization": "Bearer wrong-token"},
        json={"texts": ["тест"], "mode": "query"},
    )
    assert embed_bad_auth.status_code == 401


def test_stt_rejects_oversize_and_too_long_wav_with_413() -> None:
    cfg = Settings(
        ai_worker_token=TEST_TOKEN,
        models_dir=str(MODEL_CACHE_DIR),
        max_audio_bytes=1024,
        max_audio_duration_sec=5.0,
    )
    client = TestClient(create_app(cfg))
    headers = {"X-Ai-Worker-Token": TEST_TOKEN}

    too_big = client.post(
        "/stt",
        headers=headers,
        files={"file": ("big.wav", b"x" * 2048, "audio/wav")},
    )
    assert too_big.status_code == 413

    # Заголовок WAV на 6 секунд при 80 Гц укладывается в 1024 байта, но превышает лимит длительности
    long_wav = _make_long_wav_bytes(duration_sec=6, sample_rate=40)
    assert len(long_wav) < 1024
    too_long = client.post(
        "/stt",
        headers=headers,
        files={"file": ("long.wav", long_wav, "audio/wav")},
    )
    assert too_long.status_code == 413


def test_stt_transcribes_russian_wav_and_cleans_temp_files() -> None:
    assert FIXTURE_WAV.exists(), f"Фикстура не найдена: {FIXTURE_WAV}"
    cfg = Settings(
        whisper_model=os.environ.get("WHISPER_MODEL", "small"),
        whisper_device="cpu",
        whisper_compute_type="int8",
        ai_worker_token=TEST_TOKEN,
        models_dir=str(MODEL_CACHE_DIR),
    )
    client = TestClient(create_app(cfg))

    before_tmp = set(Path(tempfile.gettempdir()).glob("*.wav"))
    with FIXTURE_WAV.open("rb") as audio_fh:
        resp = client.post(
            "/stt",
            headers={"X-Ai-Worker-Token": TEST_TOKEN},
            files={"file": ("russian_phrase.wav", audio_fh, "audio/wav")},
            data={"language": "ru"},
        )
    after_tmp = set(Path(tempfile.gettempdir()).glob("*.wav"))

    assert resp.status_code == 200, resp.text
    body = resp.json()
    text_lower = body["text"].lower()
    assert any(word in text_lower for word in ("привет", "рутин", "фотограф")), (
        f"Неожиданный транскрипт: {body['text']!r}"
    )
    assert body["language"] == "ru"
    assert body["durationSec"] > 0.5
    assert after_tmp == before_tmp
    assert any(MODEL_CACHE_DIR.iterdir())


def test_embed_returns_768_normalized_vectors_with_semantic_ordering() -> None:
    cfg = Settings(ai_worker_token=TEST_TOKEN, models_dir=str(MODEL_CACHE_DIR))
    client = TestClient(create_app(cfg))
    headers = {"X-Ai-Worker-Token": TEST_TOKEN}

    resp = client.post(
        "/embed",
        headers=headers,
        json={
            "mode": "passage",
            "texts": [
                "Конвертация цветных фотографий в чёрно-белые в Google Drive",
                "Перевод картинок и фото в оттенки серого в облачном диске",
                "Расписание пригородных поездов и стоимость билетов на завтра",
            ],
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["dim"] == 768
    vectors: list[list[float]] = body["vectors"]
    assert len(vectors) == 3

    for vec in vectors:
        assert len(vec) == 768
        norm = math.sqrt(sum(v * v for v in vec))
        assert math.isclose(norm, 1.0, rel_tol=1e-4, abs_tol=1e-4)

    sim_close = _cosine(vectors[0], vectors[1])
    sim_far = _cosine(vectors[0], vectors[2])
    assert sim_close > sim_far, (
        f"Близкие фразы ({sim_close:.4f}) должны быть ближе далёких ({sim_far:.4f})"
    )

    # Также проверяем query-режим и наличие кэша модели в models_dir
    q_resp = client.post(
        "/embed",
        headers=headers,
        json={"mode": "query", "texts": ["сделать фото чёрно-белыми"]},
    )
    assert q_resp.status_code == 200
    assert len(q_resp.json()["vectors"][0]) == 768
