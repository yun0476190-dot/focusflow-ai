'use strict';

/**
 * Gemini resilience: the model chain (ANSWER_MODEL -> ANSWER_FALLBACK_MODELS) and the
 * extractive fallback when every model is overloaded. Gemini is stubbed at fetch level;
 * everything else (the test server itself) goes to the real fetch.
 */
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { env } = require('../src/config/env');
const llm = require('../src/services/llmClient.service');

const realFetch = globalThis.fetch;
const savedAnswer = { ...env.answer };
let geminiCalls = [];

/** respond(model, attempt) -> { status, body } for each generateContent call. */
function stubGemini(respond) {
  geminiCalls = [];
  globalThis.fetch = async (url, init) => {
    const match = String(url).match(/generativelanguage\.googleapis\.com\/v1beta\/models\/([^:]+):generateContent/);
    if (!match) return realFetch(url, init);
    const model = decodeURIComponent(match[1]);
    geminiCalls.push(model);
    const { status, body } = respond(model, geminiCalls.length);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
}

const overloaded = { status: 503, body: { error: { code: 503, message: 'This model is currently experiencing high demand.' } } };
const reply = (answer, used) => ({
  status: 200,
  body: { candidates: [{ content: { parts: [{ text: JSON.stringify({ answer, used }) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } },
});

before(h.startServer);
after(h.stopServer);
beforeEach(async () => {
  await h.resetDb();
  Object.assign(env.answer, savedAnswer, { provider: 'gemini', model: 'model-a', fallbackModels: ['model-b', 'model-a'], attemptTimeoutMs: 5000, timeoutMs: 15000 });
  env.geminiApiKey = 'test-key';
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(env.answer, savedAnswer);
  env.geminiApiKey = '';
});

const DB_TEXTS = [
  '外來鍵最重要的功能是維持參考完整性，資料庫會檢查參考的值真的存在。',
  '交易必須滿足 ACID：原子性、一致性、隔離性與持久性。',
];

async function setup() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫' });
  await h.enroll(student.user, course);
  await h.createProcessedVideo(course, teacher.user, DB_TEXTS, { title: '資料庫第一講', youtubeVideoId: 'abcdefghijk', sourceType: 'youtube' });
  return { student, course };
}
const ask = (token, courseId, question) => h.call('POST', '/api/qa/ask', { token, body: { courseId: String(courseId), question } });

test('model chain: primary first, fallbacks after, no duplicates', () => {
  assert.deepEqual(llm.geminiModelChain(), ['model-a', 'model-b']);
});

test('an overloaded model hands over to the next one in the chain', async () => {
  stubGemini((model) => (model === 'model-a' ? overloaded : reply('交易要滿足 ACID 四個特性。', ['S2'])));
  const result = await llm.generate({ system: 's', messages: [{ role: 'user', content: 'q' }], json: true });
  assert.deepEqual(geminiCalls, ['model-a', 'model-b']);
  assert.equal(result.model, 'model-b');
});

test('a rejected key or location (403) is not retried on other models', async () => {
  stubGemini(() => ({ status: 403, body: { error: { message: 'User location is not supported for the API use.' } } }));
  await assert.rejects(llm.generate({ system: 's', messages: [{ role: 'user', content: 'q' }] }), { code: 'ANSWER_GENERATION_FAILED' });
  assert.deepEqual(geminiCalls, ['model-a']);
});

test('every model overloaded: students get an extractive answer, it is not cached', async () => {
  const { student, course } = await setup();
  stubGemini(() => overloaded);
  const res = await ask(student.token, course._id, '交易的 ACID 是什麼？');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(geminiCalls, ['model-a', 'model-b']);
  assert.equal(res.body.data.status, 'answered');
  assert.match(res.body.data.answer, /AI 助教目前忙碌/);
  assert.match(res.body.data.answer, /ACID/);
  assert.ok(res.body.data.citations.length >= 1);
  const stored = await h.models.Question.findById(res.body.data.questionId).lean();
  assert.equal(stored.runtime.answerFallback, 'ANSWER_GENERATION_FAILED');
  assert.equal(stored.runtime.provider, 'template');
  assert.deepEqual(stored.runtime.answerAttempts.map((a) => [a.model, a.status]), [['model-a', 503], ['model-b', 503]]);
  assert.match(stored.runtime.answerAttempts[0].message, /high demand/);
  assert.equal(await h.models.Faq.countDocuments(), 0, 'fallback answers never enter the FAQ cache');

  // Model back: the same question is answered by the model, not by a cached fallback.
  stubGemini(() => reply('交易必須滿足原子性、一致性、隔離性與持久性。', ['S2']));
  const again = await ask(student.token, course._id, '交易的 ACID 是什麼？');
  assert.equal(again.status, 200);
  assert.doesNotMatch(again.body.data.answer, /AI 助教目前忙碌/);
  assert.equal(geminiCalls.length, 1);
});

test('overloaded and nothing relevant to quote: the outage error stands and costs no quota', async () => {
  const { student, course } = await setup();
  stubGemini(() => overloaded);
  const res = await ask(student.token, course._id, '今天午餐吃什麼比較好？');
  assert.ok([502, 200].includes(res.status), JSON.stringify(res.body));
  if (res.status === 502) {
    assert.equal(res.body.error.code, 'ANSWER_GENERATION_FAILED');
    const quota = await h.call('GET', '/api/qa/quota', { token: student.token });
    assert.equal(quota.status, 200);
    assert.equal(quota.body.data.used, 0);
  } else {
    // Retrieval found nothing at all: the normal "not enough material" reply, no model call.
    assert.equal(res.body.data.status, 'no_match');
  }
});
