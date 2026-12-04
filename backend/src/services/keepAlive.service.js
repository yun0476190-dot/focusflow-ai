'use strict';

/**
 * Keeps a free Render web service awake. Render spins a free service down after 15 minutes
 * without inbound traffic, and the next visitor waits about a minute. A request to the
 * service's own public URL goes through Render's proxy, so it counts as inbound traffic.
 * Cost: the service runs all month (~744 h of the 750 free instance hours per workspace).
 */
const KEEP_ALIVE_HEADER = 'x-focusflow-keep-alive';

function keepAliveUrl(env) {
  if (!env.keepAlive.enabled) return '';
  if (env.keepAlive.url) return env.keepAlive.url;
  const external = process.env.RENDER_EXTERNAL_URL;
  return external ? `${external.replace(/\/$/, '')}/api/health` : '';
}

function startKeepAlive({ url, intervalMinutes, fetchImpl = fetch, logger }) {
  if (!url) return null;
  const ping = () =>
    fetchImpl(url, { headers: { [KEEP_ALIVE_HEADER]: '1' }, signal: AbortSignal.timeout(20_000) })
      .then((response) => {
        if (!response.ok) logger?.warn('keep_alive_status', { status: response.status });
      })
      .catch((error) => logger?.warn('keep_alive_failed', { error: error.message }));
  const timer = setInterval(ping, Math.max(1, intervalMinutes) * 60_000);
  timer.unref();
  logger?.info('keep_alive_started', { url, intervalMinutes });
  return timer;
}

module.exports = { startKeepAlive, keepAliveUrl, KEEP_ALIVE_HEADER };
