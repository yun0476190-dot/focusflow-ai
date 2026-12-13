import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DailyQuestionsChart, RankBars } from '../src/components/Charts.jsx';
import { acceptsFile, FeedbackProvider, FileDrop, Tabs } from '../src/components/ui.jsx';
import { Markdown } from '../src/components/Markdown.jsx';
import App from '../src/App.jsx';
import { LineSimulator } from '../src/pages/student/LineSimulator.jsx';
import { pickStartVideo, starterQuestions } from '../src/pages/student/CourseStudy.jsx';
import { courseHue, pickContinueCourse } from '../src/pages/student/StudentHome.jsx';
import { getSession, setSession } from '../src/lib/session.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setSession(null);
  window.history.replaceState(null, '', '/');
});

const daily = [
  { date: '2026-11-30', count: 4, answered: 3 },
  { date: '2026-12-01', count: 0, answered: 0 },
  { date: '2026-12-02', count: 2, answered: 0 },
];

describe('charts', () => {
  test('stacked bars carry an accessible label per day and a table view', () => {
    render(<DailyQuestionsChart daily={daily} />);
    expect(screen.getByLabelText('2026-11-30：已回答 3，未回答 1')).toBeTruthy();
    expect(screen.getByLabelText('2026-12-02：已回答 0，未回答 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '表格' }));
    const cells = screen.getAllByRole('cell').map((c) => c.textContent);
    expect(cells.slice(0, 4)).toEqual(['2026-11-30', '3', '1', '4']);
  });

  test('hovering a day shows its numbers', () => {
    render(<DailyQuestionsChart daily={daily} />);
    fireEvent.mouseEnter(screen.getByLabelText('2026-11-30：已回答 3，未回答 1'));
    expect(screen.getByText('合計 4')).toBeTruthy();
  });

  test('rank bars print every value', () => {
    render(<RankBars items={[{ label: '外來鍵是什麼', count: 5 }, { label: '索引', count: 2 }]} suffix=" 次" />);
    expect(screen.getByText('5 次')).toBeTruthy();
    expect(screen.getByText('2 次')).toBeTruthy();
  });
});

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(status < 400 ? { success: true, data } : { success: false, error: data }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('app', () => {
  test('signed-out visitors land on the login page', async () => {
    window.history.replaceState(null, '', '/courses');
    render(
      <FeedbackProvider>
        <App />
      </FeedbackProvider>,
    );
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    expect(await screen.findByRole('heading', { name: '登入' })).toBeTruthy();
  });

  test('logging in as a teacher sends the chosen role and stores the session', async () => {
    window.history.replaceState(null, '', '/login');
    const user = { id: 't1', name: '王老師', email: 't@x.com', role: 'teacher' };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (url === '/api/auth/login') return jsonResponse({ token: 'jwt', user });
      if (url === '/api/auth/me') return jsonResponse(user);
      if (String(url).startsWith('/api/stats/teacher')) {
        return jsonResponse({
          courseCount: 0,
          publishedCount: 0,
          videoCount: 0,
          studentCount: 0,
          questions: { total: 0, answered: 0, noMatch: 0, failed: 0, fromLine: 0, fromWeb: 0, cacheHits: 0, answerRate: null, avgLatencyMs: null, daily: [] },
          hotQuestions: [],
          courses: [],
        });
      }
      if (String(url).startsWith('/api/notifications')) return jsonResponse({ items: [], unreadCount: 0, nextCursor: null });
      return jsonResponse({ code: 'NOT_FOUND', message: `unexpected ${url} ${init?.method}` }, 404);
    });
    render(
      <FeedbackProvider>
        <App />
      </FeedbackProvider>,
    );
    fireEvent.click(screen.getByRole('radio', { name: '教師' }));
    fireEvent.change(screen.getByLabelText(/Email/), { target: { value: 't@x.com' } });
    fireEvent.change(screen.getByLabelText(/密碼/), { target: { value: 'Teacher1234!' } });
    fireEvent.click(screen.getByRole('button', { name: '登入' }));
    await waitFor(() => expect(getSession()?.token).toBe('jwt'));
    const loginCall = fetchMock.mock.calls.find(([url]) => url === '/api/auth/login');
    expect(JSON.parse(loginCall[1].body)).toEqual({ email: 't@x.com', password: 'Teacher1234!', role: 'teacher' });
    await waitFor(() => expect(screen.getByText('王老師，您好')).toBeTruthy());
    expect(screen.getByRole('link', { name: /課程管理/ })).toBeTruthy();
  });

  test('a student cannot open teacher-only pages', async () => {
    setSession({ token: 'jwt', user: { id: 's1', name: '林同學', role: 'student', email: 's@x.com' } });
    window.history.replaceState(null, '', '/studio');
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url === '/api/auth/me') return jsonResponse({ id: 's1', name: '林同學', role: 'student', email: 's@x.com' });
      if (String(url).startsWith('/api/notifications')) return jsonResponse({ items: [], unreadCount: 0, nextCursor: null });
      return jsonResponse({});
    });
    render(
      <FeedbackProvider>
        <App />
      </FeedbackProvider>,
    );
    await waitFor(() => expect(screen.getByText('找不到這個頁面')).toBeTruthy());
  });
});

