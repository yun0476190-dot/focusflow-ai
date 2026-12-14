'use strict';

/**
 * Quizzes, notes, lecture outlines (chapters + key points) and the discussion board.
 * Gemini is stubbed at fetch level where a model is needed.
 */
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { env } = require('../src/config/env');
const { normalizeGenerated, shuffleOptions } = require('../src/services/quiz.service');
const { extractiveOutline, normalizeModelOutline, chapterTitle } = require('../src/services/videoOutline.service');

const realFetch = globalThis.fetch;
const savedAnswer = { ...env.answer };
let geminiRequests = [];

function stubGemini(reply) {
  geminiRequests = [];
  globalThis.fetch = async (url, init) => {
    if (!/generativelanguage\.googleapis\.com/.test(String(url))) return realFetch(url, init);
    geminiRequests.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}
function useModel() {
  Object.assign(env.answer, { provider: 'gemini', model: 'model-a', fallbackModels: [], attemptTimeoutMs: 5000, timeoutMs: 15000 });
  env.geminiApiKey = 'test-key';
}

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);
afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(env.answer, savedAnswer);
  env.geminiApiKey = '';
});

const TEXTS = [
  '今天這一講我們要談外來鍵與參考完整性。',
  '外來鍵最重要的功能是維持參考完整性，資料庫會檢查參考的值真的存在。',
  '交易必須滿足 ACID：原子性、一致性、隔離性與持久性。',
  '隔離性的意思是交易彼此看不到中間狀態。',
];

async function setup() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student', { name: '小明' });
  const classmate = await h.createUser('student', { name: '小華' });
  const outsider = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫' });
  await h.enroll(student.user, course);
  await h.enroll(classmate.user, course);
  const video = await h.createProcessedVideo(course, teacher.user, TEXTS, { title: '第一講 外來鍵' });
  return { teacher, student, classmate, outsider, course, video };
}

const QUESTIONS = (videoId) => [
  { prompt: '外來鍵的主要作用是？', options: ['加快查詢', '維持參考完整性', '壓縮資料'], answerIndex: 1, explanation: '資料庫會檢查參考的值存在。', videoId: String(videoId), startSec: '00:30' },
  { prompt: 'ACID 的 I 是什麼？', options: ['隔離性', '一致性'], answerIndex: 0, explanation: '' },
];

// --- quizzes ----------------------------------------------------------------------------------

test('GET /api/quizzes gathers the quizzes of every course a student is in, the ones to do first', async () => {
  const { teacher, student, outsider, course } = await setup();
  const other = await h.createCourse(teacher.user, { title: '作業系統' });
  const hidden = await h.createCourse(teacher.user, { title: '未加入的課' });
  await h.enroll(student.user, other);
  const add = async (target, title, publish = true) => {
    const body = { title, questions: [{ prompt: '1 + 1？', options: ['2', '3'], answerIndex: 0 }] };
    const { id } = (await h.call('POST', `/api/courses/${target._id}/quizzes`, { token: teacher.token, body })).body.data;
    if (publish) assert.equal((await h.call('POST', `/api/quizzes/${id}/publish`, { token: teacher.token })).status, 200);
    return id;
  };
  await add(course, '還沒做');
  await add(course, '草稿', false);
  await add(hidden, '別門課');
  const closed = await add(other, '已關閉');
  await h.call('POST', `/api/quizzes/${closed}/close`, { token: teacher.token });
  const done = await add(other, '做過了');
  await h.call('POST', `/api/quizzes/${done}/attempts`, { token: student.token, body: { answers: [0] } });

  const list = await h.call('GET', '/api/quizzes', { token: student.token });
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(list.body.data.map((q) => [q.title, q.courseTitle, q.status, q.mine?.bestScore ?? null]), [
    ['還沒做', '資料庫', 'published', null],
    ['做過了', '作業系統', 'published', 1],
    ['已關閉', '作業系統', 'closed', null],
  ]);
  assert.equal(list.body.data[0].questions, null); // the list never carries questions or answers
  assert.equal(list.body.data[0].stats, null);
  assert.deepEqual((await h.call('GET', '/api/quizzes', { token: outsider.token })).body.data, []);
  assert.equal((await h.call('GET', '/api/quizzes', { token: teacher.token })).status, 403);

  // A course the student has left takes its quizzes with it.
  await h.models.Enrollment.deleteOne({ courseId: other._id, studentId: student.user._id });
  assert.deepEqual((await h.call('GET', '/api/quizzes', { token: student.token })).body.data.map((q) => q.title), ['還沒做']);
});

