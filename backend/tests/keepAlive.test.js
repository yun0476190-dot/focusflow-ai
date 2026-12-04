'use strict';

const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { startKeepAlive, keepAliveUrl, KEEP_ALIVE_HEADER } = require('../src/services/keepAlive.service');

test('keep-alive URL: off by default, explicit URL wins, else Render external URL', () => {
  const saved = process.env.RENDER_EXTERNAL_URL;
  process.env.RENDER_EXTERNAL_URL = 'https://focusflow-ai-abcd.onrender.com/';
  try {
    assert.equal(keepAliveUrl({ keepAlive: { enabled: false, url: '' } }), '');
    assert.equal(keepAliveUrl({ keepAlive: { enabled: true, url: '' } }), 'https://focusflow-ai-abcd.onrender.com/api/health');
    assert.equal(keepAliveUrl({ keepAlive: { enabled: true, url: 'https://x.example/ping' } }), 'https://x.example/ping');
    delete process.env.RENDER_EXTERNAL_URL;
    assert.equal(keepAliveUrl({ keepAlive: { enabled: true, url: '' } }), '', 'not on Render and no URL: nothing to ping');
  } finally {
    if (saved === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = saved;
  }
});

test('pings every interval with the marker header and survives failures', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init.headers[KEEP_ALIVE_HEADER]]);
    if (calls.length === 1) throw new Error('network down');
    return { ok: true, status: 200 };
  };
  const warnings = [];
  const logger = { info() {}, warn: (event) => warnings.push(event) };
  const timer = startKeepAlive({ url: 'https://site/api/health', intervalMinutes: 10, fetchImpl, logger });
  try {
    assert.equal(calls.length, 0, 'no ping at start');
    mock.timers.tick(10 * 60_000);
    await new Promise(setImmediate);
    mock.timers.tick(10 * 60_000);
    await new Promise(setImmediate);
    assert.deepEqual(calls, [['https://site/api/health', '1'], ['https://site/api/health', '1']]);
    assert.deepEqual(warnings, ['keep_alive_failed']);
  } finally {
    clearInterval(timer);
    mock.timers.reset();
  }
  assert.equal(startKeepAlive({ url: '', intervalMinutes: 10, fetchImpl }), null);
});
