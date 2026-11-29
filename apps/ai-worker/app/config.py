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
EMBED_DIM = 768


@dataclass(frozen=True, slots=True)
class Settings:
    whisper_model: str = DEFAULT_WHISPER_MODEL
    whisper_device: str = DEFAULT_WHISPER_DEVICE
    whisper_compute_type: str = DEFAULT_WHISPER_COMPUTE_TYPE
    embed_model: str = EMBED_MODEL
    embed_dim: int = EMBED_DIM

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Settings:
        source = os.environ if env is None else env
        return cls(
            whisper_model=source.get("WHISPER_MODEL") or DEFAULT_WHISPER_MODEL,
            whisper_device=source.get("WHISPER_DEVICE") or DEFAULT_WHISPER_DEVICE,
            whisper_compute_type=source.get("WHISPER_COMPUTE_TYPE") or DEFAULT_WHISPER_COMPUTE_TYPE,
        )