describe('dialogs', () => {
  test('typing in a dialog keeps focus in the field (issue report description)', async () => {
    const { IssueReportLauncher } = await import('../src/components/IssueReport.jsx');
    render(
      <FeedbackProvider>
        <IssueReportLauncher />
      </FeedbackProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '回報問題' }));
    // Portaled to <body>, outside the topbar whose backdrop-filter would trap a fixed overlay.
    expect(document.querySelector('.modal-backdrop').parentElement).toBe(document.body);
    const description = screen.getByLabelText(/問題描述/);
    description.focus();
    let typed = '';
    for (const char of '影片無法播放') {
      typed += char;
      fireEvent.change(description, { target: { value: typed } });
      expect(document.activeElement).toBe(description);
    }
    expect(description.value).toBe('影片無法播放');
    expect(screen.getByText(/6\/2000/)).toBeTruthy();
  });
});

describe('line simulator', () => {
  test('greets a new chat, renders course buttons and sends their postback', async () => {
    sessionStorage.clear();
    const status = { bound: true, simulated: true, simulator: true, activeCourse: { id: 'c2', title: '演算法' } };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const body = JSON.parse(init.body);
      if (body.type === 'follow') return jsonResponse({ messages: [{ type: 'text', text: '歡迎使用 FocusFlow AI 助教！' }], status: { bound: false } });
      if (body.type === 'message') {
        return jsonResponse({
          messages: [
            {
              type: 'template',
              altText: '請選擇要提問的課程：',
              template: { type: 'buttons', text: '請選擇要提問的課程：', actions: [{ type: 'postback', label: '演算法', data: 'action=select_course&courseId=c2', displayText: '切換到 演算法' }] },
            },
          ],
          status: { bound: true },
        });
      }
      return jsonResponse({ messages: [{ type: 'text', text: '已切換到課程：演算法\nhttps://youtu.be/abc?t=5' }], status });
    });
    const onStatus = vi.fn();
    render(<LineSimulator storageKey="test-sim" bound={false} onStatus={onStatus} />);
    expect(await screen.findByText('歡迎使用 FocusFlow AI 助教！')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('輸入 LINE 訊息'), { target: { value: '切換課程' } });
    fireEvent.click(screen.getByRole('button', { name: '傳送' }));
    fireEvent.click(await screen.findByRole('button', { name: '演算法' }));

    expect(await screen.findByText('切換到 演算法')).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'https://youtu.be/abc?t=5' })).toBeTruthy();
    const sent = fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)]);
    expect(sent.map(([url]) => url)).toEqual(['/api/line/simulator', '/api/line/simulator', '/api/line/simulator']);
    expect(sent.map(([, body]) => body)).toEqual([
      { type: 'follow' },
      { type: 'message', text: '切換課程' },
      { type: 'postback', data: 'action=select_course&courseId=c2' },
    ]);
    expect(onStatus).toHaveBeenLastCalledWith(status);
    expect(JSON.parse(sessionStorage.getItem('test-sim')).length).toBe(5);
  });
});

describe('markdown answers', () => {
  test('render lists, bold and code blocks, and never turn answer text into HTML', () => {
    const answer = '**交易**要滿足 ACID：\n- 原子性\n- 一致性\n\n```sql\nBEGIN;\n```\n<img src=x onerror="window.hacked=1"> [連結](https://example.edu)';
    const { container } = render(<Markdown text={answer} />);
    expect(container.querySelector('strong').textContent).toBe('交易');
    expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['原子性', '一致性']);
    expect(container.querySelector('pre code').textContent).toBe('BEGIN;');
    expect(screen.getByRole('button', { name: '複製程式碼' })).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="window.hacked=1">');
    const link = screen.getByRole('link', { name: '連結' });
    expect(link.getAttribute('href')).toBe('https://example.edu');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });
});

