'use strict';

const { env } = require('../config/env');
const logger = require('../utils/logger');

/**
 * In-process FIFO with bounded concurrency (VIDEO_PROCESSING_CONCURRENCY). Faster-Whisper
 * on CPU is heavy, so by default one video is transcribed at a time.
 */
const pending = [];
const running = new Map();
const queuedKeys = new Set();

function snapshot() {
  return {
    concurrency: env.stt.concurrency,
    running: [...running.keys()],
    pending: pending.map((job) => job.key),
  };
}

function pump() {
  while (running.size < Math.max(1, env.stt.concurrency) && pending.length) {
    const job = pending.shift();
    queuedKeys.delete(job.key);
    const promise = Promise.resolve()
      .then(job.run)
      .catch((error) => logger.error('processing_job_failed', { key: job.key, error: error.message }))
      .finally(() => {
        running.delete(job.key);
        pump();
      });
    running.set(job.key, promise);
  }
}

/** Enqueues a job unless the same key is already queued or running. Returns false if skipped. */
function enqueue(key, run) {
  if (queuedKeys.has(key) || running.has(key)) return false;
  queuedKeys.add(key);
  pending.push({ key, run });
  setImmediate(pump);
  return true;
}

/** Test helper: resolves once the queue is idle. */
async function drain() {
  while (pending.length || running.size) {
    await Promise.all([...running.values()]);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

module.exports = { enqueue, snapshot, drain };
