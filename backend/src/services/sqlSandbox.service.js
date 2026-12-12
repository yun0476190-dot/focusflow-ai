'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { AppError, badRequest } = require('../utils/appError');
const logger = require('../utils/logger');

/**
 * Server-side SQL sandbox: each run is a worker thread with a fresh in-memory SQLite database
 * (sql.js, WebAssembly) - no file system, network or extensions - terminated on timeout.
 * Used to check a course's sample database script and to execute the SQL in AI answers.
 * Students' own queries run in their browser instead (frontend public/sandbox/sql-worker.js).
 */

const WORKER = path.join(__dirname, '..', 'workers', 'sqlSandbox.worker.js');
const LIMITS = Object.freeze({
  setupLength: 100_000,
  queryLength: 5_000,
  queriesPerRun: 5,
  timeoutMs: 4_000,
  maxRows: 50,
  maxCell: 300,
  maxTables: 40,
  concurrency: 2,
  heapBytes: 48 * 1024 * 1024,
});

/** Statements that reach outside the database (a no-op in sql.js, refused anyway). */
const BLOCKED = [
  [/\battach\b/i, 'ATTACH'],
  [/\bdetach\b/i, 'DETACH'],
  [/\bload_extension\b/i, 'load_extension'],
  [/\bvacuum\s+into\b/i, 'VACUUM INTO'],
];

/** Name of the first blocked statement in `sql` (comments and string literals ignored), or null. */
function blockedStatement(sql) {
  const code = String(sql || '')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
  for (const [pattern, name] of BLOCKED) if (pattern.test(code)) return name;
  return null;
}

let active = 0;

/**
 * Runs `setup` and then `queries` (in order, same database). Returns
 * { setupError, runs: [{ ok, columns, rows, rowCount, truncated, changes, error }], tables, timedOut }.
 */
function execute({ setup = '', queries = [], inspect = false, timeoutMs = LIMITS.timeoutMs }) {
  if (active >= LIMITS.concurrency) {
    return Promise.reject(new AppError(429, 'SANDBOX_BUSY', '目前執行程式的人比較多，請稍後再試'));
  }
  active += 1;
  return new Promise((resolve, reject) => {
    let settled = false;
    const worker = new Worker(WORKER, {
      workerData: { setup, queries, inspect, maxRows: LIMITS.maxRows, maxCell: LIMITS.maxCell, maxTables: LIMITS.maxTables, heapLimit: LIMITS.heapBytes },
      resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
    });
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      active -= 1;
      worker.terminate().catch(() => {});
      fn(value);
    };
    const timer = setTimeout(() => finish(resolve, { setupError: null, runs: [], tables: null, timedOut: true }), timeoutMs);
    worker.once('message', (message) => {
      if (message?.fatal) finish(reject, new AppError(503, 'SANDBOX_UNAVAILABLE', `SQL 執行環境無法啟動：${message.fatal}`));
      else finish(resolve, { ...message, timedOut: false });
    });
    worker.once('error', (error) => {
      logger.warn('sql_sandbox_worker_error', { error: error.message });
      finish(resolve, { setupError: null, runs: [], tables: null, timedOut: false, crashed: error.message });
    });
    worker.once('exit', (code) => {
      if (!settled) finish(resolve, { setupError: null, runs: [], tables: null, timedOut: false, crashed: `exit ${code}` });
    });
  });
}

/**
 * Checks a course's sample database script and describes what it creates. Throws 400
 * SANDBOX_SETUP_FAILED (with SQLite's message) when it does not run.
 */
async function inspectSetup(setup) {
  const script = String(setup ?? '');
  if (script.length > LIMITS.setupLength) throw badRequest('VALIDATION_ERROR', `範例資料庫的 SQL 不可超過 ${LIMITS.setupLength / 1000}K 字`);
  const blocked = blockedStatement(script);
  if (blocked) throw badRequest('SANDBOX_SETUP_FAILED', `範例資料庫不能使用 ${blocked}`);
  const result = await execute({ setup: script, inspect: true });
  if (result.timedOut) throw badRequest('SANDBOX_SETUP_FAILED', `範例資料庫的 SQL 執行超過 ${LIMITS.timeoutMs / 1000} 秒`);
  if (result.crashed) throw badRequest('SANDBOX_SETUP_FAILED', '範例資料庫的 SQL 用掉太多記憶體');
  if (result.setupError) throw badRequest('SANDBOX_SETUP_FAILED', `範例資料庫的 SQL 執行失敗：${result.setupError}`);
  return { tables: result.tables || [] };
}

/**
 * Runs queries against a fresh copy of the sample database. Never throws for a bad query:
 * each run reports ok/error, so a caller can show or repair it.
 */
async function runQueries(setup, queries, { timeoutMs = LIMITS.timeoutMs } = {}) {
  const list = queries.slice(0, LIMITS.queriesPerRun);
  const runs = list.map((query) => {
    if (query.length > LIMITS.queryLength) return { ok: false, error: `SQL 太長（上限 ${LIMITS.queryLength} 字）` };
    const blocked = blockedStatement(query);
    return blocked ? { ok: false, error: `沙盒不允許 ${blocked}` } : null;
  });
  const pending = list.filter((_, i) => !runs[i]);
  if (pending.length) {
    const result = await execute({ setup, queries: pending, timeoutMs });
    let next = 0;
    for (let i = 0; i < list.length; i += 1) {
      if (runs[i]) continue;
      if (result.timedOut) runs[i] = { ok: false, error: `執行超過 ${timeoutMs / 1000} 秒，已中止`, timedOut: true };
      else if (result.crashed) runs[i] = { ok: false, error: '執行時用掉太多記憶體，已中止' };
      else if (result.setupError) runs[i] = { ok: false, error: `範例資料庫無法建立：${result.setupError}` };
      else runs[i] = result.runs[next] || { ok: false, error: '沒有執行結果' };
      next += 1;
    }
  }
  return runs;
}

module.exports = { inspectSetup, runQueries, blockedStatement, SANDBOX_LIMITS: LIMITS };
