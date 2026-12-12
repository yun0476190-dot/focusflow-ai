'use strict';

/**
 * Hybrid retrieval: glossary synonyms, homophone typo correction, keyword + vector fusion with
 * coverage, lecture focus, neighbouring context and the keyword-index cache.
 */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { env } = require('../src/config/env');
const { mockEmbed } = require('../src/utils/mockEmbedding');
const { canonicalText, findGlossaryMatches } = require('../src/utils/glossary');
const { correctQuery, editDistance } = require('../src/utils/queryCorrection');
const { buildLexicalIndex, planQuery, scoreQuery } = require('../src/utils/lexicalIndex');
const { retrieveSegments } = require('../src/services/retrieval.service');

const SEGMENTS = [
  '每張表都需要主鍵，主鍵是能唯一識別每一筆資料的欄位。',
  '外來鍵最重要的功能是維持參考完整性，避免孤兒紀錄。',
  '交易是一組必須一起成功或一起失敗的操作，例如轉帳。',
  '索引就像書的索引頁，讓資料庫不用掃描整張表。常見的索引有幾種結構。',
  '隔離性做得不好會出現髒讀、不可重複讀和幻讀。',
];
const index = buildLexicalIndex(SEGMENTS.map((text, i) => ({ segmentId: `s${i}`, videoId: 'v', startSec: i * 30, text })));
const search = (question) => {
  const plan = planQuery(question, index);
  const ranked = [...scoreQuery(index, plan)].sort((a, b) => b[1].lexical - a[1].lexical);
  return { plan, ranked };
};

test('canonical text and glossary matching: width, case, spacing, longest term, whole words', () => {
  assert.equal(canonicalText('Ｂ＋ 樹  與 Foreign   Key'), 'b+樹與foreign key');
  const preferred = (text) => findGlossaryMatches(canonicalText(text)).map((m) => m.group.preferred);
  assert.deepEqual(preferred('複合主鍵和 foreign key'), ['複合主鍵', '外來鍵'], 'longest term first');
  assert.deepEqual(preferred('LEFT JOIN 是什麼'), ['左外部合併']);
  assert.deepEqual(preferred('npm 的 pkg 指令'), [], '"pk" only matches a whole word');
});

test('typo correction: same-sounding words the course uses, one character at a time', () => {
  assert.equal(correctQuery('主見跟外來見差在哪', index).text, '主鍵跟外來鍵差在哪');
  assert.equal(correctQuery('所引是什麼', index).text, '索引是什麼');
  assert.equal(correctQuery('外來键', index).text, '外來鍵', 'simplified characters too');
  assert.equal(correctQuery('外來鍵的功能是什麼', index).text, '外來鍵的功能是什麼', 'a correctly spelt question is untouched');
  // 期中 and 幾種 sound alike once both characters change: never swap two characters.
  assert.equal(correctQuery('期中考考哪些範圍', index).text, '期中考考哪些範圍');
  assert.equal(correctQuery('trasaction 是什麼', index).text, 'transaction 是什麼');
  assert.equal(editDistance('trasaction', 'transaction', 2), 1);
  assert.equal(editDistance('nosql', 'sql', 1), 2, 'stops past the limit');
});

test('query plan: synonyms reach the lecture wording; an unseen concept covers nothing', () => {
  let { plan, ranked } = search('foreign key 有什麼用？');
  assert.deepEqual(plan.expansions, ['外來鍵']);
  assert.equal(ranked[0][0], 's1');
  assert.equal(ranked[0][1].coverage, 1);

  ({ ranked } = search('dirty read 是什麼？'));
  assert.equal(ranked[0][0], 's4');

  ({ plan, ranked } = search('主見跟外來見差在哪'));
  assert.deepEqual(plan.corrections, [
    { from: '主見', to: '主鍵' },
    { from: '外來見', to: '外來鍵' },
  ]);
  assert.ok(plan.searchText.includes('主鍵') && plan.searchText.includes('外來鍵'));
  assert.deepEqual(ranked.map(([key]) => key).slice(0, 2).sort(), ['s0', 's1']);

  ({ ranked } = search('子查詢要怎麼寫？'));
  assert.equal(ranked.length, 0, '子查詢 is a known concept this course never mentions');
});

// --- Database -----------------------------------------------------------------------------

before(h.startServer);
after(h.stopServer);
beforeEach(h.resetDb);

async function setup() {
  const teacher = await h.createUser('teacher');
  const student = await h.createUser('student');
  const course = await h.createCourse(teacher.user, { title: '資料庫系統' });
  await h.enroll(student.user, course);
  const v1 = await h.createProcessedVideo(
    course,
    teacher.user,
    [
      '各位同學好，今天介紹資料庫。',
      '每張表都需要主鍵，主鍵能唯一識別每一筆資料。',
      '如果一個欄位參考另一張表的主鍵，它就是外來鍵。',
      '外來鍵會檢查參考的資料真的存在，這叫參考完整性。',
      '下一講我們談正規化。',
    ],
    { title: '第 1 講：關聯式資料庫' },
  );
  const v2 = await h.createProcessedVideo(
    course,
    teacher.user,
    ['第二正規化要求非鍵屬性完全相依於整個主鍵。', '部分相依只會出現在複合主鍵，要拆表。', '第三正規化消除遞移相依。'],
    { title: '第 2 講：正規化' },
  );
  return { teacher, student, course, v1, v2, videos: [v1, v2] };
}

