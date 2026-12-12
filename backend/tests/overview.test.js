'use strict';

/**
 * Overview questions ("這門課的重點是什麼？", "第 2 講在講什麼？") are answered from an outline of
 * every lecture instead of a similarity search, which cannot find "the course" in any segment.
 */
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { env } = require('../src/config/env');
const { detectOverview, orderVideos } = require('../src/utils/overviewIntent');

const VIDEOS = [
  { _id: 'v3', title: '第 3 講：索引與交易（ACID）', week: 3 },
  { _id: 'v1', title: '第 1 講：關聯式資料庫與 SQL 基礎', week: 1 },
  { _id: 'v2', title: '第二講 正規化', week: 2 },
  { _id: 'v9', title: 'JOIN 合併查詢', week: 9 },
];
const ids = (overview) => overview.videos.map((v) => v._id);

test('detectOverview: course, lecture and title references; topical questions stay normal', () => {
  for (const q of ['這門課的重點是什麼？', '這堂課在講啥', '可以整理一下這門課的重點嗎', '這門課可以學到什麼？', '重點是什麼']) {
    assert.equal(detectOverview(q, VIDEOS)?.scope, 'course', q);
  }
  assert.equal(detectOverview('資料庫系統這門課在教什麼', VIDEOS, { courseTitle: '資料庫系統' })?.scope, 'course');
  assert.deepEqual(ids(detectOverview('這門課的重點是什麼？', VIDEOS)), ['v1', 'v2', 'v3', 'v9'], 'course order follows the weeks');

  assert.deepEqual(ids(detectOverview('第 3 講的重點是什麼？', VIDEOS)), ['v3']);
  assert.deepEqual(ids(detectOverview('第2講在講什麼', VIDEOS)), ['v2'], 'title "第二講" matches the number 2');
  assert.deepEqual(ids(detectOverview('第一講的內容', VIDEOS)), ['v1']);
  assert.deepEqual(ids(detectOverview('第 9 週在教什麼？', VIDEOS)), ['v9'], 'weeks match video.week');
  assert.deepEqual(ids(detectOverview('「索引與交易（ACID）」在講什麼？', VIDEOS)), ['v3'], 'a quoted title names the video');
  assert.deepEqual(ids(detectOverview('JOIN 合併查詢這支影片的重點', VIDEOS)), ['v9']);

  for (const q of ['外來鍵的重點是什麼？', '第 3 講提到的 B+ 樹是什麼？', '外來鍵是什麼', '交易的重點有哪些', '第 3 講', '這門課期中考考什麼']) {
    assert.equal(detectOverview(q, VIDEOS), null, q);
  }
  assert.equal(detectOverview('這門課的重點是什麼？', []), null, 'no videos, nothing to outline');
});

test('detectOverview: the latest message decides which lecture a follow-up means', () => {
  const merged = '第 3 講的重點是什麼？ 那第 2 講呢？';
  assert.deepEqual(ids(detectOverview(merged, VIDEOS)), ['v2', 'v3']);
  assert.deepEqual(ids(detectOverview(merged, VIDEOS, { focus: '那第 2 講呢？' })), ['v2']);
});

test('orderVideos: week, lesson, lecture number in the title', () => {
  const ordered = orderVideos([
    { _id: 'c', title: '第 10 講' },
    { _id: 'b', title: '第 2 講' },
    { _id: 'a', title: '期末回顧', week: 1, lesson: 2 },
    { _id: 'z', title: '開課說明', week: 1, lesson: 1 },
  ]);
  assert.deepEqual(ordered.map((v) => v._id), ['z', 'a', 'b', 'c']);
});

// --- API ----------------------------------------------------------------------------------

const realFetch = globalThis.fetch;
const savedAnswer = { ...env.answer };

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);
afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(env.answer, savedAnswer);
  env.geminiApiKey = '';
});

const LECTURES = {
  1: ['今天是第一堂課，我們先認識什麼是資料庫與資料庫管理系統。', '主鍵能唯一識別每一筆資料，外來鍵用來維持參考完整性。'],
  2: ['這一講談正規化，目的是減少資料重複與更新異常。', '第一正規化要求欄位是單一值，第三正規化消除遞移相依。', '總結：設計時先做到第三正規化。'],
  3: ['今天的主題是索引與交易。', '索引常用 B+ 樹，交易要滿足 ACID。'],
};

