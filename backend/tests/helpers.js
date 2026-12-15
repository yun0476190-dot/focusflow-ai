'use strict';

/**
 * Shared test bootstrap. Environment is fixed BEFORE any app module is loaded so tests never
 * read a developer's backend/.env, never call external APIs and never spawn the pipeline.
 */
const os = require('os');
const path = require('path');
const fs = require('fs');

const UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'focusflow-test-uploads-'));

Object.assign(process.env, {
  NODE_ENV: 'test',
  DOTENV_PATH: path.join(UPLOAD_DIR, 'no-such.env'),
  MONGODB_URI: 'memory',
  JWT_SECRET: 'test-jwt-secret-that-is-long-enough-0123456789',
  STT_AUTO_PROCESS: 'false',
  PROCESSING_WEBHOOK_SECRET: 'test-processing-secret',
  LINE_CHANNEL_SECRET: 'test-line-channel-secret',
  LINE_CHANNEL_ACCESS_TOKEN: '',
  LINE_BOT_BASIC_ID: '@focusflow',
  MAIL_TRANSPORT: 'console',
  EMBEDDING_PROVIDER: 'mock',
  EMBEDDING_DIMENSION: '256',
  ANSWER_PROVIDER: 'template',
  YOUTUBE_UPLOAD_MODE: 'mock',
  SHORT_SCRIPT_AUTOMATION_ENABLED: 'true',
  UPLOAD_DIR,
  QA_DAILY_LIMIT: '5',
  GEMINI_API_KEY: '',
  OPENAI_API_KEY: '',
});

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { connectDatabase, disconnectDatabase } = require('../src/config/database');
const { createApp } = require('../src/app');
const models = require('../src/models');
const { signAccessToken } = require('../src/services/auth.service');
const { mockEmbed } = require('../src/utils/mockEmbedding');
const { env } = require('../src/config/env');
const { resetLoginThrottle } = require('../src/services/loginThrottle.service');
const { resetJoinThrottle } = require('../src/services/enrollment.service');

let server = null;
let base = null;

async function startServer() {
  await connectDatabase('memory');
  await Promise.all(Object.values(models).map((model) => model.init()));
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  return base;
}

async function stopServer() {
  if (server) await new Promise((resolve) => server.close(resolve));
  server = null;
  await disconnectDatabase();
}

async function resetDb() {
  await Promise.all(Object.values(models).map((model) => model.deleteMany({})));
  // GridFS buckets for course videos and shorts: plain collections, not models.
  const db = require('mongoose').connection.db;
  const buckets = ['shortFiles', 'videoFiles'];
  await Promise.all(buckets.flatMap((b) => [`${b}.files`, `${b}.chunks`]).map((name) => db.collection(name).deleteMany({})));
  if (typeof resetLoginThrottle === 'function') resetLoginThrottle();
  resetJoinThrottle();
}

/**
 * call('POST', '/api/x', { body, token, form, headers, raw }) -> { status, body, headers, text }
 * `form` is a FormData (multipart); `raw` sends a string/Buffer as-is.
 */
async function call(method, url, { body, token, form, headers = {}, raw } = {}) {
  const init = { method, headers: { ...headers } };
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (form) init.body = form;
  else if (raw !== undefined) init.body = raw;
  else if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${base}${url}`, init);
  const text = await response.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed, headers: response.headers, text };
}

let userCounter = 0;
async function createUser(role = 'student', overrides = {}) {
  userCounter += 1;
  const password = overrides.password || 'Password123!';
  const user = await models.User.create({
    name: overrides.name || `${role}-${userCounter}`,
    email: overrides.email || `${role}${userCounter}-${crypto.randomBytes(3).toString('hex')}@test.local`,
    passwordHash: await bcrypt.hash(password, 4),
    role,
    isActive: overrides.isActive !== undefined ? overrides.isActive : true,
    dailyAskLimitOverride: overrides.dailyAskLimitOverride ?? null,
  });
  return { user, token: signAccessToken(user), password };
}

async function createCourse(teacher, overrides = {}) {
  return models.Course.create({
    title: overrides.title || `課程 ${crypto.randomBytes(2).toString('hex')}`,
    description: overrides.description || '',
    teacherId: teacher._id,
    status: overrides.status || 'published',
  });
}

function enroll(student, course, status = 'active') {
  return models.Enrollment.create({ studentId: student._id, courseId: course._id, status });
}

/** A completed video with mock-embedded segments (what the pipeline would have written). */
async function createProcessedVideo(course, teacher, texts, overrides = {}) {
  const now = new Date();
  const video = await models.Video.create({
    courseId: course._id,
    title: overrides.title || `影片 ${crypto.randomBytes(2).toString('hex')}`,
    sourceType: overrides.sourceType || 'upload',
    youtubeVideoId: overrides.youtubeVideoId || null,
    filePath: overrides.filePath || null,
    durationSec: texts.length * 30,
    uploadedBy: teacher._id,
    processing: { status: overrides.status || 'completed', queuedAt: now, startedAt: now, completedAt: now, attemptCount: 1 },
  });
  await models.VideoSegment.insertMany(
    texts.map((text, i) => ({
      courseId: course._id,
      segmentId: `${video._id}_c${i}`,
      chunkId: `${video._id}_c${i}`,
      videoId: String(video._id),
      startSec: i * 30,
      endSec: (i + 1) * 30,
      text,
      embedding: mockEmbed(text, env.embedding.dimension),
      embeddingProvider: 'mock',
      embeddingModel: 'mock-hash-v1',
      embeddingDimension: env.embedding.dimension,
    })),
  );
  return video;
}

/** Bytes that pass the ISO-BMFF container check; `salt` makes the hash unique. */
function fakeMp4(salt = crypto.randomBytes(8).toString('hex')) {
  const ftyp = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32]);
  return Buffer.concat([ftyp, Buffer.from(`mdat-${salt}`.padEnd(256, '.'))]);
}

function videoForm(fieldName, files, fields = {}) {
  const form = new FormData();
  for (const { name, buffer, type = 'video/mp4' } of files) form.append(fieldName, new Blob([buffer], { type }), name);
  for (const [key, value] of Object.entries(fields)) form.append(key, typeof value === 'string' ? value : JSON.stringify(value));
  return form;
}

module.exports = {
  startServer,
  stopServer,
  resetDb,
  call,
  baseUrl: () => base,
  createUser,
  createCourse,
  enroll,
  createProcessedVideo,
  fakeMp4,
  videoForm,
  models,
  env,
  UPLOAD_DIR,
};