test('a quiz goes draft -> published -> answered -> closed; students never see answers before submitting', async () => {
  const { teacher, student, classmate, outsider, course, video } = await setup();
  const base = `/api/courses/${course._id}/quizzes`;

  const created = await h.call('POST', base, { token: teacher.token, body: { title: '第一講小考', videoId: String(video._id), questions: QUESTIONS(video._id) } });
  assert.equal(created.status, 201, created.text);
  const quiz = created.body.data;
  assert.equal(quiz.status, 'draft');
  assert.equal(quiz.questions[0].answerIndex, 1);
  assert.equal(quiz.questions[0].startSec, 30);
  assert.equal(quiz.videoTitle, '第一講 外來鍵');

  // Drafts are invisible to students.
  assert.equal((await h.call('GET', base, { token: student.token })).body.data.length, 0);
  assert.equal((await h.call('GET', `/api/quizzes/${quiz.id}`, { token: student.token })).status, 404);

  const bad = await h.call('PATCH', `/api/quizzes/${quiz.id}`, { token: teacher.token, body: { questions: [{ prompt: 'x', options: ['a', 'a'], answerIndex: 0 }] } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error.message, /重複/);

  const published = await h.call('POST', `/api/quizzes/${quiz.id}/publish`, { token: teacher.token });
  assert.equal(published.body.data.status, 'published');
  const notes = await h.models.Notification.find({ source: 'quiz_published' }).lean();
  assert.equal(notes.length, 2);
  assert.equal(notes[0].link, `/quizzes?quiz=${quiz.id}`);
  // Publishing again does not notify twice.
  await h.call('POST', `/api/quizzes/${quiz.id}/publish`, { token: teacher.token });
  assert.equal(await h.models.Notification.countDocuments({ source: 'quiz_published' }), 2);

  const seen = await h.call('GET', `/api/quizzes/${quiz.id}`, { token: student.token });
  assert.equal(seen.status, 200);
  assert.equal(seen.body.data.questions[0].answerIndex, undefined);
  assert.equal(seen.body.data.questions[0].explanation, undefined);
  assert.equal(seen.body.data.review, null);
  assert.equal((await h.call('GET', `/api/quizzes/${quiz.id}`, { token: outsider.token })).status, 403);

  const incomplete = await h.call('POST', `/api/quizzes/${quiz.id}/attempts`, { token: student.token, body: { answers: [1] } });
  assert.equal(incomplete.status, 400);
  assert.match(incomplete.body.error.message, /還有 1 題/);

  const first = await h.call('POST', `/api/quizzes/${quiz.id}/attempts`, { token: student.token, body: { answers: [0, 0] } });
  assert.equal(first.status, 201, first.text);
  assert.equal(first.body.data.attempt.score, 1);
  assert.equal(first.body.data.results[0].correct, false);
  assert.equal(first.body.data.results[0].answerIndex, 1);
  assert.equal(first.body.data.results[0].explanation, '資料庫會檢查參考的值存在。');
  // A retake, by question id this time.
  const ids = seen.body.data.questions.map((q) => q.id);
  const second = await h.call('POST', `/api/quizzes/${quiz.id}/attempts`, { token: student.token, body: { answers: { [ids[0]]: 1, [ids[1]]: 0 } } });
  assert.equal(second.body.data.attempt.score, 2);
  await h.call('POST', `/api/quizzes/${quiz.id}/attempts`, { token: classmate.token, body: { answers: [1, 0] } });

  const mine = (await h.call('GET', base, { token: student.token })).body.data[0].mine;
  assert.deepEqual([mine.attemptCount, mine.bestScore, mine.lastScore, mine.total], [2, 2, 2, 2]);
  const review = (await h.call('GET', `/api/quizzes/${quiz.id}`, { token: student.token })).body.data;
  assert.equal(review.attempts.length, 2);
  assert.equal(review.review.attempt.score, 2);

  // Results count each student's first try: 小明 1/2, 小華 2/2.
  const results = (await h.call('GET', `/api/quizzes/${quiz.id}/results`, { token: teacher.token })).body.data;
  assert.deepEqual(results.summary, { enrolledCount: 2, studentCount: 2, attemptCount: 3, averageFirstPercent: 75 });
  assert.equal(results.questions[0].correctRate, 50);
  assert.deepEqual(results.questions[0].choiceCounts, [1, 1, 0]);
  assert.equal(results.students[0].student.name, '小明');
  assert.deepEqual([results.students[0].firstScore, results.students[0].bestScore, results.students[0].attempts], [1, 2, 2]);
  assert.equal((await h.call('GET', `/api/quizzes/${quiz.id}/results`, { token: student.token })).status, 403);
  const listed = (await h.call('GET', base, { token: teacher.token })).body.data[0].stats;
  assert.deepEqual(listed, { studentCount: 2, attemptCount: 3, averagePercent: 75 });

  // Questions are frozen once answered; the title is not.
  const frozen = await h.call('PATCH', `/api/quizzes/${quiz.id}`, { token: teacher.token, body: { questions: QUESTIONS(video._id) } });
  assert.equal(frozen.status, 409);
  assert.equal(frozen.body.error.code, 'QUIZ_HAS_ATTEMPTS');
  assert.equal((await h.call('PATCH', `/api/quizzes/${quiz.id}`, { token: teacher.token, body: { title: '新名字' } })).body.data.title, '新名字');

  const stats = (await h.call('GET', '/api/stats/teacher', { token: teacher.token, body: undefined, headers: {} })).status;
  assert.equal(stats, 200);
  const dashboard = (await h.call('GET', `/api/stats/teacher?courseId=${course._id}`, { token: teacher.token })).body.data;
  assert.equal(dashboard.quizzes[0].averagePercent, 75);

  await h.call('POST', `/api/quizzes/${quiz.id}/close`, { token: teacher.token });
  const late = await h.call('POST', `/api/quizzes/${quiz.id}/attempts`, { token: student.token, body: { answers: [1, 0] } });
  assert.equal(late.status, 409);
  assert.equal((await h.call('GET', `/api/quizzes/${quiz.id}`, { token: student.token })).status, 200);

  const removed = await h.call('DELETE', `/api/quizzes/${quiz.id}`, { token: teacher.token });
  assert.equal(removed.body.data.attemptsDeleted, 3);
  assert.equal(await h.models.Notification.countDocuments({ source: 'quiz_published' }), 0);
});

test('a teacher previewing a quiz gets it graded without a saved attempt', async () => {
  const { teacher, course, video } = await setup();
  const quiz = (await h.call('POST', `/api/courses/${course._id}/quizzes`, { token: teacher.token, body: { title: 'Q', questions: QUESTIONS(video._id) } })).body.data;
  const preview = await h.call('POST', `/api/quizzes/${quiz.id}/attempts`, { token: teacher.token, body: { answers: [1, 1] } });
  assert.equal(preview.status, 201);
  assert.equal(preview.body.data.saved, false);
  assert.equal(preview.body.data.attempt.score, 1);
  assert.equal(await h.models.QuizAttempt.countDocuments(), 0);
});

test('AI quiz drafting: needs a model, keeps valid questions only, shuffles the answer position', async () => {
  const { teacher, student, course, video } = await setup();
  const url = `/api/courses/${course._id}/quizzes/generate`;
  const off = await h.call('POST', url, { token: teacher.token, body: { videoId: String(video._id) } });
  assert.equal(off.status, 503);
  assert.equal(off.body.error.code, 'QUIZ_AI_NOT_CONFIGURED');
  assert.equal((await h.call('POST', url, { token: student.token, body: { videoId: String(video._id) } })).status, 403);

  useModel();
  stubGemini({
    questions: [
      { prompt: '外來鍵的主要作用是？', options: ['維持參考完整性', '加快查詢', '壓縮資料', '備份資料'], answer: 0, explanation: '檢查參考的值存在。', start: '00:30' },
      { prompt: '少了選項', options: ['只有一個'], answer: 0 },
      { prompt: '答案超出範圍', options: ['a', 'b'], answer: 5 },
      { prompt: 'ACID 的 I？', options: ['隔離性', '一致性', '原子性', '持久性'], answer: 0, start: '99:00' },
    ],
  });
  const generated = await h.call('POST', url, { token: teacher.token, body: { videoId: String(video._id), count: 4 } });
  assert.equal(generated.status, 201, generated.text);
  const quiz = generated.body.data;
  assert.equal(quiz.source, 'ai');
  assert.equal(quiz.status, 'draft');
  assert.equal(quiz.title, '《第一講 外來鍵》隨堂測驗');
  assert.equal(quiz.questions.length, 2);
  const [q1, q2] = quiz.questions;
  assert.equal(q1.options[q1.answerIndex], '維持參考完整性');
  assert.equal(q1.startSec, 30);
  assert.equal(q2.startSec, null); // past the end of a 2-minute video
  assert.match(geminiRequests[0].contents[0].parts[0].text, /\[00:30\] 外來鍵最重要的功能/);

  stubGemini({ questions: [] });
  const empty = await h.call('POST', url, { token: teacher.token, body: { videoId: String(video._id) } });
  assert.equal(empty.status, 502);
});

test('generated questions: answer stays attached to its option after shuffling', () => {
  let seed = 0.37;
  const random = () => {
    seed = (seed * 9301 + 49297) % 233280 / 233280;
    return seed;
  };
  for (let i = 0; i < 20; i += 1) {
    const { options, answerIndex } = shuffleOptions(['a', 'b', 'c', 'd'], 2, random);
    assert.equal(options[answerIndex], 'c');
    assert.deepEqual([...options].sort(), ['a', 'b', 'c', 'd']);
  }
  const video = { _id: 'v', durationSec: 100 };
  assert.equal(normalizeGenerated({ questions: [{ prompt: 'p', options: ['x', 'x'], answer: 0 }] }, video).length, 0);
});

// --- notes ------------------------------------------------------------------------------------

test('notes are private, tied to a lecture moment of the course, and closed when access ends', async () => {
  const { teacher, student, classmate, course, video } = await setup();
  const other = await h.createCourse(teacher.user);
  const foreign = await h.createProcessedVideo(other, teacher.user, ['別的課'], { title: '別的課' });
  const base = `/api/courses/${course._id}/notes`;

  const note = await h.call('POST', base, { token: student.token, body: { videoId: String(video._id), atSec: 65.25, text: '  ACID 的 I 是隔離性 ' } });
  assert.equal(note.status, 201, note.text);
  assert.deepEqual([note.body.data.atSec, note.body.data.text, note.body.data.videoTitle], [65.3, 'ACID 的 I 是隔離性', '第一講 外來鍵']);
  await h.call('POST', base, { token: student.token, body: { videoId: String(video._id), atSec: 10 } }); // a bookmark
  assert.equal((await h.call('POST', base, { token: student.token, body: { videoId: String(foreign._id), atSec: 1 } })).status, 404);
  assert.equal((await h.call('POST', base, { token: student.token, body: { videoId: String(video._id), atSec: -1 } })).status, 400);

  const listed = (await h.call('GET', base, { token: student.token })).body.data;
  assert.deepEqual(listed.map((n) => n.atSec), [10, 65.3]);
  assert.equal((await h.call('GET', base, { token: classmate.token })).body.data.length, 0);
  assert.equal((await h.call('PATCH', `/api/notes/${note.body.data.id}`, { token: classmate.token, body: { text: 'x' } })).status, 404);

  const edited = await h.call('PATCH', `/api/notes/${note.body.data.id}`, { token: student.token, body: { text: '隔離性' } });
  assert.equal(edited.body.data.text, '隔離性');

  await h.models.Enrollment.updateOne({ studentId: student.user._id }, { $set: { status: 'revoked' } });
  assert.equal((await h.call('GET', base, { token: student.token })).status, 403);
  assert.equal((await h.call('DELETE', `/api/notes/${note.body.data.id}`, { token: student.token })).status, 403);
});

// --- outline ----------------------------------------------------------------------------------

test('lecture outline: extracted without a model, editable by the teacher, rebuilt by AI on request', async () => {
  const { teacher, student, course } = await setup();
  const texts = Array.from({ length: 20 }, (_, i) => (i === 7 ? '接下來我們談正規化，第一正規化要求欄位不可再分割。' : `第 ${i + 1} 段，我們繼續說明資料表的設計。`));
  const video = await h.createProcessedVideo(course, teacher.user, texts, { title: '第二講 正規化' });

  const built = await h.call('GET', `/api/videos/${video._id}/outline`, { token: student.token });
  assert.equal(built.status, 200, built.text);
  assert.equal(built.body.data.source, 'extractive');
  assert.deepEqual(built.body.data.chapters.map((c) => c.startSec), [0, 210, 420]);
  assert.equal(built.body.data.chapters[1].title, '接下來我們談正規化');
  assert.ok(built.body.data.summary.length >= 1);
  assert.equal((await h.models.Video.findById(video._id).lean()).outline.source, 'extractive');

  assert.equal((await h.call('PUT', `/api/videos/${video._id}/outline`, { token: student.token, body: { summary: [], chapters: [] } })).status, 403);
  const bad = await h.call('PUT', `/api/videos/${video._id}/outline`, { token: teacher.token, body: { summary: [], chapters: [{ startSec: 'abc', title: 'x' }] } });
  assert.equal(bad.status, 400);
  const edited = await h.call('PUT', `/api/videos/${video._id}/outline`, {
    token: teacher.token,
    body: { summary: ['正規化減少重複資料', ' '], chapters: [{ startSec: '05:00', title: '第一正規化' }, { startSec: 0, title: '開場' }] },
  });
  assert.deepEqual(edited.body.data.chapters, [{ startSec: 0, title: '開場' }, { startSec: 300, title: '第一正規化' }]);
  assert.deepEqual(edited.body.data.summary, ['正規化減少重複資料']);
  assert.equal(edited.body.data.source, 'teacher');
  assert.equal((await h.call('GET', `/api/videos/${video._id}/outline`, { token: student.token })).body.data.source, 'teacher');

  useModel();
  stubGemini({ summary: ['正規化讓每個事實只存一次'], chapters: [{ start: '00:12', title: '開場' }, { start: '03:30', title: '第一正規化' }, { start: '03:40', title: '太近了' }, { start: '99:00', title: '超過長度' }] });
  const ai = await h.call('POST', `/api/videos/${video._id}/outline/regenerate`, { token: teacher.token });
  assert.equal(ai.status, 200, ai.text);
  assert.equal(ai.body.data.source, 'ai');
  assert.deepEqual(ai.body.data.chapters, [{ startSec: 0, title: '開場' }, { startSec: 210, title: '第一正規化' }]);

  const pending = await h.createProcessedVideo(course, teacher.user, ['x'], { status: 'processing' });
  assert.equal((await h.call('GET', `/api/videos/${pending._id}/outline`, { token: teacher.token })).body.data, null);
});

test('outline helpers', () => {
  assert.equal(chapterTitle('好，那我們今天來看交易的隔離等級。'), '那我們今天來看交易的隔離等級');
  const short = extractiveOutline([{ startSec: 0, endSec: 30, text: '今天介紹主鍵。' }], '主鍵', 30);
  assert.deepEqual(short.chapters, []); // too short for chapters
  assert.equal(normalizeModelOutline({ summary: [], chapters: [] }, 100), null);
});

// --- discussions ------------------------------------------------------------------------------

test('discussion board: threads, replies, notifications with links, pinning and deletion rights', async () => {
  const { teacher, student, classmate, outsider, course, video } = await setup();
  const base = `/api/courses/${course._id}/discussions`;

  const created = await h.call('POST', base, { token: student.token, body: { title: '外來鍵可以是 NULL 嗎？', body: '影片 1:05 的例子', videoId: String(video._id), atSec: 65.8 } });
  assert.equal(created.status, 201, created.text);
  const thread = created.body.data;
  assert.deepEqual(thread.video, { id: String(video._id), title: '第一講 外來鍵', atSec: 65 });
  assert.equal(thread.author.name, '小明');
  const toTeacher = await h.models.Notification.findOne({ source: 'discussion_thread' }).lean();
  assert.equal(String(toTeacher.recipientId), String(teacher.user._id));
  assert.equal(toTeacher.link, `/courses/${course._id}?view=study&tab=discuss&thread=${thread.id}`);
  assert.equal((await h.call('POST', base, { token: outsider.token, body: { title: 'x', body: 'y' } })).status, 403);
  assert.equal((await h.call('POST', base, { token: student.token, body: { title: '', body: 'y' } })).status, 400);

  const second = (await h.call('POST', base, { token: classmate.token, body: { title: '交易的隔離等級', body: '有人整理過嗎？' } })).body.data;

  const reply = await h.call('POST', `/api/discussions/${thread.id}/replies`, { token: classmate.token, body: { body: '可以，代表沒有參考任何資料。' } });
  assert.equal(reply.status, 201);
  assert.equal(reply.body.data.replyCount, 1);
  const toAuthor = await h.models.Notification.findOne({ source: 'discussion_reply' }).lean();
  assert.equal(String(toAuthor.recipientId), String(student.user._id));
  assert.equal(toAuthor.link, `/courses/${course._id}?tab=discuss&thread=${thread.id}`);
  assert.match(toAuthor.title, /小華回覆了你的討論/);

  const teacherReply = await h.call('POST', `/api/discussions/${thread.id}/replies`, { token: teacher.token, body: { body: '對，除非欄位設成 NOT NULL。' } });
  assert.equal(teacherReply.body.data.teacherReplied, true);
  assert.equal(teacherReply.body.data.replies[1].author.isTeacher, true);
  assert.match((await h.models.Notification.find({ source: 'discussion_reply' }).sort({ createdAt: -1 }).lean())[0].title, /^老師回覆了/);

  // The most recent activity first, pinned threads above everything.
  let listed = (await h.call('GET', base, { token: student.token })).body.data;
  assert.deepEqual(listed.items.map((t) => t.id), [thread.id, second.id]);
  assert.equal(listed.canModerate, false);
  assert.equal((await h.call('PUT', `/api/discussions/${second.id}/pin`, { token: student.token, body: { pinned: true } })).status, 403);
  await h.call('PUT', `/api/discussions/${second.id}/pin`, { token: teacher.token, body: { pinned: true } });
  listed = (await h.call('GET', base, { token: student.token })).body.data;
  assert.deepEqual(listed.items.map((t) => t.id), [second.id, thread.id]);
  assert.deepEqual((await h.call('GET', `${base}?q=隔離`, { token: student.token })).body.data.items.map((t) => t.id), [second.id]);

  // Only authors (and the teacher) delete posts.
  const replyId = reply.body.data.replies[0].id;
  assert.equal((await h.call('DELETE', `/api/discussions/${thread.id}/replies/${replyId}`, { token: student.token })).status, 403);
  const afterDelete = await h.call('DELETE', `/api/discussions/${thread.id}/replies/${replyId}`, { token: classmate.token });
  assert.equal(afterDelete.body.data.replyCount, 1);
  assert.equal((await h.call('DELETE', `/api/discussions/${second.id}`, { token: student.token })).status, 403);
  assert.equal((await h.call('DELETE', `/api/discussions/${thread.id}`, { token: student.token })).status, 200);
  assert.equal(await h.models.DiscussionReply.countDocuments({ threadId: thread.id }), 0);
  assert.equal(await h.models.Notification.countDocuments({ source: { $in: ['discussion_thread', 'discussion_reply'] } }), 1); // 小華's thread
  assert.equal((await h.call('DELETE', `/api/discussions/${second.id}`, { token: teacher.token })).status, 200);
});

// --- cleanup ----------------------------------------------------------------------------------

test('deleting a video or a course removes or detaches notes, quizzes and discussions', async () => {
  const { teacher, student, course, video } = await setup();
  const quiz = (await h.call('POST', `/api/courses/${course._id}/quizzes`, { token: teacher.token, body: { title: 'Q', videoId: String(video._id), questions: QUESTIONS(video._id) } })).body.data;
  await h.call('POST', `/api/courses/${course._id}/notes`, { token: student.token, body: { videoId: String(video._id), atSec: 3 } });
  const thread = (await h.call('POST', `/api/courses/${course._id}/discussions`, { token: student.token, body: { title: 't', body: 'b', videoId: String(video._id), atSec: 3 } })).body.data;

  assert.equal((await h.call('DELETE', `/api/videos/${video._id}`, { token: teacher.token })).status, 200);
  assert.equal(await h.models.VideoNote.countDocuments(), 0);
  const kept = await h.models.Quiz.findById(quiz.id).lean();
  assert.equal(kept.videoId, null);
  assert.equal(kept.questions[0].videoId, null);
  assert.equal(kept.questions[0].startSec, null);
  assert.equal((await h.models.DiscussionThread.findById(thread.id).lean()).videoId, null);

  const removed = await h.call('DELETE', `/api/courses/${course._id}`, { token: teacher.token });
  assert.equal(removed.status, 200, removed.text);
  assert.deepEqual([removed.body.data.quizzesDeleted, removed.body.data.discussionsDeleted], [1, 1]);
  assert.equal(await h.models.Quiz.countDocuments(), 0);
  assert.equal(await h.models.DiscussionThread.countDocuments(), 0);
  assert.equal(await h.models.Notification.countDocuments({ source: { $in: ['discussion_thread', 'quiz_published'] } }), 0);
});