async function setup() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫系統' });
  await h.enroll(student.user, course);
  // Uploaded out of order: the outline must still follow the lecture numbers.
  const v3 = await h.createProcessedVideo(course, teacher.user, LECTURES[3], { title: '第 3 講：索引與交易' });
  const v1 = await h.createProcessedVideo(course, teacher.user, LECTURES[1], { title: '第 1 講：資料庫導論' });
  const v2 = await h.createProcessedVideo(course, teacher.user, LECTURES[2], { title: '第 2 講：正規化' });
  return { teacher, student, course, v1, v2, v3 };
}

const ask = (token, courseId, question) => h.call('POST', '/api/qa/ask', { token, body: { courseId: String(courseId), question } });

test('the starter question "這門課的重點是什麼？" gets one cited line per lecture, in lecture order', async () => {
  const { student, course, v1, v2, v3 } = await setup();
  const res = await ask(student.token, course._id, '這門課的重點是什麼？');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const data = res.body.data;
  assert.equal(data.status, 'answered');
  assert.match(data.answer, /這門課共有 3 支影片/);
  assert.deepEqual(
    data.citations.map((c) => c.videoId),
    [v1, v2, v3].map((v) => String(v._id)),
    'one citation per lecture, more than QA_CITATION_LIMIT allows for normal answers',
  );
  assert.ok(data.answer.indexOf('第 1 講') < data.answer.indexOf('第 2 講') && data.answer.indexOf('第 2 講') < data.answer.indexOf('第 3 講'));
  const stored = await h.models.Question.findById(data.questionId).lean();
  assert.equal(stored.runtime.retrievalMethod, 'overview_course');
  assert.equal(await h.models.Faq.countDocuments(), 0, 'overview answers stay out of the FAQ cache');
});

test('"第 2 講在講什麼？" outlines only that lecture; topical questions still use search', async () => {
  const { student, course, v2 } = await setup();
  const res = await ask(student.token, course._id, '第 2 講在講什麼？');
  assert.equal(res.body.data.status, 'answered', JSON.stringify(res.body));
  assert.ok(res.body.data.citations.length >= 2);
  assert.ok(res.body.data.citations.every((c) => c.videoId === String(v2._id)));
  assert.match(res.body.data.answer, /《第 2 講：正規化》的重點依序是/);

  const topical = await ask(student.token, course._id, '外來鍵的重點是什麼？');
  assert.equal(topical.body.data.status, 'answered');
  const stored = await h.models.Question.findById(topical.body.data.questionId).lean();
  assert.doesNotMatch(stored.runtime.retrievalMethod, /^overview/);
});

test('conversation follow-up "那第 3 講呢？" switches the outline to lecture 3', async () => {
  const { student, course, v1, v3 } = await setup();
  const conv = await h.call('POST', `/api/courses/${course._id}/conversations`, { token: student.token, body: {} });
  const cid = conv.body.data.id;
  const first = await h.call('POST', `/api/conversations/${cid}/messages`, { token: student.token, body: { content: '第 1 講的重點是什麼？' } });
  assert.ok(first.body.data.assistantMessage.sources.every((s) => s.videoId === String(v1._id)), JSON.stringify(first.body));
  const follow = await h.call('POST', `/api/conversations/${cid}/messages`, { token: student.token, body: { content: '那第 3 講呢？' } });
  const sources = follow.body.data.assistantMessage.sources;
  assert.ok(sources.length >= 1, JSON.stringify(follow.body));
  assert.ok(sources.every((s) => s.videoId === String(v3._id)));
});

test('with a model, the overview prompt carries every lecture and asks for a per-lecture outline', async () => {
  const { student, course } = await setup();
  Object.assign(env.answer, { provider: 'gemini', model: 'model-a', fallbackModels: [], attemptTimeoutMs: 5000, timeoutMs: 15000 });
  env.geminiApiKey = 'test-key';
  let prompt = '';
  globalThis.fetch = async (url, init) => {
    if (!/generativelanguage\.googleapis\.com/.test(String(url))) return realFetch(url, init);
    prompt = JSON.stringify(JSON.parse(init.body).contents);
    const answer = { answer: '1. 第 1 講：資料庫導論\n2. 第 2 講：正規化\n3. 第 3 講：索引與交易', used: ['S1', 'S3', 'S6'] };
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const res = await ask(student.token, course._id, '這門課的重點是什麼？');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.match(prompt, /逐講條列/);
  for (const title of ['第 1 講：資料庫導論', '第 2 講：正規化', '第 3 講：索引與交易']) assert.ok(prompt.includes(title), title);
  assert.equal(res.body.data.citations.length, 3);
  assert.match(res.body.data.answer, /^1\. 第 1 講/);
});
