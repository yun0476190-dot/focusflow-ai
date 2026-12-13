"""Gemini speech-to-text without the network: a fake HTTP client stands in for requests."""
from __future__ import annotations

import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

import main  # noqa: E402
from config import Settings  # noqa: E402
from gemini_transcribe import (  # noqa: E402
    UPLOAD_URL,
    GeminiClient,
    GeminiSttError,
    mp4_duration,
    parse_clock,
    parse_segments,
    place_segments,
    plan_windows,
    transcribe_with_gemini,
)
from job_manager import Job  # noqa: E402
from media import EngineUnavailable  # noqa: E402

VIDEO_ID = "a" * 24
YOUTUBE = "https://www.youtube.com/watch?v=abcdefghijk"


class FakeResponse:
    def __init__(self, status=200, body=None, headers=None, text=None):
        self.status_code = status
        self._body = body
        self.headers = headers or {}
        self.text = text if text is not None else json.dumps(body or {})

    def json(self):
        if self._body is None:
            raise ValueError("no json")
        return self._body


class FakeHttp:
    def __init__(self, handler):
        self.handler = handler
        self.calls = []

    def _call(self, method, url, kwargs):
        self.calls.append((method, url, kwargs))
        return self.handler(method, url, kwargs)

    def post(self, url, **kwargs):
        return self._call("POST", url, kwargs)

    def get(self, url, **kwargs):
        return self._call("GET", url, kwargs)

    def delete(self, url, **kwargs):
        return self._call("DELETE", url, kwargs)

    def generate_bodies(self):
        return [kw["json"] for method, url, kw in self.calls if url.endswith(":generateContent")]


def answer(segments, finish="STOP", raw=None):
    text = raw if raw is not None else json.dumps({"segments": segments}, ensure_ascii=False)
    return FakeResponse(200, {"candidates": [{"content": {"parts": [{"text": text}]}, "finishReason": finish}]})


def offsets(body):
    meta = body["contents"][0]["parts"][0].get("videoMetadata")
    return (meta["startOffset"], meta["endOffset"]) if meta else None


def mp4_bytes(timescale=1000, duration=125500, version=0):
    if version == 1:
        payload = struct.pack(">B3x", 1) + bytes(16) + struct.pack(">IQ", timescale, duration) + bytes(80)
    else:
        payload = struct.pack(">B3x", 0) + bytes(8) + struct.pack(">II", timescale, duration) + bytes(80)
    mvhd = struct.pack(">I4s", 8 + len(payload), b"mvhd") + payload
    moov = struct.pack(">I4s", 8 + len(mvhd), b"moov") + mvhd
    ftyp = struct.pack(">I4s4sI", 16, b"ftyp", b"isom", 0)
    mdat = struct.pack(">I4s", 108, b"mdat") + bytes(100)
    return ftyp + mdat + moov  # moov after the media, as cameras write it


