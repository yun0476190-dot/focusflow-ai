'use strict';

/**
 * Code practice: the SQL sandbox (worker thread + sql.js), the course's sample database
 * settings, and the AI running the SQL of its answers on it (with one repair turn).
 */
const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { env } = require('../src/config/env');
const { inspectSetup, runQueries, blockedStatement } = require('../src/services/sqlSandbox.service');
const { extractSqlBlocks } = require('../src/services/answerCode.service');

const SETUP = [
  "CREATE TABLE 系所 (系所代碼 TEXT PRIMARY KEY, 系所名稱 TEXT NOT NULL);",
  "CREATE TABLE 學生 (學號 TEXT PRIMARY KEY, 姓名 TEXT NOT NULL, 系所代碼 TEXT REFERENCES 系所(系所代碼));",
  "INSERT INTO 系所 VALUES ('CS', '資訊工程學系'), ('IM', '資訊管理學系');",
  "INSERT INTO 學生 VALUES ('S1', '王小明', 'CS'), ('S2', '李小華', 'IM'), ('S3', '張大同', 'CS');",
].join('\n');

test('sandbox: setup is described; queries run in order on one database; errors are reported, not thrown', async () => {
  const { tables } = await inspectSetup(SETUP);
  assert.deepEqual(
    tables.map((t) => [t.name, t.rowCount, t.columns.map((c) => c.name)]),
    [
      ['系所', 2, ['系所代碼', '系所名稱']],
      ['學生', 3, ['學號', '姓名', '系所代碼']],
    ],
  );
  assert.equal(tables[1].columns[0].pk, true);

  const runs = await runQueries(SETUP, [
    "SELECT 姓名 FROM 學生 WHERE 系所代碼 = 'CS' ORDER BY 學號",
    "INSERT INTO 學生 VALUES ('S4', '陳怡君', 'CS')",
    "SELECT COUNT(*) AS 人數 FROM 學生 WHERE 系所代碼 = 'CS'",
    "INSERT INTO 學生 VALUES ('S5', '林志豪', 'XX')",
    'SELEC 1',
  ]);
  assert.deepEqual(runs[0].rows, [['王小明'], ['張大同']]);
  assert.equal(runs[1].changes, 1);
  assert.deepEqual(runs[2].rows, [[3]], 'the insert before it counts');
  assert.match(runs[3].error, /FOREIGN KEY/, 'foreign keys are enforced');
  assert.equal(runs[4].ok, false);
  assert.match(runs[4].error, /syntax error/);

  await assert.rejects(inspectSetup('CREATE TABLE x(;'), (error) => error.code === 'SANDBOX_SETUP_FAILED');
  await assert.rejects(inspectSetup("ATTACH DATABASE 'x.db' AS y"), (error) => error.code === 'SANDBOX_SETUP_FAILED');
});

test('sandbox limits: outside access, runaway queries and memory', async () => {
  assert.equal(blockedStatement("ATTACH DATABASE 'a.db' AS b"), 'ATTACH');
  assert.equal(blockedStatement("SELECT load_extension('x')"), 'load_extension');
  assert.equal(blockedStatement("VACUUM INTO '/tmp/x'"), 'VACUUM INTO');
  assert.equal(blockedStatement("SELECT 'attach' AS word -- detach"), null, 'strings and comments do not count');

  const [loop] = await runQueries('', ['WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT COUNT(*) FROM r'], { timeoutMs: 800 });
  assert.equal(loop.timedOut, true);
  const [huge, blob] = await runQueries('', ["SELECT length(printf('%.*c', 500000000, 'x'))", 'SELECT zeroblob(400000000)']);
  assert.match(huge.error, /out of memory/, 'SQLite heap is capped');
  assert.match(blob.error, /out of memory/);
  const [many] = await runQueries('', ['WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 500) SELECT n FROM r']);
  assert.equal(many.rowCount, 500);
  assert.equal(many.rows.length, 50);
  assert.equal(many.truncated, true);
});

test('SQL blocks are read from markdown answers', () => {
  const answer = '先看例子：\n```sql\nSELECT * FROM 學生;\n```\n再加條件：\n```SQL\nSELECT 姓名 FROM 學生 WHERE 學號 = \'S1\';\n```\n```python\nprint(1)\n```';
  assert.deepEqual(extractSqlBlocks(answer), ['SELECT * FROM 學生;', "SELECT 姓名 FROM 學生 WHERE 學號 = 'S1';"]);
});

// --- API ----------------------------------------------------------------------------------

const realFetch = globalThis.fetch;
const savedAnswer = { ...env.answer };
let geminiRequests = [];

