"""Pipeline -> backend status webhooks (X-Processing-Secret).

Webhook problems never fail the job: the backend reconciles the video from the process exit
code and the segments it finds (videoProcessing.service.reconcileAfterExit)."""
from __future__ import annotations

import json
import sys
import time
import urllib.error
import urllib.request

from config import Settings


def _post(settings: Settings, path: str, payload: dict) -> bool:
    if not settings.webhook_secret:
        print(f"[webhook] skipped {path}: PROCESSING_WEBHOOK_SECRET not set", file=sys.stderr)
        return False
    url = f"{settings.backend_url}{path}"
    data = json.dumps(payload).encode("utf-8")
    for attempt in range(3):
        request = urllib.request.Request(
            url,
            data=data,
            method="POST",
            headers={"content-type": "application/json", "x-processing-secret": settings.webhook_secret},
        )
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                return 200 <= response.status < 300
        except urllib.error.HTTPError as error:
            body = error.read().decode("utf-8", "replace")[:300]
            print(f"[webhook] {path} -> HTTP {error.code} {body}", file=sys.stderr)
            if error.code < 500:
                return False  # 4xx (e.g. transition invalid) will not improve with retries
        except (urllib.error.URLError, TimeoutError) as error:
            print(f"[webhook] {path} -> {error}", file=sys.stderr)
        time.sleep(2 ** attempt)
    return False


def start(settings: Settings, video_id: str) -> bool:
    return _post(settings, f"/api/internal/videos/{video_id}/processing/start", {})


def complete(settings: Settings, video_id: str, duration_sec: float | None) -> bool:
    payload = {"durationSec": round(duration_sec, 2)} if duration_sec else {}
    return _post(settings, f"/api/internal/videos/{video_id}/processing/complete", payload)


def fail(settings: Settings, video_id: str, code: str, message: str) -> bool:
    return _post(settings, f"/api/internal/videos/{video_id}/processing/fail", {"errorCode": code, "errorMessage": message[:500]})
