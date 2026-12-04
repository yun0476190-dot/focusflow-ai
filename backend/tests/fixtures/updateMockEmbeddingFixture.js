'use strict';

/**
 * Regenerates shared/fixtures/mock_embedding_fixture.json from the JS implementation.
 * The Python pipeline test (STT_Whisper/tests/test_mock_embedding.py) must reproduce it
 * exactly, which proves both sides embed text identically.
 *   npm run fixtures:update
 */
const fs = require('fs');
const path = require('path');
const { mockEmbed, tokenizeUnits, contentFeatures, fnv1a32 } = require('../../src/utils/mockEmbedding');

const FIXTURE_PATH = path.resolve(__dirname, '../../../shared/fixtures/mock_embedding_fixture.json');
const DIMENSION = 64;
const TEXTS = [
  '外來鍵最重要的功能是維持參考完整性。',
  '什麼是第三正規化？',
  'SQL 的 SELECT 與 JOIN 用法',
  'B+ Tree index makes range queries fast',
  'ＡＢＣ　全形字與 NFKC',
  '交易必須滿足 ACID：原子性、一致性、隔離性、持久性',
  '',
  'の　ひらがな と 한국어 混合',
];

function round(value) {
  return Number(value.toFixed(10));
}

function buildFixture() {
  return {
    algorithm: 'mock-hash-v1',
    dimension: DIMENSION,
    fnv1a32: ['', 'a', '外來鍵', 'sql|join'].map((text) => ({ text, hash: fnv1a32(text) })),
    cases: TEXTS.map((text) => ({
      text,
      units: tokenizeUnits(text),
      contentFeatures: [...contentFeatures(text)].sort(),
      vector: mockEmbed(text, DIMENSION).map(round),
    })),
  };
}

if (require.main === module) {
  fs.mkdirSync(path.dirname(FIXTURE_PATH), { recursive: true });
  fs.writeFileSync(FIXTURE_PATH, `${JSON.stringify(buildFixture(), null, 1)}\n`, 'utf8');
  // eslint-disable-next-line no-console
  console.log(`wrote ${FIXTURE_PATH}`);
}

module.exports = { buildFixture, FIXTURE_PATH };
