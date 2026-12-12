import { Fragment, useMemo, useState } from 'react';
import { parseMarkdown } from '../lib/markdown.js';
import { normalizeLanguage, sameCode } from '../lib/sandbox.js';
import { Icon } from './Icons.jsx';
import { RunResult, useCodeRun } from './CodeRun.jsx';

function Inline({ nodes }) {
  return nodes.map((node, i) => {
    switch (node.type) {
      case 'code':
        return <code key={i}>{node.value}</code>;
      case 'strong':
        return (
          <strong key={i}>
            <Inline nodes={node.children} />
          </strong>
        );
      case 'em':
        return (
          <em key={i}>
            <Inline nodes={node.children} />
          </em>
        );
      case 'link':
        return (
          <a key={i} href={node.href} target="_blank" rel="noopener noreferrer">
            <Inline nodes={node.children} />
          </a>
        );
      default:
        return <Fragment key={i}>{node.value}</Fragment>;
    }
  });
}

/** Lines of one block, separated by <br> (answers use single line breaks as breaks). */
function Lines({ lines }) {
  return lines.map((nodes, i) => (
    <Fragment key={i}>
      {i ? <br /> : null}
      <Inline nodes={nodes} />
    </Fragment>
  ));
}

function CodeBlock({ lang, value }) {
  const [copied, setCopied] = useState(false);
  const runner = useCodeRun();
  const language = normalizeLanguage(lang);
  const runnable = Boolean(language && runner?.canRun(language));
  const serverRun = runnable && language === 'sql' ? runner.runs?.find((run) => sameCode(run.code, value)) : null;
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const run = async () => {
    setRunning(true);
    try {
      setResult(await runner.run(language, value));
    } catch (error) {
      setResult({ ok: false, error: error.message });
    } finally {
      setRunning(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the text can still be selected by hand */
    }
  };
  return (
    <div className="md-code">
      <div className="md-code-head">
        <span>{lang || '程式碼'}</span>
        <span className="md-code-actions">
          {runnable ? (
            <button type="button" className="md-copy md-run" onClick={run} disabled={running} aria-label={`執行這段 ${language === 'sql' ? 'SQL' : 'Python'}`}>
              <Icon name="play" size={11} />
              {running ? '執行中…' : '執行'}
            </button>
          ) : null}
          {runnable && runner.openInPractice ? (
            <button type="button" className="md-copy" onClick={() => runner.openInPractice(language, value)}>
              到練習區
            </button>
          ) : null}
          <button type="button" className="md-copy" onClick={copy} aria-label="複製程式碼">
            <Icon name={copied ? 'check' : 'copy'} size={13} />
            {copied ? '已複製' : '複製'}
          </button>
        </span>
      </div>
      <pre>
        <code>{value}</code>
      </pre>
      {result ? <RunResult language={language} result={result} /> : serverRun ? <RunResult language={language} result={serverRun} source="server" /> : null}
    </div>
  );
}

function List({ block }) {
  const Tag = block.ordered ? 'ol' : 'ul';
  return (
    <Tag start={block.ordered && block.start !== 1 ? block.start : undefined}>
      {block.items.map((item, i) => (
        <li key={i}>
          <Lines lines={item.lines} />
          {item.children ? <List block={item.children} /> : null}
        </li>
      ))}
    </Tag>
  );
}

function Block({ block }) {
  switch (block.type) {
    case 'heading':
      return (
        <p className={`md-heading md-h${Math.min(block.level, 3)}`}>
          <Inline nodes={block.children} />
        </p>
      );
    case 'code':
      return <CodeBlock lang={block.lang} value={block.value} />;
    case 'list':
      return <List block={block} />;
    case 'quote':
      return (
        <blockquote>
          <Lines lines={block.lines} />
        </blockquote>
      );
    case 'rule':
      return <hr />;
    case 'table':
      return (
        <div className="md-table">
          <table>
            <thead>
              <tr>
                {block.header.map((cell, c) => (
                  <th key={c} style={block.align[c] ? { textAlign: block.align[c] } : undefined}>
                    <Inline nodes={cell} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} style={block.align[c] ? { textAlign: block.align[c] } : undefined}>
                      <Inline nodes={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default:
      return (
        <p>
          <Lines lines={block.lines} />
        </p>
      );
  }
}

/** Renders Markdown text (AI answers) as React elements; never as raw HTML. */
export function Markdown({ text, className = '' }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className={`md ${className}`.trim()}>
      {blocks.map((block, i) => (
        <Block key={i} block={block} />
      ))}
    </div>
  );
}
