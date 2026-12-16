import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NAV } from '../src/components/Layout.jsx';
import { FeedbackProvider } from '../src/components/ui.jsx';
import { navigate } from '../src/lib/router.jsx';
import { addDays, addMonths, dayLabel, monthGrid, taipeiToday, weekLabel } from '../src/lib/calendar.js';
import { Planner, summarizeDays } from '../src/pages/student/Planner.jsx';
import { Quizzes } from '../src/pages/student/Quizzes.jsx';
import { SelfReview } from '../src/pages/student/SelfReview.jsx';
import { Friends } from '../src/pages/student/Friends.jsx';
import { CourseStudy } from '../src/pages/student/CourseStudy.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const json = (data, status = 200) =>
  new Response(JSON.stringify(status < 400 ? { success: true, data } : { success: false, error: data }), { status, headers: { 'Content-Type': 'application/json' } });

/** Routes by "METHOD /path" (query ignored); every request is recorded. */
function mockApi(routes) {
  const calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    const path = String(url).split('?')[0];
    const key = `${init.method || 'GET'} ${path}`;
    calls.push({ key, body: init.body ? JSON.parse(init.body) : undefined, url: String(url) });
    const handler = routes[key];
    if (!handler) return json({ code: 'NOT_FOUND', message: `unmocked ${key}` }, 404);
    const result = typeof handler === 'function' ? handler(calls[calls.length - 1]) : handler;
    return result instanceof Response ? result : json(result);
  });
  return calls;
}

const renderPage = (ui) => render(<FeedbackProvider>{ui}</FeedbackProvider>);

describe('calendar helpers', () => {
  test('the month grid is Monday-first whole weeks', () => {
    const weeks = monthGrid('2026-12');
    expect(weeks[0][0]).toEqual({ date: '2026-11-30', inMonth: false });
    expect(weeks[0][1]).toEqual({ date: '2026-12-01', inMonth: true });
    expect(weeks.at(-1)[6]).toEqual({ date: '2027-01-03', inMonth: false });
    expect(weeks.every((w) => w.length === 7)).toBe(true);
    expect(weeks.flat().filter((d) => d.inMonth)).toHaveLength(31);
  });

  test('the number of rows follows the month', () => {
    expect(monthGrid('2027-02')).toHaveLength(4); // Mon 1 Feb … Sun 28 Feb: exactly four weeks
    expect(monthGrid('2027-02')[0][0].inMonth).toBe(true);
    expect(monthGrid('2026-02')).toHaveLength(5); // starts on a Sunday, so it spills into the week before
    expect(monthGrid('2026-02')[0][0].date).toBe('2026-01-26');
    expect(monthGrid('2026-08')).toHaveLength(6); // 31 days starting on a Saturday
  });

  test('month and day arithmetic crosses year ends and labels weekdays', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(addMonths('2026-01', -13)).toBe('2024-12');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(dayLabel('2026-12-14')).toBe('12 月 14 日（一）');
    expect(dayLabel('2026-12-13')).toBe('12 月 13 日（日）');
    expect(weekLabel('2026-12-14')).toBe('12/14 – 12/20');
  });

  test('today follows Taipei time, not the browser zone', () => {
    expect(taipeiToday(new Date('2026-12-12T16:30:00Z'))).toBe('2026-12-13');
    expect(taipeiToday(new Date('2026-12-12T15:59:00Z'))).toBe('2026-12-12');
  });

  test('day summaries count done and total per date', () => {
    const days = summarizeDays([
      { date: '2026-12-12', isDone: true },
      { date: '2026-12-12', isDone: false },
      { date: '2026-12-13', isDone: false },
    ]);
    expect(days).toEqual({ '2026-12-12': { total: 2, done: 1 }, '2026-12-13': { total: 1, done: 0 } });
  });
});