const retrieve = (videos, question, topK = undefined) =>
  retrieveSegments({
    topK,
    allowedVideoIds: videos.map((v) => String(v._id)),
    queryVector: mockEmbed(question, env.embedding.dimension),
    questionText: question,
    videos,
    embed: async (text) => mockEmbed(text, env.embedding.dimension),
  });

test('hybrid hits carry coverage and fused scores; neighbours follow as context', async () => {
  const { v1, videos } = await setup();
  const result = await retrieve(videos, 'foreign key 會檢查什麼？', 2);
  assert.equal(result.method, 'hybrid_memory');
  assert.deepEqual(result.query.expansions, ['外來鍵']);
  assert.equal(result.query.reembedded, true, 'the expanded wording is embedded again');
  const ranked = result.hits.filter((hit) => hit.method !== 'neighbor');
  assert.equal(ranked[0].segmentId, `${v1._id}_c3`);
  assert.ok(ranked[0].coverage >= 0.8 && ranked[0].fused > 0);
  assert.equal(ranked.length, 2);
  const neighbors = result.hits.filter((hit) => hit.method === 'neighbor');
  assert.ok(neighbors.length >= 1 && neighbors.length <= 4, JSON.stringify(result.hits));
  assert.ok(result.hits.indexOf(neighbors[0]) >= ranked.length, 'neighbours come after the ranked hits');
  for (const hit of neighbors) assert.ok(ranked.some((r) => r.segmentId === hit.neighborOf), 'each one is next to a ranked hit');
});

test('a question naming a lecture is searched in that lecture', async () => {
  const { v2, videos } = await setup();
  const result = await retrieve(videos, '第 2 講提到的主鍵是什麼？');
  assert.deepEqual(result.query.lectureFocus, [String(v2._id)]);
  assert.ok(result.hits.filter((hit) => hit.method !== 'neighbor').every((hit) => hit.videoId === String(v2._id)));
  // A lecture that does not talk about the question does not narrow the search.
  const loose = await retrieve(videos, '第 2 講提到的外來鍵是什麼？');
  assert.equal(loose.query.lectureFocus, null);
});

test('the keyword index follows transcript edits; keywords alone answer when no vector is comparable', async () => {
  const { v1, videos } = await setup();
  assert.equal((await retrieve(videos, '什麼是叢集索引？')).hits.filter((hit) => hit.coverage > 0).length, 0);
  await h.models.VideoSegment.updateOne({ segmentId: `${v1._id}_c4` }, { $set: { text: '下一講談叢集索引 clustered index。' } });
  const after = await retrieve(videos, '什麼是叢集索引？');
  assert.equal(after.hits[0].segmentId, `${v1._id}_c4`, 'the edited text is searchable at once');

  await h.models.VideoSegment.updateMany({}, { $set: { embeddingModel: 'retired-model' } });
  const fallback = await retrieve(videos, '外來鍵會檢查什麼？');
  assert.equal(fallback.method, 'keyword');
  assert.equal(fallback.hits[0].segmentId, `${v1._id}_c3`);
});

test('English terms and typos are answered from the lectures, and the runtime says how', async () => {
  const { student, course, v1 } = await setup();
  const ask = (question) => h.call('POST', '/api/qa/ask', { token: student.token, body: { courseId: String(course._id), question } });

  const english = await ask('primary key 是什麼？');
  assert.equal(english.body.data.status, 'answered', JSON.stringify(english.body));
  assert.equal(english.body.data.citations[0].segmentId, `${v1._id}_c1`);
  let stored = await h.models.Question.findById(english.body.data.questionId).lean();
  assert.equal(stored.runtime.retrievalMethod, 'hybrid_memory');
  assert.deepEqual(stored.runtime.retrievalQuery.expansions, ['主鍵']);

  const typo = await ask('外來見會檢查什麼');
  assert.equal(typo.body.data.status, 'answered', JSON.stringify(typo.body));
  assert.ok(typo.body.data.citations.some((c) => c.segmentId === `${v1._id}_c3`));
  assert.deepEqual(typo.body.data.searchCorrections, [{ from: '外來見', to: '外來鍵' }], 'the student sees the fix');
  stored = await h.models.Question.findById(typo.body.data.questionId).lean();
  assert.deepEqual(stored.runtime.retrievalQuery.corrections, [{ from: '外來見', to: '外來鍵' }]);

  const uncovered = await ask('子查詢要怎麼寫？');
  assert.equal(uncovered.body.data.status, 'no_match', 'sharing the word 查詢 is not enough');
});
