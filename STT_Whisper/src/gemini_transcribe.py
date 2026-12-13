"""Speech-to-text with the Gemini API, for hosts without Whisper, yt-dlp or ffmpeg.

A YouTube link is handed to Gemini as it is; an uploaded file (or a direct media URL, which is
downloaded first) goes up through the Gemini Files API. Long videos are transcribed in windows
(videoMetadata start/end offsets) so every answer is short enough to come back whole, and
finished windows are kept in work/<videoId>/gemini_progress.json: a retry after a quota error
resumes where it stopped.

Gemini also sees the frames, so slide text helps it spell course terms. Its timestamps are
accurate to about a second: enough for click-to-seek and retrieval, coarser than Whisper.
Only `requests` is needed, and it is imported lazily so the unit tests stay stdlib-only.
"""
from __future__ import annotations

import json
import math
import mimetypes
import re
import struct
import time
from pathlib import Path
from typing import Callable
from urllib.parse import urlparse

GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
UPLOAD_URL = "https://generativelanguage.googleapis.com/upload/v1beta/files"
MIN_TAIL_SECONDS = 60  # a shorter last window is merged into the one before it
MIN_SPLIT_SECONDS = 120  # a window cut off by the output limit is halved, down to this length
RETRY_ROUNDS = 4  # rounds over the whole model chain while Gemini is busy
MAX_WAIT_SECONDS = 120
FILE_READY_TIMEOUT_SECONDS = 15 * 60
SPEECH_CHARS_PER_SECOND = 4.5  # to give a segment without a usable end time a length

# Gemini lists video/mp4, video/mov, video/webm ... but not Matroska; WebM is a Matroska
# subset, so .mkv is sent as WebM and the error message suggests MP4 if Gemini refuses it.
MIME_BY_EXTENSION = {".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/mov", ".mkv": "video/webm", ".webm": "video/webm"}

RESPONSE_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "segments": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {"start": {"type": "STRING"}, "end": {"type": "STRING"}, "text": {"type": "STRING"}},
                "required": ["start", "end", "text"],
                "propertyOrdering": ["start", "end", "text"],
            },
        }
    },
    "required": ["segments"],
}


class GeminiSttError(RuntimeError):
    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


# ------------------------------------------------------------------ pure helpers


