"""Stdlib-only tests (no Whisper / MongoDB needed):  python -m unittest discover -s tests"""
from __future__ import annotations

import json
import math
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from chunking import build_chunks, split_sentences, Piece  # noqa: E402
from embedding import document_text, l2_normalize  # noqa: E402
from job_manager import Job  # noqa: E402
from main import ArgumentError, parse_args  # noqa: E402
from mock_embedding import content_features, fnv1a32, mock_embed, tokenize_units  # noqa: E402
from normalize_transcript import normalize_segments  # noqa: E402
from transcribe import load_transcript_file  # noqa: E402

FIXTURE = ROOT.parent / "shared" / "fixtures" / "mock_embedding_fixture.json"


class MockEmbeddingParity(unittest.TestCase):
    """The backend embeds questions with the JS twin of this module; both must agree."""

    @classmethod
    def setUpClass(cls):
        cls.fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))

    def test_fnv1a32(self):
        for case in self.fixture["fnv1a32"]:
            self.assertEqual(fnv1a32(case["text"]), case["hash"], case["text"])

    def test_tokens_features_and_vectors(self):
        dim = self.fixture["dimension"]
        for case in self.fixture["cases"]:
            self.assertEqual(tokenize_units(case["text"]), case["units"], case["text"])
            self.assertEqual(sorted(content_features(case["text"])), case["contentFeatures"], case["text"])
            vector = mock_embed(case["text"], dim)
            self.assertEqual(len(vector), dim)
            for got, want in zip(vector, case["vector"]):
                self.assertTrue(math.isclose(got, want, abs_tol=1e-9), f"{case['text']}: {got} != {want}")

    def test_unit_norm(self):
        vector = mock_embed("外來鍵維持參考完整性", 128)
        self.assertAlmostEqual(math.sqrt(sum(v * v for v in vector)), 1.0, places=12)
        self.assertEqual(mock_embed("", 8), [0.0] * 8)


class Chunking(unittest.TestCase):
    def test_sentence_split_shares_time(self):
        pieces = split_sentences(Piece(0, 10, "第一句。第二句比較長一點！"))
        self.assertEqual(len(pieces), 2)
        self.assertEqual(pieces[0].start, 0)
        self.assertEqual(pieces[-1].end, 10)

    def test_limits(self):
        segments = [{"start": i * 5, "end": i * 5 + 5, "text": f"這是第{i}句話，內容大約二十個字左右。"} for i in range(30)]
        chunks = build_chunks(segments, max_chars=220, max_sentences=6, max_seconds=45)
        self.assertGreater(len(chunks), 1)
        for chunk in chunks:
            self.assertLessEqual(chunk.end - chunk.start, 45 + 5)
            self.assertLessEqual(chunk.text.count("。"), 6)
        self.assertEqual([c.index for c in chunks], list(range(1, len(chunks) + 1)))
        self.assertEqual(chunks[0].start, 0)

    def test_latin_words_keep_spaces(self):
        chunks = build_chunks([{"start": 0, "end": 2, "text": "B+ tree"}, {"start": 2, "end": 4, "text": "index"}])
        self.assertEqual(chunks[0].text, "B+ tree index")


class Normalization(unittest.TestCase):
    def test_filters_repeats_and_fillers(self):
        segs = normalize_segments(
            [
                {"start": 0, "end": 1, "text": " 外來鍵  的功能 "},
                {"start": 1, "end": 2, "text": "外來鍵 的功能"},
                {"start": 2, "end": 3, "text": "請不吝點贊 訂閱 轉發"},
                {"start": 3, "end": 4, "text": "SQL, JOIN"},
            ]
        )
        texts = [s["text"] for s in segs]
        self.assertEqual(texts[0], "外來鍵的功能")
        self.assertEqual(len(texts), 2)
        self.assertEqual(texts[1], "SQL, JOIN")


class TranscriptImport(unittest.TestCase):
    def test_srt_and_vtt(self):
        with tempfile.TemporaryDirectory() as tmp:
            srt = Path(tmp) / "a.srt"
            srt.write_text("1\n00:00:01,000 --> 00:00:04,500\n第一段\n\n2\n00:00:04,500 --> 00:00:09,000\n<i>第二段</i>\n", encoding="utf-8")
            segments, duration = load_transcript_file(srt)
            self.assertEqual(segments[1]["text"], "第二段")
            self.assertEqual(duration, 9.0)
            vtt = Path(tmp) / "b.vtt"
            vtt.write_text("WEBVTT\n\n00:01.000 --> 00:02.000\nhello\n", encoding="utf-8")
            self.assertEqual(load_transcript_file(vtt)[0][0]["start"], 1.0)


class Arguments(unittest.TestCase):
    def test_validation(self):
        oid = "a" * 24
        with self.assertRaises(ArgumentError):
            parse_args(["--video-id", "x", "--course-id", oid, "--youtube-url", "https://youtu.be/x"])
        with self.assertRaises(ArgumentError):
            parse_args(["--video-id", oid, "--course-id", oid, "--video-path", "missing.mp4"])
        args = parse_args(["--video-id", oid, "--course-id", oid, "--youtube-url", "https://youtu.be/abc"])
        self.assertEqual(args.youtube_url, "https://youtu.be/abc")


class Misc(unittest.TestCase):
    def test_document_prefix(self):
        self.assertEqual(document_text("內容", "第一講", "retrieval_prefix_v1"), "title: 第一講 | text: 內容")
        self.assertEqual(l2_normalize([3, 4]), [0.6, 0.8])

    def test_checkpoint_resume_requires_same_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            job = Job(Path(tmp), "v1", "file:a:1:1")
            job.mark("chunks", 3)
            self.assertEqual(Job(Path(tmp), "v1", "file:a:1:1").done("chunks"), 3)
            self.assertIsNone(Job(Path(tmp), "v1", "file:a:2:2").done("chunks"))


if __name__ == "__main__":
    unittest.main()
