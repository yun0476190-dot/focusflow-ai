'use strict';

const { env, assertProductionSafety } = require('./config/env');
const { connectDatabase, disconnectDatabase, getResolvedMongoUri, isMemoryDatabase } = require('./config/database');
const { createApp } = require('./app');
const runtimeState = require('./services/runtimeState');
const logger = require('./utils/logger');

async function runBootRecovery() {
  const { recoverQueuedVideos } = require('./services/videoProcessing.service');
  const { recoverInterruptedUploads } = require('./services/youtubeUpload.service');
  const { failStalePendingMessages } = require('./services/conversation.service');
  const { startShortsSyncLoop } = require('./services/shortAsset.service');
  const results = await Promise.allSettled([recoverQueuedVideos(), recoverInterruptedUploads(), failStalePendingMessages(0)]);
  results.forEach((result, index) => {
    const name = ['videos', 'youtube', 'messages'][index];
    if (result.status === 'fulfilled') logger.info('boot_recovery', { name, result: result.value });
    else logger.error('boot_recovery_failed', { name, error: result.reason?.message });
  });
  if (env.youtube.shortsSyncEnabled) startShortsSyncLoop(env.youtube.shortsSyncIntervalMinutes);
}

async function start() {
  assertProductionSafety();
  await connectDatabase(env.mongodbUri, { dbName: env.mongodbDbName });
  runtimeState.setMongoUri(getResolvedMongoUri());
  logger.info('database_connected', { memory: isMemoryDatabase(), dbName: env.mongodbDbName });

  if (env.demoSeedEnabled || isMemoryDatabase()) {
    const { seedDemo } = require('./scripts/seedDemo');
    // A failed seed (missing admin password, embedding provider down) must not keep the
    // site offline: log it and serve; the next start tries again.
    try {
      logger.info('demo_seed', await seedDemo({ reset: false }));
    } catch (error) {
      logger.error('demo_seed_failed', { error: error.message });
    }
  }

  const app = createApp();
  const server = app.listen(env.port, () => {
    const port = server.address().port;
    runtimeState.setBackendUrl(`http://127.0.0.1:${port}`);
    logger.info('server_started', { port, env: env.nodeEnv, docs: `http://localhost:${port}/api/docs` });
    // eslint-disable-next-line no-console
    if (!env.isProduction) console.log(`\n  FocusFlow AI backend  ->  http://localhost:${port}/api/health\n  API docs            ->  http://localhost:${port}/api/docs\n`);
  });
  // Long uploads (500 MB) must not be cut by the default request timeout.
  server.requestTimeout = 30 * 60 * 1000;
  server.headersTimeout = 65 * 1000;
  require('./services/focus.service').startNagScheduler();
  runBootRecovery().catch((error) => logger.error('boot_recovery_crashed', { error: error.message }));
  const { startKeepAlive, keepAliveUrl } = require('./services/keepAlive.service');
  startKeepAlive({ url: keepAliveUrl(env), intervalMinutes: env.keepAlive.intervalMinutes, logger });

  const shutdown = async (signal) => {
    logger.info('shutdown', { signal });
    server.close();
    await disconnectDatabase().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) {
  start().catch((error) => {
    // eslint-disable-next-line no-console
    console.error(error);
    process.exit(1);
  });
}

module.exports = { start };
