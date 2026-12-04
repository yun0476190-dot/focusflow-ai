"""Turns Whisper segments into retrieval chunks.

A chunk closes when adding the next sentence would exceed CHUNK_MAX_CHARS (220), when it
already holds CHUNK_MAX_SENTENCES (6) sentences, or when it spans more than CHUNK_MAX_SECONDS
(45 s). Long single sentences are kept whole rather than cut mid-thought.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

SENTENCE_END = re.compile(r"(?<=[。！？!?；;])")


@dataclass
class Piece:
    start: float
    end: float
    text: str


@dataclass
class Chunk:
    index: int
    start: float
    end: float
    text: str

    def to_dict(self) -> dict:
        return {"index": self.index, "start": round(self.start, 2), "end": round(self.end, 2), "text": self.text}


def split_sentences(segment: Piece) -> list[Piece]:
    """Splits one timed segment on sentence punctuation, sharing its time span by length."""
    parts = [p.strip() for p in SENTENCE_END.split(segment.text) if p and p.strip()]
    if len(parts) <= 1:
        return [Piece(segment.start, segment.end, segment.text.strip())] if segment.text.strip() else []
    total = sum(len(p) for p in parts) or 1
    pieces = []
    cursor = segment.start
    for part in parts:
        span = (segment.end - segment.start) * len(part) / total
        pieces.append(Piece(cursor, cursor + span, part))
        cursor += span
    pieces[-1].end = segment.end
    return pieces


def _join(texts: list[str]) -> str:
    out = ""
    for text in texts:
        if out and re.match(r"[A-Za-z0-9]", text[:1]) and re.match(r"[A-Za-z0-9]", out[-1:]):
            out += " "
        out += text
    return out


def build_chunks(segments: list[dict], max_chars: int = 220, max_sentences: int = 6, max_seconds: float = 45) -> list[Chunk]:
    pieces: list[Piece] = []
    for seg in segments:
        text = str(seg.get("text", "")).strip()
        if text:
            pieces.extend(split_sentences(Piece(float(seg["start"]), float(seg["end"]), text)))
    chunks: list[Chunk] = []
    current: list[Piece] = []

    def flush() -> None:
        if current:
            chunks.append(Chunk(len(chunks) + 1, current[0].start, current[-1].end, _join([p.text for p in current])))
            current.clear()

    for piece in pieces:
        if current:
            length = len(_join([p.text for p in current])) + len(piece.text)
            too_long = length > max_chars
            too_many = len(current) >= max_sentences
            too_wide = piece.end - current[0].start > max_seconds
            if too_long or too_many or too_wide:
                flush()
        current.append(piece)
    flush()
    return chunks
