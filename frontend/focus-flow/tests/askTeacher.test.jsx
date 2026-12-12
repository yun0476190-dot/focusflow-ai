import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FeedbackProvider } from '../src/components/ui.jsx';
import { AskTeacher } from '../src/pages/student/AskTeacher.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(status < 400 ? { success: true, data } : { success: false, error: data }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const answered = {
  id: 'tq1',
  courseId: 'c1',
  question: '期中考考哪些範圍？',
  origin: 'assistant',
  status: 'answered',
  answer: '第 1–4 講，含 **JOIN**。',
  answeredAt: '2026-12-10T02:00:00.000Z',
  createdAt: '2026-12-09T02:00:00.000Z',
  video: null,
  note: '',
  anonymous: false,
};

describe('問老師 tab', () => {
  test('lists earlier questions with the teacher’s reply, and sends a new one with the lecture position', async () => {
    const calls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) => {
      calls.push([String(url), init.method || 'GET', init.body ? JSON.parse(init.body) : null]);
      if (init.method === 'POST') {
        const body = JSON.parse(init.body);
        return jsonResponse({ ...answered, id: 'tq2', question: body.question, origin: 'direct', status: 'open', answer: '', answeredAt: null, video: { id: body.videoId, title: '第 2 講：正規化', atSec: body.atSec } }, 201);
      }
      return jsonResponse([answered]);
    });
    const onJump = vi.fn();
    render(
      <FeedbackProvider>
        <AskTeacher courseId="c1" video={{ id: 'v2', title: '第 2 講：正規化' }} currentTime={192.6} prefill={{ text: '3NF 為什麼還要拆表？', nonce: 1 }} onJump={onJump} />
      </FeedbackProvider>,
    );

    expect(await screen.findByText('老師已回覆')).toBeTruthy();
    expect(screen.getByText('JOIN').tagName).toBe('STRONG');
    expect(screen.getByText(/・從 AI 助教轉來/)).toBeTruthy();
    expect(calls[0][0]).toBe('/api/teacher-questions/mine?courseId=c1');

    const field = screen.getByLabelText('想問老師的問題');
    expect(field.value).toBe('3NF 為什麼還要拆表？');
    fireEvent.click(screen.getByLabelText(/附上目前看到的位置：第 2 講：正規化 03:12/));
    fireEvent.click(screen.getByRole('button', { name: '送給老師' }));

    expect(await screen.findByText('等待回覆')).toBeTruthy();
    expect(calls.find(([, method]) => method === 'POST')).toEqual(['/api/teacher-questions', 'POST', { courseId: 'c1', question: '3NF 為什麼還要拆表？', anonymous: false, videoId: 'v2', atSec: 192 }]);
    expect(field.value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: '第 2 講：正規化 03:12' }));
    expect(onJump).toHaveBeenCalledWith({ videoId: 'v2', startSec: 192 });
  });

  test('over the limit the question cannot be sent; server errors are shown', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init = {}) =>
      init.method === 'POST' ? jsonResponse({ code: 'TEACHER_QUESTION_LIMIT', message: '每天最多問老師 10 個問題' }, 429) : jsonResponse([]),
    );
    render(
      <FeedbackProvider>
        <AskTeacher courseId="c1" video={null} currentTime={0} onJump={() => {}} />
      </FeedbackProvider>,
    );
    expect(await screen.findByText('還沒有問過老師')).toBeTruthy();
    expect(screen.queryByLabelText(/附上目前看到的位置/)).toBeNull();
    const field = screen.getByLabelText('想問老師的問題');
    fireEvent.change(field, { target: { value: '字'.repeat(1001) } });
    expect(screen.getByRole('button', { name: '送給老師' }).disabled).toBe(true);
    fireEvent.change(field, { target: { value: '可以延後交作業嗎？' } });
    fireEvent.click(screen.getByRole('button', { name: '送給老師' }));
    expect(await screen.findByText('每天最多問老師 10 個問題')).toBeTruthy();
    expect(field.value).toBe('可以延後交作業嗎？');
  });
});
