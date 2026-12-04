'use strict';

const mongoose = require('mongoose');

const lineBindTokenSchema = new mongoose.Schema({
  token: { type: String, required: true, unique: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', default: null },
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true },
});

// TTL: MongoDB removes expired tokens; the service also checks expiresAt on use.
lineBindTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.models.LineBindToken || mongoose.model('LineBindToken', lineBindTokenSchema, 'line_bind_tokens');
