'use strict';

const mongoose = require('mongoose');
const { badRequest } = require('./appError');

/** Opaque keyset-pagination cursor over (date, _id) descending. */
function encodeCursor(date, id) {
  return Buffer.from(JSON.stringify({ d: new Date(date).toISOString(), i: String(id) })).toString('base64url');
}

function decodeCursor(token, code = 'INVALID_PAGE_TOKEN') {
  if (!token) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(token), 'base64url').toString('utf8'));
    const date = new Date(parsed.d);
    if (Number.isNaN(date.getTime()) || !/^[a-f\d]{24}$/i.test(parsed.i)) throw new Error('bad');
    return { date, id: new mongoose.Types.ObjectId(parsed.i) };
  } catch {
    throw badRequest(code, '分頁參數格式不正確');
  }
}

/** Mongo filter for "older than cursor" on a (field desc, _id desc) sort. */
function beforeCursorFilter(cursor, field) {
  if (!cursor) return {};
  return {
    $or: [{ [field]: { $lt: cursor.date } }, { [field]: cursor.date, _id: { $lt: cursor.id } }],
  };
}

function clampLimit(value, fallback = 20, max = 50) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

module.exports = { encodeCursor, decodeCursor, beforeCursorFilter, clampLimit };
