'use strict';

/**
 * Deterministic, dependency-free "hashing trick" embedding used when EMBEDDING_PROVIDER=mock.
 * It lets the whole pipeline (ingest -> retrieval -> answer) run without API keys.
 *
 * The algorithm MUST stay byte-for-byte identical to STT_Whisper/src/mock_embedding.py;
 * shared/fixtures/mock_embedding_fixture.json is checked by both test suites.
 */

const UNIT_PATTERN = /[a-z0-9]+|[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/g;

const STOPWORDS = new Set([
  '的', '了', '是', '在', '我', '你', '他', '她', '它', '們', '这', '這', '那', '有', '和', '與',
  '就', '也', '都', '嗎', '呢', '吧', '啊', '喔', '一', '個', '什', '麼', '怎', '樣', '為', '要',
  '會', '能', '可', '請', '問', '說', '到', '對', '得', '著', '過', '還', '再', '很', '把', '被',
  '讓', '給', '從', '如', '何', '哪', '誰', '些', '嗯', '欸', '耶', '哦', '囉', '而', '或', '及',
  'the', 'a', 'an', 'of', 'to', 'is', 'are', 'and', 'or', 'in', 'on', 'what', 'how', 'why',
]);

function fnv1a32(text) {
  const bytes = Buffer.from(text, 'utf8');
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function tokenizeUnits(text) {
  const normalized = String(text || '').normalize('NFKC').toLowerCase();
  return normalized.match(UNIT_PATTERN) || [];
}

function mockEmbed(text, dimension = 3072) {
  const vector = new Array(dimension).fill(0);
  const units = tokenizeUnits(text);
  const features = [];
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i];
    features.push([unit, STOPWORDS.has(unit) ? 0.2 : 1.0]);
    if (i + 1 < units.length) {
      const next = units[i + 1];
      const bothStop = STOPWORDS.has(unit) && STOPWORDS.has(next);
      features.push([`${unit}|${next}`, bothStop ? 0.2 : 1.5]);
    }
  }
  for (const [feature, weight] of features) {
    const index = fnv1a32(feature) % dimension;
    const sign = (fnv1a32(`#${feature}`) & 1) === 1 ? 1 : -1;
    vector[index] += sign * weight;
  }
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (!norm) return vector;
  return vector.map((value) => value / norm);
}

/**
 * Content features of a text: non-stopword latin words and CJK bigrams that are not two
 * stopwords. Used to decide whether a segment genuinely talks about the question.
 */
function contentFeatures(text) {
  const units = tokenizeUnits(text);
  const features = new Set();
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i];
    if (/^[a-z0-9]+$/.test(unit)) {
      if (!STOPWORDS.has(unit) && unit.length > 1) features.add(unit);
      continue;
    }
    const next = units[i + 1];
    if (next && !/^[a-z0-9]+$/.test(next) && !(STOPWORDS.has(unit) || STOPWORDS.has(next))) features.add(`${unit}${next}`);
  }
  return features;
}

module.exports = { mockEmbed, tokenizeUnits, contentFeatures, fnv1a32, STOPWORDS };
