"""Document embeddings under the shared contract (see backend/src/services/embedding.service.js).

retrieval_prefix_v1: gemini-embedding-2 has no task type, so asymmetric prefixes are used.
Queries:   "task: question answering | query: {text}"   (backend)
Documents: "title: {title} | text: {text}"               (here)
The mock provider embeds the raw text on both sides.
"""
from __future__ import annotations

import math
import time
from typing import Sequence

from config import Settings
from mock_embedding import mock_embed

GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
BATCH_SIZE = 50


class EmbeddingError(RuntimeError):
    pass


def document_text(text: str, title: str | None, instruction_version: str) -> str:
    if instruction_version == "retrieval_prefix_v1":
        return f"title: {title or 'none'} | text: {text}"
    return text


def l2_normalize(vector: Sequence[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vector))
    if not norm:
        return list(vector)
    return [v / norm for v in vector]


def _gemini_batch(texts: list[str], settings: Settings) -> list[list[float]]:
    import requests  # lazy: only needed for the real provider

    if not settings.gemini_api_key:
        raise EmbeddingError("GEMINI_API_KEY is not set")
    model = settings.embedding_model.removeprefix("models/")
    body = {
        "requests": [
            {"model": f"models/{model}", "content": {"parts": [{"text": t}]}, "outputDimensionality": settings.embedding_dimension}
            for t in texts
        ]
    }
    url = f"{GEMINI_BASE}/models/{model}:batchEmbedContents"
    last_error = None
    for attempt in range(5):
        try:
            response = requests.post(url, json=body, headers={"x-goog-api-key": settings.gemini_api_key}, timeout=60)
        except requests.RequestException as error:  # network: retry
            last_error = str(error)
        else:
            if response.status_code == 200:
                embeddings = response.json().get("embeddings", [])
                vectors = [e.get("values", []) for e in embeddings]
                if len(vectors) != len(texts) or any(len(v) != settings.embedding_dimension for v in vectors):
                    raise EmbeddingError("embedding response has the wrong shape")
                return [l2_normalize(v) for v in vectors]
            last_error = f"HTTP {response.status_code}: {response.text[:200]}"
            if response.status_code not in (429, 500, 502, 503, 504):
                break
        time.sleep(min(30, 2 ** attempt))
    raise EmbeddingError(f"Gemini embedding failed: {last_error}")


def embed_documents(texts: list[str], title: str | None, settings: Settings) -> list[list[float]]:
    if settings.embedding_provider == "mock":
        return [mock_embed(t, settings.embedding_dimension) for t in texts]
    if settings.embedding_provider != "gemini":
        raise EmbeddingError(f"unsupported EMBEDDING_PROVIDER {settings.embedding_provider}")
    prepared = [document_text(t, title, settings.instruction_version) for t in texts]
    vectors: list[list[float]] = []
    for start in range(0, len(prepared), BATCH_SIZE):
        vectors.extend(_gemini_batch(prepared[start : start + BATCH_SIZE], settings))
    return vectors
