'use strict';

/**
 * Creates the MongoDB Atlas Vector Search index used when QA_VECTOR_SEARCH_MODE=atlas.
 * Needs an Atlas cluster (M10+ or a free/flex tier with Search) and QA_ATLAS_VECTOR_INDEX_NAME.
 *   npm run db:ensure-vector-indexes            # create if missing
 *   npm run db:ensure-vector-indexes -- --print # only print the definition
 */
const mongoose = require('mongoose');
const { env } = require('../config/env');
const { connectDatabase, disconnectDatabase } = require('../config/database');

function definitions() {
  const vectorField = (dimension) => ({ type: 'vector', path: 'embedding', numDimensions: dimension, similarity: 'cosine' });
  const filters = ['videoId', 'courseId', 'embeddingProvider', 'embeddingModel', 'embeddingDimension'].map((path) => ({ type: 'filter', path }));
  return [
    {
      collection: env.collections.segmentText,
      name: env.qa.atlasVectorIndexName || 'video_segments_text_vector',
      definition: { fields: [vectorField(env.embedding.dimension), ...filters] },
    },
    {
      collection: env.collections.segmentParent,
      name: `${env.qa.atlasVectorIndexName || 'video_segments_text_vector'}_parent`,
      definition: { fields: [vectorField(env.embedding.dimension), { type: 'filter', path: 'videoId' }, { type: 'filter', path: 'isActive' }] },
    },
  ];
}

async function main() {
  const defs = definitions();
  if (process.argv.includes('--print')) {
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(defs, null, 2));
    return;
  }
  if (env.mongodbUri === 'memory') throw new Error('Atlas Vector Search needs MONGODB_URI pointing at an Atlas cluster');
  await connectDatabase(env.mongodbUri, { dbName: env.mongodbDbName });
  try {
    const db = mongoose.connection.db;
    for (const { collection, name, definition } of defs) {
      const coll = db.collection(collection);
      const existing = await coll.listSearchIndexes(name).toArray().catch(() => []);
      if (existing.length) {
        // eslint-disable-next-line no-console
        console.log(`${collection}.${name}: exists (status ${existing[0].status})`);
        continue;
      }
      await coll.createSearchIndex({ name, type: 'vectorSearch', definition });
      // eslint-disable-next-line no-console
      console.log(`${collection}.${name}: created – Atlas builds it in the background`);
    }
  } finally {
    await disconnectDatabase();
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error.message);
  process.exitCode = 1;
});

module.exports = { definitions };
