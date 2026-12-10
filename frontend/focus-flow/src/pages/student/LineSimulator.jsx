import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { Icon } from '../../components/Icons.jsx';
import { Button } from '../../components/ui.jsx';

const MAX_STORED = 60;
const MAX_TEXT = 500;
const URL_PATTERN = /(https?:\/\/[^\s）]+)/g;
/** Stands in for the LINE rich menu. */
const MENU = ['說明', '切換課程', '額度'];

let nextId = 0;
const uid = () => `m${Date.now().toString(36)}${(nextId += 1)}`;

/** LINE reply message -> chat entry (text with optional quick replies, or a buttons template). */
export function fromLineMessage(message) {
  if (message?.type === 'template' && message.template?.type === 'buttons') {
    return { id: uid(), from: 'bot', text: message.template.text, actions: message.template.actions || [] };
  }
  return {
    id: uid(),
    from: 'bot',
    text: message?.text ?? message?.altText ?? '',
    quickReply: (message?.quickReply?.items || []).map((item) => item.action).filter(Boolean),
  };
}

function Linkified({ text }) {
  return String(text)
    .split(URL_PATTERN)
    .map((part, i) =>
      i % 2 ? (
        <a key={i} href={part} target="_blank" rel="noreferrer">
          {part}
        </a>
      ) : (
        part
      ),
    );
}

function loadLog(key) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

/**
 * A LINE-style chat that talks to the real LINE bot logic through POST /api/line/simulator.
 * `outgoing` ({ id, text }) sends a message from outside, e.g. the bind code button.
 */
export function LineSimulator({ storageKey, bound, outgoing, onStatus }) {
  const [log, setLog] = useState(() => loadLog(storageKey));
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const listRef = useRef(null);
  const rootRef = useRef(null);
  const greeted = useRef(false);
  const handled = useRef(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(log.slice(-MAX_STORED)));
    } catch {
      /* storage full or disabled: the chat still works for this visit */
    }
  }, [log, storageKey]);

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [log, sending]);

  const append = (...entries) => setLog((current) => [...current, ...entries].slice(-MAX_STORED));

  const dispatch = async (payload, shown) => {
    if (shown) append({ id: uid(), from: 'me', text: shown });
    setSending(true);
    try {
      const result = await api.line.simulate(payload);
      append(...result.messages.map(fromLineMessage));
      onStatus?.(result.status);
    } catch (error) {
      append({ id: uid(), from: 'system', text: `訊息沒有送出：${error.message}` });
    } finally {
      setSending(false);
    }
  };

  const sendText = (text) => {
    const value = String(text || '').trim();
    if (!value || sending) return;
    dispatch({ type: 'message', text: value }, value);
  };

  const runAction = (action) => {
    if (sending) return;
    if (action.type === 'postback') dispatch({ type: 'postback', data: action.data }, action.displayText || null);
    else if (action.type === 'message') sendText(action.text);
  };

  // Like adding the official account as a friend: the bot greets a new, unbound chat.
  useEffect(() => {
    if (greeted.current) return;
    greeted.current = true;
    if (!bound && log.length === 0) dispatch({ type: 'follow' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!outgoing || handled.current === outgoing.id) return;
    handled.current = outgoing.id;
    rootRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    sendText(outgoing.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outgoing]);

  const submit = (e) => {
    e.preventDefault();
    if (!draft.trim() || sending) return;
    sendText(draft);
    setDraft('');
  };

  const last = log[log.length - 1];
  const quickReply = !sending && last?.from === 'bot' ? last.quickReply || [] : [];

  return (
    <section className="linesim" ref={rootRef} aria-label="LINE 模擬器">
      <header className="linesim-head">
        <span className="linesim-avatar" aria-hidden="true">
          <Icon name="line" size={17} />
        </span>
        <div className="linesim-name">
          FocusFlow AI 助教
          <span className="muted small">模擬 LINE 聊天室</span>
        </div>
        <Button size="sm" variant="ghost" icon="trash" disabled={!log.length || sending} onClick={() => setLog([])} title="清除畫面上的對話（不影響綁定）">
          清除
        </Button>
      </header>
      <ol className="linesim-log" ref={listRef} aria-live="polite">
        {log.length === 0 && !sending ? <li className="linesim-system">輸入訊息開始對話</li> : null}
        {log.map((entry) =>
          entry.from === 'system' ? (
            <li key={entry.id} className="linesim-system" role="alert">
              {entry.text}
            </li>
          ) : (
            <li key={entry.id} className={`linesim-msg linesim-${entry.from}`}>
              {entry.actions?.length ? (
                <div className="linesim-card">
                  <p>{entry.text}</p>
                  {entry.actions.map((action, i) => (
                    <button key={`${entry.id}-${i}`} type="button" disabled={sending} onClick={() => runAction(action)}>
                      {action.label}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="linesim-bubble">
                  <Linkified text={entry.text} />
                </div>
              )}
            </li>
          ),
        )}
        {sending ? (
          <li className="linesim-msg linesim-bot">
            <span className="typing" aria-label="AI 助教正在回覆">
              <i />
              <i />
              <i />
            </span>
          </li>
        ) : null}
      </ol>
      {quickReply.length ? (
        <div className="linesim-quick">
          {quickReply.map((action, i) => (
            <button key={i} type="button" className="chip" onClick={() => runAction(action)}>
              {action.label}
            </button>
          ))}
        </div>
      ) : null}
      <form className="linesim-compose" onSubmit={submit}>
        <input
          className="input"
          value={draft}
          maxLength={MAX_TEXT}
          placeholder="輸入訊息"
          aria-label="輸入 LINE 訊息"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Enter that confirms an IME candidate must not send the message.
            if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault();
          }}
        />
        <Button variant="primary" type="submit" icon="send" disabled={!draft.trim() || sending} aria-label="傳送">
          傳送
        </Button>
      </form>
      <nav className="linesim-menu" aria-label="選單">
        {MENU.map((item) => (
          <button key={item} type="button" disabled={sending} onClick={() => sendText(item)}>
            {item}
          </button>
        ))}
      </nav>
    </section>
  );
}
