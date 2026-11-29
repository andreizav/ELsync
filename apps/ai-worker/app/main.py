"""elsync ai-worker: FastAPI-сервис (/health, /stt, /embed) (§12)."""

from __future__ import annotations

import contextlib
import hmac
import tempfile
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile, status
from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel
from starlette.concurrency import run_in_threadpool

from app.config import Settings
from app.embed import EmbedEngine, EmbedMode, OnnxMultilingualE5Engine
from app.stt import AudioTooLongError, FasterWhisperEngine, SttEngine, inspect_wav_duration_sec

ALLOWED_EXTENSIONS = {".webm", ".ogg", ".opus", ".wav", ".mp3", ".m4a"}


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


class SttSegmentResponse(_CamelModel):
    start: float
    end: float
    text: str


class SttResponse(_CamelModel):
    text: str
    language: str
    duration_sec: float
    segments: list[SttSegmentResponse]


class EmbedRequest(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=64)
    mode: EmbedMode = "passage"


class EmbedResponse(_CamelModel):
    vectors: list[list[float]]
    model: str
    dim: int


def _extract_token(authorization: str | None, x_ai_worker_token: str | None) -> str | None:
    if x_ai_worker_token is not None and x_ai_worker_token.strip():
        return x_ai_worker_token.strip()
    if authorization and authorization.lower().startswith("bearer "):
        candidate = authorization[7:].strip()
        if candidate:
            return candidate
    return None


def create_app(
    settings: Settings | None = None,
    *,
    stt_engine: SttEngine | None = None,
    embed_engine: EmbedEngine | None = None,
) -> FastAPI:
    cfg = settings or Settings.from_env()
    stt = stt_engine or FasterWhisperEngine(cfg)
    embedder = embed_engine or OnnxMultilingualE5Engine(cfg)

    app = FastAPI(title="elsync ai-worker", version="0.1.0", docs_url=None, redoc_url=None)

    def verify_token(
        authorization: Annotated[str | None, Header()] = None,
        x_ai_worker_token: Annotated[str | None, Header(alias="X-Ai-Worker-Token")] = None,
    ) -> None:
        expected = cfg.ai_worker_token.strip()
        if not expected:
            return
        supplied = _extract_token(authorization, x_ai_worker_token)
        if not supplied or not hmac.compare_digest(supplied, expected):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Недействительный или отсутствующий токен AI_WORKER_TOKEN",
            )

    @app.get("/health", response_model=HealthResponse)
    def health() -> HealthResponse:
        return HealthResponse(
            status="ok",
            stt=SttHealth(
                model=cfg.whisper_model,
                device=cfg.whisper_device,
                compute_type=cfg.whisper_compute_type,
                loaded=stt.is_loaded,
            ),
            embed=EmbedHealth(model=cfg.embed_model, dim=cfg.embed_dim),
        )

    @app.post("/stt", response_model=SttResponse, dependencies=[Depends(verify_token)])
    async def stt_endpoint(
        file: Annotated[UploadFile, File(...)],
        language: Annotated[str, Form()] = "ru",
        task: Annotated[Literal["transcribe", "translate"], Form()] = "transcribe",
    ) -> SttResponse:
        suffix = Path(file.filename or "audio.wav").suffix.lower() or ".wav"
        if suffix not in ALLOWED_EXTENSIONS:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail=f"Неподдерживаемый формат аудио: {suffix}",
            )

        data = await file.read(cfg.max_audio_bytes + 1)
        if len(data) > cfg.max_audio_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail=f"Аудиофайл превышает лимит {cfg.max_audio_bytes} байт",
            )
        if not data:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Пустой аудиофайл",
            )

        wav_duration = inspect_wav_duration_sec(data)
        if wav_duration is not None and wav_duration > cfg.max_audio_duration_sec:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail=(
                    f"Длительность аудио ({wav_duration:.1f} с) "
                    f"превышает лимит {cfg.max_audio_duration_sec:.0f} с"
                ),
            )

        tmp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
                tmp.write(data)
                tmp_path = Path(tmp.name)

            try:
                result = await run_in_threadpool(
                    stt.transcribe, tmp_path, language=language, task=task
                )
            except AudioTooLongError as err:
                raise HTTPException(
                    status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                    detail=str(err),
                ) from err
        finally:
            if tmp_path is not None:
                with contextlib.suppress(OSError):
                    tmp_path.unlink()

        return SttResponse(
            text=result.text,
            language=result.language,
            duration_sec=result.duration_sec,
            segments=[
                SttSegmentResponse(start=seg.start, end=seg.end, text=seg.text)
                for seg in result.segments
            ],
        )

    @app.post("/embed", response_model=EmbedResponse, dependencies=[Depends(verify_token)])
    async def embed_endpoint(body: EmbedRequest) -> EmbedResponse:
        vectors = await run_in_threadpool(embedder.embed, body.texts, mode=body.mode)
        return EmbedResponse(vectors=vectors, model=cfg.embed_model, dim=cfg.embed_dim)

    return app


app = create_app()
