"""Cleans Whisper output: Traditional Chinese (when OpenCC is installed), full-width CJK
punctuation, collapsed whitespace and removal of common hallucinated filler lines."""
from __future__ import annotations

import re

_HALLUCINATIONS = (
    "請不吝點贊",
    "訂閱我的頻道",
    "字幕由",
    "謝謝觀看",
    "明鏡與點點",
)

_converter = None
_converter_loaded = False


def _opencc():
    global _converter, _converter_loaded
    if not _converter_loaded:
        _converter_loaded = True
        try:
            from opencc import OpenCC  # optional dependency

            _converter = OpenCC("s2twp")
        except Exception:  # noqa: BLE001 - optional
            _converter = None
    return _converter


_PUNCT = {",": "，", "?": "？", "!": "！", ":": "：", ";": "；"}


def normalize_text(text: str) -> str:
    value = re.sub(r"\s+", " ", text or "").strip()
    converter = _opencc()
    if converter is not None:
        value = converter.convert(value)
    # Half-width punctuation between CJK characters becomes full-width.
    value = re.sub(
        r"(?<=[一-鿿])\s*([,?!:;])\s*(?=[一-鿿]|$)",
        lambda m: _PUNCT[m.group(1)],
        value,
    )
    value = re.sub(r"(?<=[一-鿿])\s+(?=[一-鿿])", "", value)
    return value


def is_hallucination(text: str) -> bool:
    return any(marker in text for marker in _HALLUCINATIONS)


def normalize_segments(segments: list[dict]) -> list[dict]:
    cleaned = []
    previous = None
    for seg in segments:
        text = normalize_text(seg.get("text", ""))
        if not text or is_hallucination(text):
            continue
        if text == previous:  # Whisper loops on silence
            continue
        previous = text
        cleaned.append({"start": float(seg["start"]), "end": float(seg["end"]), "text": text})
    return cleaned
