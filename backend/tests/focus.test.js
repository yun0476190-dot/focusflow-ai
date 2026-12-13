'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dayKey, computeStreak, nagLevel } = require('../src/utils/streak');

test('台北時間跨日', () => {
  assert.equal(dayKey(new Date('2026-01-01T15:59:59Z')), '2026-01-01');
  assert.equal(dayKey(new Date('2026-01-01T16:00:00Z')), '2026-01-02');
});
test('連續天數', () => {
  assert.equal(computeStreak([], '2026-01-03'), 0);
  assert.equal(computeStreak(['2026-01-01', '2026-01-02'], '2026-01-03'), 2);
  assert.equal(computeStreak(['2026-01-02', '2026-01-03', '2026-01-03'], '2026-01-03'), 2);
  assert.equal(computeStreak(['2026-01-01'], '2026-01-03'), 0);
});
test('提醒等級', () => {
  const at = (h) => nagLevel(new Date(`2026-01-01T${h}:00:00+08:00`));
  assert.deepEqual([at('17'), at('18'), at('21'), at('23')], [0, 1, 2, 3]);
});
