'use strict';

/**
 * Creates/updates every Mongoose-declared index (unique, partial, TTL, compound).
 * Run after deploys that change schemas:  npm run db:ensure-indexes
 * `--sync` also drops indexes that are no longer declared (asks no questions: use with care).
 */
const models = require('../models');
const { env } = require('../config/env');
const { connectDatabase, disconnectDatabase } = require('../config/database');

async function main() {
  if (env.mongodbUri === 'memory') throw new Error('Set MONGODB_URI to a real database first');
  const sync = process.argv.includes('--sync');
  await connectDatabase(env.mongodbUri, { dbName: env.mongodbDbName });
  try {
    for (const [name, model] of Object.entries(models)) {
      if (sync) {
        const dropped = await model.syncIndexes();
        // eslint-disable-next-line no-console
        console.log(`${name.padEnd(20)} synced${dropped.length ? ` (dropped: ${dropped.join(', ')})` : ''}`);
      } else {
        await model.createIndexes();
        const indexes = await model.collection.indexes();
        // eslint-disable-next-line no-console
        console.log(`${name.padEnd(20)} ${indexes.map((i) => i.name).join(', ')}`);
      }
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
