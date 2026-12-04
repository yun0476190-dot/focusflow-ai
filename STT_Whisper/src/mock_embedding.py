"""Offline "hashing trick" embedding (EMBEDDING_PROVIDER=mock).

Must stay identical to backend/src/utils/mockEmbedding.js: both sides are checked against
shared/fixtures/mock_embedding_fixture.json (tests/test_mock_embedding.py and
backend/tests/contract.test.js).
"""
from __future__ import annotations

import math
import re
import unicodedata

UNIT_PATTERN = re.compile(
    r"[a-z0-9]+|[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]"
)

STOPWORDS = frozenset(
    [
        "的", "了", "是", "在", "我", "你", "他", "她", "它", "們", "这", "這", "那", "有", "和", "與",
        "就", "也", "都", "嗎", "呢", "吧", "啊", "喔", "一", "個", "什", "麼", "怎", "樣", "為", "要",
        "會", "能", "可", "請", "問", "說", "到", "對", "得", "著", "過", "還", "再", "很", "把", "被",
        "讓", "給", "從", "如", "何", "哪", "誰", "些", "嗯", "欸", "耶", "哦", "囉", "而", "或", "及",
        "the", "a", "an", "of", "to", "is", "are", "and", "or", "in", "on", "what", "how", "why",
    ]
)

_LATIN = re.compile(r"^[a-z0-9]+$")


def fnv1a32(text: str) -> int:
    value = 0x811C9DC5
    for byte in text.encode("utf-8"):
        value ^= byte
        value = (value * 0x01000193) & 0xFFFFFFFF
    return value


def tokenize_units(text: str) -> list[str]:
    normalized = unicodedata.normalize("NFKC", text or "").lower()
    return UNIT_PATTERN.findall(normalized)


def mock_embed(text: str, dimension: int = 3072) -> list[float]:
    vector = [0.0] * dimension
    units = tokenize_units(text)
    features: list[tuple[str, float]] = []
    for i, unit in enumerate(units):
        features.append((unit, 0.2 if unit in STOPWORDS else 1.0))
        if i + 1 < len(units):
            nxt = units[i + 1]
            both_stop = unit in STOPWORDS and nxt in STOPWORDS
            features.append((f"{unit}|{nxt}", 0.2 if both_stop else 1.5))
    for feature, weight in features:
        index = fnv1a32(feature) % dimension
        sign = 1 if (fnv1a32(f"#{feature}") & 1) == 1 else -1
        vector[index] += sign * weight
    norm = 0.0
    for value in vector:
        norm += value * value
    norm = math.sqrt(norm)
    if not norm:
        return vector
    return [value / norm for value in vector]


def content_features(text: str) -> set[str]:
    units = tokenize_units(text)
    features: set[str] = set()
    for i, unit in enumerate(units):
        if _LATIN.match(unit):
            if unit not in STOPWORDS and len(unit) > 1:
                features.add(unit)
            continue
        nxt = units[i + 1] if i + 1 < len(units) else None
        if nxt and not _LATIN.match(nxt) and not (unit in STOPWORDS or nxt in STOPWORDS):
            features.add(f"{unit}{nxt}")
    return features
