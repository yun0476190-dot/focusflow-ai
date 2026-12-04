'use strict';

const mongoose = require('mongoose');

const faqSchema = new mongoose.Schema(
  {
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Course', required: true, index: true },
    question: { type: String, required: true, trim: true },
    normalizedQuestion: { type: String, required: true, trim: true },
    answer: { type: String, required: true, trim: true },
    matches: { type: [mongoose.Schema.Types.Mixed], default: [] },
    clip: { type: mongoose.Schema.Types.Mixed, default: null },
    questionEmbedding: { type: [Number], default: [] },
    // Fingerprint of answer model / prompt / retrieval settings. A cached answer produced
    // under a different configuration is ignored, so config changes self-invalidate the cache.
    cacheFingerprint: { type: String, trim: true, default: null },
    hitCount: { type: Number, default: 0, min: 0 },
    lastHitAt: { type: Date, default: null },
    lastAnsweredAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'faqs' },
);

faqSchema.index({ courseId: 1, normalizedQuestion: 1 }, { unique: true });
faqSchema.index({ courseId: 1, hitCount: -1 });

module.exports = mongoose.models.Faq || mongoose.model('Faq', faqSchema);
