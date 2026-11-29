"""Настройки ai-worker из переменных окружения (§12)."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass

# Целевой сервер без дискретного GPU: CPU + int8 + Whisper small по умолчанию.
DEFAULT_WHISPER_MODEL = "small"
DEFAULT_WHISPER_DEVICE = "cpu"
DEFAULT_WHISPER_COMPUTE_TYPE = "int8"
EMBED_MODEL = "intfloat/multilingual-e5-base"
EMBED_ONNX_REPO = "Xenova/multilingual-e5-base"
EMBED_ONNX_FILE = "onnx/model_quantized.onnx"
EMBED_DIM = 768
DEFAULT_MODELS_DIR = "/models"
DEFAULT_MAX_AUDIO_BYTES = 25 * 1024 * 1024
DEFAULT_MAX_AUDIO_DURATION_SEC = 600.0


def _parse_int(raw: str | None, default: int) -> int:
    if raw is None or not raw.strip():
        return default
    return int(raw)


def _parse_float(raw: str | None, default: float) -> float:
    if raw is None or not raw.strip():
        return default
    return float(raw)


@dataclass(frozen=True, slots=True)
class Settings:
    whisper_model: str = DEFAULT_WHISPER_MODEL
    whisper_device: str = DEFAULT_WHISPER_DEVICE
    whisper_compute_type: str = DEFAULT_WHISPER_COMPUTE_TYPE
    embed_model: str = EMBED_MODEL
    embed_onnx_repo: str = EMBED_ONNX_REPO
    embed_onnx_file: str = EMBED_ONNX_FILE
    embed_dim: int = EMBED_DIM
    models_dir: str = DEFAULT_MODELS_DIR
    ai_worker_token: str = ""
    max_audio_bytes: int = DEFAULT_MAX_AUDIO_BYTES
    max_audio_duration_sec: float = DEFAULT_MAX_AUDIO_DURATION_SEC

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Settings:
        source = os.environ if env is None else env
        models_dir = source.get("HF_HOME") or source.get("AI_MODELS_DIR") or DEFAULT_MODELS_DIR
        return cls(
            whisper_model=source.get("WHISPER_MODEL") or DEFAULT_WHISPER_MODEL,
            whisper_device=source.get("WHISPER_DEVICE") or DEFAULT_WHISPER_DEVICE,
            whisper_compute_type=source.get("WHISPER_COMPUTE_TYPE") or DEFAULT_WHISPER_COMPUTE_TYPE,
            embed_onnx_repo=source.get("EMBED_ONNX_REPO") or EMBED_ONNX_REPO,
            embed_onnx_file=source.get("EMBED_ONNX_FILE") or EMBED_ONNX_FILE,
            models_dir=models_dir,
            ai_worker_token=source.get("AI_WORKER_TOKEN", ""),
            max_audio_bytes=_parse_int(
                source.get("AI_WORKER_MAX_AUDIO_BYTES"), DEFAULT_MAX_AUDIO_BYTES
            ),
            max_audio_duration_sec=_parse_float(
                source.get("AI_WORKER_MAX_AUDIO_DURATION_SEC"), DEFAULT_MAX_AUDIO_DURATION_SEC
            ),
        )
