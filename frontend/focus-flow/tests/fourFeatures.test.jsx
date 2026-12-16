import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NAV } from '../src/components/Layout.jsx';
import { FeedbackProvider } from '../src/components/ui.jsx';
import { createWatchTracker } from '../src/lib/watchTracker.js';
import { Leaderboard, formatStudyTime } from '../src/pages/student/Leaderboard.jsx';
import { WatchHistory, historyLink } from '../src/pages/student/WatchHistory.jsx';
import { FocusBar, FocusToggle, LectureDoneModal, useFocusMode } from '../src/pages/student/FocusMode.jsx';
import { cheerFor, safeBackLink } from '../src/pages/student/QuizPanel.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.className = '';
  window.history.replaceState(null, '', '/');
});

const json = (data) => new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
function mockApi(routes) {
  const calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    const key = `${init.method || 'GET'} ${String(url).split('?')[0]}`;
    calls.push({ key, url: String(url), body: init.body ? JSON.parse(init.body) : undefined });
    const handler = routes[key];
    return json(typeof handler === 'function' ? handler() : handler ?? null);
  });
  return calls;
}
const renderPage = (ui) => render(<FeedbackProvider>{ui}</FeedbackProvider>);

describe('watch tracker: study time only while playing', () => {
  const clock = () => {
    let t = 1_000_000;
    return { now: () => t, advance: (s) => (t += s * 1000) };
  };
  test('no play, no time; a pause stops the clock and the report says stopped', () => {
    const c = clock();
    const tracker = createWatchTracker({ now: c.now });
    c.advance(30);
    expect(tracker.take()).toBeNull();
    tracker.play(0, 600);
    for (let s = 1; s <= 10; s += 1) {
      c.advance(1);
      tracker.time(s, 600);
    }
    expect(tracker.take()).toMatchObject({ watchedSec: 10, stopped: false });
    tracker.pause(10);
    c.advance(120); // paused for two minutes
    const stop = tracker.take();
    expect(stop).toMatchObject({ watchedSec: 0, stopped: true });
    c.advance(60);
    expect(tracker.take()).toBeNull();
  });
  test('a hidden tab stops study time but what it plays still counts toward 看完', () => {
    const c = clock();
    const tracker = createWatchTracker({ now: c.now });
    tracker.play(0, 600);
    c.advance(5);
    tracker.time(5, 600);
    tracker.hide();
    for (let s = 6; s <= 20; s += 1) {
      c.advance(1);
      tracker.time(s, 600);
    }
    const hidden = tracker.take();
    expect(hidden).toMatchObject({ watchedSec: 5, stopped: true });
    expect(hidden.ranges).toEqual([[0, 20]]);
    tracker.show();
    for (let s = 21; s <= 30; s += 1) {
      c.advance(1);
      tracker.time(s, 600);
    }
    expect(tracker.take()).toMatchObject({ watchedSec: 10, stopped: false, ranges: [[20, 30]] });
  });
  test('a tracker created in a hidden tab only starts study time once the tab is shown', () => {
    const c = clock();
    const tracker = createWatchTracker({ now: c.now, hidden: true });
    tracker.play(0, 600);
    c.advance(10);
    tracker.time(10, 600);
    expect(tracker.take()).toMatchObject({ watchedSec: 0, stopped: true, ranges: [[0, 10]] });
    tracker.show();
    c.advance(10);
    tracker.time(20, 600);
    expect(tracker.take()).toMatchObject({ watchedSec: 10, stopped: false });
  });
});

describe('side menu', () => {
  test('students get 觀看紀錄, 測驗 and 排行榜', () => {
    const labels = NAV.student.map((i) => i.label);
    expect(labels).toEqual(expect.arrayContaining(['觀看紀錄', '測驗', '排行榜', '學習好友']));
  });
  test('the core features stay on top, in their original order', () => {
    expect(NAV.student.slice(0, 4).map((i) => i.label)).toEqual(['學習總覽', '我的課程', 'LINE 助教', '短影片牆']);
  });
});

describe('leaderboard', () => {
  test('ranks with times and my own rank; switching period asks again', async () => {
    const calls = mockApi({
      'GET /api/friends/leaderboard': {
        period: 'week',
        friendCount: 1,
        rows: [
          { userId: 'a', name: '小明', seconds: 3720, rank: 1, isMe: false },
          { userId: 'b', name: '我', seconds: 45, rank: 2, isMe: true },
        ],
        me: { userId: 'b', name: '我', seconds: 45, rank: 2, isMe: true },
      },
    });
    renderPage(<Leaderboard />);
    expect(await screen.findByText(/你目前第 2 名/)).toBeTruthy();
    expect(screen.getByText('1 小時 2 分')).toBeTruthy();
    expect(calls[0].url).toContain('period=week');
    fireEvent.click(screen.getByRole('tab', { name: /今日/ }));
    await waitFor(() => expect(calls.some((c) => c.url.includes('period=day'))).toBe(true));
  });
  test('time format never rounds up', () => {
    expect(formatStudyTime(0)).toBe('0 秒');
    expect(formatStudyTime(119)).toBe('1 分鐘');
  });
});

