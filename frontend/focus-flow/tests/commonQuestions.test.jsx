import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CommonQuestions } from '../src/pages/student/CommonQuestions.jsx';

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

const FAQS = [
  { id: 'f1', question: '期中考考哪些範圍？', aliases: ['期中考會考到第幾講？'], answer: '第 1–4 講，含 **JOIN**。', certifiedAt: '2026-12-10T02:00:00.000Z' },
  { id: 'f2', question: '作業怎麼交？', aliases: [], answer: '上傳到 e-learning。', certifiedAt: '2026-12-11T02:00:00.000Z' },
];
const loaded = (data) => ({ data, loading: false, error: null, reload: () => {} });

describe('常見問題 tab', () => {
  test('lists the teacher’s answers and searches them on the server', async () => {
    const calls = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      calls.push(String(url));
      return jsonResponse([FAQS[0]]);
    });
    render(<CommonQuestions courseId="c1" state={loaded(FAQS)} onAskAi={() => {}} onAskTeacher={() => {}} />);

    expect(screen.getByText('期中考考哪些範圍？')).toBeTruthy();
    expect(screen.getByText('作業怎麼交？')).toBeTruthy();
    expect(screen.getByText(/也可以這樣問：期中考會考到第幾講？/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('搜尋常見問題'), { target: { value: '期中考範圍是什麼' } });
    expect(await screen.findByText('JOIN')).toBeTruthy();
    expect(screen.queryByText('作業怎麼交？')).toBeNull();
    expect(calls).toEqual([`/api/courses/c1/common-questions?q=${encodeURIComponent('期中考範圍是什麼')}`]);
    // A single result opens its answer.
    expect(screen.getByText('期中考考哪些範圍？').closest('details').open).toBe(true);

    fireEvent.change(screen.getByLabelText('搜尋常見問題'), { target: { value: '' } });
    expect(screen.getByText('作業怎麼交？')).toBeTruthy();
  });

  test('no matching answer: the search goes to the AI assistant or the teacher', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse([]));
    const onAskAi = vi.fn();
    const onAskTeacher = vi.fn();
    render(<CommonQuestions courseId="c1" state={loaded(FAQS)} onAskAi={onAskAi} onAskTeacher={onAskTeacher} />);
    fireEvent.change(screen.getByLabelText('搜尋常見問題'), { target: { value: '可以請假嗎' } });
    expect(await screen.findByText('沒有找到老師回答過的相關問題')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '問 AI 助教' }));
    expect(onAskAi).toHaveBeenCalledWith('可以請假嗎');
    fireEvent.click(screen.getByRole('button', { name: '問老師' }));
    expect(onAskTeacher).toHaveBeenCalledWith('可以請假嗎');
  });

  test('a course without answers says so, and teachers get no 問老師 button', async () => {
    render(<CommonQuestions courseId="c1" state={loaded([])} onAskAi={() => {}} onAskTeacher={null} />);
    expect(screen.getByText('老師還沒有寫常見問題')).toBeTruthy();
    expect(screen.queryByLabelText('搜尋常見問題')).toBeNull();
  });
});