class Helpers(unittest.TestCase):
    def test_parse_clock(self):
        self.assertEqual(parse_clock("01:05"), 65)
        self.assertEqual(parse_clock("1:02:03"), 3723)
        self.assertEqual(parse_clock("00:01:02,5"), 62.5)
        self.assertEqual(parse_clock("75.5s"), 75.5)
        self.assertEqual(parse_clock(12), 12.0)
        for bad in ("abc", "", None, "1:2:3:4", "-3", True):
            self.assertIsNone(parse_clock(bad), bad)

    def test_plan_windows(self):
        self.assertEqual(plan_windows(None, 600), [[None, None]])
        self.assertEqual(plan_windows(30, 600), [[0, 30]])
        self.assertEqual(plan_windows(1300, 600), [[0, 600], [600, 1200], [1200, 1300]])
        self.assertEqual(plan_windows(1230, 600), [[0, 600], [600, 1230]])  # a 30 s tail joins the last window

    def test_place_segments(self):
        relative = [{"start": 0, "end": 4, "text": "甲"}, {"start": 5, "end": 9, "text": "乙"}]
        self.assertEqual([s["start"] for s in place_segments(relative, 600, 1200)], [600, 605])
        absolute = [{"start": 601, "end": 605, "text": "甲"}, {"start": 1300, "end": 1302, "text": "多出來的"}]
        self.assertEqual(place_segments(absolute, 600, 1200), [{"start": 601, "end": 605, "text": "甲"}])
        no_end = place_segments([{"start": 10, "end": 10, "text": "一二三四五六七八九"}], 0, 600)[0]
        self.assertEqual(no_end["end"], 12)
        unordered = [{"start": 20, "end": 25, "text": "後"}, {"start": 3, "end": 6, "text": "前"}]
        self.assertEqual([s["text"] for s in place_segments(unordered, None, None)], ["前", "後"])

    def test_parse_segments_salvages_a_cut_off_answer(self):
        cut = '{"segments": [{"start": "00:01", "end": "00:03", "text": "大家好"}, {"start": "00:03", "end": "00:0'
        self.assertEqual(parse_segments(cut), ([{"start": 1, "end": 3, "text": "大家好"}], False))
        whole = '```json\n{"segments": [{"start": "00:01", "end": "00:03", "text": " 主鍵 "}]}\n```'
        self.assertEqual(parse_segments(whole), ([{"start": 1, "end": 3, "text": "主鍵"}], True))

    def test_mp4_duration(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.mp4"
            path.write_bytes(mp4_bytes())
            self.assertEqual(mp4_duration(path), 125.5)
            path.write_bytes(mp4_bytes(timescale=90000, duration=90000 * 61, version=1))
            self.assertEqual(mp4_duration(path), 61)
            path.write_bytes(b"not an mp4 at all")
            self.assertIsNone(mp4_duration(path))


class Client(unittest.TestCase):
    def make(self, handler, sleeps):
        http = FakeHttp(handler)
        return http, GeminiClient("k", ["m1", "m2"], log=lambda _m: None, http=http, sleep=sleeps.append)

    def test_busy_model_falls_through_to_the_next(self):
        sleeps = []
        http, client = self.make(lambda m, url, kw: FakeResponse(503, {"error": {"message": "high demand"}}) if "/m1:" in url else answer([]), sleeps)
        self.assertEqual(client.generate({})[2], "m2")
        self.assertEqual(sleeps, [])

    def test_rate_limit_waits_for_the_suggested_delay(self):
        sleeps = []
        replies = iter([429, 429, 200])
        limited = {"error": {"message": "quota", "details": [{"retryDelay": "7s"}]}}
        http, client = self.make(lambda m, url, kw: answer([]) if next(replies) == 200 else FakeResponse(429, limited), sleeps)
        self.assertEqual(client.generate({})[2], "m1")
        self.assertEqual(sleeps, [7])

    def test_daily_quota_and_rejected_key_stop_at_once(self):
        sleeps = []
        daily = FakeResponse(429, {"error": {"message": "quota"}}, text='{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}')
        http, client = self.make(lambda m, url, kw: daily, sleeps)
        with self.assertRaisesRegex(GeminiSttError, "額度已用完"):
            client.generate({})
        self.assertEqual((len(http.calls), sleeps), (2, []))
        http, client = self.make(lambda m, url, kw: FakeResponse(403, {"error": {"message": "location not supported"}}), sleeps)
        with self.assertRaises(GeminiSttError) as caught:
            client.generate({})
        self.assertEqual((caught.exception.status, len(http.calls)), (403, 1))


class Pipeline(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.settings = Settings(gemini_api_key="k", gemini_stt_models=("m1",), gemini_stt_chunk_seconds=600, work_dir=self.dir)
        self.job = Job(self.dir, VIDEO_ID, "url:test")

    def tearDown(self):
        self.tmp.cleanup()

    def run_gemini(self, handler, **kwargs):
        http = FakeHttp(handler)
        result = transcribe_with_gemini(settings=self.settings, job=self.job, log=lambda _m: None, http=http, sleep=lambda _s: None, **kwargs)
        return result, http

    def test_youtube_link_in_windows_then_resume(self):
        def handler(method, url, kw):
            if method == "GET":
                return FakeResponse(200, None, text='<html>"videoDetails":{"lengthSeconds":"1300"}</html>')
            start = int(offsets(kw["json"])[0].rstrip("s"))
            if start == 600:  # this window answers on the clip's own clock
                return answer([{"start": "00:02", "end": "00:06", "text": "第二段"}])
            return answer([{"start": f"{start + 1}", "end": f"{start + 5}", "text": f"從 {start} 開始"}])

        (segments, duration), http = self.run_gemini(handler, url=YOUTUBE, youtube=True, title="第一講")
        bodies = http.generate_bodies()
        self.assertEqual([offsets(b) for b in bodies], [("0s", "600s"), ("600s", "1200s"), ("1200s", "1300s")])
        self.assertEqual(bodies[0]["contents"][0]["parts"][0]["fileData"], {"fileUri": YOUTUBE})
        self.assertIn("第一講", bodies[0]["contents"][0]["parts"][1]["text"])
        self.assertEqual(bodies[0]["generationConfig"]["mediaResolution"], "MEDIA_RESOLUTION_LOW")
        self.assertEqual([s["start"] for s in segments], [1, 602, 1201])
        self.assertEqual(duration, 1300)

        def no_model(method, url, kw):
            if method == "GET":
                return handler(method, url, kw)
            raise AssertionError("finished windows must not be sent again")

        (again, _), _ = self.run_gemini(no_model, url=YOUTUBE, youtube=True)
        self.assertEqual(again, segments)

    def test_unknown_length_is_one_request(self):
        (segments, duration), http = self.run_gemini(
            lambda m, url, kw: FakeResponse(200, None, text="blocked") if m == "GET" else answer([{"start": "00:00:04", "end": "00:00:09", "text": "大家好"}]),
            url=YOUTUBE,
            youtube=True,
        )
        self.assertIsNone(offsets(http.generate_bodies()[0]))
        self.assertEqual((segments, duration), ([{"start": 4, "end": 9, "text": "大家好"}], 9))

    def test_uploaded_file_goes_through_the_files_api(self):
        video = self.dir / "lecture.mp4"
        video.write_bytes(mp4_bytes())
        file = {"name": "files/abc", "uri": "https://generativelanguage.googleapis.com/v1beta/files/abc", "mimeType": "video/mp4"}

        def handler(method, url, kw):
            if url == UPLOAD_URL:
                self.assertEqual(kw["headers"]["X-Goog-Upload-Header-Content-Type"], "video/mp4")
                return FakeResponse(200, {}, headers={"x-goog-upload-url": "https://upload.example/session"})
            if url == "https://upload.example/session":
                return FakeResponse(200, {"file": {**file, "state": "PROCESSING"}})
            if method == "GET":
                return FakeResponse(200, {**file, "state": "ACTIVE"})
            if method == "DELETE":
                return FakeResponse(200, {})
            return answer([{"start": "00:10", "end": "00:14", "text": "今天講索引"}])

        (segments, duration), http = self.run_gemini(handler, video_path=str(video))
        body = http.generate_bodies()[0]
        self.assertEqual(body["contents"][0]["parts"][0]["fileData"], {"fileUri": file["uri"], "mimeType": "video/mp4"})
        self.assertEqual(offsets(body), ("0s", "126s"))
        self.assertEqual(http.calls[-1][:2], ("DELETE", "https://generativelanguage.googleapis.com/v1beta/files/abc"))
        self.assertEqual((segments, duration), ([{"start": 10, "end": 14, "text": "今天講索引"}], 125.5))

    def test_cut_off_window_is_split_in_half(self):
        replies = iter(
            [
                answer([], finish="MAX_TOKENS", raw='{"segments": [{"start": "00:01", "end": "00:03", "text": "甲"}, {"st'),
                answer([{"start": "00:01", "end": "00:03", "text": "甲"}]),
                answer([{"start": "05:01", "end": "05:03", "text": "乙"}]),
            ]
        )
        (segments, _), http = self.run_gemini(
            lambda m, url, kw: FakeResponse(200, None, text='"lengthSeconds":"600"') if m == "GET" else next(replies), url=YOUTUBE, youtube=True
        )
        self.assertEqual([offsets(b) for b in http.generate_bodies()], [("0s", "600s"), ("0s", "300s"), ("300s", "600s")])
        self.assertEqual([s["text"] for s in segments], ["甲", "乙"])


class EngineChoice(unittest.TestCase):
    def test_auto_prefers_whisper_then_gemini(self):
        with mock.patch.object(main, "whisper_installed", return_value=False):
            self.assertEqual(main.speech_engine(Settings(stt_engine="auto", gemini_api_key="k")), "gemini")
            with self.assertRaisesRegex(EngineUnavailable, "GEMINI_API_KEY"):
                main.speech_engine(Settings(stt_engine="auto", gemini_api_key=""))
            with self.assertRaises(EngineUnavailable):
                main.speech_engine(Settings(stt_engine="gemini", gemini_api_key=""))
            with self.assertRaises(EngineUnavailable):
                main.speech_engine(Settings(stt_engine="bogus", gemini_api_key="k"))
            self.assertEqual(main.speech_engine(Settings(stt_engine="whisper", gemini_api_key="k")), "whisper")
        with mock.patch.object(main, "whisper_installed", return_value=True):
            self.assertEqual(main.speech_engine(Settings(stt_engine="auto", gemini_api_key="k")), "whisper")


if __name__ == "__main__":
    unittest.main()
