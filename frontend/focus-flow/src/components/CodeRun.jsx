import { createContext, useContext } from 'react';
import { errorHint } from '../lib/sandbox.js';

/**
 * What code blocks may run here. Provided by the course page (CourseStudy) around the AI
 * assistant; elsewhere (announcements, teacher pages) code blocks are plain.
 *   canRun(language) -> boolean    run(language, code) -> Promise<result>
 *   openInPractice(language, code) (optional)    runs: SQL the server already ran for this answer
 */
export const CodeRunContext = createContext(null);

export function useCodeRun() {
  return useContext(CodeRunContext);
}

function SqlTable({ result }) {
  if (!result.columns?.length) {
    return <p className="run-note">執行成功{result.changes ? `，影響 ${result.changes} 列` : ''}。</p>;
  }
  return (
    <>
      <div className="run-table">
        <table>
          <thead>
            <tr>
              {result.columns.map((column, i) => (
                <th key={i}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row, r) => (
              <tr key={r}>
                {row.map((value, c) => (
                  <td key={c} className={value === null ? 'run-null' : undefined}>
                    {value === null ? 'NULL' : String(value)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="run-note">
        共 {result.rowCount} 列{result.truncated ? `，只顯示前 ${result.rows.length} 列` : ''}
      </p>
    </>
  );
}

function PythonOutput({ result }) {
  const lines = result.output || [];
  if (!lines.length && !result.value && result.ok) return <p className="run-note">執行完成，沒有輸出（用 print() 顯示結果）。</p>;
  return (
    <pre className="run-output">
      {lines.map((line, i) => (
        <span key={i} className={line.stream === 'stderr' ? 'run-stderr' : undefined}>
          {line.text}
          {'\n'}
        </span>
      ))}
      {result.value ? <span className="run-value">{`→ ${result.value}\n`}</span> : null}
      {result.clipped ? <span className="run-stderr">（輸出太長，後面省略）{'\n'}</span> : null}
    </pre>
  );
}

/**
 * One run's result. source: 'server' (the AI's SQL, run on the course's sample database when
 * the answer was made) or 'browser' (run just now on the student's copy).
 */
export function RunResult({ language, result, source = 'browser' }) {
  const hint = result.ok ? null : errorHint(language, result.error);
  return (
    <div className={`run-result${result.ok ? '' : ' run-failed'}`} aria-live="polite">
      <div className="run-label">
        {source === 'server' ? '執行結果（AI 回答時已在課程範例資料庫實際執行）' : `執行結果${result.ms !== undefined ? ` · ${result.ms} ms` : ''}`}
      </div>
      {language === 'python' ? <PythonOutput result={result} /> : null}
      {language === 'sql' && result.ok ? <SqlTable result={result} /> : null}
      {result.ok ? null : <pre className="run-error">{result.error}</pre>}
      {hint ? <p className="run-note">{hint}</p> : null}
    </div>
  );
}
