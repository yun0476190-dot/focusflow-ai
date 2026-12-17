import { useEffect, useRef, useState } from 'react';
import { forgetSandbox, loadSandbox, onPythonState, pythonState, runPython, runSql } from '../../lib/sandbox.js';
import { truncate } from '../../lib/format.js';
import { Alert, Button, ErrorBox, Spinner } from '../../components/ui.jsx';
import { RunResult } from '../../components/CodeRun.jsx';

const STARTERS = {
  sql: (schema) => (schema[0] ? `SELECT *\nFROM ${schema[0].name}\nLIMIT 10;` : 'SELECT 1 + 1 AS 答案;'),
  python: () => 'scores = [80, 92, 75, 58]\npassed = [s for s in scores if s >= 60]\nprint("及格的分數：", passed)\nprint("平均：", sum(scores) / len(scores))',
};

/** The question sent to the AI assistant about a failed run (kept within the question limit). */
export function askAboutError(language, code, error, maxLength = 500) {
  const name = language === 'sql' ? 'SQL' : 'Python';
  const head = `我在程式練習執行這段 ${name}：\n`;
  const tail = `\n出現錯誤：${truncate(String(error || '').split('\n').filter(Boolean).pop() || '', 120)}\n這是什麼問題？要怎麼改？`;
  const room = Math.max(40, maxLength - [...head].length - [...tail].length);
  return `${head}${truncate(code.trim(), room)}${tail}`;
}

