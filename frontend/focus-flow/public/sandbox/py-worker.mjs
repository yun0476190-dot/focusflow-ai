/*
 * FocusFlow code practice: Python in the student's browser (Pyodide, WebAssembly; standard
 * library only). Messages: { id, action: 'boot' } and { id, action: 'run', code }. Every run
 * gets fresh globals. The page terminates this worker when a run takes too long.
 */
import { loadPyodide } from './pyodide/pyodide.mjs';

const MAX_OUTPUT = 20000;
let booting = null;

function boot() {
  if (!booting) booting = loadPyodide({ indexURL: new URL('./pyodide/', import.meta.url).href });
  return booting;
}

/* Keeps the student's frames of a traceback (not Pyodide's own). */
function cleanTraceback(message) {
  const lines = String(message || '').split('\n');
  if (lines[0] !== 'Traceback (most recent call last):') return message;
  const kept = [lines[0]];
  let keep = false;
  for (const line of lines.slice(1)) {
    if (/^ {2}File "/.test(line)) keep = line.includes('"<練習>"');
    else if (!/^ {2}/.test(line)) keep = true;
    if (keep) kept.push(line);
  }
  return kept.join('\n');
}

self.onmessage = async ({ data }) => {
  const { id } = data;
  if (data.action === 'boot') {
    try {
      await boot();
      self.postMessage({ id, ok: true });
    } catch (error) {
      self.postMessage({ id, ok: false, error: String(error?.message || error) });
    }
    return;
  }
  const output = [];
  let size = 0;
  let clipped = false;
  const writer = (stream) => (text) => {
    if (size > MAX_OUTPUT) {
      clipped = true;
      return;
    }
    size += text.length + 1;
    output.push({ stream, text });
  };
  let py;
  try {
    py = await boot();
  } catch (error) {
    self.postMessage({ id, ok: false, output, error: `Python 執行環境載入失敗：${error?.message || error}` });
    return;
  }
  py.setStdout({ batched: writer('stdout') });
  py.setStderr({ batched: writer('stderr') });
  // input() reads end-of-file: there is no keyboard in a worker.
  py.setStdin({ stdin: () => undefined });
  const globals = py.globals.get('dict')();
  const started = performance.now();
  try {
    const value = await py.runPythonAsync(data.code, { globals, filename: '<練習>' });
    let shown = null;
    if (value !== undefined && value !== null) {
      shown = typeof value === 'string' ? `'${value}'` : String(value);
      value?.destroy?.();
    }
    self.postMessage({ id, ok: true, output, value: shown, clipped, ms: Math.round(performance.now() - started) });
  } catch (error) {
    self.postMessage({ id, ok: false, output, clipped, error: cleanTraceback(error?.message || String(error)), ms: Math.round(performance.now() - started) });
  } finally {
    globals.destroy();
  }
};
