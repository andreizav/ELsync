"""Движок STT на базе faster-whisper (§12)."""

from __future__ import annotations

import io
import threading
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from faster_whisper import WhisperModel  # type: ignore[import-untyped]

from app.config import Settings


class AudioTooLongError(ValueError):
    """Аудио длиннее разрешённого лимита (§12)."""

    def __init__(self, duration_sec: float, max_duration_sec: float) -> None:
        super().__init__(
            f"Длительность аудио ({duration_sec:.1f} с) превышает лимит ({max_duration_sec:.0f} с)"
        )
        self.duration_sec = duration_sec
        self.max_duration_sec = max_duration_sec


@dataclass(frozen=True, slots=True)
class SttSegment:
    start: float
    end: float
    text: str


@dataclass(frozen=True, slots=True)
class SttResult:
    text: str
    language: str
    duration_sec: float
    segments: list[SttSegment]


class SttEngine(Protocol):
    @property
    def is_loaded(self) -> bool: ...

    def transcribe(
        self,
        audio_path: Path,
        *,
        language: str | None = "ru",
        task: str = "transcribe",
    ) -> SttResult: ...


def inspect_wav_duration_sec(data: bytes) -> float | None:
    """Если вход — валидный WAV, возвращает длительность в секундах (без вызова модели)."""
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return None
    try:
        with wave.open(io.BytesIO(data), "rb") as wf:
            frames = wf.getnframes()
            rate = wf.getframerate()
            if rate <= 0:
                return None
            return frames / float(rate)
    except (wave.Error, EOFError):
        return None


class FasterWhisperEngine:
    """Ленивая обёртка над `faster_whisper.WhisperModel` с VAD и кэшем моделей."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._model: Any | None = None
        self._lock = threading.Lock()

    @property
    def is_loaded(self) -> bool:
        return self._model is not None

    def _get_model(self) -> Any:
        with self._lock:
            if self._model is None:
                Path(self._settings.models_dir).mkdir(parents=True, exist_ok=True)
                self._model = WhisperModel(
                    self._settings.whisper_model,
                    device=self._settings.whisper_device,
                    compute_type=self._settings.whisper_compute_type,
                    download_root=self._settings.models_dir,
                )
            return self._model

    def transcribe(
        self,
        audio_path: Path,
        *,
        language: str | None = "ru",
        task: str = "transcribe",
    ) -> SttResult:
        model = self._get_model()
        resolved_lang = None if language in (None, "", "auto") else language
        raw_segments, info = model.transcribe(
            str(audio_path),
            language=resolved_lang,
            task=task,
            vad_filter=True,
        )
        duration = float(getattr(info, "duration", 0.0) or 0.0)
        if duration > self._settings.max_audio_duration_sec:
            raise AudioTooLongError(duration, self._settings.max_audio_duration_sec)

        segments: list[SttSegment] = []
        parts: list[str] = []
        for seg in raw_segments:
            text = str(seg.text).strip()
            if text:
                parts.append(text)
            segments.append(
                SttSegment(
                    start=round(float(seg.start), 3),
                    end=round(float(seg.end), 3),
                    text=text,
                )
            )

        detected_lang = str(getattr(info, "language", None) or resolved_lang or "ru")
        return SttResult(
            text=" ".join(parts).strip(),
            language=detected_lang,
            duration_sec=round(duration, 3),
            segments=segments,
        )
