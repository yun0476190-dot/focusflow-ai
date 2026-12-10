'use strict';

const Question = require('../models/question.model');
const Message = require('../models/message.model');
const Faq = require('../models/faq.model');
const User = require('../models/user.model');
const { ANSWER_RATINGS } = require('../constants/enums');
const { badRequest } = require('../utils/appError');
const { normalizeQuestion } = require('../utils/textEncoding');
const { loadCourse, assertCanManageCourse } = require('./courseAccess.service');

/**
 * Teacher view of how students rated AI answers in one course. Each item carries what the
 * teacher needs to act: the cited segments (to correct the transcript) and the FAQ entry
 * that would keep serving the same answer (to drop it).
 */
async function listCourseRatings(user, courseId, { value, limit } = {}) {
  const course = await loadCourse(courseId);
  assertCanManageCourse(user, course);
  if (value && !Object.values(ANSWER_RATINGS).includes(value)) throw badRequest('VALIDATION_ERROR', '評價篩選只能是 up 或 down');
  const pageSize = Math.min(Math.max(Number(limit) || 50, 1), 200);

  const [counts] = await Question.aggregate([
    { $match: { courseId: course._id, 'rating.value': { $type: 'string' } } },
    {
      $group: {
        _id: null,
        up: { $sum: { $cond: [{ $eq: ['$rating.value', ANSWER_RATINGS.UP] }, 1, 0] } },
        down: { $sum: { $cond: [{ $eq: ['$rating.value', ANSWER_RATINGS.DOWN] }, 1, 0] } },
      },
    },
  ]);
  const filter = { courseId: course._id, 'rating.value': value || { $type: 'string' } };
  const docs = await Question.find(filter)
    .sort({ 'rating.ratedAt': -1, _id: -1 })
    .limit(pageSize)
    .select('userId question answer status runtime rating askedAt')
    .lean();

  const ids = docs.map((d) => String(d._id));
  const [students, messages, faqs] = await Promise.all([
    User.find({ _id: { $in: docs.map((d) => d.userId) } }).select('name email').lean(),
    Message.find({ 'runtime.questionId': { $in: ids } }).select('runtime sources').lean(),
    Faq.find({ courseId: course._id }).select('_id normalizedQuestion').lean(),
  ]);
  const studentBy = new Map(students.map((s) => [String(s._id), s]));
  const sourcesBy = new Map(messages.map((m) => [String(m.runtime.questionId), m.sources || []]));
  const faqIds = new Set(faqs.map((f) => String(f._id)));
  const faqByQuestion = new Map(faqs.map((f) => [f.normalizedQuestion, String(f._id)]));

  return {
    summary: { up: counts?.up || 0, down: counts?.down || 0 },
    items: docs.map((d) => {
      const student = studentBy.get(String(d.userId));
      const cachedFrom = d.runtime?.faqId && faqIds.has(String(d.runtime.faqId)) ? String(d.runtime.faqId) : null;
      return {
        id: String(d._id),
        question: d.question,
        answer: d.answer,
        status: d.status,
        askedAt: d.askedAt,
        rating: { value: d.rating.value, comment: d.rating.comment || '', ratedAt: d.rating.ratedAt },
        student: student ? { name: student.name, email: student.email } : null,
        fromCache: d.runtime?.cache || null,
        // The cache entry that served this answer, or the one this answer created.
        faqId: cachedFrom || faqByQuestion.get(normalizeQuestion(d.question)) || null,
        sources: (sourcesBy.get(String(d._id)) || []).map((s) => ({
          videoId: s.videoId,
          videoTitle: s.videoTitle,
          segmentId: s.segmentId || s.chunkId,
          startSec: s.startSec,
          endSec: s.endSec,
          transcript: s.transcript,
        })),
      };
    }),
  };
}

module.exports = { listCourseRatings };
