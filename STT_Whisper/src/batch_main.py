"""FocusFlow AI Pipeline - a batch of videos in one process (the Whisper model loads once).

    python src/batch_main.py --batch-request request.json

request.json: {"batchId": "...", "videos": [{"videoId": "...", "args": ["--video-id", ...]}]}
Each video reports its own webhooks; the batch exits 0 when it ran through (individual
failures are reported per video), 2 for a bad request, 3 when the speech engine is missing.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from config import load_settings  # noqa: E402
from main import ArgumentError, log, parse_args, process_video  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--batch-request", required=True)
    try:
        options = parser.parse_args(sys.argv[1:] if argv is None else argv)
        request = json.loads(Path(options.batch_request).read_text(encoding="utf-8"))
        videos = request["videos"]
    except (SystemExit, OSError, KeyError, json.JSONDecodeError) as error:
        print(f"bad batch request: {error}", file=sys.stderr)
        return 2
    settings = load_settings()
    codes = []
    for index, item in enumerate(videos, start=1):
        log(f"batch {request.get('batchId')} video {index}/{len(videos)} {item.get('videoId')}")
        try:
            args = parse_args(item["args"])
        except (ArgumentError, KeyError) as error:
            print(f"skipping {item.get('videoId')}: {error}", file=sys.stderr)
            codes.append(2)
            continue
        codes.append(process_video(args, settings))
    if codes and all(code == 3 for code in codes):
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
