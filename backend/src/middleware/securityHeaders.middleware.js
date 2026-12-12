'use strict';

const { env } = require('../config/env');

/**
 * Content-Security-Policy of the web app pages (everything outside /api). Scripts may only
 * come from this site and the YouTube player API, so an injected <script> or inline handler
 * does not run even if some text slipped through unescaped. Keep deploy/nginx/focusflow.conf
 * in step with this list when the site is served by nginx instead of Express.
 *   media-src https: — teachers may add lecture videos by URL from any HTTPS host.
 *   style-src 'unsafe-inline' — third-party widgets set inline styles; scripts stay strict.
 */
const APP_CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' https://www.youtube.com https://s.ytimg.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://i.ytimg.com",
  "media-src 'self' blob: https:",
  "frame-src https://www.youtube.com https://www.youtube-nocookie.com",
  "connect-src 'self'",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
];

/**
 * Code practice (frontend public/sandbox/): SQLite and Python compiled to WebAssembly run in
 * Web Workers, and a worker runs under the CSP of its own script. Compiling WebAssembly needs
 * 'wasm-unsafe-eval' (not JavaScript eval); the pages themselves stay without it.
 */
const SANDBOX_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

function appContentSecurityPolicy() {
  return [...APP_CSP_DIRECTIVES, ...(env.isProduction ? ['upgrade-insecure-requests'] : [])].join('; ');
}

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  if (env.isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  if (req.path.startsWith('/api/')) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  } else if (req.path.startsWith('/sandbox/')) {
    res.setHeader('Content-Security-Policy', SANDBOX_CSP);
  } else {
    res.setHeader('Content-Security-Policy', appContentSecurityPolicy());
  }
  next();
}

module.exports = { securityHeaders, appContentSecurityPolicy, APP_CSP_DIRECTIVES, SANDBOX_CSP };