def parse_clock(value) -> float | None:
    """'MM:SS', 'HH:MM:SS', 'MM:SS.mmm', '75.5', '75.5s' or a number -> seconds."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value) if math.isfinite(value) and value >= 0 else None
    text = str(value or "").strip().replace(",", ".")
    if not text:
        return None
    try:
        seconds = float(text[:-1] if text.endswith("s") else text)
        return seconds if math.isfinite(seconds) and seconds >= 0 else None
    except ValueError:
        pass
    parts = text.split(":")
    if not 2 <= len(parts) <= 3:
        return None
    try:
        numbers = [float(p) for p in parts]
    except ValueError:
        return None
    if any(n < 0 for n in numbers):
        return None
    if len(numbers) == 2:
        return numbers[0] * 60 + numbers[1]
    return numbers[0] * 3600 + numbers[1] * 60 + numbers[2]


def format_clock(seconds: float) -> str:
    total = int(round(seconds))
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}" if hours else f"{minutes:02d}:{secs:02d}"


def plan_windows(duration: float | None, chunk_seconds: int) -> list[list]:
    """[[start, end], ...] in whole seconds; [[None, None]] (whole video) when the length is unknown."""
    if not duration or duration <= 0:
        return [[None, None]]
    total = int(math.ceil(duration))
    chunk = max(60, int(chunk_seconds))
    windows = [[start, min(start + chunk, total)] for start in range(0, total, chunk)]
    if len(windows) > 1 and windows[-1][1] - windows[-1][0] < MIN_TAIL_SECONDS:
        tail = windows.pop()
        windows[-1][1] = tail[1]
    return windows


def build_prompt(title: str, start: int | None, end: int | None) -> str:
    scope = "整支影片" if start is None else f"影片 {format_clock(start)} 到 {format_clock(end)} 這一段"
    lines = [
        f"請把{scope}裡講者說的話逐字聽寫成逐字稿。",
        "規則：",
        "1. 逐字記錄實際說出的話：不要摘要、改寫、翻譯或補充；聽不清楚的地方略過，不要猜。",
        "2. 中文一律用繁體中文（台灣用字），英文術語、程式碼、SQL 關鍵字保留原文。可以參考畫面上的投影片或程式碼確認專有名詞的寫法。",
        "3. 每段一到兩句話、不超過 15 秒，依時間順序排列，段落的時間不要重疊。",
        "4. start、end 是這段話在整支影片中的時間，格式 MM:SS 或 HH:MM:SS。",
        "5. 只有音樂、靜音或沒有人說話時，回傳空的 segments。",
    ]
    if title:
        lines.insert(0, f"影片標題：{title}")
    return "\n".join(lines)


def build_request(media_part: dict, title: str, start: int | None, end: int | None, low_resolution: bool = True) -> dict:
    part = dict(media_part)
    if start is not None:
        part["videoMetadata"] = {"startOffset": f"{int(start)}s", "endOffset": f"{int(end)}s"}
    config = {"responseMimeType": "application/json", "responseSchema": RESPONSE_SCHEMA}
    if low_resolution:  # frames only help with spelling: fewer tokens per second of video
        config["mediaResolution"] = "MEDIA_RESOLUTION_LOW"
    return {"contents": [{"role": "user", "parts": [part, {"text": build_prompt(title, start, end)}]}], "generationConfig": config}


def parse_segments(text: str) -> tuple[list[dict], bool]:
    """Model JSON -> ([{start, end, text}], complete). A truncated answer keeps its whole objects."""
    raw = re.sub(r"^```(?:json)?\s*|```\s*$", "", (text or "").strip())
    complete = True
    try:
        data = json.loads(raw)
        items = data.get("segments", []) if isinstance(data, dict) else data
    except json.JSONDecodeError:
        complete = False
        items = []
        for match in re.finditer(r"\{[^{}]*\}", raw):
            try:
                items.append(json.loads(match.group(0)))
            except json.JSONDecodeError:
                continue
    segments = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        start = parse_clock(item.get("start"))
        end = parse_clock(item.get("end"))
        body = str(item.get("text") or "").strip()
        if start is None or not body:
            continue
        segments.append({"start": start, "end": end if end is not None else start, "text": body})
    return segments, complete


def place_segments(segments: list[dict], start: int | None, end: int | None) -> list[dict]:
    """Puts one window's segments on the video's clock, in order, inside the window.

    Asked for whole-video times, a model may still count from the start of the clip; that
    shows as times that all fit in the clip's length while starting well before the window.
    """
    if not segments:
        return []
    if start:
        first = min(s["start"] for s in segments)
        last = max(s["end"] for s in segments)
        if first < start - 5 and last <= (end - start) + 5:
            segments = [{**s, "start": s["start"] + start, "end": s["end"] + start} for s in segments]
    placed: list[dict] = []
    for seg in sorted(segments, key=lambda s: s["start"]):
        begin, finish = seg["start"], seg["end"]
        if end is not None and begin >= end + 2:
            continue  # beyond the window: not something the clip contains
        if start is not None:
            begin = max(begin, float(start))
        if placed:
            begin = max(begin, placed[-1]["start"])
        if finish <= begin:
            finish = begin + max(1.0, len(seg["text"]) / SPEECH_CHARS_PER_SECOND)
        if end is not None:
            finish = min(finish, max(float(end), begin + 0.5))
        placed.append({"start": round(begin, 2), "end": round(finish, 2), "text": seg["text"]})
    return placed


def _find_box(handle, start: int, end: int, kind: bytes):
    position = start
    while position + 8 <= end:
        handle.seek(position)
        header = handle.read(8)
        if len(header) < 8:
            return None
        size, box = struct.unpack(">I4s", header)
        offset = 8
        if size == 1:
            size = struct.unpack(">Q", handle.read(8))[0]
            offset = 16
        elif size == 0:
            size = end - position
        if size < offset:
            return None
        if box == kind:
            return position + offset, position + size
        position += size
    return None


def mp4_duration(path: Path) -> float | None:
    """Length of an MP4 / MOV from its mvhd box (moov may sit before or after the media)."""
    try:
        with open(path, "rb") as handle:
            handle.seek(0, 2)
            size = handle.tell()
            moov = _find_box(handle, 0, size, b"moov")
            mvhd = moov and _find_box(handle, moov[0], moov[1], b"mvhd")
            if not mvhd:
                return None
            handle.seek(mvhd[0])
            version = handle.read(4)[0]
            if version == 1:
                handle.read(16)
                timescale, duration = struct.unpack(">IQ", handle.read(12))
            else:
                handle.read(8)
                timescale, duration = struct.unpack(">II", handle.read(8))
            return duration / timescale if timescale and duration else None
    except (OSError, struct.error, IndexError):
        return None


def youtube_duration_from_page(html: str) -> float | None:
    match = re.search(r'"lengthSeconds":"(\d+)"', html or "")
    if match and int(match.group(1)) > 0:
        return float(match.group(1))
    match = re.search(r'itemprop="duration" content="PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"', html or "")
    if match and any(match.groups()):
        hours, minutes, seconds = (int(g or 0) for g in match.groups())
        total = hours * 3600 + minutes * 60 + seconds
        return float(total) if total else None
    return None


def file_duration(file: dict) -> float | None:
    return parse_clock((file.get("videoMetadata") or {}).get("videoDuration"))


def _header(response, name: str) -> str | None:
    for key, value in (getattr(response, "headers", None) or {}).items():
        if key.lower() == name.lower():
            return value
    return None


def _payload(response) -> dict:
    try:
        data = response.json()
        return data if isinstance(data, dict) else {}
    except ValueError:
        return {}


def _retry_delay(payload: dict) -> float | None:
    for detail in (payload.get("error") or {}).get("details") or []:
        seconds = parse_clock(detail.get("retryDelay")) if isinstance(detail, dict) else None
        if seconds:
            return seconds
    return None


# ------------------------------------------------------------------ Gemini client


class GeminiClient:
    def __init__(self, api_key: str, models, log: Callable[[str], None] = print, http=None, sleep=time.sleep):
        if http is None:
            import requests as http  # lazy: the stdlib-only tests pass a fake
        self.http = http
        self.api_key = api_key
        self.models = [m.removeprefix("models/").strip() for m in models if m and m.strip()]
        self.log = log
        self.sleep = sleep

    def _auth(self) -> dict:
        return {"x-goog-api-key": self.api_key}

    def generate(self, body: dict) -> tuple[str, str, str]:
        """(text, finishReason, model) from the first model that answers, retrying while busy."""
        last = "沒有設定可用的模型（GEMINI_STT_MODELS）"
        for round_index in range(RETRY_ROUNDS):
            wait = 0.0
            daily_out = 0
            for model in self.models:
                try:
                    response = self.http.post(
                        f"{GEMINI_BASE}/models/{model}:generateContent", json=body, headers=self._auth(), timeout=(30, 900)
                    )
                except Exception as error:  # noqa: BLE001 - network trouble: try the next model / round
                    last = f"{model}：{error}"
                    wait = max(wait, 10)
                    continue
                payload = _payload(response)
                status = response.status_code
                if status == 200:
                    candidate = (payload.get("candidates") or [{}])[0]
                    text = "".join(p.get("text", "") for p in (candidate.get("content") or {}).get("parts") or []).strip()
                    finish = candidate.get("finishReason") or (payload.get("promptFeedback") or {}).get("blockReason") or ""
                    if text:
                        return text, finish, model
                    last = f"{model}：沒有回傳內容（{finish or 'EMPTY'}）"
                    continue
                message = str((payload.get("error") or {}).get("message") or response.text[:300]).strip()
                last = f"{model}：HTTP {status} {message}"
                if status in (401, 403):
                    raise GeminiSttError(f"Gemini 拒絕了請求（HTTP {status}）：{message}", status)
                if status == 400:
                    raise GeminiSttError(f"Gemini 無法處理這支影片：{message}", status)
                if status == 429:
                    if "PerDay" in response.text:
                        daily_out += 1
                    else:
                        wait = max(wait, _retry_delay(payload) or 30)
                    continue
                if status != 404:  # 404: unknown / retired model, just try the next one
                    wait = max(wait, 15 * (round_index + 1))
            if self.models and daily_out == len(self.models):
                raise GeminiSttError("今天的 Gemini 免費額度已用完，請明天再按「重試」，或改附字幕檔", 429)
            if round_index < RETRY_ROUNDS - 1:
                delay = min(MAX_WAIT_SECONDS, wait or 15)
                self.log(f"Gemini busy ({last}); retrying in {delay:.0f}s")
                self.sleep(delay)
        raise GeminiSttError(f"Gemini 語音辨識失敗：{last}")

    def upload(self, path: Path, mime: str) -> dict:
        """Files API resumable upload; returns the file once Gemini has finished processing it."""
        size = path.stat().st_size
        start = self.http.post(
            UPLOAD_URL,
            headers={
                **self._auth(),
                "X-Goog-Upload-Protocol": "resumable",
                "X-Goog-Upload-Command": "start",
                "X-Goog-Upload-Header-Content-Length": str(size),
                "X-Goog-Upload-Header-Content-Type": mime,
                "Content-Type": "application/json",
            },
            json={"file": {"display_name": path.name}},
            timeout=60,
        )
        upload_url = _header(start, "X-Goog-Upload-URL")
        if start.status_code != 200 or not upload_url:
            message = (_payload(start).get("error") or {}).get("message") or start.text[:300]
            raise GeminiSttError(f"無法把影片傳給 Gemini（HTTP {start.status_code}）：{message}", start.status_code)
        with path.open("rb") as handle:
            done = self.http.post(
                upload_url,
                headers={"Content-Length": str(size), "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize"},
                data=handle,
                timeout=(30, 1800),
            )
        file = _payload(done).get("file")
        if done.status_code != 200 or not file:
            raise GeminiSttError(f"影片上傳到 Gemini 失敗（HTTP {done.status_code}）：{done.text[:300]}", done.status_code)
        deadline = time.monotonic() + FILE_READY_TIMEOUT_SECONDS
        while file.get("state") == "PROCESSING":
            if time.monotonic() > deadline:
                raise GeminiSttError("Gemini 處理影片檔逾時，請稍後再按「重試」")
            self.sleep(5)
            file = _payload(self.http.get(f"{GEMINI_BASE}/{file['name']}", headers=self._auth(), timeout=30)) or file
        if file.get("state") not in (None, "ACTIVE"):
            reason = (file.get("error") or {}).get("message") or file.get("state")
            raise GeminiSttError(f"Gemini 無法讀取這個影片檔：{reason}")
        return file

    def delete(self, name: str) -> None:
        try:
            self.http.delete(f"{GEMINI_BASE}/{name}", headers=self._auth(), timeout=30)
        except Exception:  # noqa: BLE001 - files expire on their own after 48 hours
            pass

    def youtube_duration(self, url: str) -> float | None:
        try:
            response = self.http.get(
                url, headers={"Accept-Language": "en-US,en;q=0.9", "User-Agent": "Mozilla/5.0"}, cookies={"CONSENT": "YES+1"}, timeout=20
            )
            return youtube_duration_from_page(response.text) if response.status_code == 200 else None
        except Exception:  # noqa: BLE001 - unknown length: one request for the whole video
            return None

    def download(self, url: str, folder: Path, max_bytes: int) -> tuple[Path, str]:
        folder.mkdir(parents=True, exist_ok=True)
        with self.http.get(url, stream=True, timeout=(30, 600), headers={"User-Agent": "Mozilla/5.0"}) as response:
            if response.status_code != 200:
                raise GeminiSttError(f"無法下載影片網址（HTTP {response.status_code}）")
            mime = (_header(response, "Content-Type") or "").split(";")[0].strip().lower()
            if mime.startswith("text/"):
                raise GeminiSttError("這個網址是網頁，不是影片檔：請改用 YouTube 連結，或下載影片後直接上傳")
            suffix = Path(urlparse(url).path).suffix.lower()
            if not mime.startswith(("video/", "audio/")):
                mime = MIME_BY_EXTENSION.get(suffix, "video/mp4")
            target = folder / f"source{suffix if suffix in MIME_BY_EXTENSION else mimetypes.guess_extension(mime) or '.mp4'}"
            written = 0
            with target.open("wb") as out:
                for chunk in response.iter_content(1 << 20):
                    written += len(chunk)
                    if written > max_bytes:
                        raise GeminiSttError(f"影片超過 {max_bytes // (1024 * 1024)} MB，請改用 YouTube 連結或附字幕檔")
                    out.write(chunk)
        return target, mime


# ------------------------------------------------------------------ pipeline entry


class _Progress:
    """Finished windows of one video, so a rerun after a quota error does not redo them."""

    def __init__(self, path: Path):
        self.path = path
        try:
            self.state = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            self.state = {}

    def start(self, windows: list[list]) -> None:
        if self.state.get("windows") != windows:
            self.state = {"windows": windows, "done": {}}
            self._save()

    def done(self, index: int):
        return self.state.get("done", {}).get(str(index))

    def complete(self, windows: list[list]) -> bool:
        return self.state.get("windows") == windows and all(self.done(i) is not None for i in range(len(windows)))

    def mark(self, index: int, segments: list[dict]) -> None:
        self.state.setdefault("done", {})[str(index)] = segments
        self._save()

    def _save(self) -> None:
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.state, ensure_ascii=False), encoding="utf-8")
        tmp.replace(self.path)


def transcribe_window(client: GeminiClient, media_part: dict, title: str, start, end, log, depth: int = 0) -> list[dict]:
    label = "whole video" if start is None else f"{format_clock(start)}-{format_clock(end)}"
    try:
        text, finish, model = client.generate(build_request(media_part, title, start, end))
    except GeminiSttError as error:
        if error.status != 400 or "resolution" not in str(error).lower():
            raise
        log("model refused mediaResolution; retrying at the default resolution")
        text, finish, model = client.generate(build_request(media_part, title, start, end, low_resolution=False))
    segments, complete = parse_segments(text)
    if finish == "MAX_TOKENS" and start is not None and end - start > MIN_SPLIT_SECONDS and depth < 3:
        middle = start + (end - start) // 2
        log(f"{label}: answer cut off, splitting the window")
        return transcribe_window(client, media_part, title, start, middle, log, depth + 1) + transcribe_window(
            client, media_part, title, middle, end, log, depth + 1
        )
    if not complete:
        if not segments:
            raise GeminiSttError(f"Gemini 回傳的逐字稿格式無法解析（{model}，{finish or 'no finishReason'}）")
        log(f"{label}: answer was cut off ({finish}); keeping {len(segments)} complete segments")
    log(f"{label}: {len(segments)} segments ({model})")
    return place_segments(segments, start, end)


def transcribe_with_gemini(*, video_path: str | None = None, url: str | None = None, youtube: bool = False, title: str = "", settings, job, log=print, http=None, sleep=time.sleep) -> tuple[list[dict], float]:
    """Returns ([{start, end, text}], duration_seconds), like the Whisper path."""
    if not settings.gemini_api_key:
        raise GeminiSttError("沒有設定 GEMINI_API_KEY")
    client = GeminiClient(settings.gemini_api_key, settings.gemini_stt_models, log=log, http=http, sleep=sleep)
    progress = _Progress(job.file("gemini_progress.json"))
    uploaded = None
    try:
        if youtube:
            media_part = {"fileData": {"fileUri": url}}
            duration = client.youtube_duration(url)
        else:
            if video_path:
                local = Path(video_path)
                mime = MIME_BY_EXTENSION.get(local.suffix.lower()) or mimetypes.guess_type(local.name)[0] or "video/mp4"
            else:
                log("downloading remote media")
                local, mime = client.download(url, job.file("download"), settings.max_download_mb * 1024 * 1024)
            duration = mp4_duration(local)
            if not (duration and progress.complete(plan_windows(duration, settings.gemini_stt_chunk_seconds))):
                log(f"uploading {local.name} to Gemini ({local.stat().st_size / 1e6:.1f} MB)")
                try:
                    uploaded = client.upload(local, mime)
                except GeminiSttError as error:
                    if local.suffix.lower() == ".mkv":
                        raise GeminiSttError(f"{error}（MKV 檔可以先轉成 MP4 再上傳）", error.status) from error
                    raise
                duration = duration or file_duration(uploaded)
            media_part = {"fileData": {"fileUri": (uploaded or {}).get("uri"), "mimeType": (uploaded or {}).get("mimeType") or mime}}
        windows = plan_windows(duration, settings.gemini_stt_chunk_seconds)
        progress.start(windows)
        log(f"length {format_clock(duration) if duration else 'unknown'}: {len(windows)} window(s)")
        segments: list[dict] = []
        for index, (start, end) in enumerate(windows):
            cached = progress.done(index)
            if cached is None:
                if not media_part["fileData"]["fileUri"]:
                    raise GeminiSttError("影片檔沒有傳到 Gemini")
                cached = transcribe_window(client, media_part, title, start, end, log)
                progress.mark(index, cached)
            segments.extend(cached)
    finally:
        if uploaded and uploaded.get("name"):
            client.delete(uploaded["name"])
    segments.sort(key=lambda s: s["start"])
    return segments, float(duration or (segments[-1]["end"] if segments else 0.0))