describe('assistant starter questions', () => {
  test('ask for the course outline and for the lecture on screen', () => {
    expect(starterQuestions(null)).toEqual(['這門課的重點是什麼？']);
    expect(starterQuestions({ title: '第 3 講：索引與交易（ACID）' })).toEqual(['這門課的重點是什麼？', '第 3 講的重點是什麼？']);
    expect(starterQuestions({ title: '第二講 正規化' })[1]).toBe('第二講的重點是什麼？');
    expect(starterQuestions({ title: 'JOIN 合併查詢' })[1]).toBe('「JOIN 合併查詢」在講什麼？');
  });
});

describe('picking up where the student left off', () => {
  test('a course opens on the half-watched video, else the first unwatched one', () => {
    const v = (id, watched, resumeSec = null) => ({ id, watched, resumeSec });
    expect(pickStartVideo([v('a', true), v('b', false), v('c', false, 120)]).id).toBe('c');
    expect(pickStartVideo([v('a', true), v('b', false), v('c', false)]).id).toBe('b');
    expect(pickStartVideo([v('a', true), v('b', true)]).id).toBe('a');
    expect(pickStartVideo([])).toBeNull();
  });

  test('繼續學習 offers the course asked about last, else the furthest unfinished one', () => {
    const courses = [
      { id: 'db', progress: 40 },
      { id: 'py', progress: 70 },
      { id: 'done', progress: 100 },
    ];
    expect(pickContinueCourse(courses, [{ courseId: 'done' }, { courseId: 'db' }]).id).toBe('db');
    expect(pickContinueCourse(courses, []).id).toBe('py');
    expect(pickContinueCourse([{ id: 'done', progress: 100 }]).id).toBe('done');
    expect(pickContinueCourse([])).toBeNull();
  });

  test('a course keeps the same cover color', () => {
    expect(courseHue('6b1d246da8fde4eef78daa24')).toBe(courseHue('6b1d246da8fde4eef78daa24'));
    expect(typeof courseHue('')).toBe('number');
  });
});

describe('file drop', () => {
  test('accept rules cover extensions and MIME wildcards', () => {
    const mp4 = new File(['x'], 'lecture.mp4', { type: 'video/mp4' });
    const srt = new File(['x'], 'lecture.SRT', { type: '' });
    expect(acceptsFile(mp4, 'video/*,.mkv')).toBe(true);
    expect(acceptsFile(srt, '.srt,.vtt')).toBe(true);
    expect(acceptsFile(mp4, '.srt,.vtt')).toBe(false);
    expect(acceptsFile(mp4, undefined)).toBe(true);
  });

  test('a single-file zone hands over the file itself and shows its name', () => {
    const onFiles = vi.fn();
    const file = new File(['abc'], '第 4 講.mp4', { type: 'video/mp4' });
    const { container, rerender } = render(<FileDrop accept="video/*" files={null} onFiles={onFiles} aria-label="影片檔" />);
    fireEvent.change(screen.getByLabelText('影片檔'), { target: { files: [file] } });
    expect(onFiles).toHaveBeenCalledWith(file);
    rerender(<FileDrop accept="video/*" files={file} onFiles={onFiles} aria-label="影片檔" />);
    expect(container.textContent).toContain('第 4 講.mp4');
    fireEvent.click(screen.getByRole('button', { name: '清除選擇的檔案' }));
    expect(onFiles).toHaveBeenLastCalledWith(null);
  });

  test('a dropped file of the wrong type is refused with a message', () => {
    const onFiles = vi.fn();
    const { container } = render(<FileDrop accept=".srt,.vtt" files={null} onFiles={onFiles} aria-label="字幕檔" />);
    fireEvent.drop(container.querySelector('.filedrop'), { dataTransfer: { files: [new File(['x'], 'clip.mp4', { type: 'video/mp4' })] } });
    expect(onFiles).not.toHaveBeenCalled();
    expect(screen.getByText('不支援的檔案格式：clip.mp4')).toBeTruthy();
  });
});

describe('tabs', () => {
  test('arrow keys move to the next tab and open it; only the open tab is tabbable', () => {
    const onChange = vi.fn();
    const tabs = [
      { value: 'a', label: '影片' },
      { value: 'b', label: '上傳' },
      { value: 'c', label: '學生' },
    ];
    render(<Tabs tabs={tabs} value="a" onChange={onChange} />);
    const [first, , last] = screen.getAllByRole('tab');
    expect(first.tabIndex).toBe(0);
    expect(last.tabIndex).toBe(-1);
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('b');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('c');
  });
});
