'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

require('./helpers');
const { listRoutes } = require('../src/routes');
const endpoints = require('../src/docs/endpoints');
const { buildSpec } = require('../src/scripts/buildOpenApi');
const { buildFixture, FIXTURE_PATH } = require('./fixtures/updateMockEmbeddingFixture');
const { computeCosineSimilarity, l2Normalize, atlasScoreToCosine } = require('../src/utils/vectorSimilarity');
const { normalizeQuestion, looksLikeBrokenEncoding } = require('../src/utils/textEncoding');
const { startOfTaipeiDay } = require('../src/utils/time');
const { parseModelJson } = require('../src/services/llmClient.service');
const { stripLabels, isNoAnswerReply } = require('../src/services/answerGeneration.service');

const toSpecPath = (p) => p.replace(/:(\w+)/g, '{$1}');

test('every route is documented and every documented operation exists', () => {
  const routes = new Set(listRoutes().map((r) => `${r.method} ${toSpecPath(r.path)}`));
  const documented = new Set(endpoints.map(([method, route]) => `${method} ${route}`));
  const undocumented = [...routes].filter((r) => !documented.has(r));
  const phantom = [...documented].filter((d) => !routes.has(d));
  assert.deepEqual(undocumented, [], 'routes missing from src/docs/endpoints.js');
  assert.deepEqual(phantom, [], 'documented operations without a route');
});

test('openapi.yaml is up to date with src/docs/endpoints.js', () => {
  const file = path.join(__dirname, '..', 'src', 'docs', 'openapi.yaml');
  const onDisk = yaml.load(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(onDisk, JSON.parse(JSON.stringify(buildSpec())), 'run `npm run docs:openapi`');
});

test('mock embedding matches the shared fixture used by the Python pipeline', () => {
  const expected = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
  assert.deepEqual(buildFixture(), expected, 'run `npm run fixtures:update` and re-run the Python tests');
});

test('vector helpers', () => {
  assert.equal(computeCosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(computeCosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(computeCosineSimilarity([1, 0], [1, 0, 0]), null);
  assert.equal(computeCosineSimilarity([0, 0], [1, 0]), null);
  const n = l2Normalize([3, 4]);
  assert.ok(Math.abs(n[0] - 0.6) < 1e-12 && Math.abs(n[1] - 0.8) < 1e-12);
  assert.equal(atlasScoreToCosine(1), 1);
  assert.equal(atlasScoreToCosine(0.5), 0);
});

test('text helpers', () => {
  assert.equal(normalizeQuestion(' 什麼是 第三正規化？ '), '什麼是第三正規化');
  assert.equal(normalizeQuestion('ＡＢＣ?'), 'abc');
  assert.equal(looksLikeBrokenEncoding('正常的中文問題'), false);
  assert.equal(looksLikeBrokenEncoding('å¤–ä¾†éµ'), true);
  // 2026-01-01T15:59:59Z is 23:59:59 Taipei on Jan 1 -> day starts 2025-12-31T16:00Z
  assert.equal(startOfTaipeiDay(new Date('2026-01-01T15:59:59Z')).toISOString(), '2025-12-31T16:00:00.000Z');
  assert.equal(startOfTaipeiDay(new Date('2026-01-01T16:00:00Z')).toISOString(), '2026-01-01T16:00:00.000Z');
});

test('model output parsing is tolerant', () => {
  assert.deepEqual(parseModelJson('```json\n{"answer":"a","used":["S1"]}\n```'), { answer: 'a', used: ['S1'] });
  assert.deepEqual(parseModelJson('好的：{"answer":"b","used":[]} 以上'), { answer: 'b', used: [] });
  assert.equal(parseModelJson('not json'), null);
  assert.equal(stripLabels('外來鍵維持完整性 [S1]。（S2, S3）'), '外來鍵維持完整性 。');
  assert.equal(isNoAnswerReply('目前資料庫片段不足以回答這個問題。'), true);
  assert.equal(isNoAnswerReply('外來鍵是…'), false);
});
