'use strict';

const mongoose = require('mongoose');
const { ROLES, LINE_CONVERSATION_STATES } = require('../constants/enums');

const { Schema } = mongoose;

const avatarMetaSchema = new Schema(
  {
    mimeType: { type: String, required: true, enum: ['image/jpeg', 'image/png', 'image/webp'] },
    updatedAt: { type: Date, required: true },
  },
  { _id: false },
);

const passwordResetSchema = new Schema(
  {
    codeHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    requestedAt: { type: Date, required: true },
  },
  { _id: false },
);

const lineHistorySchema = new Schema(
  {
    role: { type: String, enum: ['user', 'model'], required: true },
    content: { type: String, required: true },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true, unique: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: Object.values(ROLES), default: ROLES.STUDENT },
    isActive: { type: Boolean, default: true },
    avatar: { type: avatarMetaSchema, default: null },
    // Absent (not null) when unbound so the sparse unique index ignores it.
    lineUserId: { type: String, trim: true, unique: true, sparse: true },
    lineBindAt: { type: Date, default: null },
    activeCourseId: { type: Schema.Types.ObjectId, ref: 'Course', default: null },
    lineConversationState: {
      type: String,
      enum: Object.values(LINE_CONVERSATION_STATES),
      default: LINE_CONVERSATION_STATES.IDLE,
    },
    lineConversationHistory: { type: [lineHistorySchema], default: [] },
    passwordReset: { type: passwordResetSchema, default: null },
    // Signed into every token as `ver`; raising it signs out every device (auth.service).
    tokenVersion: { type: Number, default: 0, min: 0 },
    // Students only: null = site default, -1 = unlimited, n > 0 = custom daily limit.
    dailyAskLimitOverride: { type: Number, default: null, min: -1 },
    // Students only, assigned lazily on first use (friend.service). Absent when unset so the sparse unique index ignores it.
    friendCode: { type: String, trim: true, uppercase: true, unique: true, sparse: true },
  },
  { timestamps: true },
);

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
