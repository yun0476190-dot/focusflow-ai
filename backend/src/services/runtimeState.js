'use strict';

/** Facts only known once the process is running (actual port, resolved Mongo URI). */
const state = {
  backendUrl: null,
  mongoUri: null,
  startedAt: new Date(),
};

module.exports = {
  setBackendUrl(url) {
    state.backendUrl = url;
  },
  setMongoUri(uri) {
    state.mongoUri = uri;
  },
  get() {
    return { ...state };
  },
};
