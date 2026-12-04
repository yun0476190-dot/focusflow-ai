'use strict';

const { env } = require('./env');

function buildCorsOptions(allowedOrigins = env.allowedOrigins) {
  const allowList = new Set(allowedOrigins);
  return {
    origin(origin, callback) {
      // Same-origin requests and server-to-server calls (LINE, pipeline) carry no Origin header.
      if (!origin) return callback(null, true);
      return callback(null, allowList.has(origin));
    },
    credentials: false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 600,
  };
}

module.exports = { buildCorsOptions };
