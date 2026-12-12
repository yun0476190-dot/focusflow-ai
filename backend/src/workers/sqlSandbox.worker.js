'use strict';

/**
 * One sandbox run (see services/sqlSandbox.service.js): a fresh in-memory SQLite database
 * compiled to WebAssembly (sql.js). It has no file system, network or extensions; the parent
 * terminates this thread on timeout. Runs the course's setup script, then each query in order
 * on the same database, and posts { setupError, runs, tables } back once.
 */
const { parentPort, workerData } = require('node:worker_threads');
const initSqlJs = require('sql.js');

const { setup, queries = [], inspect = false, maxRows, maxCell, maxTables, heapLimit } = workerData;

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

function cell(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array) return `<BLOB ${value.length} bytes>`;
  if (typeof value === 'string' && value.length > maxCell) return `${value.slice(0, maxCell)}…`;
  return value;
}

/** The result a student expects to see: the last statement that returned columns. */
function shape(results, db) {
  const last = results.filter((result) => result.columns?.length).pop();
  if (!last) return { columns: [], rows: [], rowCount: 0, truncated: false, changes: db.getRowsModified() };
  return {
    columns: last.columns,
    rows: last.values.slice(0, maxRows).map((row) => row.map(cell)),
    rowCount: last.values.length,
    truncated: last.values.length > maxRows,
    changes: null,
  };
}

function describeTables(db) {
  const [list] = db.exec(
    "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, rowid",
  );
  return (list?.values || []).slice(0, maxTables).map(([name, type]) => {
    const [info] = db.exec(`PRAGMA table_info(${quoteIdent(name)})`);
    const [count] = db.exec(`SELECT COUNT(*) FROM ${quoteIdent(name)}`);
    return {
      name,
      kind: type,
      columns: (info?.values || []).map(([, column, columnType, , , pk]) => ({ name: column, type: columnType || '', pk: pk > 0 })),
      rowCount: count?.values?.[0]?.[0] ?? 0,
    };
  });
}

(async () => {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  const out = { setupError: null, runs: [], tables: null };
  try {
    // Foreign keys are enforced, as students expect from the lectures (SQLite has them off).
    // SQLite's own allocator cap (SQL can only lower it): a huge string or table fails with
    // "out of memory" instead of growing this process.
    db.exec(`PRAGMA hard_heap_limit = ${heapLimit}; PRAGMA foreign_keys = ON;`);
    if (setup) db.exec(setup);
  } catch (error) {
    out.setupError = error.message;
    parentPort.postMessage(out);
    return;
  }
  if (inspect) out.tables = describeTables(db);
  for (const query of queries) {
    try {
      out.runs.push({ ok: true, ...shape(db.exec(query), db) });
    } catch (error) {
      out.runs.push({ ok: false, error: error.message });
    }
  }
  db.close();
  parentPort.postMessage(out);
})().catch((error) => parentPort.postMessage({ fatal: error.message }));