describe('學習計畫', () => {
  const today = taipeiToday();
  const goal = { id: 'g1', date: today, title: '複習 3NF', content: '第 2 講', note: '', courseId: null, videoId: null, startTime: '20:00', isDone: false, doneAt: null };

  test('shows today\'s goals, ticking one saves immediately and updates the calendar', async () => {
    const calls = mockApi({
      'GET /api/study-goals': { today, items: [goal], days: {} },
      'GET /api/courses': [],
      'PATCH /api/study-goals/g1': { ...goal, isDone: true, doneAt: '2026-12-12T01:00:00.000Z' },
    });
    renderPage(<Planner />);
    expect(await screen.findByText('複習 3NF')).toBeTruthy();
    expect(screen.getByText('20:00')).toBeTruthy();
    expect(screen.getByRole('gridcell', { name: /0\/1 完成.*今天/ })).toBeTruthy();

    fireEvent.click(screen.getByLabelText('複習 3NF：完成'));
    await waitFor(() => expect(screen.getByRole('gridcell', { name: /1\/1 完成.*今天/ })).toBeTruthy());
    expect(calls.find((c) => c.key === 'PATCH /api/study-goals/g1').body).toEqual({ isDone: true });
  });

  test('a failed tick is rolled back', async () => {
    mockApi({
      'GET /api/study-goals': { today, items: [goal] },
      'GET /api/courses': [],
      'PATCH /api/study-goals/g1': json({ code: 'INTERNAL', message: '伺服器錯誤' }, 500),
    });
    renderPage(<Planner />);
    const box = await screen.findByLabelText('複習 3NF：完成');
    fireEvent.click(box);
    expect(await screen.findByText('伺服器錯誤')).toBeTruthy();
    expect(screen.getByLabelText('複習 3NF：完成').checked).toBe(false);
  });

  test('adding a goal posts it for the selected day', async () => {
    const calls = mockApi({
      'GET /api/study-goals': { today, items: [] },
      'GET /api/courses': [],
      'POST /api/study-goals': (call) => ({ ...goal, id: 'g2', title: call.body.title }),
    });
    renderPage(<Planner />);
    expect(await screen.findByText('這天還沒有目標')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /新增目標/ }));
    fireEvent.change(await screen.findByLabelText(/^目標/), { target: { value: '讀第 3 章' } });
    fireEvent.change(screen.getByLabelText(/要學的範圍/), { target: { value: 'p.40–60' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存' }));
    await waitFor(() => expect(calls.some((c) => c.key === 'POST /api/study-goals')).toBe(true));
    const post = calls.find((c) => c.key === 'POST /api/study-goals').body;
    expect(post).toMatchObject({ date: today, title: '讀第 3 章', content: 'p.40–60', courseId: null, videoId: null });
  });

  test('a note can be written on a goal', async () => {
    const calls = mockApi({
      'GET /api/study-goals': { today, items: [goal] },
      'GET /api/courses': [],
      'PATCH /api/study-goals/g1': { ...goal, note: 'BCNF 還不懂' },
    });
    renderPage(<Planner />);
    await screen.findByText('複習 3NF');
    fireEvent.click(screen.getByRole('button', { name: '寫註解' }));
    fireEvent.change(screen.getByLabelText('註解'), { target: { value: 'BCNF 還不懂' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存註解' }));
    expect(await screen.findByText('BCNF 還不懂')).toBeTruthy();
    expect(calls.find((c) => c.key === 'PATCH /api/study-goals/g1').body).toEqual({ note: 'BCNF 還不懂' });
  });
});

describe('測驗 page', () => {
  const todo = { id: 'qz2', courseId: 'c2', courseTitle: '作業系統', title: '排程小考', status: 'published', questionCount: 1, videoTitle: null, mine: null, stats: null };
  const done = { id: 'qz1', courseId: 'c1', courseTitle: '資料庫系統', title: '第 1 講隨堂測驗', status: 'published', questionCount: 2, videoTitle: '第 1 講', mine: { attemptCount: 1, bestScore: 2, lastScore: 2, total: 2 }, stats: null };

  test('lists the quizzes of every course and returns to the lecture moment in the right course', async () => {
    window.history.replaceState(null, '', '/quizzes');
    const question = { id: 'a', prompt: 'FCFS 是什麼？', options: ['先到先服務', '最短優先'], videoId: 'v9', startSec: 75.4 };
    const graded = { attempt: { id: 't1', score: 1, total: 1, createdAt: '2026-12-14T00:00:00Z' }, results: [{ ...question, answerIndex: 0, explanation: '', choice: 0, correct: true }] };
    let review = null;
    mockApi({
      'GET /api/quizzes': () => [review ? { ...todo, mine: { attemptCount: 1, bestScore: 1, lastScore: 1, total: 1 } } : todo, done],
      'GET /api/quizzes/qz2': () => ({ ...todo, questions: [question], attempts: review ? [review.attempt] : [], review }),
      'POST /api/quizzes/qz2/attempts': () => {
        review = graded;
        return { ...graded, saved: true };
      },
    });
    renderPage(<Quizzes />);
    expect(await screen.findByText(/作業系統・/)).toBeTruthy();
    expect(screen.getByText(/資料庫系統・/)).toBeTruthy();
    expect(screen.getByRole('tab', { name: /老師的測驗/ }).textContent).toContain('1'); // one left to take

    fireEvent.click(screen.getByRole('button', { name: '開始作答' }));
    expect(window.location.search).toBe('?quiz=qz2');
    fireEvent.click(await screen.findByRole('radio', { name: /先到先服務/ }));
    fireEvent.click(screen.getByRole('button', { name: '交卷' }));
    expect(await screen.findByText('答對 1 / 1 題')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('tab', { name: /老師的測驗/ }).textContent).toBe('老師的測驗')); // nothing left

    // The side menu's link clears ?quiz=: the list is back, with the new score.
    act(() => navigate('/quizzes'));
    expect((await screen.findByText('排程小考')).closest('li').textContent).toContain('最高 1 / 1');

    fireEvent.click(screen.getAllByRole('button', { name: '查看' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: /回到影片講解/ }));
    expect(window.location.pathname + window.location.search).toBe('/courses/c2?video=v9&t=75');
  });

  test('self-review is the second tab, kept in the URL', async () => {
    window.history.replaceState(null, '', '/quizzes');
    mockApi({ 'GET /api/quizzes': [], 'GET /api/weekly-quizzes': { currentWeekStart: '2026-12-07', previousWeekStart: '2026-11-30', items: [] } });
    renderPage(<Quizzes />);
    expect(await screen.findByText('老師還沒有發布測驗。')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '自我複習' }));
    expect(window.location.search).toBe('?tab=review');
    expect(await screen.findByRole('button', { name: '幫我出題' })).toBeTruthy();
  });

  test('links from earlier notifications (course page, ?tab=quiz) lead to the new page for students only', async () => {
    mockApi({});
    window.history.replaceState(null, '', '/courses/c1?tab=quiz&quiz=qz1');
    renderPage(<CourseStudy courseId="c1" user={{ id: 'u1', role: 'student' }} />);
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe('/quizzes?quiz=qz1'));
    cleanup();
    window.history.replaceState(null, '', '/courses/c1?view=study&tab=quiz');
    renderPage(<CourseStudy courseId="c1" user={{ id: 't1', role: 'teacher' }} />);
    await screen.findByText('找不到這門課');
    expect(window.location.pathname).toBe('/courses/c1');
  });

  test('the side menu has it for students, and only once', () => {
    expect(NAV.student.filter((item) => item.label.includes('測驗'))).toEqual([{ to: '/quizzes', label: '我的測驗', icon: 'quiz' }]);
  });
});

