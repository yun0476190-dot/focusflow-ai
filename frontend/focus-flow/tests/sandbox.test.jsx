import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Markdown } from '../src/components/Markdown.jsx';
import { CodeRunContext } from '../src/components/CodeRun.jsx';
import { askAboutError } from '../src/pages/student/CodePractice.jsx';
import { errorHint, normalizeLanguage, sameCode } from '../src/lib/sandbox.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const answer = '先用 JOIN：\n```sql\nSELECT 姓名\nFROM 學生;\n```\n也可以看 Python：\n```python\nprint(1)\n```';

describe('sandbox helpers', () => {
  test('code block languages map to the two sandboxes', () => {
    expect(['sql', 'SQLite', ' SQL '].map(normalizeLanguage)).toEqual(['sql', 'sql', 'sql']);
    expect(['python', 'py', 'Python3'].map(normalizeLanguage)).toEqual(['python', 'python', 'python']);
    expect(['js', '', undefined, 'bash'].map(normalizeLanguage)).toEqual([null, null, null, null]);
  });

  test('server runs match rendered blocks whatever the whitespace', () => {
    expect(sameCode('SELECT 姓名\nFROM 學生;', '  SELECT   姓名 FROM 學生;\n')).toBe(true);
    expect(sameCode('SELECT 姓名 FROM 學生;', 'SELECT 學號 FROM 學生;')).toBe(false);
  });

  test('common sandbox errors get a hint, others none', () => {
    expect(errorHint('sql', 'no such table: students')).toContain('資料表名稱不存在');
    expect(errorHint('sql', 'no such column: name')).toContain('欄位名稱不存在');
    expect(errorHint('python', 'EOFError: EOF when reading a line')).toContain('input()');
    expect(errorHint('python', "ModuleNotFoundError: No module named 'numpy'")).toContain('標準函式庫');
    expect(errorHint('sql', 'near "SELEC": syntax error')).toBeNull();
  });

  test('「請 AI 助教看看」keeps the question within the limit and quotes the last error line', () => {
    const traceback = 'Traceback (most recent call last):\n  File "<練習>", line 1\nNameError: name \'x\' is not defined';
    const short = askAboutError('python', 'print(x)', traceback);
    expect(short).toContain('Python');
    expect(short).toContain('print(x)');
    expect(short).toContain("NameError: name 'x' is not defined");
    expect(short).not.toContain('Traceback');

    const long = askAboutError('sql', `SELECT ${'很長的欄位, '.repeat(200)}1;`, 'no such table: x', 200);
    expect([...long].length).toBeLessThanOrEqual(200);
    expect(long).toContain('no such table: x');
  });
});

describe('runnable code blocks in answers', () => {
  test('outside the course page a code block only offers copying', () => {
    render(<Markdown text={answer} />);
    expect(screen.queryByRole('button', { name: /執行這段/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: '複製程式碼' })).toHaveLength(2);
  });

  test('only languages the course enabled get 執行 and 到練習區', () => {
    const runner = { canRun: (language) => language === 'sql', run: vi.fn(), openInPractice: vi.fn() };
    render(
      <CodeRunContext.Provider value={runner}>
        <Markdown text={answer} />
      </CodeRunContext.Provider>,
    );
    expect(screen.getAllByRole('button', { name: /執行這段/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '到練習區' }));
    expect(runner.openInPractice).toHaveBeenCalledWith('sql', 'SELECT 姓名\nFROM 學生;');
  });

  test('the server’s run is shown until the student runs the code again in the browser', async () => {
    const run = vi.fn().mockResolvedValue({ ok: false, error: 'no such column: 姓名', ms: 3 });
    const runner = {
      canRun: () => true,
      run,
      runs: [{ code: 'SELECT 姓名 FROM 學生;', ok: true, columns: ['姓名'], rows: [['王小明'], [null]], rowCount: 2, truncated: false }],
    };
    render(
      <CodeRunContext.Provider value={runner}>
        <Markdown text={answer} />
      </CodeRunContext.Provider>,
    );
    expect(screen.getByText('執行結果（AI 回答時已在課程範例資料庫實際執行）')).toBeTruthy();
    expect(screen.getByText('王小明')).toBeTruthy();
    expect(screen.getByText('NULL')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '執行這段 SQL' }));
    await waitFor(() => expect(screen.getByText('no such column: 姓名')).toBeTruthy());
    expect(run).toHaveBeenCalledWith('sql', 'SELECT 姓名\nFROM 學生;');
    expect(screen.getByText('欄位名稱不存在，請對照資料表的欄位。')).toBeTruthy();
    expect(screen.queryByText('王小明')).toBeNull();
  });

  test('a run that throws (worker stopped) shows the message instead of breaking the answer', async () => {
    const runner = { canRun: () => true, run: vi.fn().mockRejectedValue(new Error('執行超過 10 秒，已中止')) };
    render(
      <CodeRunContext.Provider value={runner}>
        <Markdown text={answer} />
      </CodeRunContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '執行這段 Python' }));
    await waitFor(() => expect(screen.getByText('執行超過 10 秒，已中止')).toBeTruthy());
  });
});
