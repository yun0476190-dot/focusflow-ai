import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FeedbackProvider } from '../src/components/ui.jsx';
import { parseClock } from '../src/lib/format.js';
import { LectureOutline, activeChapterIndex } from '../src/pages/student/LectureOutline.jsx';
import { NotesPanel, notesToMarkdown } from '../src/pages/student/NotesPanel.jsx';
import { QuizPanel } from '../src/pages/student/QuizPanel.jsx';
import { DiscussionBoard } from '../src/pages/student/DiscussionBoard.jsx';
import { OutlineEditor, QuizzesTab, checkDraft, toDraft, toPayload } from '../src/pages/teacher/QuizManage.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(status < 400 ? { success: true, data } : { success: false, error: data }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** fetch stub: routes '<METHOD> <path>' to a handler; every call is recorded. */
function mockApi(routes) {
  const calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
    const method = init.method || 'GET';
    const path = String(url).split('?')[0];
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, url: String(url), path, body });
    const key = `${method} ${path}`;
    const handler = routes[key];
    if (!(key in routes)) return jsonResponse({ code: 'NOT_MOCKED', message: `${method} ${path}` }, 404);
    const result = typeof handler === 'function' ? handler(body) : handler;
    return result instanceof Response ? result : jsonResponse(result);
  });
  return calls;
}

const wrap = (ui) => render(<FeedbackProvider>{ui}</FeedbackProvider>);

describe('helpers', () => {
  test('activeChapterIndex follows the playhead', () => {
    const chapters = [{ startSec: 0 }, { startSec: 120 }, { startSec: 300 }];
    expect(activeChapterIndex(chapters, 0)).toBe(0);
    expect(activeChapterIndex(chapters, 119)).toBe(0);
    expect(activeChapterIndex(chapters, 119.7)).toBe(1);
    expect(activeChapterIndex(chapters, 1000)).toBe(2);
    expect(activeChapterIndex([{ startSec: 30 }], 5)).toBe(-1);
  });

  test('notesToMarkdown groups by lecture and marks bookmarks', () => {
    const md = notesToMarkdown('資料庫系統', [
      { videoId: 'v1', videoTitle: '第 1 講', atSec: 65, text: '主鍵\n不可重複' },
      { videoId: 'v1', videoTitle: '第 1 講', atSec: 300, text: '' },
      { videoId: 'v2', videoTitle: '第 2 講', atSec: 3725, text: '3NF' },
    ]);
    expect(md).toBe('# 資料庫系統 筆記\n\n## 第 1 講\n\n- [01:05] 主鍵 不可重複\n- [05:00] （書籤）\n## 第 2 講\n\n- [1:02:05] 3NF\n');
  });

  test('parseClock reads mm:ss, h:mm:ss, seconds and full-width colons', () => {
    expect(parseClock('05:30')).toBe(330);
    expect(parseClock('1:02:03')).toBe(3723);
    expect(parseClock('90')).toBe(90);
    expect(parseClock('5：30')).toBe(330);
    expect(parseClock('5m')).toBeNull();
    expect(parseClock('')).toBeNull();
  });

  test('quiz drafts round-trip and are checked like the server does', () => {
    const quiz = {
      title: '第 1 講測驗',
      videoId: 'v1',
      questions: [{ id: 'q1', prompt: '主鍵？', options: ['可重複', '唯一'], answerIndex: 1, explanation: '', videoId: 'v1', startSec: 95 }],
    };
    const draft = toDraft(quiz);
    expect(draft.questions[0].start).toBe('01:35');
    expect(checkDraft(draft)).toBeNull();
    expect(toPayload(draft)).toEqual({
      title: '第 1 講測驗',
      videoId: 'v1',
      questions: [{ id: 'q1', prompt: '主鍵？', options: ['可重複', '唯一'], answerIndex: 1, explanation: '', videoId: 'v1', startSec: 95 }],
    });
    expect(checkDraft({ ...draft, title: ' ' })).toBe('請輸入測驗名稱');
    expect(checkDraft({ ...draft, questions: [{ ...draft.questions[0], options: ['A', 'A'] }] })).toBe('第 1 題有重複的選項');
    expect(checkDraft({ ...draft, questions: [{ ...draft.questions[0], options: ['A', ' '] }] })).toBe('第 1 題有空白的選項');
    expect(checkDraft({ ...draft, questions: [{ ...draft.questions[0], start: '1分' }] })).toMatch(/時間格式不正確/);
  });
});

