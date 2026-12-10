'use strict';

/**
 * CSV for spreadsheet programs: UTF-8 with BOM (so Excel shows Chinese), CRLF line endings,
 * RFC 4180 quoting. Cells starting with = + - @ (or tab/CR) are prefixed with ' so student
 * text such as "=HYPERLINK(...)" is shown as text instead of running as a formula.
 */
function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

/** Sends a CSV download; the filename may contain Chinese (RFC 5987 filename*). */
function sendCsv(res, filename, csv) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(csv);
}

module.exports = { csvCell, toCsv, sendCsv };
