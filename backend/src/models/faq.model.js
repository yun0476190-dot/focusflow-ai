'use strict';

const mongoose = require('mongoose');

const faqSchema = new mongoose.Schema(
  {
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    question: { type: String, required: true, trim: true },
    normalizedQuestion: { type: String, required: true, trim: true },
    // Other wordings the teacher gave for a certified answer ("其他問法"), matched like the question.
    aliases: { type: [String], default: [] },
    normalizedAliases: { type: [String], default: [] },
    answer: { type: String, required: true, trim: true },
    matches: { type: [mongoose.Schema.Types.Mixed], default: [] },
    clip: { type: mongoose.Schema.Types.Mixed, default: null },
    questionEmbedding: { type: [Number], default: [] },
    // Fingerprint of answer model / prompt / retrieval settings. A cached answer produced
    // under a different configuration is ignored, so config changes self-invalidate the cache.
    cacheFingerprint: { type: String, trim: true, default: null },
    // Teacher-certified answer ("老師認證"): written or approved by the teacher, served before any
    // generated answer, never evicted or cleared with the cache, ignores the fingerprint.
    certified: { type: Boolean, default: false },
    certifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    certifiedAt: { type: Date, default: null },
    // Taken down by the teacher ("撤下"): kept, but neither served nor listed for students
    // until restored. Still certified, so the cache never evicts or overwrites it.
    withdrawn: { type: Boolean, default: false },
    withdrawnAt: { type: Date, default: null },
    teacherQuestionId: { type: mongoose.Schema.Types.ObjectId, ref: 'TeacherQuestion', default: null },
    hitCount: { type: Number, default: 0, min: 0 },
    lastHitAt: { type: Date, default: null },
    lastAnsweredAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'faqs' },
);

faqSchema.index({ courseId: 1, normalizedQuestion: 1 }, { unique: true });
faqSchema.index({ courseId: 1, hitCount: -1 });
faqSchema.index({ courseId: 1, certified: 1 });

module.exports = mongoose.models.Faq || mongoose.model('Faq', faqSchema);