describe('自我複習', () => {
  const list = (items) => ({ currentWeekStart: '2026-12-07', previousWeekStart: '2026-11-30', items });
  const quiz = {
    id: 'q1',
    weekStart: '2026-12-07',
    questionCount: 2,
    attemptCount: 0,
    generationCount: 1,
    canRegenerate: true,
    sourceSummary: { videos: 1, qa: 0 },
    questions: [
      { id: 'a', statement: '外來鍵用來維持參考完整性', sourceType: 'video', sourceTitle: '資料庫第一講', courseId: 'c1', videoId: 'v1' },
      { id: 'b', statement: '交易不需要滿足隔離性', sourceType: 'video', sourceTitle: '資料庫第一講', courseId: 'c1', videoId: 'v1' },
    ],
    lastAttempt: null,
    review: null,
  };

  test('generate → answer every question → graded review with explanations', async () => {
    let created = false;
    const calls = mockApi({
      'GET /api/weekly-quizzes': () => list(created ? [{ id: 'q1', weekStart: '2026-12-07', questionCount: 2, attemptCount: 0 }] : []),
      'POST /api/weekly-quizzes/generate': () => {
        created = true;
        return { created: true, quiz };
      },
      'GET /api/weekly-quizzes/q1': quiz,
      'POST /api/weekly-quizzes/q1/attempts': {
        ...quiz,
        attemptCount: 1,
        lastAttempt: { score: 1, total: 2, takenAt: '2026-12-12T00:00:00Z' },
        review: [
          { id: 'a', yourAnswer: true, correct: true, answer: true, explanation: '影片說明外來鍵的作用' },
          { id: 'b', yourAnswer: true, correct: false, answer: false, explanation: '交易必須滿足 ACID，包含隔離性' },
        ],
      },
    });
    renderPage(<SelfReview />);
    fireEvent.click(await screen.findByRole('button', { name: '幫我出題' }));
    expect(await screen.findByText('外來鍵用來維持參考完整性')).toBeTruthy();
    expect(calls.find((c) => c.key === 'POST /api/weekly-quizzes/generate').body).toEqual({ week: 'current', regenerate: false });

    const submit = screen.getByRole('button', { name: '送出答案' });
    expect(submit.disabled).toBe(true);
    const groups = screen.getAllByRole('radiogroup');
    fireEvent.click(within(groups[0]).getByRole('radio', { name: /對/ }));
    expect(submit.disabled).toBe(true); // one left
    fireEvent.click(within(groups[1]).getByRole('radio', { name: /對/ }));
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);

    expect(await screen.findByText('1 / 2')).toBeTruthy();
    expect(screen.getByText('交易必須滿足 ACID，包含隔離性')).toBeTruthy();
    expect(screen.getByText(/你答「對」，正確答案是「錯」/)).toBeTruthy();
    expect(calls.find((c) => c.key === 'POST /api/weekly-quizzes/q1/attempts').body).toEqual({ answers: { a: true, b: true } });
    expect(screen.getAllByRole('link', { name: '回去看影片' })[0].getAttribute('href')).toBe('/courses/c1?video=v1');
  });

  test('no study material is explained, not shown as an error toast', async () => {
    mockApi({
      'GET /api/weekly-quizzes': list([]),
      'POST /api/weekly-quizzes/generate': json({ code: 'NO_STUDY_MATERIAL', message: '這週還沒有足夠的學習紀錄' }, 422),
    });
    renderPage(<SelfReview />);
    fireEvent.click(await screen.findByRole('button', { name: '幫我出題' }));
    expect(await screen.findByText('這週還沒有足夠的學習紀錄')).toBeTruthy();
    expect(screen.getByRole('button', { name: '幫我出題' })).toBeTruthy();
  });

  test('the previous week is its own tab and asks the server for last week', async () => {
    const calls = mockApi({ 'GET /api/weekly-quizzes': list([]), 'POST /api/weekly-quizzes/generate': json({ code: 'NO_STUDY_MATERIAL', message: '上週沒有足夠的學習紀錄可以出題' }, 422) });
    renderPage(<SelfReview />);
    await screen.findByRole('button', { name: '幫我出題' });
    fireEvent.click(screen.getByRole('button', { name: '上週' }));
    fireEvent.click(screen.getByRole('button', { name: '幫我出題' }));
    await screen.findByText('上週沒有足夠的學習紀錄可以出題');
    expect(calls.find((c) => c.key === 'POST /api/weekly-quizzes/generate').body.week).toBe('previous');
  });
});

