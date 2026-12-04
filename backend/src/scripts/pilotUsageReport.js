'use strict';

/**
 * Pilot usage report (manual ch. 12 evaluation): per course and overall, over a date range.
 *   npm run report:pilot-usage -- [--from 2026-09-01] [--to 2026-12-31] [--json]
 */
const { env } = require('../config/env');
const { connectDatabase, disconnectDatabase } = require('../config/database');
const Course = require('../models/course.model');
const Question = require('../models/question.model');
const UsageLog = require('../models/usageLog.model');
const Enrollment = require('../models/enrollment.model');

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : null;
}

async function buildReport({ from, to }) {
  const range = { $gte: from, $lt: to };
  const courses = await Course.find().select('title').lean();
  const rows = [];
  for (const course of courses) {
    const [questions, events, students] = await Promise.all([
      Question.aggregate([
        { $match: { courseId: course._id, askedAt: range } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            answered: { $sum: { $cond: [{ $eq: ['$status', 'answered'] }, 1, 0] } },
            noMatch: { $sum: { $cond: [{ $eq: ['$status', 'no_match'] }, 1, 0] } },
            failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
            line: { $sum: { $cond: [{ $eq: ['$source', 'line'] }, 1, 0] } },
            askers: { $addToSet: '$userId' },
            latency: { $avg: '$runtime.latencyMs' },
          },
        },
      ]),
      UsageLog.aggregate([
        { $match: { courseId: course._id, timestamp: range } },
        { $group: { _id: '$event', count: { $sum: 1 }, seconds: { $sum: { $ifNull: ['$durationSec', 0] } }, users: { $addToSet: '$userId' } } },
      ]),
      Enrollment.countDocuments({ courseId: course._id, status: 'active' }),
    ]);
    const q = questions[0] || { total: 0, answered: 0, noMatch: 0, failed: 0, line: 0, askers: [], latency: null };
    const watch = events.find((e) => e._id === 'watch');
    const active = new Set(events.flatMap((e) => e.users.map(String)));
    rows.push({
      course: course.title,
      enrolled: students,
      activeStudents: active.size,
      questions: q.total,
      answered: q.answered,
      noMatch: q.noMatch,
      failed: q.failed,
      answerRate: q.answered + q.noMatch ? Number((q.answered / (q.answered + q.noMatch)).toFixed(3)) : null,
      lineShare: q.total ? Number((q.line / q.total).toFixed(3)) : null,
      uniqueAskers: q.askers.length,
      avgLatencyMs: q.latency ? Math.round(q.latency) : null,
      watchHours: Number(((watch?.seconds || 0) / 3600).toFixed(2)),
    });
  }
  return { from: from.toISOString(), to: to.toISOString(), courses: rows };
}

async function main() {
  if (env.mongodbUri === 'memory') throw new Error('Set MONGODB_URI to a real database first');
  const to = arg('to') ? new Date(arg('to')) : new Date();
  const from = arg('from') ? new Date(arg('from')) : new Date(to.getTime() - 30 * 24 * 3600 * 1000);
  await connectDatabase(env.mongodbUri, { dbName: env.mongodbDbName });
  try {
    const report = await buildReport({ from, to });
    if (process.argv.includes('--json')) {
      // eslint-disable-next-line no-console
      console.log(JSON.stringify(report, null, 2));
    } else {
      // eslint-disable-next-line no-console
      console.log(`FocusFlow pilot usage ${report.from.slice(0, 10)} – ${report.to.slice(0, 10)}`);
      console.table(report.courses); // eslint-disable-line no-console
    }
  } finally {
    await disconnectDatabase();
  }
}

if (require.main === module) {
  main().catch((error) => {
    // eslint-disable-next-line no-console
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { buildReport };