describe('watch history', () => {
  const item = { courseId: 'c1', courseTitle: '資料庫系統', videoId: 'v1', title: '第一講', week: 1, thumbnailUrl: null, lastWatchedAt: '2026-12-01T02:00:00Z', resumeSec: 95, watchedPercent: 40, completed: false, available: true };
  test('rows show progress and continue from the saved point', async () => {
    mockApi({ 'GET /api/watch-history': { items: [item, { ...item, videoId: 'v2', title: '第二講', completed: true, watchedPercent: 100, resumeSec: null }] } });
    renderPage(<WatchHistory />);
    expect(await screen.findByText('第一講')).toBeTruthy();
    expect(screen.getByText('已看 40%')).toBeTruthy();
    expect(screen.getByRole('button', { name: '繼續觀看' })).toBeTruthy();
    expect(screen.getByText('已完成')).toBeTruthy();
    expect(historyLink(item)).toBe('/courses/c1?video=v1&t=95');
    fireEvent.click(screen.getByRole('button', { name: '繼續觀看' }));
    expect(window.location.pathname + window.location.search).toBe('/courses/c1?video=v1&t=95');
  });
  test('a video whose length is not known yet shows no made-up percentage', async () => {
    mockApi({ 'GET /api/watch-history': { items: [{ ...item, watchedPercent: null, resumeSec: null }] } });
    renderPage(<WatchHistory />);
    expect(await screen.findByText('看過')).toBeTruthy();
    expect(screen.queryByText(/null/)).toBeNull();
  });
});

describe('focus mode', () => {
  function Harness() {
    const [on, set] = useFocusMode({ remote: true });
    return (
      <>
        <FocusToggle enabled={on} onChange={set} />
        {on ? <FocusBar seconds={65} playing onExit={() => set(false)} fullscreenTarget={{ current: null }} /> : null}
      </>
    );
  }
  test('off by default, on and off at will, remembered on the account', async () => {
    const calls = mockApi({ 'GET /api/focus/mode': { enabled: false }, 'PUT /api/focus/mode': { enabled: true } });
    renderPage(<Harness />);
    const toggle = await screen.findByRole('switch', { name: '專注模式' });
    expect(toggle.checked).toBe(false);
    expect(document.body.classList.contains('focus-mode')).toBe(false);
    fireEvent.click(toggle);
    expect(document.body.classList.contains('focus-mode')).toBe(true);
    expect(screen.getByText('01:05')).toBeTruthy();
    await waitFor(() => expect(calls.find((c) => c.key === 'PUT /api/focus/mode')?.body).toEqual({ enabled: true }));
    fireEvent.click(screen.getByRole('button', { name: /離開專注模式/ }));
    expect(document.body.classList.contains('focus-mode')).toBe(false);
  });
  test('Esc leaves focus mode too', async () => {
    mockApi({ 'GET /api/focus/mode': { enabled: true }, 'PUT /api/focus/mode': { enabled: false } });
    renderPage(<Harness />);
    await waitFor(() => expect(document.body.classList.contains('focus-mode')).toBe(true));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.body.classList.contains('focus-mode')).toBe(false);
  });
  test('Esc closes an open dialog without leaving focus mode', async () => {
    mockApi({ 'GET /api/focus/mode': { enabled: true } });
    renderPage(<Harness />);
    await waitFor(() => expect(document.body.classList.contains('focus-mode')).toBe(true));
    document.body.classList.add('modal-open');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.body.classList.contains('focus-mode')).toBe(true);
    document.body.classList.remove('modal-open');
  });
  test('the menus are hidden only while the bar with its way out is shown', async () => {
    // A course with no playable video: focus mode is remembered as on, but no bar is shown.
    function NoVideo() {
      const [on] = useFocusMode({ remote: true });
      return <span>{on ? 'remembered on' : 'off'}</span>;
    }
    mockApi({ 'GET /api/focus/mode': { enabled: true } });
    renderPage(<NoVideo />);
    expect(await screen.findByText('remembered on')).toBeTruthy();
    expect(document.body.classList.contains('focus-mode')).toBe(false);
  });
});

describe('instant quiz', () => {
  test('a finished lecture offers its quiz, with a way back to the course', () => {
    renderPage(
      <LectureDoneModal video={{ id: 'v1', title: '第一講' }} quiz={{ id: 'q1', title: '小測驗', questionCount: 4, mine: null }} next={null} courseId="c1" onNext={() => {}} onClose={() => {}} />,
    );
    expect(screen.getByText((_, el) => el?.tagName === "P" && /4 題小測驗/.test(el.textContent))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /開始小測驗/ }));
    expect(window.location.search).toBe(`?quiz=q1&back=${encodeURIComponent('/courses/c1?video=v1')}`);
    expect(safeBackLink(window.location.search)).toBe('/courses/c1?video=v1');
    expect(safeBackLink('?back=https://evil.example')).toBeNull();
  });
  test('only a lecture the server counts as watched is congratulated', () => {
    const props = { quiz: null, next: null, courseId: 'c1', onNext: () => {}, onClose: () => {} };
    renderPage(<LectureDoneModal {...props} video={{ id: 'v1', title: '第一講', watched: false, watchedPercent: 12 }} />);
    expect(screen.getByRole('dialog', { name: '播放結束' })).toBeTruthy();
    expect(screen.getByText(/目前實際播放了 12%/)).toBeTruthy();
    expect(screen.queryByText(/做得好|保持這個節奏|馬上檢查/)).toBeNull();
    cleanup();
    renderPage(<LectureDoneModal {...props} video={{ id: 'v1', title: '第一講', watched: true, watchedPercent: 100 }} />);
    expect(screen.getByRole('dialog', { name: '單元完成' })).toBeTruthy();
    expect(screen.queryByText(/才算看完/)).toBeNull();
  });
  test('encouragement by score', () => {
    expect(cheerFor(4, 4)).toMatch(/全對/);
    expect(cheerFor(1, 4)).toMatch(/再挑戰/);
  });
});