function Schema({ tables, onPick }) {
  if (!tables.length) return <p className="muted small">範例資料庫是空的，可以自己 CREATE TABLE。</p>;
  return (
    <ul className="practice-schema">
      {tables.map((table) => (
        <li key={table.name}>
          <button type="button" className="link-btn" onClick={() => onPick(table.name)} title={`查詢 ${table.name}`}>
            {table.name}
          </button>
          <span className="muted small"> {table.rowCount} 筆</span>
          <div className="practice-columns small">
            {table.columns.map((column) => (
              <span key={column.name} className={column.pk ? 'practice-pk' : undefined} title={column.type || undefined}>
                {column.name}
              </span>
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * 程式練習: SQL on the course's sample database and Python, both run in the browser.
 * seed: { language, code, nonce } opens a snippet from an AI answer. onAskAi(text) prefills
 * the assistant with a question about a failed run.
 */
export function CodePractice({ courseId, sandbox, seed, onAskAi, maxQuestionLength }) {
  const languages = [sandbox.sqlEnabled && 'sql', sandbox.pythonEnabled && 'python'].filter(Boolean);
  const [language, setLanguage] = useState(seed?.language && languages.includes(seed.language) ? seed.language : languages[0]);
  const [details, setDetails] = useState({ loading: sandbox.sqlEnabled, error: null, schema: [] });
  const [code, setCode] = useState({ sql: null, python: STARTERS.python() });
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [notice, setNotice] = useState(null);
  const [python, setPython] = useState(pythonState());
  const editor = useRef(null);

  useEffect(() => onPythonState(setPython), []);

  useEffect(() => {
    if (!sandbox.sqlEnabled) return undefined;
    let alive = true;
    loadSandbox(courseId)
      .then((data) => {
        if (!alive) return;
        setDetails({ loading: false, error: null, schema: data.schema || [] });
        setCode((current) => (current.sql === null ? { ...current, sql: STARTERS.sql(data.schema || []) } : current));
      })
      .catch((error) => alive && setDetails({ loading: false, error, schema: [] }));
    return () => {
      alive = false;
    };
  }, [courseId, sandbox.sqlEnabled]);

  useEffect(() => {
    if (!seed?.nonce || !languages.includes(seed.language)) return;
    setLanguage(seed.language);
    setCode((current) => ({ ...current, [seed.language]: seed.code }));
    setResult(null);
    editor.current?.focus();
  }, [seed?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!languages.length) return <p className="muted pad">這門課沒有開放程式練習。</p>;

  const current = code[language] ?? '';
  const run = async () => {
    if (!current.trim() || running) return;
    setRunning(true);
    setResult(null);
    setNotice(null);
    try {
      setResult({ language, ...(language === 'sql' ? await runSql(courseId, current) : await runPython(current)) });
    } finally {
      setRunning(false);
    }
  };
  const onKeyDown = (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      run();
      return;
    }
    if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault();
      const { selectionStart: start, selectionEnd: end, value } = event.currentTarget;
      const indent = language === 'python' ? '    ' : '  ';
      const next = `${value.slice(0, start)}${indent}${value.slice(end)}`;
      setCode((all) => ({ ...all, [language]: next }));
      requestAnimationFrame(() => editor.current?.setSelectionRange(start + indent.length, start + indent.length));
    }
  };
  const pick = (table) => {
    setLanguage('sql');
    setCode((all) => ({ ...all, sql: `SELECT *\nFROM ${table}\nLIMIT 10;` }));
    setResult(null);
    setNotice(null);
  };
  // Throws the student's changes away and reads the teacher's sample database again: this page
  // keeps the copy it loaded first, which is stale when the teacher saved a new one since.
  const reset = async () => {
    setResetting(true);
    setResult(null);
    setNotice(null);
    forgetSandbox(courseId);
    try {
      const data = await loadSandbox(courseId);
      const schema = data.schema || [];
      setDetails({ loading: false, error: null, schema });
      // A starter the student never edited follows the new tables.
      setCode((all) => (all.sql === STARTERS.sql(details.schema) ? { ...all, sql: STARTERS.sql(schema) } : all));
      setNotice(
        schema.length
          ? `已回到老師提供的資料（${schema.map((table) => table.name).join('、')}），按「執行」就會看到查詢結果。`
          : '已重設。老師目前沒有提供範例資料，可以自己 CREATE TABLE。',
      );
    } catch (error) {
      setDetails({ loading: false, error, schema: [] });
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="practice">
      {languages.length > 1 ? (
        <div className="practice-switch" role="tablist" aria-label="程式語言">
          {languages.map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={language === value}
              className={`chip${language === value ? ' chip-active' : ''}`}
              onClick={() => {
                setLanguage(value);
                setResult(null);
                setNotice(null);
              }}
            >
              {value === 'sql' ? 'SQL' : 'Python'}
            </button>
          ))}
        </div>
      ) : null}
      <div className={`practice-body${language === 'sql' ? ' with-schema' : ''}`}>
        {language === 'sql' ? (
          <aside className="practice-side" aria-label="範例資料庫的資料表">
            <h3>範例資料庫</h3>
            {details.loading ? <Spinner /> : <ErrorBox error={details.error} />}
            {!details.loading && !details.error ? <Schema tables={details.schema} onPick={pick} /> : null}
          </aside>
        ) : null}
        <div className="practice-main">
          {language === 'python' && python !== 'ready' ? (
            <Alert tone="info">第一次執行要下載 Python 執行環境（約 12 MB），之後會快很多。只有標準函式庫，不支援 input()。</Alert>
          ) : null}
          <textarea
            ref={editor}
            className="practice-editor"
            value={current}
            onChange={(event) => setCode((all) => ({ ...all, [language]: event.target.value }))}
            onKeyDown={onKeyDown}
            spellCheck={false}
            rows={10}
            aria-label={language === 'sql' ? 'SQL 程式碼' : 'Python 程式碼'}
          />
          <div className="practice-actions">
            <Button variant="primary" icon="play" onClick={run} loading={running} disabled={!current.trim()}>
              執行
            </Button>
            <span className="muted small">Ctrl + Enter 也可以執行</span>
            <span className="grow" />
            {language === 'sql' ? (
              <Button
                variant="ghost"
                onClick={reset}
                loading={resetting}
                disabled={running}
                title="丟掉自己新增、修改、刪除的資料，重新讀取老師提供的範例資料庫"
              >
                重設資料庫
              </Button>
            ) : null}
          </div>
          {notice ? <Alert tone="good">{notice}</Alert> : null}
          {result ? <RunResult language={result.language} result={result} /> : null}
          {result && !result.ok && onAskAi ? (
            <Button variant="secondary" size="sm" onClick={() => onAskAi(askAboutError(result.language, current, result.error, maxQuestionLength))}>
              請 AI 助教看看這個錯誤
            </Button>
          ) : null}
          <p className="muted small">
            {language === 'sql'
              ? '在你的瀏覽器執行，改到的是你自己的資料庫副本，不會影響別人；按「重設資料庫」回到老師提供的資料。'
              : '在你的瀏覽器執行，每次執行都是全新的環境。'}
          </p>
        </div>
      </div>
    </div>
  );
}
