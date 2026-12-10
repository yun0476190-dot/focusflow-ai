import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { matchPath } from '../src/lib/router.jsx';
import { formatRelative, formatSeconds, statusTone, truncate } from '../src/lib/format.js';
import { api, ApiError, apiUrl, request } from '../src/lib/api.js';
import { getSession, setSession } from '../src/lib/session.js';

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('router', () => {
  test('matches params and rejects other shapes', () => {
    expect(matchPath('/courses/:courseId', '/courses/abc123')).toEqual({ courseId: 'abc123' });
    expect(matchPath('/courses/:courseId', '/courses')).toBeNull();
    expect(matchPath('/', '/')).toEqual({});
    expect(matchPath('/admin/users', '/admin/videos')).toBeNull();
  });
});

describe('format', () => {
  test('timestamps', () => {
    expect(formatSeconds(0)).toBe('00:00');
    expect(formatSeconds(75.9)).toBe('01:15');
    expect(formatSeconds(3725)).toBe('1:02:05');
  });
  test('relative time', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    expect(formatRelative('2026-01-01T11:59:50Z', now)).toBe('剛剛');
    expect(formatRelative('2026-01-01T11:30:00Z', now)).toBe('30 分鐘前');
    expect(formatRelative('2026-01-01T09:00:00Z', now)).toBe('3 小時前');
  });
  test('status tones and truncation', () => {
    expect(statusTone('completed')).toBe('good');
    expect(statusTone('failed')).toBe('critical');
    expect(statusTone('no_match')).toBe('warning');
    expect(truncate('一二三四五', 4)).toBe('一二三…');
  });
});

describe('api client', () => {
  beforeEach(() => setSession({ token: 'tok', user: { id: 'u1', name: 'A', role: 'student' } }));
  afterEach(() => {
    vi.restoreAllMocks();
    setSession(null);
  });

  test('unwraps the success envelope and sends the bearer token', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(200, { success: true, data: { limit: 5, used: 1 } }));
    const data = await api.qa.quota();
    expect(data).toEqual({ limit: 5, used: 1 });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/qa/quota');
    expect(init.headers.Authorization).toBe('Bearer tok');
  });

  test('serializes query strings without empty values', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(200, { success: true, data: [] }));
    await api.courses.list({ status: 'published', q: '' });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/courses?status=published');
  });

  test('maps error envelopes to ApiError with code and details', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(429, { success: false, error: { code: 'DAILY_ASK_LIMIT_REACHED', message: '今日提問次數已用完', details: { remaining: 0 } } }),
    );
    const error = await request('POST', '/api/qa/ask', { body: {} }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(429);
    expect(error.code).toBe('DAILY_ASK_LIMIT_REACHED');
    expect(error.details).toEqual({ remaining: 0 });
    expect(getSession()).not.toBeNull();
  });

  test('a 401 on an authenticated call ends the session', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(401, { success: false, error: { code: 'INVALID_TOKEN', message: '登入已失效' } }));
    await expect(api.auth.me()).rejects.toMatchObject({ code: 'INVALID_TOKEN' });
    expect(getSession()).toBeNull();
  });

  test('network failures become NETWORK_ERROR', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(api.system.health()).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0 });
  });

  test('apiUrl keeps absolute URLs and prefixes paths', () => {
    expect(apiUrl('https://example.com/x')).toBe('https://example.com/x');
    expect(apiUrl('/api/videos/1/stream?token=t')).toBe('/api/videos/1/stream?token=t');
  });

  test('CSV downloads use the Chinese file name from Content-Disposition', async () => {
    const name = '資料庫系統_提問紀錄_20261210.csv';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('﻿提問時間\r\n', {
        status: 200,
        headers: { 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="____.csv"; filename*=UTF-8''${encodeURIComponent(name)}` },
      }),
    );
    URL.createObjectURL = vi.fn(() => 'blob:csv');
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await expect(api.courses.exportQuestions('c1')).resolves.toBe(name);
    expect(click).toHaveBeenCalledOnce();
  });

  test('a failed download keeps the server error message', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(403, { success: false, error: { code: 'COURSE_MANAGE_DENIED', message: '只有課程教師或管理員可以管理此課程' } }));
    await expect(api.courses.exportStudents('c1')).rejects.toMatchObject({ status: 403, code: 'COURSE_MANAGE_DENIED' });
  });
});
