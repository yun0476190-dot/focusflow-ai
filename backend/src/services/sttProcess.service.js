'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { env } = require('../config/env');
const runtimeState = require('./runtimeState');
const logger = require('../utils/logger');

const MAX_LOG_TAIL = 4000;

/** Prefers the pipeline's own virtualenv, then STT_PYTHON_PATH, then the system python. */
function resolvePythonExecutable() {
  if (env.stt.pythonPath) return env.stt.pythonPath;
  const candidates = [
    path.join(env.stt.workDir, '.venv', 'Scripts', 'python.exe'),
    path.join(env.stt.workDir, '.venv', 'bin', 'python'),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (found) return found;
  return process.platform === 'win32' ? 'python' : 'python3';
}

function buildPipelineEnv() {
  const { backendUrl, mongoUri } = runtimeState.get();
  return {
    ...process.env,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    BACKEND_URL: backendUrl || env.backendInternalUrl,
    PROCESSING_WEBHOOK_SECRET: env.stt.processingWebhookSecret,
    MONGODB_URI: mongoUri || env.mongodbUri,
    MONGODB_DB_NAME: env.mongodbDbName,
    VIDEO_SEGMENT_COLLECTION: env.collections.segmentText,
    EMBEDDING_PROVIDER: env.embedding.provider,
    EMBEDDING_MODEL: env.embedding.model,
    EMBEDDING_DIMENSION: String(env.embedding.dimension),
    EMBEDDING_INSTRUCTION_VERSION: env.embedding.instructionVersion,
    EMBEDDING_NORMALIZATION_VERSION: env.embedding.normalizationVersion,
    EMBEDDING_CONTRACT_VERSION: env.embedding.contractVersion,
    EMBEDDING_GENERATION_VERSION: env.embedding.generationVersion,
    GEMINI_API_KEY: env.geminiApiKey,
  };
}

function describeExit(code, signal) {
  if (signal) return `pipeline 被訊號 ${signal} 終止`;
  if (code === 0) return 'pipeline 正常結束';
  if (code === 2) return 'pipeline 參數錯誤';
  if (code === 3) return '語音辨識無法使用（請設定 GEMINI_API_KEY，或安裝 faster-whisper 與 ffmpeg，或附上字幕檔）';
  return `pipeline 以代碼 ${code} 結束`;
}

/**
 * Runs `python <script> <args>` and resolves with { code, signal, stdoutTail, stderrTail }.
 * Never rejects for a non-zero exit - the caller decides how to mark the video.
 */
function runPipeline(scriptPath, args, { timeoutMs = 6 * 60 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    const python = resolvePythonExecutable();
    let stdoutTail = '';
    let stderrTail = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve({ ...result, stdoutTail, stderrTail });
    };
    let child;
    try {
      child = spawn(python, [scriptPath, ...args], {
        cwd: env.stt.workDir,
        env: buildPipelineEnv(),
        windowsHide: true,
      });
    } catch (error) {
      finish({ code: null, signal: null, spawnError: error.message });
      return;
    }
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdoutTail = (stdoutTail + chunk.toString('utf8')).slice(-MAX_LOG_TAIL);
    });
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-MAX_LOG_TAIL);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      logger.error('pipeline_spawn_failed', { python, error: error.message });
      finish({ code: null, signal: null, spawnError: error.message });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      finish({ code, signal });
    });
  });
}

function pythonEnvironmentStatus() {
  const python = resolvePythonExecutable();
  const isPath = python.includes(path.sep) || python.includes('/');
  return {
    python,
    pythonFound: isPath ? fs.existsSync(python) : null,
    scriptFound: fs.existsSync(env.stt.scriptPath),
    autoProcess: env.stt.autoProcess,
    webhookSecretConfigured: Boolean(env.stt.processingWebhookSecret),
  };
}

module.exports = { runPipeline, resolvePythonExecutable, describeExit, pythonEnvironmentStatus, buildPipelineEnv };
