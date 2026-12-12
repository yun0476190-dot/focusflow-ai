import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { formatDateTime } from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Button, Empty, ErrorBox, Spinner } from '../../components/ui.jsx';
import { Markdown } from '../../components/Markdown.jsx';

const SEARCH_DELAY_MS = 250;

/**
 * The course page's 常見問題 tab: the teacher's answers (老師認證) to what students ask, with
 * search (the server ranks by question similarity, then by words in the answer). Reading
 * them costs no AI question, and neither does asking the assistant one of them.
 *   state: useAsync of the whole list (the page loads it for the tab's count).
 *   onAskAi(text), onAskTeacher(text): the search handed over when no answer fits
 *   (onAskTeacher only for students).
 */
export function CommonQuestions({ courseId, state, onAskAi, onAskTeacher }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(() => new Set());
  const q = query.trim();

  useEffect(() => {
    if (!q) {
      setResults(null);
      setError(null);
      setSearching(false);
      return undefined;
    }
    let alive = true;
    setSearching(true);
    const timer = setTimeout(() => {
      api.courses
        .commonQuestions(courseId, { q })
        .then((list) => {
          if (!alive) return;
          setResults(list);
          setError(null);
        })
        .catch((e) => alive && setError(e))
        .finally(() => alive && setSearching(false));
    }, SEARCH_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [q, courseId]);

  const toggle = (id, isOpen) =>
    setOpen((current) => {
      const next = new Set(current);
      if (isOpen) next.add(id);
      else next.delete(id);
      return next;
    });

  const all = state.data || [];
  const items = q ? results || [] : all;
  // One result: show its answer right away.
  const autoOpen = q && items.length === 1 ? items[0].id : null;

  if (state.loading) return <Spinner />;
  return (
    <div className="common-questions">
      <p className="muted small">老師回答過的問題。在這裡看答案，或在 AI 助教問到同一題（換個說法也可以），都不扣 AI 提問次數。</p>
      <ErrorBox error={state.error} onRetry={state.reload} />
      {all.length ? (
        <div className="common-search">
          <Icon name="search" size={15} />
          <input
            type="search"
            className="input"
            value={query}
            maxLength={200}
            placeholder="搜尋，例如：期中考範圍、作業怎麼交"
            aria-label="搜尋常見問題"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      ) : null}
      <ErrorBox error={error} />
      {!all.length && !state.error ? (
        <Empty icon="chat" title="老師還沒有寫常見問題">
          老師回覆學生的問題、或在課程管理寫下老師答案後，就會出現在這裡。
        </Empty>
      ) : q && searching && !results ? (
        <Spinner />
      ) : q && !items.length && !searching ? (
        <Empty icon="search" title="沒有找到老師回答過的相關問題">
          <div className="row center">
            <Button size="sm" icon="sparkle" onClick={() => onAskAi(q)}>
              問 AI 助教
            </Button>
            {onAskTeacher ? (
              <Button size="sm" variant="primary" icon="send" onClick={() => onAskTeacher(q)}>
                問老師
              </Button>
            ) : null}
          </div>
        </Empty>
      ) : (
        <ul className="faq-list">
          {items.map((faq) => (
            <li key={faq.id}>
              <details open={open.has(faq.id) || faq.id === autoOpen} onToggle={(e) => toggle(faq.id, e.currentTarget.open)}>
                <summary>
                  <span className="faq-q">{faq.question}</span>
                </summary>
                <Markdown className="answer-md" text={faq.answer} />
                <p className="muted small">
                  {faq.aliases?.length ? `也可以這樣問：${faq.aliases.join('、')}・` : ''}
                  老師回答於 {formatDateTime(faq.certifiedAt || faq.updatedAt)}
                </p>
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
