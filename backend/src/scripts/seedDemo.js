'use strict';

/**
 * Demo data: one admin, one teacher, two students, two published courses with transcribed
 * lectures (segments + embeddings under the current embedding contract), a few past questions
 * and two teacher-certified answers.
 *
 * In production the admin password comes from DEMO_ADMIN_PASSWORD (never the documented one),
 * and every embedding is computed before the first write, so a provider outage leaves the
 * database untouched and the next start simply tries again.
 *
 *   npm run seed            # only when the database has no demo admin yet
 *   npm run seed:reset      # wipe every FocusFlow collection first (never in production)
 */
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const models = require('../models');
const { env } = require('../config/env');
const { embedDocument } = require('../services/embedding.service');
const { inspectSetup } = require('../services/sqlSandbox.service');
const content = require('./demoContent');

const DEMO_ACCOUNTS = {
  admin: { name: '系統管理員', email: 'admin@focusflow.local', password: 'Admin1234!', role: 'admin' },
  teacher: { name: '王老師', email: 'teacher@focusflow.local', password: 'Teacher1234!', role: 'teacher' },
  student: { name: '林同學', email: 'student@focusflow.local', password: 'Student1234!', role: 'student' },
  student2: { name: '陳同學', email: 'student2@focusflow.local', password: 'Student1234!', role: 'student' },
};

const SEGMENT_SECONDS = 45;

async function resetDatabase() {
  if (env.isProduction) throw new Error('seed:reset is not allowed in production');
  for (const model of Object.values(models)) await model.deleteMany({});
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Document embedding under the current contract, retrying briefly on provider rate limits. */
async function embedForSeed(text, title) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await embedDocument(text, title);
    } catch (error) {
      if (error.code !== 'EMBEDDING_RATE_LIMITED' || attempt >= 4) throw error;
      await sleep(attempt * 15_000);
    }
  }
}

/** Every segment of every demo lecture, embedded up front (no database writes yet). */
async function embedDemoContent() {
  const embedded = new Map();
  for (const spec of content.courses) {
    for (const v of spec.videos) {
      const vectors = [];
      for (const text of v.segments) vectors.push(await embedForSeed(text, v.title));
      embedded.set(v, vectors);
    }
  }
  return embedded;
}

function segmentDocs(video, course, texts, embeddings) {
  return texts.map((text, index) => {
    const chunkId = `${video._id}_c${String(index + 1).padStart(4, '0')}`;
    const { vector, contract } = embeddings[index];
    return {
      courseId: course._id,
      segmentId: chunkId,
      chunkId,
      videoId: String(video._id),
      startSec: index * SEGMENT_SECONDS,
      endSec: (index + 1) * SEGMENT_SECONDS,
      text,
      embedding: vector,
      embeddingProvider: contract.provider,
      embeddingModel: contract.model,
      embeddingDimension: contract.dimension,
      embeddingTaskType: 'RETRIEVAL_DOCUMENT',
      embeddingInstructionVersion: contract.instructionVersion,
      normalizationVersion: contract.normalizationVersion,
      embeddingContractVersion: contract.contractVersion,
      generationVersion: env.embedding.generationVersion,
      embeddingSchemaVersion: 'segment_v2',
    };
  });
}

/** The demo accounts to create: the admin password is never the documented one in production. */
function seedAccounts() {
  const password = env.demoAdminPassword;
  if (env.isProduction && password.length < 12) {
    throw new Error('DEMO_ADMIN_PASSWORD (at least 12 characters) is required to seed demo data in production');
  }
  if (!password) return DEMO_ACCOUNTS;
  return { ...DEMO_ACCOUNTS, admin: { ...DEMO_ACCOUNTS.admin, password } };
}

async function seedQuestions(users, coursesByKey) {
  // Asked through the real QA flow, then moved into the past so the demo students keep
  // today's quota and the teacher dashboard has history.
  const qa = require('../services/qa.service');
  const students = [users.student, users.student2];
  let asked = 0;
  for (const [index, item] of content.questions.entries()) {
    const student = students[index % students.length];
    const course = coursesByKey[item.course];
    const appUser = { _id: student._id, id: String(student._id), role: 'student', name: student.name, isActive: true, dailyAskLimitOverride: -1 };
    try {
      const result = await qa.askQuestion({ user: appUser, courseId: String(course._id), question: item.text, source: 'api' });
      const past = new Date(Date.now() - (index + 1) * 26 * 3600 * 1000);
      const question = await models.Question.findByIdAndUpdate(result.questionId, { $set: { askedAt: past } }, { new: true });
      if (question?.sourceUsageLogId) await models.UsageLog.updateOne({ _id: question.sourceUsageLogId }, { $set: { timestamp: past } });
      asked += 1;
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn(`[seed] question skipped (${error.code || error.message}): ${item.text}`);
    }
  }
  return asked;
}

