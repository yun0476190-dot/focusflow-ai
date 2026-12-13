# FocusFlow AI - one container: Express API + built React SPA + subtitle-only AI pipeline.
# Used by render.yaml (Render free web service); works on any Docker host.
#
# faster-whisper (~1 GB with models), yt-dlp and ffmpeg are deliberately not installed: they
# do not fit a free instance. A video without an attached .srt / .vtt subtitle is sent to
# Gemini for its transcript instead (STT_Whisper/src/gemini_transcribe.py, needs only
# requests and GEMINI_API_KEY). For Whisper, deploy on a server (see README, "部署").

FROM node:24-bookworm-slim AS frontend
WORKDIR /app/frontend/focus-flow
COPY frontend/focus-flow/package.json frontend/focus-flow/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/focus-flow/ ./
# VITE_API_BASE_URL stays empty: the SPA calls /api on the same origin.
RUN npm run build

FROM node:24-bookworm-slim
ENV NODE_ENV=production
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

COPY backend/package.json backend/package-lock.json backend/
RUN cd backend && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

# The backend picks up STT_Whisper/.venv/bin/python automatically.
RUN python3 -m venv STT_Whisper/.venv \
 && STT_Whisper/.venv/bin/pip install --no-cache-dir "pymongo>=4.6,<5" "requests>=2.31"

COPY backend/ backend/
COPY STT_Whisper/src/ STT_Whisper/src/
COPY --from=frontend /app/frontend/focus-flow/dist/ frontend/focus-flow/dist/

RUN mkdir -p backend/uploads STT_Whisper/work \
 && chown -R node:node backend/uploads STT_Whisper/work
USER node

# Render sets PORT (10000); elsewhere pass -e PORT=... or keep 4000.
EXPOSE 4000
CMD ["node", "backend/src/server.js"]
