from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def test_health_defaults_to_cpu_int8_small() -> None:
    client = TestClient(create_app(Settings.from_env({})))

    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "stt": {"model": "small", "device": "cpu", "computeType": "int8", "loaded": False},
        "embed": {"model": "intfloat/multilingual-e5-base", "dim": 768},
    }


def test_health_reflects_env_overrides() -> None:
    env = {"WHISPER_MODEL": "large-v3", "WHISPER_DEVICE": "cuda", "WHISPER_COMPUTE_TYPE": "float16"}
    client = TestClient(create_app(Settings.from_env(env)))

    stt = client.get("/health").json()["stt"]

    assert stt == {"model": "large-v3", "device": "cuda", "computeType": "float16", "loaded": False}


def test_docs_are_disabled() -> None:
    client = TestClient(create_app(Settings()))

    assert client.get("/docs").status_code == 404
    assert client.get("/openapi.json").status_code == 200
