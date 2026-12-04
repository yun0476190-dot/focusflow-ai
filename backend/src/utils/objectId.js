'use strict';

const mongoose = require('mongoose');
const { badRequest } = require('./appError');

function isObjectId(value) {
  return typeof value === 'string' ? /^[a-f\d]{24}$/i.test(value) : value instanceof mongoose.Types.ObjectId;
}

function assertObjectId(value, field = 'id') {
  if (!isObjectId(value)) {
    throw badRequest('INVALID_ID', `${field} 格式不正確`);
  }
  return new mongoose.Types.ObjectId(String(value));
}

function toIdString(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (value._id) return String(value._id);
  return String(value);
}

function sameId(a, b) {
  const left = toIdString(a);
  const right = toIdString(b);
  return Boolean(left) && left === right;
}

module.exports = { isObjectId, assertObjectId, toIdString, sameId };
