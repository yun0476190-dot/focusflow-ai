'use strict';

const mongoose = require('mongoose');
const { env } = require('./env');

let memoryServer = null;
let resolvedUri = null;

/**
 * Connects Mongoose. MONGODB_URI=memory starts a throw-away mongod via
 * mongodb-memory-server (development/test convenience only - data is lost on exit).
 */
async function connectDatabase(uri = env.mongodbUri, options = {}) {
  let target = uri;
  if (uri === 'memory') {
    // eslint-disable-next-line global-require
    const { MongoMemoryServer } = require('mongodb-memory-server');
    memoryServer = await MongoMemoryServer.create();
    target = memoryServer.getUri();
  }
  mongoose.set('strictQuery', true);
  await mongoose.connect(target, {
    dbName: options.dbName || env.mongodbDbName,
    serverSelectionTimeoutMS: 15_000,
  });
  resolvedUri = target;
  return mongoose.connection;
}

/** The URI actually connected to (useful for handing the memory-server URI to the AI pipeline). */
function getResolvedMongoUri() {
  return resolvedUri;
}

function isMemoryDatabase() {
  return Boolean(memoryServer);
}

async function disconnectDatabase() {
  await mongoose.disconnect();
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
  resolvedUri = null;
}

function databaseReadyState() {
  const states = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' };
  return states[mongoose.connection.readyState] || 'unknown';
}

module.exports = { connectDatabase, disconnectDatabase, getResolvedMongoUri, isMemoryDatabase, databaseReadyState };
