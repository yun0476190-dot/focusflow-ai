'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const { env, repoRoot } = require('./config/env');
const { buildCorsOptions } = require('./config/cors');
const { securityHeaders } = require('./middleware/securityHeaders.middleware');
const { errorHandler, notFoundHandler } = require('./middleware/error.middleware');
const { router } = require('./routes');
const { KEEP_ALIVE_HEADER } = require('./services/keepAlive.service');

const OPENAPI_PATH = path.join(__dirname, 'docs', 'openapi.yaml');
const FRONTEND_DIST = path.join(repoRoot, 'frontend', 'focus-flow', 'dist');

function mountApiDocs(app) {
  if (!fs.existsSync(OPENAPI_PATH)) return;
  const yaml = require('js-yaml');
  const swaggerUi = require('swagger-ui-express');
  const spec = yaml.load(fs.readFileSync(OPENAPI_PATH, 'utf8'));
  app.get('/api/docs/openapi.json', (req, res) => res.json(spec));
  // Swagger UI needs inline scripts/styles: relax the API CSP for the docs page only.
  app.use(
    '/api/docs',
    (req, res, next) => {
      res.removeHeader('Content-Security-Policy');
      next();
    },
    swaggerUi.serve,
    swaggerUi.setup(spec, { customSiteTitle: 'FocusFlow AI API' }),
  );
}

/** Optional single-process deployment: serve the built SPA from the same origin. */
function mountFrontend(app) {
  if (!fs.existsSync(path.join(FRONTEND_DIST, 'index.html'))) return;
  // Code practice runtimes keep their file names across versions: always revalidate (ETag).
  app.use('/sandbox', express.static(path.join(FRONTEND_DIST, 'sandbox'), { index: false, maxAge: 0 }));
  app.use('/sandbox', (req, res) => res.status(404).end());
  app.use(express.static(FRONTEND_DIST, { index: false, maxAge: env.isProduction ? '7d' : 0 }));
  app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(FRONTEND_DIST, 'index.html')));
}

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (env.isProduction) app.set('trust proxy', 1);

  app.use(securityHeaders);
  app.use('/api', cors(buildCorsOptions(env.allowedOrigins)));
  app.use(
    express.json({
      limit: '1mb',
      // LINE signs the exact bytes it sent; keep them for verification.
      verify: (req, res, buffer) => {
        if (req.originalUrl.startsWith('/api/line/webhook')) req.rawBody = Buffer.from(buffer);
      },
    }),
  );
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));
  if (!env.isTest) {
    // Keep-alive pings every 10 minutes would only clutter the access log.
    app.use(morgan(env.isProduction ? 'combined' : 'dev', { skip: (req) => Boolean(req.headers[KEEP_ALIVE_HEADER]) }));
  }

  mountApiDocs(app);
  app.use('/api', router);
  mountFrontend(app);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
