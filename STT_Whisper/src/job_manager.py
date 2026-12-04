"""Per-video checkpoints so an interrupted run resumes instead of re-transcribing.

work/<videoId>/checkpoint.json records finished stages: audio -> transcript -> chunks -> uploaded.
A checkpoint is only reused when the source fingerprint (path + size + mtime, or URL) matches.
"""
from __future__ import annotations

import json
import os
import shutil
from pathlib import Path

STAGES = ("audio", "transcript", "chunks", "uploaded")


def source_fingerprint(video_path: str | None, url: str | None) -> str:
    if video_path:
        stat = os.stat(video_path)
        return f"file:{os.path.abspath(video_path)}:{stat.st_size}:{int(stat.st_mtime)}"
    return f"url:{url}"


class Job:
    def __init__(self, work_dir: Path, video_id: str, fingerprint: str):
        self.dir = work_dir / video_id
        self.dir.mkdir(parents=True, exist_ok=True)
        self.path = self.dir / "checkpoint.json"
        self.fingerprint = fingerprint
        self.state = {"fingerprint": fingerprint, "done": {}}
        if self.path.exists():
            try:
                loaded = json.loads(self.path.read_text(encoding="utf-8"))
                if loaded.get("fingerprint") == fingerprint:
                    self.state = loaded
            except (OSError, json.JSONDecodeError):
                pass

    def done(self, stage: str):
        return self.state["done"].get(stage)

    def mark(self, stage: str, value) -> None:
        self.state["done"][stage] = value
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.state, ensure_ascii=False), encoding="utf-8")
        tmp.replace(self.path)

    def file(self, name: str) -> Path:
        return self.dir / name

    def cleanup(self, keep_transcript: bool = True) -> None:
        """Audio is large: drop it after success, keep the small transcript cache."""
        for entry in self.dir.iterdir():
            if keep_transcript and entry.name in {"checkpoint.json", "transcript.json", "chunks.json"}:
                continue
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
