'use strict';

/**
 * Cosine similarity (manual eq. 7-2-1). Returns null when the vectors are not comparable
 * (different dimension, empty or zero vectors) so callers can fall back instead of guessing.
 */
function computeCosineSimilarity(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length || left.length === 0) {
    return null;
  }
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (!leftNorm || !rightNorm) return null;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

function l2Normalize(vector) {
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (!norm) return vector.slice();
  return vector.map((value) => value / norm);
}

/** Atlas reports cosine scores as (1 + cos) / 2 (manual eq. 7-2-3). */
function atlasScoreToCosine(score) {
  return score * 2 - 1;
}

module.exports = { computeCosineSimilarity, l2Normalize, atlasScoreToCosine };
