'use strict';

const mongoose = require('mongoose');
const { TEACHER_QUESTION_STATUSES, ANSWER_SOURCES } = require('../constants/enums');

const { Schema } = mongoose;

/**
 * A question for the teacher ("問老師"): either forwarded from an AI answer (messageId /
 * questionId, usually one the AI could not answer) or asked directly on the course page, which
 * works even when the student's daily AI questions are used up. The teacher replies; the reply
 * can become a certified FAQ answer.
 */
const teacherQuestionSchema = new Schema(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'Course', required: true },
    studentId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    question: { type: String, required: true, trim: true, maxlength: 2000 },
    aiAnswer: { type: String, trim: true, default: '' },
    aiAnswerSource: { type: String, enum: [...Object.values(ANSWER_SOURCES), null], default: null },
    aiAnswered: { type: Boolean, default: false },
    questionId: { type: Schema.Types.ObjectId, ref: 'Question', default: null },
    conversationId: { type: Schema.Types.ObjectId, ref: 'Conversation', default: null },
    messageId: { type: Schema.Types.ObjectId, ref: 'Message', default: null },
    note: { type: String, trim: true, default: '', maxlength: 500 },
    // Direct questions can point at the lecture the student was watching (title kept as asked).
    videoId: { type: Schema.Types.ObjectId, ref: 'Video', default: null },
    videoTitle: { type: String, trim: true, default: '' },
    atSec: { type: Number, min: 0, default: null },
    // Hidden from the teacher; the record itself still names the student (admins see it).
    anonymous: { type: Boolean, default: false },
    status: { type: String, enum: Object.values(TEACHER_QUESTION_STATUSES), default: TEACHER_QUESTION_STATUSES.OPEN },
    answer: { type: String, trim: true, default: '', maxlength: 4000 },
    answeredBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    answeredAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
    faqId: { type: Schema.Types.ObjectId, ref: 'Faq', default: null },
  },
  { timestamps: true, collection: 'teacher_questions' },
);

teacherQuestionSchema.index({ courseId: 1, status: 1, createdAt: -1 });
teacherQuestionSchema.index({ studentId: 1, createdAt: -1 });
teacherQuestionSchema.index({ messageId: 1 }, { unique: true, partialFilterExpression: { messageId: { $type: 'objectId' } } });
teacherQuestionSchema.index({ questionId: 1 }, { unique: true, partialFilterExpression: { questionId: { $type: 'objectId' } } });

module.exports = mongoose.models.TeacherQuestion || mongoose.model('TeacherQuestion', teacherQuestionSchema);