describe('章節重點 tab', () => {
  test('shows key points and chapters; the playing chapter is marked and a click seeks', async () => {
    mockApi({
      'GET /api/videos/v1/outline': {
        summary: ['主鍵唯一識別一筆資料'],
        chapters: [
          { startSec: 0, title: '開場' },
          { startSec: 125, title: '主鍵' },
        ],
        source: 'ai',
        generatedAt: null,
      },
    });
    const onSeek = vi.fn();
    render(<LectureOutline videoId="v1" currentTime={130} onSeek={onSeek} />);
    expect(await screen.findByText('主鍵唯一識別一筆資料')).toBeTruthy();
    const current = screen.getByRole('button', { name: /02:05\s*主鍵/ });
    expect(current.getAttribute('aria-current')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /00:00\s*開場/ }));
    expect(onSeek).toHaveBeenCalledWith(0);
    expect(screen.getByText(/由 AI 依逐字稿整理/)).toBeTruthy();
  });

  test('a lecture without an outline says so', async () => {
    mockApi({ 'GET /api/videos/v1/outline': null });
    render(<LectureOutline videoId="v1" currentTime={0} onSeek={() => {}} />);
    expect(await screen.findByText(/還沒有章節與重點/)).toBeTruthy();
  });
});

describe('筆記 tab', () => {
  test('a note is stamped with the time typing started, and jumps back there', async () => {
    const existing = { id: 'n1', courseId: 'c1', videoId: 'v1', videoTitle: '第 1 講', atSec: 42, text: '外來鍵', createdAt: '2026-12-01T00:00:00Z' };
    const calls = mockApi({
      'GET /api/courses/c1/notes': [existing],
      'POST /api/courses/c1/notes': (body) => ({ ...existing, id: 'n2', atSec: body.atSec, text: body.text }),
    });
    const onJump = vi.fn();
    const video = { id: 'v1', title: '第 1 講' };
    const view = wrap(<NotesPanel courseId="c1" courseTitle="資料庫" video={video} videoOrder={['v1']} currentTime={61} onJump={onJump} />);
    expect(await screen.findByText('外來鍵')).toBeTruthy();

    const box = screen.getByLabelText('筆記內容');
    fireEvent.change(box, { target: { value: '正規化' } });
    view.rerender(
      <FeedbackProvider>
        <NotesPanel courseId="c1" courseTitle="資料庫" video={video} videoOrder={['v1']} currentTime={75} onJump={onJump} />
      </FeedbackProvider>,
    );
    expect(screen.getByText('01:01')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '新增筆記' }));
    expect(await screen.findByText('正規化')).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST').body).toEqual({ videoId: 'v1', atSec: 61, text: '正規化' });

    fireEvent.click(screen.getAllByTitle('跳到這個時間點')[0]);
    expect(onJump).toHaveBeenCalledWith({ videoId: 'v1', startSec: 42 });
  });
});

describe('測驗 tab (student)', () => {
  const listed = { id: 'qz1', title: '第 1 講隨堂測驗', status: 'published', questionCount: 2, videoId: 'v1', videoTitle: '第 1 講', mine: null, stats: null };
  const questions = [
    { id: 'a', prompt: '主鍵可以重複嗎？', options: ['可以', '不可以'], videoId: 'v1', startSec: 30 },
    { id: 'b', prompt: '1NF 要求？', options: ['原子值', '沒有要求', '外來鍵'], videoId: null, startSec: null },
  ];

  test('answers every question, submits, and reviews the graded sheet', async () => {
    let review = null;
    const calls = mockApi({
      'GET /api/courses/c1/quizzes': [listed],
      'GET /api/quizzes/qz1': () => ({ ...listed, questions, attempts: review ? [review.attempt] : [], review }),
      'POST /api/quizzes/qz1/attempts': () => {
        review = {
          attempt: { id: 't1', score: 1, total: 2, createdAt: '2026-12-13T00:00:00Z' },
          results: [
            { ...questions[0], answerIndex: 1, explanation: '主鍵唯一', choice: 1, correct: true },
            { ...questions[1], answerIndex: 0, explanation: '', choice: 2, correct: false },
          ],
        };
        return { ...review, saved: true };
      },
    });
    const { useAsync } = await import('../src/lib/hooks.js');
    function Harness() {
      const state = useAsync(() => fetch('/api/courses/c1/quizzes').then((r) => r.json()).then((j) => j.data), []);
      return <QuizPanel state={state} isStudent onJump={onJump} />;
    }
    const onJump = vi.fn();
    wrap(<Harness />);
    fireEvent.click(await screen.findByRole('button', { name: '開始作答' }));
    expect(await screen.findByText('主鍵可以重複嗎？')).toBeTruthy();
    expect(window.location.search).toBe('?quiz=qz1');

    fireEvent.click(screen.getByRole('button', { name: '交卷' }));
    expect(await screen.findByText('還有 2 題沒有作答')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /B\s*不可以/ }));
    fireEvent.click(screen.getByRole('radio', { name: /C\s*外來鍵/ }));
    fireEvent.click(screen.getByRole('button', { name: '交卷' }));
    expect(await screen.findByText('答對 1 / 2 題')).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST').body).toEqual({ answers: [1, 2] });
    expect(await screen.findByText('主鍵唯一')).toBeTruthy();
    expect(await screen.findByText(/已作答 1 次，最高 1 \/ 2/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /回到影片講解/ }));
    expect(onJump).toHaveBeenCalledWith({ videoId: 'v1', startSec: 30 });
  });
});

