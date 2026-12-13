'use strict';

const mongoose = require('mongoose');

const { Schema } = mongoose;

/** One submitted try at a quiz. Students may retake a quiz; every try is kept. */
const quizAttemptSchema = new Schema(
  {
    quizId: { type: Schema.Types.ObjectId, ref: 'Quiz', required: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    answers: {
      type: [
        new Schema(
          {
            questionId: { type: Schema.Types.ObjectId, required: true },
            choice: { type: Number, required: true, min: 0 },
            correct: { type: Boolean, required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    score: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 1 },
  },
  { timestamps: true, collection: 'quiz_attempts' },
);

quizAttemptSchema.index({ quizId: 1, studentId: 1, createdAt: -1 });
quizAttemptSchema.index({ courseId: 1, studentId: 1 });

module.exports = mongoose.models.QuizAttempt || mongoose.model('QuizAttempt', quizAttemptSchema);
