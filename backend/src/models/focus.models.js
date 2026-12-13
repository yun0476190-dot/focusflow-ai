'use strict';
const mongoose = require('mongoose');
const { Schema, model, models } = mongoose;
const userId = { type: Schema.Types.ObjectId, ref: 'User', required: true };

const session = new Schema({
  userId,
  label: { type: String, default: '', maxlength: 60 },
  minutes: { type: Number, required: true, min: 1, max: 120 },
  startedAt: { type: Date, required: true },
  endedAt: { type: Date, default: null },
  status: { type: String, enum: ['active', 'completed', 'abandoned'], default: 'active' },
});
// 每人同時只能有一個進行中的計時（擋連點、多分頁）
session.index({ userId: 1 }, { unique: true, partialFilterExpression: { status: 'active' } });

const checkIn = new Schema({ userId, day: { type: String, required: true } }, { timestamps: true });
checkIn.index({ userId: 1, day: 1 }, { unique: true });

const setting = new Schema({ userId: { ...userId, unique: true }, nagEnabled: { type: Boolean, default: true } });

module.exports = {
  FocusSession: models.FocusSession || model('FocusSession', session),
  CheckIn: models.CheckIn || model('CheckIn', checkIn),
  FocusSetting: models.FocusSetting || model('FocusSetting', setting),
};
