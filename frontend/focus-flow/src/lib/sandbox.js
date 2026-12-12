import { api } from './api.js';

/**
 * Code practice in the browser: SQLite and Python run in Web Workers (public/sandbox/), so a
 * student's code never touches the server and a runaway loop only costs a worker, which is
 * terminated and started again.
 */

export const SQL_TIMEOUT_MS = 5000;
export const PYTHON_TIMEOUT_MS = 10000;
/** First Python run downloads and starts the runtime (about 12 MB, cached afterwards). */
export const PYTHON_BOOT_TIMEOUT_MS = 120000;

/** 'sql' | 'python' | null for a code block's language tag. */
export function normalizeLanguage(lang) {
  const value = String(lang || '').trim().toLowerCase();
  if (value === 'sql' || value === 'sqlite') return 'sql';
  if (value === 'python' || value === 'py' || value === 'python3') return 'python';
  return null;
}

/** Same code ignoring surrounding and repeated whitespace (server runs vs. rendered blocks). */
export function sameCode(a, b) {
  const squash = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  return squash(a) === squash(b);
}

/** A short hint for errors students often meet in the browser sandbox. */
export function errorHint(language, error) {
  const text = String(error || '');
  if (language === 'python') {
    if (/EOFError/.test(text)) return '網頁執行不支援 input()，請直接在程式裡指定變數的值。';
    if (/ModuleNotFoundError/.test(text)) return '這裡只有 Python 標準函式庫，沒有 numpy、pandas 等第三方套件。';
  }
  if (language === 'sql') {
    if (/no such table/i.test(text)) return '資料表名稱不存在，請對照左邊列出的資料表。';
    if (/no such column/i.test(text)) return '欄位名稱不存在，請對照資料表的欄位。';
  }
  return null;
}

export class TimeoutError extends Error {}

/** Request/response over postMessage, with a deadline per call that kills the worker. */
class WorkerClient {
  constructor(url, options) {
    this.url = url;
    this.options = options;
    this.worker = null;
    this.seq = 0;
    this.pending = new Map();
    this.generation = 0;
  }

  start() {
    if (this.worker) return this.worker;
    const worker = new Worker(this.url, this.options);
    worker.onmessage = ({ data }) => {
      const call = this.pending.get(data.id);
      if (!call) return;
      this.pending.delete(data.id);
      clearTimeout(call.timer);
      call.resolve(data);
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      this.reset(new Error(event.message || '程式執行環境載入失敗'));
    };
    this.worker = worker;
    this.generation += 1;
    return worker;
  }

  call(message, timeoutMs) {
    const worker = this.start();
    const id = (this.seq += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.reset(new Error('已中止'));
        reject(new TimeoutError(`執行超過 ${Math.round(timeoutMs / 1000)} 秒，已中止`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage({ ...message, id });
    });
  }

  reset(reason = new Error('已中止')) {
    this.worker?.terminate();
    this.worker = null;
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(reason);
    }
    this.pending.clear();
  }
}

const sandboxUrl = (file) => new URL(`/sandbox/${file}`, window.location.origin).href;

// --- SQL ------------------------------------------------------------------------------------

const settings = new Map();
/** The course's practice settings (sample database script and schema), fetched once. */
export function loadSandbox(courseId) {
  if (!settings.has(courseId)) {
    const promise = api.courses.sandbox(courseId).catch((error) => {
      settings.delete(courseId);
      throw error;
    });
    settings.set(courseId, promise);
  }
  return settings.get(courseId);
}

const sqlClients = new Map();
function sqlClient(courseId) {
  if (!sqlClients.has(courseId)) sqlClients.set(courseId, { client: new WorkerClient(sandboxUrl('sql-worker.js')), openedIn: 0 });
  return sqlClients.get(courseId);
}

async function ensureDatabase(courseId) {
  const entry = sqlClient(courseId);
  const { client } = entry;
  client.start();
  if (entry.openedIn === client.generation) return entry;
  const { sqlSetup } = await loadSandbox(courseId);
  const opened = await client.call({ action: 'open', setup: sqlSetup || '' }, SQL_TIMEOUT_MS * 2);
  if (!opened.ok) throw new Error(`範例資料庫建立失敗：${opened.error}`);
  entry.openedIn = client.generation;
  return entry;
}

/** Runs SQL on the student's own copy of the sample database (changes stay until reset). */
export async function runSql(courseId, sql) {
  try {
    const { client } = await ensureDatabase(courseId);
    return await client.call({ action: 'run', sql }, SQL_TIMEOUT_MS);
  } catch (error) {
    return { ok: false, error: error.message, timedOut: error instanceof TimeoutError };
  }
}

/** Drops the cached settings and database (after the teacher changed them). */
export function forgetSandbox(courseId) {
  settings.delete(courseId);
  resetSql(courseId);
}

/** Throws the student's changes away: the next run starts from the sample script again. */
export function resetSql(courseId) {
  sqlClients.get(courseId)?.client.reset();
}

// --- Python ---------------------------------------------------------------------------------

let python = null;
let pythonReady = false;
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn(pythonState()));

/** 'idle' (not downloaded yet) | 'ready'. */
export function pythonState() {
  return pythonReady ? 'ready' : 'idle';
}
export function onPythonState(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function runPython(code) {
  if (!python) python = new WorkerClient(sandboxUrl('py-worker.mjs'), { type: 'module' });
  try {
    if (!pythonReady || !python.worker) {
      const booted = await python.call({ action: 'boot' }, PYTHON_BOOT_TIMEOUT_MS);
      if (!booted.ok) throw new Error(`Python 執行環境載入失敗：${booted.error}`);
      pythonReady = true;
      notify();
    }
    return await python.call({ action: 'run', code }, PYTHON_TIMEOUT_MS);
  } catch (error) {
    if (error instanceof TimeoutError) {
      // The worker was terminated: the next run starts Python again (from the browser cache).
      pythonReady = false;
      notify();
    }
    return { ok: false, output: [], error: error.message, timedOut: error instanceof TimeoutError };
  }
}

/** Runs a code block: language from normalizeLanguage. */
export function runCode(courseId, language, code) {
  if (language === 'sql') return runSql(courseId, code);
  if (language === 'python') return runPython(code);
  return Promise.resolve({ ok: false, error: '不支援這種程式語言' });
}
