import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { matchPath } from '../src/lib/router.jsx';
import { formatRelative, formatSeconds, statusTone, truncate } from '../src/lib/format.js';
import { api, ApiError, apiUrl, request } from '../src/lib/api.js';
import { getSession, setSession } from '../src/lib/session.js';
import { parseInline, parseMarkdown } from '../src/lib/markdown.js';
import { createWatchTracker } from '../src/lib/watchTracker.js';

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

describe('markdown', () => {
  const text = (nodes) => nodes.map((n) => n.value ?? text(n.children)).join('');

  test('paragraphs keep single line breaks; inline bold, code, italic and links', () => {
    const [p] = parseMarkdown('**外來鍵**會檢查 `customer_id`\n第二行有*重點*與 https://example.edu/a。');
    expect(p.type).toBe('paragraph');
    expect(p.lines).toHaveLength(2);
    expect(p.lines[0].map((n) => n.type)).toEqual(['strong', 'text', 'code']);
    const second = p.lines[1];
    expect(second.find((n) => n.type === 'em').children[0].value).toBe('重點');
    expect(second.find((n) => n.type === 'link').href).toBe('https://example.edu/a');
    expect(text(second)).toBe('第二行有重點與 https://example.edu/a。');
  });

  test('lone asterisks, javascript: links and HTML stay plain text', () => {
    expect(parseInline('a * b * c 與 2*3*4').map((n) => n.type)).toEqual(['text']);
    const nodes = parseInline('[點我](javascript:alert(1)) <img src=x onerror=alert(1)>');
    expect(nodes.some((n) => n.type === 'link')).toBe(false);
    expect(text(nodes)).toContain('<img src=x onerror=alert(1)>');
  });

  test('lists nest by indentation and keep their start number', () => {
    const [list] = parseMarkdown('3. 第一\n   - 子項目\n4. 第二\n   接續的說明');
    expect(list).toMatchObject({ type: 'list', ordered: true, start: 3 });
    expect(list.items).toHaveLength(2);
    expect(list.items[0].children).toMatchObject({ ordered: false });
    expect(list.items[1].lines.map(text)).toEqual(['第二', '接續的說明']);
    const [bullets] = parseMarkdown('根據課程影片的內容：\n• 一（《講》00:12）\n• 二').slice(1);
    expect(bullets.items.map((i) => text(i.lines[0]))).toEqual(['一（《講》00:12）', '二']);
  });

  test('fenced code keeps its text verbatim, even lines that look like Markdown', () => {
    const [code, after] = parseMarkdown('```sql\nSELECT *\n  FROM t; -- **x**\n```python\n```\n結束');
    expect(code).toEqual({ type: 'code', lang: 'sql', value: 'SELECT *\n  FROM t; -- **x**\n```python' });
    expect(after.type).toBe('paragraph');
  });

  test('tables with alignment, headings, quotes and rules', () => {
    const blocks = parseMarkdown('## 比較\n| 特性 | 說明 |\n| :-- | --: |\n| 原子性 | 全做或全不做 |\n> 提醒\n---');
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'table', 'quote', 'rule']);
    expect(blocks[1].align).toEqual(['left', 'right']);
    expect(blocks[1].rows[0].map(text)).toEqual(['原子性', '全做或全不做']);
  });
});

describe('watch tracker', () => {
  function clock() {
    let t = 1_000_000;
    return { now: () => t, advance: (sec) => (t += sec * 1000) };
  }

  test('reports the stretches actually played', () => {
    const c = clock();
    const tracker = createWatchTracker({ now: c.now });
    tracker.play(0, 600);
    for (let s = 1; s <= 10; s += 1) {
      c.advance(1);
      tracker.time(s, 600);
    }
    const report = tracker.take();
    expect(report).toMatchObject({ watchedSec: 10, positionSec: 10, durationSec: 600, ranges: [[0, 10]] });
    expect(tracker.take()).toBeNull();
  });

  test('a seek ends the stretch: dragging to the end adds nothing', () => {
    const c = clock();
    const tracker = createWatchTracker({ now: c.now });
    tracker.play(0, 600);
    c.advance(1);
    tracker.time(1, 600);
    c.advance(1);
    tracker.time(2, 600);
    c.advance(0.25);
    tracker.time(590, 600); // dragged
    c.advance(1);
    tracker.time(591, 600);
    tracker.pause(591);
    expect(tracker.take().ranges).toEqual([
      [0, 2],
      [590, 591],
    ]);
  });

  test('2x playback still counts; a paused seek only moves the resume point', () => {
    const c = clock();
    const tracker = createWatchTracker({ now: c.now, startPosition: 120 });
    expect(tracker.take()).toBeNull();
    tracker.play(120, 600);
    for (let s = 1; s <= 5; s += 1) {
      c.advance(1);
      tracker.time(120 + s * 2, 600);
    }
    tracker.pause(130);
    expect(tracker.take().ranges).toEqual([[120, 130]]);
    tracker.time(300, 600);
    expect(tracker.take()).toMatchObject({ positionSec: 300, ranges: [] });
  });

  test('a report that failed to send is carried by the next one', () => {
    const c = clock();
    const tracker = createWatchTracker({ now: c.now });
    tracker.play(0, 600);
    c.advance(5);
    tracker.time(5, 600);
    const lost = tracker.take();
    c.advance(5);
    tracker.time(10, 600);
    tracker.restore(lost);
    expect(tracker.take()).toMatchObject({ watchedSec: 10, ranges: [[0, 5], [5, 10]] });
  });
});
