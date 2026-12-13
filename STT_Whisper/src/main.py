"""FocusFlow AI Pipeline - one video.

    python src/main.py --video-id <id> --course-id <id> --title "第一講" --video-path lecture.mp4
    python src/main.py --video-id <id> --course-id <id> --youtube-url https://youtu.be/...
    python src/main.py ... --transcript-file subtitles.srt     # skip Whisper, import subtitles

Speech engine (STT_ENGINE): faster-whisper when installed, otherwise Gemini (GEMINI_API_KEY),
which needs neither yt-dlp nor ffmpeg: see gemini_transcribe.py.

Exit codes: 0 done | 1 failed | 2 bad arguments | 3 speech engine / ffmpeg unavailable.
Stages are checkpointed in work/<videoId>/ so a rerun resumes where it stopped.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import re
import sys
import time
import traceback
from pathlib import Path
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))

import webhook  # noqa: E402
from chunking import build_chunks  # noqa: E402
from config import Settings, load_settings  # noqa: E402
from job_manager import Job, source_fingerprint  # noqa: E402
from media import EngineUnavailable, download_youtube_audio, extract_audio  # noqa: E402
from normalize_transcript import normalize_segments  # noqa: E402

OBJECT_ID = re.compile(r"^[a-f0-9]{24}$")
YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "music.youtube.com"}


class ArgumentError(Exception):
    pass


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="FocusFlow AI pipeline")
    parser.add_argument("--video-id", required=True)
    parser.add_argument("--course-id", required=True)
    parser.add_argument("--title", default="")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--video-path")
    source.add_argument("--youtube-url", help="YouTube link or any http(s) media URL")
    parser.add_argument("--transcript-file", help=".srt / .vtt / .json transcript to use instead of Whisper")
    parser.add_argument("--no-webhooks", action="store_true")
    try:
        args = parser.parse_args(argv)
    except SystemExit as exit_:
        raise ArgumentError("invalid arguments") from exit_
    if not OBJECT_ID.match(args.video_id) or not OBJECT_ID.match(args.course_id):
        raise ArgumentError("--video-id and --course-id must be 24-hex ObjectIds")
    if args.video_path and not Path(args.video_path).is_file():
        raise ArgumentError(f"video file not found: {args.video_path}")
    if args.transcript_file and not Path(args.transcript_file).is_file():
        raise ArgumentError(f"transcript file not found: {args.transcript_file}")
    return args


def log(message: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {message}", flush=True)


NO_ENGINE_MESSAGE = "沒有可用的語音辨識：請設定 GEMINI_API_KEY 由 Gemini 產生逐字稿，或安裝 faster-whisper，或新增影片時附上字幕檔"


def is_youtube(url: str | None) -> bool:
    return (urlparse(url or "").hostname or "").lower() in YOUTUBE_HOSTS


def whisper_installed() -> bool:
    return importlib.util.find_spec("faster_whisper") is not None


def speech_engine(settings: Settings) -> str:
    """'whisper' or 'gemini' for STT_ENGINE auto | whisper | gemini; raises when none can run."""
    choice = settings.stt_engine
    if choice not in {"auto", "whisper", "gemini"}:
        raise EngineUnavailable(f"STT_ENGINE 只能是 auto、whisper 或 gemini（目前是 {choice}）")
    if choice == "gemini" and not settings.gemini_api_key:
        raise EngineUnavailable("STT_ENGINE=gemini，但沒有設定 GEMINI_API_KEY")
    if choice != "auto":
        return choice
    if whisper_installed():
        return "whisper"
    if settings.gemini_api_key:
        return "gemini"
    raise EngineUnavailable(NO_ENGINE_MESSAGE)


def obtain_audio(args: argparse.Namespace, job: Job) -> Path:
    cached = job.done("audio")
    if cached and Path(cached).exists():
        return Path(cached)
    target = job.file("audio.wav")
    if args.video_path:
        log("extracting audio")
        extract_audio(args.video_path, target)
    elif is_youtube(args.youtube_url):
        log("downloading YouTube audio")
        downloaded = download_youtube_audio(args.youtube_url, job.file("download"))
        extract_audio(str(downloaded), target)
    else:
        log("reading remote media")
        extract_audio(args.youtube_url, target)
    job.mark("audio", str(target))
    return target


def obtain_transcript(args: argparse.Namespace, job: Job, settings: Settings) -> tuple[list[dict], float]:
    cached = job.done("transcript")
    transcript_path = job.file("transcript.json")
    if cached and transcript_path.exists():
        data = json.loads(transcript_path.read_text(encoding="utf-8"))
        return data["segments"], data["duration"]
    if args.transcript_file:
        from transcribe import load_transcript_file

        log(f"importing transcript {args.transcript_file}")
        segments, duration = load_transcript_file(Path(args.transcript_file))
    elif speech_engine(settings) == "gemini":
        from gemini_transcribe import transcribe_with_gemini

        log(f"transcribing with Gemini ({', '.join(settings.gemini_stt_models)})")
        segments, duration = transcribe_with_gemini(
            video_path=args.video_path,
            url=args.youtube_url,
            youtube=is_youtube(args.youtube_url),
            title=args.title,
            settings=settings,
            job=job,
            log=log,
        )
    else:
        from transcribe import transcribe_audio

        audio = obtain_audio(args, job)
        log(f"transcribing with faster-whisper ({settings.whisper_model})")
        segments, duration = transcribe_audio(audio, settings)
    transcript_path.write_text(json.dumps({"segments": segments, "duration": duration}, ensure_ascii=False), encoding="utf-8")
    job.mark("transcript", str(transcript_path))
    return segments, duration


def process_video(args: argparse.Namespace, settings: Settings) -> int:
    job = Job(settings.work_dir, args.video_id, source_fingerprint(args.video_path, args.youtube_url))
    hooks = not args.no_webhooks
    if hooks:
        webhook.start(settings, args.video_id)
    try:
        segments, duration = obtain_transcript(args, job, settings)
        cleaned = normalize_segments(segments)
        chunks = [c.to_dict() for c in build_chunks(cleaned, settings.chunk_max_chars, settings.chunk_max_sentences, settings.chunk_max_seconds)]
        if not chunks:
            raise RuntimeError("NO_SPEECH_DETECTED: 影片中沒有辨識到語音內容")
        job.file("chunks.json").write_text(json.dumps(chunks, ensure_ascii=False, indent=1), encoding="utf-8")
        job.mark("chunks", len(chunks))

        from mongodb_uploader import upload_segments

        log(f"embedding + uploading {len(chunks)} chunks ({settings.embedding_provider})")
        written = upload_segments(args.video_id, args.course_id, args.title, chunks, settings)
        job.mark("uploaded", written)
        if hooks:
            webhook.complete(settings, args.video_id, duration)
        job.cleanup()
        log(f"done: {written} segments, {duration:.0f}s")
        return 0
    except EngineUnavailable as error:
        log(f"engine unavailable: {error}")
        if hooks:
            webhook.fail(settings, args.video_id, "STT_ENGINE_UNAVAILABLE", str(error))
        return 3
    except Exception as error:  # noqa: BLE001 - report every failure to the backend
        traceback.print_exc()
        message = str(error)
        code = message.split(":", 1)[0] if message.startswith("NO_SPEECH_DETECTED") else "PIPELINE_FAILED"
        if hooks:
            webhook.fail(settings, args.video_id, code, message)
        return 1


def main(argv: list[str] | None = None) -> int:
    try:
        args = parse_args(sys.argv[1:] if argv is None else argv)
    except ArgumentError as error:
        print(f"argument error: {error}", file=sys.stderr)
        return 2
    return process_video(args, load_settings())


if __name__ == "__main__":
    sys.exit(main())
