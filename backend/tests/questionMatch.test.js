'use strict';

/**
 * Fuzzy matching of a student's question to a teacher-certified one (utils/questionMatch):
 * different wordings of the same question are served the teacher's answer; questions that
 * only look alike (期中 / 期末, 作業 1 / 作業 2, 優點 / 缺點) are at most suggested.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { compareQuestions, chineseNumber, RELATED_SCORE, RELATED_SHARED } = require('../src/utils/questionMatch');

const verdict = (student, teacher) => {
  const result = compareQuestions(student, teacher);
  if (result.confident) return 'answer';
  return result.score >= RELATED_SCORE && result.shared >= RELATED_SHARED ? 'suggest' : 'none';
};

const CASES = [
  // Same question, other words: the teacher's answer is served.
  ['期中考範圍是什麼', '期中考考哪些範圍？', 'answer'],
  ['期中考要考什麼？', '期中考考哪些範圍？', 'answer'],
  ['請問老師這次期中考的考試範圍到哪裡', '期中考考哪些範圍？', 'answer'],
  ['midterm 範圍', '期中考考哪些範圍？', 'answer'],
  ['其中考考什麼', '期中考考哪些範圍？', 'answer'],
  ['when is the midterm', '期中考是什麼時候？', 'answer'],
  ['作業什麼時候要交', '作業的截止時間是什麼時候？', 'answer'],
  ['hw deadline', '作業的截止時間是什麼時候？', 'answer'],
  ['作業二什麼時候交', '作業 2 什麼時候交？', 'answer'],
  ['考試能帶小抄嗎', '可以帶小抄嗎？', 'answer'],
  ['foreign key 有什麼用', '外來鍵的功能是什麼？', 'answer'],
  ['外來鍵可以是null嗎', '外來鍵可以是空值嗎？', 'answer'],
  ['主鍵跟外來鍵差在哪', '主鍵和外來鍵有什麼不同？', 'answer'],
  ['3NF 是什麼', '第三正規化是什麼？', 'answer'],
  ['索引的優點', '索引的優點和缺點？', 'answer'],
  // Looks alike, is not the same question: suggested at most.
  ['期末考考哪些範圍', '期中考考哪些範圍？', 'suggest'],
  ['考試範圍', '期中考考哪些範圍？', 'suggest'],
  ['期中考什麼時候', '期中考考哪些範圍？', 'suggest'],
  ['期中考範圍和時間', '期中考考哪些範圍？', 'suggest'],
  ['期中考範圍有包含第五講嗎', '期中考考哪些範圍？', 'suggest'],
  ['作業2什麼時候交', '作業 1 什麼時候交？', 'suggest'],
  ['期末報告什麼時候交', '期末考是什麼時候？', 'suggest'],
  ['索引的缺點', '索引的優點是什麼？', 'suggest'],
  ['正規化的目的', '什麼是正規化？', 'suggest'],
  ['外來鍵是什麼', '外來鍵的功能是什麼？', 'suggest'],
  // Unrelated.
  ['外來鍵是什麼', '期中考考哪些範圍？', 'none'],
  ['2NF 是什麼', '第三正規化是什麼？', 'none'],
  ['你好', '期中考考哪些範圍？', 'none'],
];

for (const [student, teacher, expected] of CASES) {
  test(`「${student}」 vs 「${teacher}」: ${expected}`, () => {
    assert.equal(verdict(student, teacher), expected, JSON.stringify(compareQuestions(student, teacher)));
  });
}

test('Chinese numerals', () => {
  assert.equal(chineseNumber('三'), 3);
  assert.equal(chineseNumber('十'), 10);
  assert.equal(chineseNumber('十二'), 12);
  assert.equal(chineseNumber('二十'), 20);
  assert.equal(chineseNumber('九十九'), 99);
  assert.equal(chineseNumber('百'), null);
});