describe('學習好友', () => {
  const me = { weekWatchMinutes: 90, todayGoals: { total: 3, done: 2 }, streakDays: 4, latestQuiz: { weekStart: '2026-12-07', score: 5, total: 6 } };
  const friendList = (extra = {}) => ({ friends: [], incoming: [], outgoing: [], me, ...extra });

  test('shows my code, my progress next to my friends\', and sends a request by code', async () => {
    const calls = mockApi({
      'GET /api/friends/code': { friendCode: 'FF-7K3M9Q' },
      'GET /api/friends': friendList({
        friends: [{ friendshipId: 'f1', user: { id: 'u2', name: '小華' }, since: '2026-12-01T00:00:00Z', progress: { weekWatchMinutes: 30, todayGoals: { total: 0, done: 0 }, streakDays: 0, latestQuiz: null } }],
      }),
      'POST /api/friends/requests': { status: 'pending', user: { id: 'u3', name: '小美' } },
    });
    renderPage(<Friends />);
    expect((await screen.findByLabelText('我的好友代碼')).textContent).toBe('FF-7K3M9Q');
    expect(await screen.findByText('小華')).toBeTruthy();
    expect(screen.getByText('你的進度')).toBeTruthy();
    expect(screen.getByText('2 / 3')).toBeTruthy();
    expect(screen.getByText('未安排')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('對方的好友代碼'), { target: { value: 'ff-abc234' } });
    fireEvent.click(screen.getByRole('button', { name: '送出好友邀請' }));
    expect(await screen.findByText('已送出邀請給 小美')).toBeTruthy();
    expect(calls.find((c) => c.key === 'POST /api/friends/requests').body).toEqual({ code: 'FF-ABC234' });
  });

  test('a wrong code shows the server\'s message under the field', async () => {
    mockApi({
      'GET /api/friends/code': { friendCode: 'FF-7K3M9Q' },
      'GET /api/friends': friendList(),
      'POST /api/friends/requests': json({ code: 'FRIEND_CODE_NOT_FOUND', message: '找不到這組好友代碼' }, 404),
    });
    renderPage(<Friends />);
    fireEvent.change(await screen.findByLabelText('對方的好友代碼'), { target: { value: 'FF-AAAAAA' } });
    fireEvent.click(screen.getByRole('button', { name: '送出好友邀請' }));
    expect(await screen.findByText('找不到這組好友代碼')).toBeTruthy();
  });

  test('incoming requests can be accepted', async () => {
    const calls = mockApi({
      'GET /api/friends/code': { friendCode: 'FF-7K3M9Q' },
      'GET /api/friends': friendList({ incoming: [{ id: 'r1', user: { id: 'u2', name: '小明' }, createdAt: '2026-12-12T00:00:00Z' }] }),
      'POST /api/friends/requests/r1/accept': { accepted: true },
    });
    renderPage(<Friends />);
    expect(await screen.findByText(/想和你成為學習好友/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /接受/ }));
    await waitFor(() => expect(calls.some((c) => c.key === 'POST /api/friends/requests/r1/accept')).toBe(true));
  });
});
