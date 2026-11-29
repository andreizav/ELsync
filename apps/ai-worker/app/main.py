"""elsync ai-worker: FastAPI-приложение. В T01 — только /health; /stt и /embed — T07."""

from __future__ import annotations

from typing import Literal

from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

from app.config import Settings


class _CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, frozen=True)


class SttHealth(_CamelModel):
    model: str
    device: str
    compute_type: str
    loaded: bool


class EmbedHealth(_CamelModel):
    model: str
    dim: int


class HealthResponse(_CamelModel):
    status: Literal["ok", "degraded", "down"]
    stt: SttHealth
    embed: EmbedHealth


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or Settings.from_env()
    app = FastAPI(title="elsync ai-worker", version="0.1.0", docs_url=None, redoc_url=None)

    @app.get("/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        return HealthResponse(
            status="ok",
            stt=SttHealth(
                model=cfg.whisper_model,
                device=cfg.whisper_device,
                compute_type=cfg.whisper_compute_type,
                # Модель загружается в T07; до этого STT честно отмечен как незагруженный.
                loaded=False,
            ),
            embed=EmbedHealth(model=cfg.embed_model, dim=cfg.embed_dim),
        )

    return app


app = create_app()
