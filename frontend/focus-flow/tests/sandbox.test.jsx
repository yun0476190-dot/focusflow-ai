import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Markdown } from '../src/components/Markdown.jsx';
import { CodeRunContext } from '../src/components/CodeRun.jsx';
import { askAboutError, CodePractice } from '../src/pages/student/CodePractice.jsx';
import { errorHint, normalizeLanguage, sameCode } from '../src/lib/sandbox.js';
import { api } from '../src/lib/api.js';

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

describe('程式練習 重設資料庫', () => {
  const empty = { sqlEnabled: true, pythonEnabled: false, sqlSetup: '', schema: [] };
  const saved = {
    sqlEnabled: true,
    pythonEnabled: false,
    sqlSetup: "CREATE TABLE 學生 (學號 TEXT PRIMARY KEY, 姓名 TEXT); INSERT INTO 學生 VALUES ('S001', '王小明');",
    schema: [
      { name: '學生', rowCount: 1, columns: [{ name: '學號', pk: true }, { name: '姓名' }] },
      { name: '選課', rowCount: 0, columns: [{ name: '學號' }] },
    ],
  };
  const editor = () => screen.getByLabelText('SQL 程式碼');

  test('reads the teacher’s latest sample database again and says what it went back to', async () => {
    // The page opened before the teacher saved the sample database, then the teacher saved it.
    const fetchSandbox = vi.spyOn(api.courses, 'sandbox').mockResolvedValueOnce(empty).mockResolvedValueOnce(saved);
    render(<CodePractice courseId="course-reset-1" sandbox={{ sqlEnabled: true }} />);
    await screen.findByText('範例資料庫是空的，可以自己 CREATE TABLE。');
    expect(editor().value).toBe('SELECT 1 + 1 AS 答案;');

    fireEvent.click(screen.getByRole('button', { name: '重設資料庫' }));
    await screen.findByText('已回到老師提供的資料（學生、選課），按「執行」就會看到查詢結果。');
    expect(fetchSandbox).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: '學生' })).toBeTruthy();
    expect(screen.queryByText('範例資料庫是空的，可以自己 CREATE TABLE。')).toBeNull();
    // The untouched starter follows the new tables.
    expect(editor().value).toBe('SELECT *\nFROM 學生\nLIMIT 10;');
  });

  test('keeps what the student wrote, and says so when the teacher has no sample data', async () => {
    vi.spyOn(api.courses, 'sandbox').mockResolvedValue(empty);
    render(<CodePractice courseId="course-reset-2" sandbox={{ sqlEnabled: true }} />);
    await screen.findByText('範例資料庫是空的，可以自己 CREATE TABLE。');
    fireEvent.change(editor(), { target: { value: 'CREATE TABLE t (x);' } });

    fireEvent.click(screen.getByRole('button', { name: '重設資料庫' }));
    await screen.findByText('已重設。老師目前沒有提供範例資料，可以自己 CREATE TABLE。');
    expect(editor().value).toBe('CREATE TABLE t (x);');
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