describe('討論區', () => {
  const author = { id: 'u1', name: '王小明', role: 'student', isTeacher: false };
  const teacher = { id: 't1', name: '陳老師', role: 'teacher', isTeacher: true };
  const thread = {
    id: 'th1',
    courseId: 'c1',
    title: 'JOIN 和子查詢差在哪？',
    preview: '想問效能差異',
    author,
    mine: true,
    canDelete: true,
    video: { id: 'v1', title: '第 3 講', atSec: 95 },
    pinned: true,
    replyCount: 1,
    teacherReplied: true,
    lastActivityAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };
  const full = {
    ...thread,
    body: '想問效能差異',
    canModerate: false,
    replies: [{ id: 'r1', body: '多數情況 JOIN 比較快', author: teacher, mine: false, canDelete: false, createdAt: new Date().toISOString() }],
  };

  test('lists threads, opens one, replies, and jumps to the lecture moment', async () => {
    const calls = mockApi({
      'GET /api/courses/c1/discussions': { items: [thread], page: 1, pageSize: 30, total: 1, canModerate: false },
      'GET /api/discussions/th1': full,
      'POST /api/discussions/th1/replies': (body) => ({
        ...full,
        replies: [...full.replies, { id: 'r2', body: body.body, author, mine: true, canDelete: true, createdAt: new Date().toISOString() }],
      }),
    });
    const onJump = vi.fn();
    wrap(<DiscussionBoard courseId="c1" onJump={onJump} />);
    const item = await screen.findByRole('button', { name: /JOIN 和子查詢差在哪？/ });
    expect(within(item).getByText('老師已回覆')).toBeTruthy();
    fireEvent.click(item);

    expect(await screen.findByText('多數情況 JOIN 比較快')).toBeTruthy();
    expect(window.location.search).toBe('?thread=th1');
    expect(screen.queryByRole('button', { name: '置頂' })).toBeNull();
    fireEvent.change(screen.getByLabelText('回覆內容'), { target: { value: '謝謝老師' } });
    fireEvent.click(screen.getByRole('button', { name: '回覆' }));
    expect(await screen.findByText('謝謝老師')).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST').body).toEqual({ body: '謝謝老師' });

    fireEvent.click(screen.getByRole('button', { name: /第 3 講 01:35/ }));
    expect(onJump).toHaveBeenCalledWith({ videoId: 'v1', startSec: 95 });
  });

  test('a new thread can carry the current lecture moment', async () => {
    const calls = mockApi({
      'GET /api/courses/c1/discussions': { items: [], page: 1, pageSize: 30, total: 0, canModerate: false },
      'POST /api/courses/c1/discussions': (body) => ({ ...full, id: 'th9', title: body.title, body: body.body, replies: [] }),
      'GET /api/discussions/th9': { ...full, id: 'th9', replies: [] },
    });
    wrap(<DiscussionBoard courseId="c1" video={{ id: 'v1', title: '第 3 講' }} currentTime={95.4} />);
    expect(await screen.findByText('還沒有人發起討論')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '發起討論' }));
    fireEvent.change(screen.getByLabelText(/標題/), { target: { value: '索引什麼時候用？' } });
    fireEvent.change(screen.getByLabelText(/內容/), { target: { value: '想知道原則' } });
    fireEvent.click(screen.getByRole('button', { name: '發布' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST').body).toEqual({ title: '索引什麼時候用？', body: '想知道原則', videoId: 'v1', atSec: 95 });
    expect(await screen.findByText('還沒有人回覆')).toBeTruthy();
  });
});

describe('teacher 測驗 tab', () => {
  const videos = [{ id: 'v1', title: '第 1 講', processing: { status: 'completed' }, week: 1, lesson: null }];
  const draftQuiz = {
    id: 'qz1',
    title: '《第 1 講》隨堂測驗',
    status: 'draft',
    source: 'ai',
    questionCount: 1,
    videoId: 'v1',
    videoTitle: '第 1 講',
    publishedAt: null,
    stats: { studentCount: 0, attemptCount: 0, averagePercent: 0 },
    mine: null,
  };
  const fullQuiz = {
    ...draftQuiz,
    questions: [{ id: 'q1', prompt: '主鍵？', options: ['可重複', '唯一'], answerIndex: 1, explanation: '', videoId: 'v1', startSec: 30, videoTitle: '第 1 講' }],
  };

  test('AI drafts a quiz, the teacher fixes a question and saves', async () => {
    const calls = mockApi({
      'GET /api/config/public': { answerProvider: 'gemini' },
      'GET /api/courses/c1/quizzes': [draftQuiz],
      'POST /api/courses/c1/quizzes/generate': fullQuiz,
      'GET /api/quizzes/qz1': fullQuiz,
      'PATCH /api/quizzes/qz1': (body) => ({ ...fullQuiz, ...body }),
    });
    wrap(<QuizzesTab courseId="c1" course={{ id: 'c1', status: 'published' }} videos={videos} />);
    expect(await screen.findByText('《第 1 講》隨堂測驗')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'AI 出題' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/courses/c1/quizzes/generate')).toBe(true));
    expect(calls.find((c) => c.path === '/api/courses/c1/quizzes/generate').body).toEqual({ videoId: 'v1', count: 5 });

    const prompt = await screen.findByLabelText('第 1 題題目');
    fireEvent.change(prompt, { target: { value: '主鍵的特性？' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH').body.questions[0]).toEqual({
      id: 'q1',
      prompt: '主鍵的特性？',
      options: ['可重複', '唯一'],
      answerIndex: 1,
      explanation: '',
      videoId: 'v1',
      startSec: 30,
    });
  });

  test('a quiz with answers on record only changes its name', async () => {
    const answered = { ...draftQuiz, status: 'published', publishedAt: '2026-12-01T00:00:00Z', stats: { studentCount: 3, attemptCount: 4, averagePercent: 67 } };
    const calls = mockApi({
      'GET /api/config/public': { answerProvider: 'gemini' },
      'GET /api/courses/c1/quizzes': [answered],
      'GET /api/quizzes/qz1': { ...fullQuiz, status: 'published' },
      'PATCH /api/quizzes/qz1': (body) => ({ ...fullQuiz, ...body }),
    });
    wrap(<QuizzesTab courseId="c1" course={{ id: 'c1', status: 'published' }} videos={videos} />);
    expect(await screen.findByText('3 人・平均 67 分')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '查看' }));
    expect(await screen.findByText(/已經有學生作答，題目不能再修改/)).toBeTruthy();
    expect(screen.getByLabelText('第 1 題題目').matches(':disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '儲存' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH').body).toEqual({ title: '《第 1 講》隨堂測驗', videoId: 'v1' });
  });
});

describe('teacher 章節 editor', () => {
  test('edits points and chapters and saves them', async () => {
    const calls = mockApi({
      'GET /api/videos/v1/outline': { summary: ['- 主鍵唯一'], chapters: [{ startSec: 0, title: '開場' }], source: 'extractive', generatedAt: null },
      'PUT /api/videos/v1/outline': (body) => ({ ...body, source: 'teacher', generatedAt: null }),
    });
    const onClose = vi.fn();
    wrap(<OutlineEditor video={{ id: 'v1', title: '第 1 講' }} onClose={onClose} />);
    expect(await screen.findByDisplayValue('開場')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '＋ 新增章節' }));
    fireEvent.change(screen.getByLabelText('第 2 個章節的時間'), { target: { value: '3:20' } });
    fireEvent.change(screen.getByLabelText('第 2 個章節的標題'), { target: { value: '外來鍵' } });
    fireEvent.click(screen.getByRole('button', { name: '儲存' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.find((c) => c.method === 'PUT').body).toEqual({
      summary: ['主鍵唯一'],
      chapters: [
        { startSec: 0, title: '開場' },
        { startSec: 200, title: '外來鍵' },
      ],
    });
  });
});
