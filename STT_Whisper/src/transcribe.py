"""Speech-to-text with faster-whisper, plus importers for existing subtitle files."""
from __future__ import annotations

import json
import re
from pathlib import Path

from config import Settings
from media import EngineUnavailable

INITIAL_PROMPT = "以下是繁體中文的大學課程講解，包含專有名詞與英文術語。"

_model = None
_model_key = None


def _load_model(settings: Settings):
    global _model, _model_key
    key = (settings.whisper_model, settings.whisper_device, settings.whisper_compute_type)
    if _model is not None and _model_key == key:
        return _model
    try:
        from faster_whisper import WhisperModel
    except ImportError as error:
        raise EngineUnavailable("找不到 faster-whisper（請 pip install -r requirements.txt）") from error
    _model = WhisperModel(settings.whisper_model, device=settings.whisper_device, compute_type=settings.whisper_compute_type)
    _model_key = key
    return _model


def transcribe_audio(audio_path: Path, settings: Settings) -> tuple[list[dict], float]:
    """Returns ([{start, end, text}], duration_seconds)."""
    model = _load_model(settings)
    segments, info = model.transcribe(
        str(audio_path),
        language=settings.whisper_language or None,
        initial_prompt=INITIAL_PROMPT,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500},
        beam_size=5,
        condition_on_previous_text=False,
    )
    result = [{"start": float(s.start), "end": float(s.end), "text": s.text} for s in segments]
    return result, float(getattr(info, "duration", 0.0) or (result[-1]["end"] if result else 0.0))


_TIME = re.compile(r"(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})")


def _seconds(stamp: str) -> float:
    match = _TIME.search(stamp)
    if not match:
        raise ValueError(f"bad timestamp {stamp!r}")
    hours, minutes, seconds, millis = match.groups()
    return int(hours or 0) * 3600 + int(minutes) * 60 + int(seconds) + int(millis.ljust(3, "0")) / 1000


def load_transcript_file(path: Path) -> tuple[list[dict], float]:
    """Imports .srt / .vtt / .json ([{start,end,text}]) transcripts instead of running Whisper."""
    text = path.read_text(encoding="utf-8-sig")
    if path.suffix.lower() == ".json":
        data = json.loads(text)
        segments = [{"start": float(d["start"]), "end": float(d["end"]), "text": str(d["text"])} for d in data]
    else:
        segments = []
        for block in re.split(r"\n\s*\n", text.replace("\r\n", "\n")):
            lines = [line for line in block.strip().split("\n") if line.strip()]
            arrow = next((i for i, line in enumerate(lines) if "-->" in line), None)
            if arrow is None:
                continue
            start, _, end = lines[arrow].partition("-->")
            body = " ".join(re.sub(r"<[^>]+>", "", line) for line in lines[arrow + 1 :]).strip()
            if body:
                segments.append({"start": _seconds(start), "end": _seconds(end), "text": body})
    return segments, (segments[-1]["end"] if segments else 0.0)
