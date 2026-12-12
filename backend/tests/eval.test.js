'use strict';

/**
 * Answer quality must not get worse: the question set (src/eval/goldenQuestions.js) runs over
 * the demo courses without a model (extractive answers, mock embeddings) and has to stay at or
 * above these scores. Raise them when an improvement lands; `npm run eval` prints the details.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { seedDemo, DEMO_ACCOUNTS } = require('../src/scripts/seedDemo');
const { runEval, formatReport } = require('../src/eval/runEval');
const { env } = require('../src/config/env');

// Hybrid retrieval (keywords + vectors, glossary, typo correction) raised these from
// 0.8 / 0.85 / 0.7 / 0.6 / 0.85; the set then scored 96% / 98% / 97% / 76% / 97%.
const MINIMUM = {
  passRate: 0.92,
  decisionAccuracy: 0.95,
  citationHitRate: 0.92,
  citationPrecision: 0.72,
  recallAt5: 0.92,
};
/** Kinds that must pass completely. */
const ALL_PASS = ['offtopic', 'logistics', 'overview', 'english', 'typo', 'lecture'];

before(async () => {
  // Same mock vectors as a developer's `npm run eval` (backend/.env): the 256 dimensions of
  // the other tests collide more and would score a different system.
  env.embedding.dimension = 3072;
  await h.startServer();
  await h.resetDb();
  await seedDemo();
});
after(h.stopServer);

test('the answer-quality question set stays at or above its minimum scores', async () => {
  const teacher = await h.models.User.findOne({ email: DEMO_ACCOUNTS.teacher.email }).lean();
  const report = await runEval({ user: { ...teacher, id: String(teacher._id) } });
  const report_ = formatReport(report);
  for (const [metric, minimum] of Object.entries(MINIMUM)) {
    assert.ok(report.metrics[metric] >= minimum, `${metric} ${report.metrics[metric]} < ${minimum}\n${report_}`);
  }
  for (const kind of ALL_PASS) {
    const { pass, total } = report.metrics.byKind[kind];
    assert.equal(pass, total, `every "${kind}" question passes\n${report_}`);
  }
});
