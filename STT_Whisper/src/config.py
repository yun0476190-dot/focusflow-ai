"""Pipeline settings. The backend passes these as environment variables when it spawns the
pipeline (backend/src/services/sttProcess.service.js); a local STT_Whisper/.env is also read
for manual runs."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _load_dotenv() -> None:
    env_file = ROOT / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        os.environ.setdefault(key.strip(), value.strip())


_load_dotenv()


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, "") or default)
    except ValueError:
        return default


def _bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name, "")
    if not raw:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _list(name: str, default: tuple[str, ...]) -> tuple[str, ...]:
    raw = os.environ.get(name, "")
    values = tuple(v.strip() for v in raw.split(",") if v.strip())
    return values or default


@dataclass(frozen=True)
class Settings:
    backend_url: str = field(default_factory=lambda: os.environ.get("BACKEND_URL", "http://127.0.0.1:4000").rstrip("/"))
    webhook_secret: str = field(default_factory=lambda: os.environ.get("PROCESSING_WEBHOOK_SECRET", ""))
    mongodb_uri: str = field(default_factory=lambda: os.environ.get("MONGODB_URI", ""))
    mongodb_db_name: str = field(default_factory=lambda: os.environ.get("MONGODB_DB_NAME", "focusflow"))
    segment_collection: str = field(default_factory=lambda: os.environ.get("VIDEO_SEGMENT_COLLECTION", "video_segments_text"))
    parent_collection: str = field(default_factory=lambda: os.environ.get("VIDEO_SEGMENT_PARENT_COLLECTION", "video_segments_parent"))
    embedding_provider: str = field(default_factory=lambda: os.environ.get("EMBEDDING_PROVIDER", "mock"))
    embedding_model: str = field(default_factory=lambda: os.environ.get("EMBEDDING_MODEL", "gemini-embedding-2"))
    embedding_dimension: int = field(default_factory=lambda: _int("EMBEDDING_DIMENSION", 3072))
    instruction_version: str = field(default_factory=lambda: os.environ.get("EMBEDDING_INSTRUCTION_VERSION", "retrieval_prefix_v1"))
    normalization_version: str = field(default_factory=lambda: os.environ.get("EMBEDDING_NORMALIZATION_VERSION", "l2_unit_v1"))
    contract_version: str = field(default_factory=lambda: os.environ.get("EMBEDDING_CONTRACT_VERSION", "text_search_contract_v2"))
    generation_version: str = field(default_factory=lambda: os.environ.get("EMBEDDING_GENERATION_VERSION", "text_search_generation_v2"))
    gemini_api_key: str = field(default_factory=lambda: os.environ.get("GEMINI_API_KEY", ""))
    # auto = faster-whisper when it is installed, otherwise Gemini when GEMINI_API_KEY is set
    stt_engine: str = field(default_factory=lambda: os.environ.get("STT_ENGINE", "auto").strip().lower() or "auto")
    gemini_stt_models: tuple[str, ...] = field(default_factory=lambda: _list("GEMINI_STT_MODELS", ("gemini-3.8-flash", "gemini-3.5-flash-lite")))
    gemini_stt_chunk_seconds: int = field(default_factory=lambda: _int("GEMINI_STT_CHUNK_SECONDS", 600))
    max_download_mb: int = field(default_factory=lambda: _int("MAX_VIDEO_SIZE_MB", 500))
    whisper_model: str = field(default_factory=lambda: os.environ.get("WHISPER_MODEL", "small"))
    whisper_device: str = field(default_factory=lambda: os.environ.get("WHISPER_DEVICE", "auto"))
    whisper_compute_type: str = field(default_factory=lambda: os.environ.get("WHISPER_COMPUTE_TYPE", "int8"))
    whisper_language: str = field(default_factory=lambda: os.environ.get("WHISPER_LANGUAGE", "zh"))
    work_dir: Path = field(default_factory=lambda: Path(os.environ.get("STT_WORK_DIR", str(ROOT / "work"))))
    chunk_max_chars: int = field(default_factory=lambda: _int("CHUNK_MAX_CHARS", 220))
    chunk_max_sentences: int = field(default_factory=lambda: _int("CHUNK_MAX_SENTENCES", 6))
    chunk_max_seconds: int = field(default_factory=lambda: _int("CHUNK_MAX_SECONDS", 45))
    hierarchical_indexing: bool = field(default_factory=lambda: _bool("HIERARCHICAL_INDEXING_ENABLED", False))
    parent_group_size: int = field(default_factory=lambda: _int("PARENT_GROUP_SIZE", 5))

    @property
    def stored_model_name(self) -> str:
        """Model name recorded on segments; must equal backend embedding.service currentContract()."""
        return "mock-hash-v1" if self.embedding_provider == "mock" else self.embedding_model


def load_settings() -> Settings:
    return Settings()
