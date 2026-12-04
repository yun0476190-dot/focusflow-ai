'use strict';

/**
 * Bulk import from the command line (same rules as the web CSV import):
 *   npm run db:import-students -- --course <courseId> --file students.csv [--as <teacherEmail>]
 * CSV columns: 姓名, Email, 學號. New accounts get the student number as initial password.
 */
const fs = require('fs');
const { env } = require('../config/env');
const { connectDatabase, disconnectDatabase } = require('../config/database');
const User = require('../models/user.model');
const Course = require('../models/course.model');
const { importStudents } = require('../services/enrollment.service');

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : null;
}

async function main() {
  const courseId = arg('course');
  const file = arg('file');
  if (!courseId || !file) throw new Error('usage: --course <courseId> --file <students.csv> [--as <teacherEmail>]');
  if (env.mongodbUri === 'memory') throw new Error('Set MONGODB_URI to a real database first');
  await connectDatabase(env.mongodbUri, { dbName: env.mongodbDbName });
  try {
    const course = await Course.findById(courseId).lean();
    if (!course) throw new Error('course not found');
    const actorEmail = arg('as');
    const actor = actorEmail ? await User.findOne({ email: actorEmail.toLowerCase() }).lean() : await User.findById(course.teacherId).lean();
    if (!actor) throw new Error('acting user not found');
    const result = await importStudents({ ...actor, id: String(actor._id) }, courseId, { csvText: fs.readFileSync(file, 'utf8') });
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(result.summary));
    // eslint-disable-next-line no-console
    result.skipped.forEach((s) => console.log(`  skipped row ${s.row} (${s.email || '-'}): ${s.reason}`));
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error.message);
  process.exitCode = 1;
});
