"""Getting a 16 kHz mono WAV out of an uploaded file, a YouTube link or a direct media URL."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path


class EngineUnavailable(RuntimeError):
    """A required external tool (ffmpeg, faster-whisper, yt-dlp) is missing -> exit code 3."""


def ffmpeg_executable() -> str:
    try:
        import imageio_ffmpeg  # bundles a static ffmpeg binary

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:  # noqa: BLE001
        found = shutil.which("ffmpeg")
        if found:
            return found
    raise EngineUnavailable("找不到 ffmpeg（請 pip install imageio-ffmpeg 或安裝 ffmpeg）")


def extract_audio(source: str, target: Path) -> Path:
    """source may be a local path or an http(s) URL (ffmpeg reads both)."""
    target.parent.mkdir(parents=True, exist_ok=True)
    command = [
        ffmpeg_executable(),
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        source,
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "wav",
        str(target),
    ]
    result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode != 0 or not target.exists() or target.stat().st_size == 0:
        raise RuntimeError(f"ffmpeg 轉檔失敗：{result.stderr.strip()[-300:]}")
    return target


def download_youtube_audio(url: str, target_dir: Path) -> Path:
    try:
        import yt_dlp
    except ImportError as error:
        raise EngineUnavailable("找不到 yt-dlp（請 pip install yt-dlp）") from error
    target_dir.mkdir(parents=True, exist_ok=True)
    options = {
        "format": "bestaudio/best",
        "outtmpl": str(target_dir / "source.%(ext)s"),
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
    }
    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(url, download=True)
        path = Path(ydl.prepare_filename(info))
    if not path.exists():
        raise RuntimeError("YouTube 音訊下載失敗")
    return path