async function seedCertifiedAnswers(users, coursesByKey) {
  const { certifyAnswer } = require('../services/faqCache.service');
  let saved = 0;
  for (const item of content.certifiedAnswers || []) {
    try {
      await certifyAnswer({ courseId: coursesByKey[item.course]._id, question: item.question, answer: item.answer, aliases: item.aliases, user: users.teacher });
      saved += 1;
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn(`[seed] certified answer skipped (${error.code || error.message}): ${item.question}`);
    }
  }
  return saved;
}

async function seedDemo({ reset = false } = {}) {
  if (reset) await resetDatabase();
  if (await models.User.exists({ email: DEMO_ACCOUNTS.admin.email })) return { skipped: true, reason: 'demo data already present' };
  const accounts = seedAccounts();
  const embedded = await embedDemoContent();

  const users = {};
  for (const [key, account] of Object.entries(accounts)) {
    users[key] = await models.User.create({
      name: account.name,
      email: account.email,
      role: account.role,
      passwordHash: await bcrypt.hash(account.password, 10),
    });
  }

  const coursesByKey = {};
  let videoCount = 0;
  let segmentCount = 0;
  for (const spec of content.courses) {
    const sandbox = spec.sandbox
      ? { ...spec.sandbox, sqlSchema: spec.sandbox.sqlSetup ? (await inspectSetup(spec.sandbox.sqlSetup)).tables : [] }
      : undefined;
    const course = await models.Course.create({
      title: spec.title,
      description: spec.description,
      teacherId: users.teacher._id,
      status: spec.status,
      sandbox,
    });
    coursesByKey[spec.key] = course;
    for (const v of spec.videos) {
      const now = new Date();
      const video = await models.Video.create({
        courseId: course._id,
        title: v.title,
        sourceType: 'upload',
        week: v.week,
        lesson: v.lesson,
        durationSec: v.segments.length * SEGMENT_SECONDS,
        uploadedBy: users.teacher._id,
        processing: { status: 'completed', queuedAt: now, startedAt: now, completedAt: now, attemptCount: 1 },
      });
      const docs = segmentDocs(video, course, v.segments, embedded.get(v));
      await models.VideoSegment.insertMany(docs);
      videoCount += 1;
      segmentCount += docs.length;
    }
  }

  const enroll = (student, course) =>
    models.Enrollment.create({ studentId: student._id, courseId: course._id, assignedBy: users.teacher._id, status: 'active' });
  await enroll(users.student, coursesByKey.db);
  await enroll(users.student, coursesByKey.py);
  await enroll(users.student2, coursesByKey.db);

  const questions = await seedQuestions(users, coursesByKey);
  const certifiedAnswers = await seedCertifiedAnswers(users, coursesByKey);

  await models.Notification.create({
    recipientId: users.student._id,
    source: 'system_maintenance',
    title: '歡迎使用 FocusFlow AI',
    content: '看課程影片時有任何問題，都可以直接問 AI 助教，回答會附上影片時間點。也可以到「LINE 助教」綁定 LINE 隨時提問。',
    createdBy: users.admin._id,
  });

  return {
    skipped: false,
    users: Object.values(accounts).map((a) => `${a.role}:${a.email}`),
    embedding: `${env.embedding.provider}/${segmentCount}`,
    courses: Object.keys(coursesByKey).length,
    videos: videoCount,
    segments: segmentCount,
    questions,
    certifiedAnswers,
  };
}

async function main() {
  const { connectDatabase, disconnectDatabase } = require('../config/database');
  const reset = process.argv.includes('--reset');
  if (env.mongodbUri === 'memory') {
    // eslint-disable-next-line no-console
    console.log('MONGODB_URI=memory: the dev server seeds its in-memory database on start; nothing to do here.');
    return;
  }
  await connectDatabase(env.mongodbUri, { dbName: env.mongodbDbName });
  try {
    await Promise.all(Object.values(models).map((m) => m.init()));
    const summary = await seedDemo({ reset });
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(summary, null, 2));
    if (!summary.skipped) {
      // eslint-disable-next-line no-console
      console.log('\nDemo accounts:');
      Object.values(seedAccounts()).forEach((a) => console.log(`  ${a.role.padEnd(8)} ${a.email}  /  ${a.role === 'admin' && env.demoAdminPassword ? '(DEMO_ADMIN_PASSWORD)' : a.password}`)); // eslint-disable-line no-console
    }
  } finally {
    await disconnectDatabase();
  }
}

if (require.main === module) {
  main().catch((error) => {
    // eslint-disable-next-line no-console
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { seedDemo, DEMO_ACCOUNTS, resetDatabase, mongoose };
