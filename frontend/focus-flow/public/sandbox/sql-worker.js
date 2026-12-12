/*
 * FocusFlow code practice: SQLite in the student's browser (sql.js, WebAssembly).
 * One database per worker. Messages: { id, action: 'open', setup } (fresh database from the
 * course's sample script), { id, action: 'run', sql }. Replies: { id, ok, ... } / { id, ok: false, error }.
 * The page terminates this worker when a query runs too long and starts a new one.
 */
/* global initSqlJs */
importScripts('./sqljs/sql-wasm.js');

var MAX_ROWS = 200;
var MAX_CELL = 1000;
var ready = initSqlJs({
  locateFile: function (file) {
    return './sqljs/' + file;
  },
});
var db = null;

function cell(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array) return '<BLOB ' + value.length + ' bytes>';
  if (typeof value === 'string' && value.length > MAX_CELL) return value.slice(0, MAX_CELL) + '…';
  return value;
}

/* The result a student expects to see: the last statement that returned columns. */
function shape(results) {
  var withColumns = results.filter(function (result) {
    return result.columns && result.columns.length;
  });
  var last = withColumns[withColumns.length - 1];
  if (!last) return { columns: [], rows: [], rowCount: 0, truncated: false, changes: db.getRowsModified() };
  return {
    columns: last.columns,
    rows: last.values.slice(0, MAX_ROWS).map(function (row) {
      return row.map(cell);
    }),
    rowCount: last.values.length,
    truncated: last.values.length > MAX_ROWS,
    changes: null,
  };
}

self.onmessage = function (event) {
  var data = event.data;
  ready
    .then(function (SQL) {
      if (data.action === 'open') {
        if (db) db.close();
        db = new SQL.Database();
        // A runaway query fails with "out of memory" instead of freezing the tab.
        db.exec('PRAGMA hard_heap_limit = 268435456; PRAGMA foreign_keys = ON;');
        if (data.setup) db.exec(data.setup);
        self.postMessage({ id: data.id, ok: true });
        return;
      }
      if (data.action === 'run') {
        if (!db) throw new Error('資料庫尚未建立');
        var started = performance.now();
        var result = shape(db.exec(data.sql));
        result.id = data.id;
        result.ok = true;
        result.ms = Math.round(performance.now() - started);
        self.postMessage(result);
        return;
      }
      throw new Error('unknown action: ' + data.action);
    })
    .catch(function (error) {
      self.postMessage({ id: data.id, ok: false, error: String((error && error.message) || error) });
    });
};