/** Gemini answers with the replies in turn (the last one repeats). */
function stubGemini(...replies) {
  geminiRequests = [];
  globalThis.fetch = async (url, init) => {
    if (!/generativelanguage\.googleapis\.com/.test(String(url))) return realFetch(url, init);
    geminiRequests.push(JSON.parse(init.body));
    const reply = replies[Math.min(geminiRequests.length - 1, replies.length - 1)];
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(reply) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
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

async function setup({ sandbox = true } = {}) {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const outsider = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫系統' });
  await h.enroll(student.user, course);
  await h.createProcessedVideo(course, teacher.user, ['WHERE 用來過濾資料列，例如找出資訊系的學生。', 'JOIN 可以把多張表的資料接起來。'], { title: '第 1 講' });
  if (sandbox) {
    const res = await h.call('PATCH', `/api/courses/${course._id}`, { token: teacher.token, body: { sandbox: { sqlEnabled: true, sqlSetup: SETUP } } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  }
  return { teacher, student, outsider, course };
}

test('teachers set up the sample database; enrolled students get it to run in the browser', async () => {
  const { teacher, student, outsider, course } = await setup({ sandbox: false });
  const base = `/api/courses/${course._id}`;

  const bad = await h.call('PATCH', base, { token: teacher.token, body: { sandbox: { sqlEnabled: true, sqlSetup: 'CREATE TABLE x(;' } } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'SANDBOX_SETUP_FAILED');
  assert.match(bad.body.error.message, /syntax error/);
  assert.equal((await h.call('PATCH', base, { token: teacher.token, body: { sandbox: { sqlEnabled: 'yes' } } })).status, 400);

  const check = await h.call('POST', `${base}/sandbox/check`, { token: teacher.token, body: { sqlSetup: SETUP } });
  assert.equal(check.status, 200, JSON.stringify(check.body));
  assert.deepEqual(check.body.data.tables.map((t) => t.name), ['系所', '學生']);
  assert.equal((await h.call('POST', `${base}/sandbox/check`, { token: student.token, body: { sqlSetup: SETUP } })).status, 403);

  const saved = await h.call('PATCH', base, { token: teacher.token, body: { sandbox: { sqlEnabled: true, pythonEnabled: true, sqlSetup: SETUP } } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.data.sandbox, { sqlEnabled: true, pythonEnabled: true });

  const got = await h.call('GET', `${base}/sandbox`, { token: student.token });
  assert.equal(got.status, 200);
  assert.equal(got.body.data.sqlSetup, SETUP);
  assert.deepEqual(got.body.data.schema.map((t) => [t.name, t.rowCount]), [['系所', 2], ['學生', 3]]);
  assert.equal((await h.call('GET', `${base}/sandbox`, { token: outsider.token })).status, 403);

  // Turning SQL off hides the script; the stored one comes back when it is turned on again.
  await h.call('PATCH', base, { token: teacher.token, body: { sandbox: { sqlEnabled: false } } });
  const off = await h.call('GET', `${base}/sandbox`, { token: student.token });
  assert.deepEqual([off.body.data.sqlEnabled, off.body.data.sqlSetup, off.body.data.pythonEnabled], [false, '', true]);
});

test('the AI writes SQL for the sample database, which is run and shown with the answer', async () => {
  const { student, course } = await setup();
  stubGemini({ mode: 'transcript', answer: "可以用 WHERE 過濾：\n```sql\nSELECT 姓名 FROM 學生 WHERE 系所代碼 = 'CS' ORDER BY 學號;\n```", used: ['S1'] });
  const res = await h.call('POST', '/api/qa/ask', { token: student.token, body: { courseId: String(course._id), question: 'WHERE 怎麼找出資訊系的學生？' } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const [run] = res.body.data.codeRuns;
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.deepEqual(run.rows, [['王小明'], ['張大同']]);
  const system = geminiRequests[0].systemInstruction.parts[0].text;
  assert.match(system, /學生\(學號 TEXT 主鍵, 姓名 TEXT, 系所代碼 TEXT\)，3 筆/, 'the prompt carries the schema');
  assert.match(system, /```sql/);
});

test('SQL that fails is sent back once with the error; the fixed answer replaces it', async () => {
  const { student, course } = await setup();
  stubGemini(
    { mode: 'transcript', answer: '```sql\nSELECT name FROM students;\n```', used: ['S1'] },
    { mode: 'transcript', answer: '```sql\nSELECT 姓名 FROM 學生 ORDER BY 學號;\n```', used: ['S1'] },
  );
  const conv = await h.call('POST', `/api/courses/${course._id}/conversations`, { token: student.token, body: {} });
  const sent = await h.call('POST', `/api/conversations/${conv.body.data.id}/messages`, { token: student.token, body: { content: '怎麼列出所有學生的名字？' } });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(geminiRequests.length, 2, 'one repair turn');
  const feedback = geminiRequests[1].contents.at(-1).parts[0].text;
  assert.match(feedback, /no such table: students/);
  const message = sent.body.data.assistantMessage;
  assert.match(message.content, /FROM 學生/);
  assert.equal(message.codeRuns[0].ok, true);
  assert.equal(message.codeRuns[0].rowCount, 3);

  const listed = await h.call('GET', `/api/conversations/${conv.body.data.id}/messages`, { token: student.token });
  assert.equal(listed.body.data.messages.at(-1).codeRuns[0].rowCount, 3, 'kept with the message');
  const question = await h.models.Question.findOne({ courseId: course._id }).lean();
  assert.equal(question.runtime.sqlRepaired, true);
  assert.equal(question.runtime.tokens.totalTokens, 30, 'the repair turn is counted');
});
