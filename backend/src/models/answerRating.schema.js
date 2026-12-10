'use strict';

const mongoose = require('mongoose');
const { ANSWER_RATINGS } = require('../constants/enums');

/**
 * A student's 👍 / 👎 on one AI answer. Stored on the chat message (what the student sees)
 * and copied onto the question record (what teachers and statistics read).
 */
const answerRatingSchema = new mongoose.Schema(
  {
    value: { type: String, enum: Object.values(ANSWER_RATINGS), required: true },
    comment: { type: String, trim: true, maxlength: 300, default: '' },
    ratedAt: { type: Date, required: true },
  },
  { _id: false },
);

module.exports = { answerRatingSchema, MAX_RATING_COMMENT: 300 };
