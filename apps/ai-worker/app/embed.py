"""Эмбеддинги `intfloat/multilingual-e5-base` (768) через ONNX Runtime + tokenizers (§12)."""

from __future__ import annotations

import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Any, Literal, Protocol

import numpy as np
import onnxruntime as ort  # type: ignore[import-untyped]
from huggingface_hub import hf_hub_download
from tokenizers import Tokenizer

from app.config import Settings

EmbedMode = Literal["query", "passage"]


class EmbedEngine(Protocol):
    def embed(self, texts: Sequence[str], *, mode: EmbedMode) -> list[list[float]]: ...


def _l2_normalize(
    vectors: np.ndarray[Any, np.dtype[np.float32]],
) -> np.ndarray[Any, np.dtype[np.float32]]:
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    safe_norms = np.maximum(norms, 1e-12)
    result: np.ndarray[Any, np.dtype[np.float32]] = (vectors / safe_norms).astype(np.float32)
    return result


class OnnxMultilingualE5Engine:
    """
    Вычисляет нормированные 768-мерные векторы `multilingual-e5-base` на CPU без PyTorch.
    Для `query`/`passage` добавляет обязательные E5-префиксы (`query: ` / `passage: `).
    """

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._lock = threading.Lock()
        self._tokenizer: Any | None = None
        self._session: Any | None = None
        self._input_names: set[str] = set()

    def _ensure_loaded(self) -> tuple[Any, Any]:
        with self._lock:
            if self._tokenizer is not None and self._session is not None:
                return self._tokenizer, self._session

            cache_dir = Path(self._settings.models_dir)
            cache_dir.mkdir(parents=True, exist_ok=True)

            tok_path = hf_hub_download(
                repo_id=self._settings.embed_onnx_repo,
                filename="tokenizer.json",
                cache_dir=str(cache_dir),
            )
            model_path = hf_hub_download(
                repo_id=self._settings.embed_onnx_repo,
                filename=self._settings.embed_onnx_file,
                cache_dir=str(cache_dir),
            )

            tokenizer = Tokenizer.from_file(tok_path)
            tokenizer.enable_padding(pad_id=1, pad_token="<pad>")  # noqa: S106
            tokenizer.enable_truncation(max_length=512)

            session = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
            self._input_names = {inp.name for inp in session.get_inputs()}
            self._tokenizer = tokenizer
            self._session = session
            return tokenizer, session

    def embed(self, texts: Sequence[str], *, mode: EmbedMode) -> list[list[float]]:
        if not texts:
            return []
        tokenizer, session = self._ensure_loaded()
        prefix = f"{mode}: "
        prefixed = [f"{prefix}{text}" for text in texts]
        encodings = tokenizer.encode_batch(prefixed)

        input_ids = np.array([enc.ids for enc in encodings], dtype=np.int64)
        attention_mask = np.array([enc.attention_mask for enc in encodings], dtype=np.int64)

        feeds: dict[str, Any] = {
            "input_ids": input_ids,
            "attention_mask": attention_mask,
        }
        if "token_type_ids" in self._input_names:
            feeds["token_type_ids"] = np.zeros_like(input_ids, dtype=np.int64)

        outputs = session.run(None, feeds)
        token_embeddings = np.asarray(outputs[0], dtype=np.float32)

        if token_embeddings.ndim == 2:
            pooled = token_embeddings
        else:
            mask_expanded = attention_mask[:, :, None].astype(np.float32)
            summed = np.sum(token_embeddings * mask_expanded, axis=1)
            counts = np.maximum(np.sum(mask_expanded, axis=1), 1e-9)
            pooled = (summed / counts).astype(np.float32)

        normalized = _l2_normalize(pooled)
        return [[float(x) for x in row] for row in normalized]
