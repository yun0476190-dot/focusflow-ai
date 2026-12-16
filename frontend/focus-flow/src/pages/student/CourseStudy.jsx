import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle, usePublicConfig } from '../../lib/hooks.js';
import { Link, navigate, setQueryParam, useQueryParam } from '../../lib/router.jsx';
import { formatDateTime, formatSeconds } from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Badge, Button, Empty, ErrorBox, Field, LoadError, Modal, Spinner, onTabListKeyDown, useConfirm, useToast } from '../../components/ui.jsx';
import { VideoPlayer } from '../../components/VideoPlayer.jsx';
import { Markdown } from '../../components/Markdown.jsx';
import { CodeRunContext, useCodeRun } from '../../components/CodeRun.jsx';
import { runCode } from '../../lib/sandbox.js';
import { quotaText } from './StudentHome.jsx';
import { CodePractice } from './CodePractice.jsx';
import { AskTeacher } from './AskTeacher.jsx';
import { CommonQuestions } from './CommonQuestions.jsx';
import { LectureOutline } from './LectureOutline.jsx';
import { NotesPanel } from './NotesPanel.jsx';
import { QuizPanel } from './QuizPanel.jsx';
import { DiscussionBoard } from './DiscussionBoard.jsx';
import { FocusBar, FocusToggle, LectureDoneModal, useFocusMode, useFocusTimer } from './FocusMode.jsx';

function groupByWeek(videos) {
  const groups = new Map();
  for (const video of videos) {
    const key = video.week ?? null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(video);
  }
  return [...groups.entries()];
}

/**
 * The lecture a student should land on when no ?video= is given: the first one left half-way,
 * else the first one not yet watched, else the first. Order is the on-screen (week) order.
 */
/** Tabs a link can open (?tab=…), e.g. from a notification. */
const LINKED_TABS = ['announcements', 'practice', 'ask', 'faq', 'outline', 'notes', 'quiz', 'discuss'];

export function pickStartVideo(ordered) {
  return ordered.find((v) => !v.watched && v.resumeSec > 0) || ordered.find((v) => !v.watched) || ordered[0] || null;
}

function LectureList({ groups, selectedId, onSelect }) {
  return (
    <div className="lecture-list">
      {groups.map(([week, items]) => (
        <div key={String(week)} className="video-group">
          <h3>{week ? `第 ${week} 週` : '其他'}</h3>
          <ul>
            {items.map((video) => (
              <li key={video.id}>
                <button type="button" className={`video-item${video.id === selectedId ? ' active' : ''}`} onClick={() => onSelect(video.id)} aria-current={video.id === selectedId ? 'true' : undefined}>
                  <span className={`video-check${video.watched ? ' done' : ''}`} aria-label={video.watched ? '已看完' : '未看完'}>
                    {video.watched ? <Icon name="check" size={13} /> : <Icon name="play" size={11} />}
                  </span>
                  <span className="video-item-title">{video.title}</span>
                  {!video.watched && video.watchedPercent > 0 ? (
                    <span className="video-percent" title={`已實際播放 ${video.watchedPercent}%，達 80% 算看完`}>
                      {video.watchedPercent}%
                    </span>
                  ) : null}
                  {video.durationSec ? <span className="muted small">{formatSeconds(video.durationSec)}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** Title of the open lecture with previous / next and the course outline (collapsed by default). */
function LectureBar({ ordered, groups, selected, onSelect, resumedFrom, onStartOver }) {
  const [outlineOpen, setOutlineOpen] = useState(false);
  const index = ordered.findIndex((v) => v.id === selected.id);
  const prev = index > 0 ? ordered[index - 1] : null;
  const next = index >= 0 && index < ordered.length - 1 ? ordered[index + 1] : null;
  const go = (id) => {
    setOutlineOpen(false);
    onSelect(id);
  };
  return (
    <div className="lecture">
      <div className="lecture-bar">
        <div className="lecture-bar-text">
          <span className="lecture-kicker">
            影片 {index + 1} / {ordered.length}
            {selected.mounted ? '・引用自其他課程' : ''}
          </span>
          <h2>{selected.title}</h2>
        </div>
        <div className="lecture-bar-actions">
          <button type="button" className="btn btn-ghost btn-sm" disabled={!prev} onClick={() => go(prev.id)} title={prev ? `上一支：${prev.title}` : undefined} aria-label="上一支影片">
            <Icon name="chevronLeft" size={15} />
            <span className="hide-sm">上一支</span>
          </button>
          <button type="button" className={`btn btn-secondary btn-sm${outlineOpen ? ' is-on' : ''}`} aria-expanded={outlineOpen} aria-controls="lecture-outline" onClick={() => setOutlineOpen((v) => !v)}>
            <Icon name="playlist" size={15} />
            <span>課程目錄</span>
            <Icon name="chevronDown" size={14} className="chev" />
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={!next} onClick={() => go(next.id)} title={next ? `下一支：${next.title}` : undefined} aria-label="下一支影片">
            <span className="hide-sm">下一支</span>
            <Icon name="chevronRight" size={15} />
          </button>
        </div>
      </div>
      {resumedFrom ? (
        <p className="resume-note small">
          <Icon name="clock" size={13} />
          從上次看到的 {formatSeconds(resumedFrom)} 繼續
          <button type="button" className="link-btn" onClick={onStartOver}>
            從頭播放
          </button>
        </p>
      ) : null}
      {outlineOpen ? (
        <nav id="lecture-outline" className="video-list lecture-outline" aria-label="課程影片">
          <LectureList groups={groups} selectedId={selected.id} onSelect={go} />
        </nav>
      ) : null}
    </div>
  );
}

function Transcript({ videoId, currentTime, onSeek }) {
  const transcript = useAsync(() => api.videos.transcript(videoId), [videoId]);
  const list = useRef(null);
  const [follow, setFollow] = useState(true);
  const segments = transcript.data?.segments || [];
  const activeIndex = useMemo(() => {
    let index = -1;
    for (let i = 0; i < segments.length; i += 1) {
      if (segments[i].startSec <= currentTime + 0.25) index = i;
      else break;
    }
    return index;
  }, [segments, currentTime]);

  useEffect(() => {
    if (!follow || activeIndex < 0 || !list.current) return;
    const node = list.current.querySelector(`[data-index="${activeIndex}"]`);
    if (!node) return;
    const top = node.offsetTop - list.current.clientHeight / 3;
    list.current.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }, [activeIndex, follow]);

  if (transcript.loading) return <Spinner label="載入逐字稿…" />;
  if (transcript.error) return <ErrorBox error={transcript.error} onRetry={transcript.reload} />;
  if (!segments.length) return <p className="muted pad">此影片沒有逐字稿。</p>;
  return (
    <div className="transcript">
      <div className="transcript-tools">
        <span className="muted small">點選段落可跳到該時間點</span>
        <label className="check small">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          跟隨播放
        </label>
      </div>
      <ol className="transcript-list" ref={list}>
        {segments.map((segment, index) => (
          <li key={segment.segmentId || index} data-index={index}>
            <button type="button" className={`transcript-line${index === activeIndex ? ' active' : ''}`} onClick={() => onSeek(segment.startSec)}>
              <span className="timestamp">{formatSeconds(segment.startSec)}</span>
              <span>{segment.text}</span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Announcements({ state }) {
  if (state.loading && !state.data) return <Spinner />;
  if (state.error) return <ErrorBox error={state.error} onRetry={state.reload} />;
  if (!state.data?.length) return <p className="muted pad">老師還沒有發布公告。</p>;
  return (
    <ul className="announcement-list">
      {state.data.map((a) => (
        <li key={a.id} className={`announcement${a.urgent ? ' urgent' : ''}`}>
          <div className="announcement-head">
            {a.urgent ? <Badge tone="critical" label="重要" /> : null}
            <strong>{a.title}</strong>
          </div>
          <p className="prewrap">{a.content}</p>
          <span className="muted small">
            {a.author?.name || '授課教師'}・{formatDateTime(a.createdAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Citation({ source, onJump }) {
  return (
    <button type="button" className="citation" onClick={() => onJump(source)} title={source.transcript}>
      <Icon name="play" size={13} />
      <span className="citation-title">{source.videoTitle || '課程影片'}</span>
      <span className="timestamp">{formatSeconds(source.startSec)}</span>
    </button>
  );
}

/**
 * 👍 / 👎 under an answer. A thumbs-down opens an optional "what was wrong" note; the teacher
 * sees both on the course's 回答評價 page. Clicking the active thumb takes the rating back.
 */
function RateAnswer({ conversationId, message, onRated }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null); // null = closed, string = open draft
  const [sent, setSent] = useState(false);
  const toast = useToast();
  const current = message.rating?.value || null;

  const rate = async (value, comment = '') => {
    setBusy(true);
    try {
      const updated = await api.conversations.rate(conversationId, message.id, value, comment);
      onRated(updated);
      return true;
    } catch (e) {
      toast(e.message, 'critical');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const click = async (value) => {
    if (current === value) {
      if (await rate(null)) {
        setNote(null);
        setSent(false);
      }
      return;
    }
    if (await rate(value)) {
      setSent(false);
      setNote(value === 'down' ? '' : null);
    }
  };

  const sendNote = async (event) => {
    event.preventDefault();
    if (!note.trim()) return setNote(null);
    if (await rate('down', note.trim())) {
      setNote(null);
      setSent(true);
    }
  };

  return (
    <div className="rate">
      <div className="rate-buttons">
        <span className="muted small">有幫助嗎？</span>
        <button type="button" className={`rate-btn${current === 'up' ? ' on up' : ''}`} aria-pressed={current === 'up'} disabled={busy} onClick={() => click('up')} title="有幫助">
          <Icon name="thumbUp" size={14} />
          <span className="sr-only">有幫助</span>
        </button>
        <button type="button" className={`rate-btn${current === 'down' ? ' on down' : ''}`} aria-pressed={current === 'down'} disabled={busy} onClick={() => click('down')} title="沒幫助">
          <Icon name="thumbDown" size={14} />
          <span className="sr-only">沒幫助</span>
        </button>
      </div>
      {sent || (current === 'down' && message.rating?.comment && note === null) ? <span className="muted small">已告訴老師，謝謝你的回饋！</span> : null}
      {note !== null ? (
        <form className="rate-note" onSubmit={sendNote}>
          <input className="input input-sm" maxLength={300} value={note} placeholder="哪裡不對？（選填，老師會看到）" aria-label="哪裡不對" onChange={(e) => setNote(e.target.value)} autoFocus />
          <Button size="sm" type="submit" loading={busy}>
            {note.trim() ? '送出' : '略過'}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

const ANSWER_SOURCE_BADGES = {
  general: { label: '一般知識', tone: 'warning', title: '課程影片沒有提到，這是 AI 依一般知識的說明' },
  teacher: { label: '老師認證', tone: 'good', title: '老師寫的或確認過的回答' },
};

/** "問老師": forwards this answer's question to the teacher, with an optional note. */
function AskTeacherDialog({ message, onClose, onSent }) {
  const [note, setNote] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      const created = await api.teacherQuestions.create({ messageId: message.id, note: note.trim(), anonymous });
      toast('已轉給老師，老師回覆後會通知你', 'success');
      onSent({ id: created.id, status: created.status, answer: '', answeredAt: null });
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      title="把這個問題轉給老師"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" type="submit" form="ask-teacher-form" loading={busy}>
            轉給老師
          </Button>
        </>
      }
    >
      <form id="ask-teacher-form" className="stack" onSubmit={submit}>
        <p className="muted small">老師會看到你的問題和 AI 的回答，回覆後會出現在這則回答下方，並傳通知給你。</p>
        <Field label="想補充的地方（選填）" hint="例如：哪裡還是不懂、在影片的哪個時間點">
          {(id) => <textarea id={id} className="input" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        <label className="check">
          <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
          <span>不讓老師看到我的名字</span>
        </label>
      </form>
    </Modal>
  );
}

function TeacherReply({ forwarded }) {
  if (forwarded.status === 'answered') {
    return (
      <div className="teacher-reply">
        <span className="teacher-reply-head">
          <Icon name="user" size={13} /> 老師的回覆
        </span>
        <Markdown className="msg-text" text={forwarded.answer} />
      </div>
    );
  }
  return <div className="msg-note">{forwarded.status === 'closed' ? '老師已看過這個問題' : '已轉給老師，等待回覆'}</div>;
}

/** "老師回答過相似的問題": sending one gets the teacher's answer (an exact match, so free). */
function RelatedFaqs({ faqs, onAsk, disabled }) {
  if (!faqs?.length || !onAsk) return null;
  return (
    <div className="related-faqs">
      <span className="muted small">老師回答過相似的問題（點一下看老師的回答，不扣次數）：</span>
      {faqs.map((faq) => (
        <button key={faq.id} type="button" className="chip" disabled={disabled} onClick={() => onAsk(faq.question)}>
          <Icon name="check" size={12} />
          {faq.question}
        </button>
      ))}
    </div>
  );
}

function MessageBubble({ message, conversationId, onJump, onRetry, retrying, onRated, canAskTeacher, onForwarded, onAskRelated, busy }) {
  const [asking, setAsking] = useState(false);
  const isUser = message.role === 'user';
  const pending = message.status === 'pending';
  const failed = message.status === 'failed';
  const noMatch = message.answerStatus === 'no_match';
  const ratable = !isUser && message.status === 'completed' && conversationId && !String(message.id).startsWith('tmp-');
  const forwardable = ratable && canAskTeacher && !message.teacherQuestion;
  const badge = !isUser && !pending ? ANSWER_SOURCE_BADGES[message.answerSource] : null;
  // SQL the server ran when the answer was made is shown under its code block.
  const runner = useCodeRun();
  const messageRunner = useMemo(() => (runner && message.codeRuns?.length ? { ...runner, runs: message.codeRuns } : runner), [runner, message.codeRuns]);
  return (
    <li className={`msg ${isUser ? 'msg-user' : 'msg-ai'}${failed ? ' msg-failed' : ''}${noMatch ? ' msg-nomatch' : ''}`}>
      {!isUser ? (
        <span className="msg-avatar" aria-hidden="true">
          <Icon name="sparkle" size={15} />
        </span>
      ) : null}
      <div className="msg-body">
        {pending ? (
          <span className="typing" aria-label="AI 助教正在回答">
            <i />
            <i />
            <i />
          </span>
        ) : isUser ? (
          <div className="msg-text">{message.content}</div>
        ) : (
          <>
            {badge ? (
              <span className="msg-badge" title={badge.title}>
                <Badge tone={badge.tone} label={badge.label} />
              </span>
            ) : null}
            <CodeRunContext.Provider value={messageRunner}>
              <Markdown className="msg-text" text={message.content} />
            </CodeRunContext.Provider>
          </>
        )}
        {message.standaloneQuestion && !isUser && !pending ? <div className="msg-note">理解為：「{message.standaloneQuestion}」</div> : null}
        {message.searchCorrections?.length && !isUser && !pending ? (
          <div className="msg-note">已自動更正錯字：{message.searchCorrections.map((c) => `「${c.from}」→「${c.to}」`).join('、')}</div>
        ) : null}
        {message.sources?.length ? (
          <div className="citations">
            <span className="muted small">出處：</span>
            {message.sources.map((source) => (
              <Citation key={`${source.videoId}-${source.startSec}`} source={source} onJump={onJump} />
            ))}
          </div>
        ) : null}
        {failed ? (
          <div className="msg-actions">
            <span className="small">{message.errorCode === 'DAILY_ASK_LIMIT_REACHED' ? '今日提問次數已用完' : '回答失敗'}</span>
            <Button size="sm" icon="refresh" loading={retrying} onClick={() => onRetry(message)}>
              重試
            </Button>
          </div>
        ) : null}
        {message.fromCache && message.fromCache !== 'certified' && !isUser ? <div className="msg-note">常見問題快取</div> : null}
        {!isUser && !pending ? <RelatedFaqs faqs={message.relatedFaqs} onAsk={onAskRelated} disabled={busy} /> : null}
        {message.teacherQuestion ? <TeacherReply forwarded={message.teacherQuestion} /> : null}
        {forwardable && noMatch ? (
          <div className="ask-teacher-cta">
            <span className="small">AI 答不出來的問題，可以直接問老師。</span>
            <Button size="sm" variant="primary" icon="send" onClick={() => setAsking(true)}>
              問老師
            </Button>
          </div>
        ) : null}
        {ratable ? (
          <div className="msg-foot">
            <RateAnswer conversationId={conversationId} message={message} onRated={onRated} />
            {forwardable && !noMatch ? (
              <button type="button" className="link-btn small" onClick={() => setAsking(true)}>
                還是不懂？問老師
              </button>
            ) : null}
          </div>
        ) : null}
        {asking ? (
          <AskTeacherDialog
            message={message}
            onClose={() => setAsking(false)}
            onSent={(forwarded) => {
              setAsking(false);
              onForwarded(message.id, forwarded);
            }}
          />
        ) : null}
      </div>
    </li>
  );
}

// Starter questions the assistant can always answer: overview questions are answered from an
// outline of every lecture (backend utils/overviewIntent.js), not from a similarity search.
const LECTURE_PREFIX = /^\s*(第\s*[0-9０-９一二三四五六七八九十兩]+\s*(?:講|堂|課|集|章|單元|週|周))/;
export function starterQuestions(video) {
  const list = ['這門課的重點是什麼？'];
  if (video?.title) {
    const lecture = video.title.match(LECTURE_PREFIX);
    list.push(lecture ? `${lecture[1]}的重點是什麼？` : `「${video.title}」在講什麼？`);
  }
  return list;
}

function AssistantPanel({ courseId, video, onJump, maxLength, canAskTeacher, prefill, onAskTeacher, onOpenFaq, onClose, panelRef }) {
  const conversations = useAsync(() => api.courses.conversations(courseId), [courseId]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [retryingId, setRetryingId] = useState(null);
  const [error, setError] = useState(null);
  const [quota, setQuota] = useState(null);
  const listRef = useRef(null);
  const composer = useRef(null);
  const freshConversation = useRef(null);
  const toast = useToast();
  const confirm = useConfirm();

  useEffect(() => {
    api.qa.quota().then(setQuota).catch(() => {});
  }, []);

  // A question handed over from another part of the page (程式練習): ready to send, not sent.
  useEffect(() => {
    if (!prefill?.nonce) return;
    setDraft(prefill.text);
    composer.current?.focus();
    composer.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [prefill?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const list = conversations.data;
    if (!list) return;
    if (!activeId || !list.some((c) => c.id === activeId)) setActiveId(list[0]?.id || null);
  }, [conversations.data, activeId]);

  useEffect(() => {
    if (!activeId) {
      setMessages([]);
      return undefined;
    }
    // A conversation created in this session has no stored messages yet; fetching them would
    // race with (and wipe) the optimistic first turn.
    if (freshConversation.current === activeId) {
      freshConversation.current = null;
      return undefined;
    }
    let alive = true;
    setLoadingMessages(true);
    api.conversations
      .messages(activeId)
      .then((result) => alive && setMessages(result.messages || []))
      .catch((e) => alive && setError(e))
      .finally(() => alive && setLoadingMessages(false));
    return () => {
      alive = false;
    };
  }, [activeId]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

  const ensureConversation = async () => {
    if (activeId) return activeId;
    const created = await api.courses.createConversation(courseId, {});
    freshConversation.current = created.id;
    conversations.setData((list) => [created, ...(list || [])]);
    setActiveId(created.id);
    return created.id;
  };

  // fromDraft: the composer's text (cleared while sending, restored on failure); otherwise a
  // suggested question, which leaves the draft alone.
  const ask = async (text, { fromDraft = false } = {}) => {
    const content = text.trim();
    if (!content || sending) return;
    if ([...content].length > maxLength) {
      setError({ message: `問題不可超過 ${maxLength} 個字` });
      return;
    }
    setError(null);
    setSending(true);
    const tempId = `tmp-${Date.now()}`;
    try {
      const conversationId = await ensureConversation();
      setMessages((list) => [
        ...list,
        { id: `${tempId}-u`, role: 'user', content, status: 'completed' },
        { id: `${tempId}-a`, role: 'assistant', content: '', status: 'pending' },
      ]);
      if (fromDraft) setDraft('');
      const result = await api.conversations.send(conversationId, content);
      setMessages((list) => [...list.filter((m) => !m.id.startsWith(tempId)), result.userMessage, result.assistantMessage]);
      if (result.quota) setQuota(result.quota);
      conversations.setData((list) => (list || []).map((c) => (c.id === result.conversation.id ? result.conversation : c)));
    } catch (e) {
      setMessages((list) => list.filter((m) => !m.id.startsWith(tempId)));
      if (fromDraft) setDraft(content);
      setError(e);
      if (e.code === 'DAILY_ASK_LIMIT_REACHED' && e.details) setQuota(e.details);
    } finally {
      setSending(false);
    }
  };
  const send = (event) => {
    event?.preventDefault();
    ask(draft, { fromDraft: true });
  };

  const retry = async (message) => {
    setRetryingId(message.id);
    try {
      const result = await api.conversations.retry(activeId, message.id);
      setMessages((list) => list.map((m) => (m.id === message.id ? result.assistantMessage : m)));
      if (result.quota) setQuota(result.quota);
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setRetryingId(null);
    }
  };

  const newConversation = async () => {
    try {
      const created = await api.courses.createConversation(courseId, {});
      freshConversation.current = created.id;
      setMessages([]);
      conversations.setData((list) => [created, ...(list || [])]);
      setActiveId(created.id);
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  const active = conversations.data?.find((c) => c.id === activeId);

  const rename = async () => {
    const title = window.prompt('對話名稱', active?.title || '');
    if (!title || !title.trim()) return;
    try {
      const updated = await api.conversations.rename(activeId, title.trim());
      conversations.setData((list) => list.map((c) => (c.id === updated.id ? updated : c)));
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  const remove = async () => {
    if (!(await confirm({ title: '刪除對話', message: `確定刪除「${active?.title}」？對話內容將無法復原。`, danger: true, confirmText: '刪除' }))) return;
    try {
      await api.conversations.remove(activeId);
      conversations.setData((list) => list.filter((c) => c.id !== activeId));
      setActiveId(null);
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  const remaining = quota && !quota.unlimited ? quota.remaining : null;
  // Counted like the server does: by character, so an emoji is one, not two.
  const draftLength = [...draft.trim()].length;
  const tooLong = draftLength > maxLength;
  // Out of AI questions: teacher answers stay free (常見問題, suggestions); other questions go
  // to 問老師 (the draft, if any, goes along).
  const limitError = error?.code === 'DAILY_ASK_LIMIT_REACHED' ? error : null;
  const outOfQuestions = remaining === 0 || Boolean(limitError);
  const teacherCta = canAskTeacher && Boolean(onAskTeacher);

  return (
    <section className="assistant" aria-label="AI 助教" id="assistant" ref={panelRef} tabIndex={-1}>
      <header className="assistant-head">
        <div className="assistant-title">
          <Icon name="sparkle" />
          <strong>AI 助教</strong>
          <span className="assistant-quota small" title="網站與 LINE 合併計算，台北時間午夜重置">
            今日剩餘 {quotaText(quota)}
          </span>
          {onClose ? <Button size="sm" variant="ghost" icon="x" className="assistant-close" onClick={onClose} title="收起 AI 助教" aria-label="收起 AI 助教" /> : null}
        </div>
        <div className="assistant-convo">
          <select className="input input-sm" value={activeId || ''} onChange={(e) => setActiveId(e.target.value || null)} aria-label="選擇對話">
            {!conversations.data?.length ? <option value="">新對話</option> : null}
            {(conversations.data || []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <Button size="sm" variant="ghost" icon="plus" onClick={newConversation} title="新對話" aria-label="新對話" />
          {active ? (
            <>
              <Button size="sm" variant="ghost" icon="edit" onClick={rename} title="重新命名" aria-label="重新命名對話" />
              <Button size="sm" variant="ghost" icon="trash" onClick={remove} title="刪除對話" aria-label="刪除對話" />
            </>
          ) : null}
        </div>
      </header>
      <ol className="messages" ref={listRef} aria-live="polite">
        {loadingMessages ? (
          <Spinner />
        ) : messages.length === 0 ? (
          <li className="messages-empty">
            <Icon name="chat" size={28} />
            <p>
              問我任何關於這門課的問題，
              <br />
              我會從課程影片中找出處並附上時間點。
            </p>
            <div className="suggestions">
              {starterQuestions(video).map((s) => (
                <button key={s} type="button" className="chip" onClick={() => setDraft(s)}>
                  {s}
                </button>
              ))}
            </div>
          </li>
        ) : (
          messages.map((message) => (
            <MessageBubble
              key={message.id}
              message={message}
              conversationId={activeId}
              onJump={onJump}
              onRetry={retry}
              retrying={retryingId === message.id}
              onRated={(updated) => setMessages((list) => list.map((m) => (m.id === updated.id ? { ...updated, teacherQuestion: m.teacherQuestion } : m)))}
              canAskTeacher={canAskTeacher}
              onForwarded={(id, forwarded) => setMessages((list) => list.map((m) => (m.id === id ? { ...m, teacherQuestion: forwarded } : m)))}
              onAskRelated={(question) => ask(question)}
              busy={sending}
            />
          ))
        )}
      </ol>
      {error && !limitError ? (
        <div className="assistant-error" role="alert">
          {error.message}
        </div>
      ) : null}
      {outOfQuestions ? (
        <div className="ask-teacher-cta assistant-quota-cta" role={limitError ? 'alert' : undefined}>
          <span className="small grow">
            {limitError ? '這題老師還沒回答過，今天的 AI 次數也用完了。' : '今天的 AI 提問次數已用完。'}
            老師回答過的問題照樣可以問，不扣次數{teacherCta ? '；其他問題可以直接問老師' : ''}。
          </span>
          <div className="row">
            {onOpenFaq ? (
              <Button size="sm" icon="chat" onClick={onOpenFaq}>
                常見問題
              </Button>
            ) : null}
            {teacherCta ? (
              <Button size="sm" variant="primary" icon="send" onClick={() => onAskTeacher(draft.trim())}>
                問老師
              </Button>
            ) : null}
          </div>
          <RelatedFaqs faqs={limitError?.details?.relatedFaqs} onAsk={(question) => ask(question)} disabled={sending} />
        </div>
      ) : null}
      <form className="composer" onSubmit={send}>
        <textarea
          ref={composer}
          className="input"
          rows={2}
          value={draft}
          placeholder={remaining === 0 ? 'AI 次數已用完，老師回答過的問題仍可以問' : '輸入問題（Enter 送出，Shift+Enter 換行）'}
          aria-label="輸入問題"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <div className="composer-foot">
          <span className={`small ${tooLong ? 'text-critical' : 'muted'}`}>
            {draftLength}/{maxLength}
          </span>
          <Button variant="primary" type="submit" icon="send" loading={sending} disabled={!draft.trim() || tooLong}>
            送出
          </Button>
        </div>
      </form>
    </section>
  );
}

export function CourseStudy({ courseId, user }) {
  const course = useAsync(() => api.courses.get(courseId), [courseId]);
  const videos = useAsync(() => api.courses.videos(courseId), [courseId]);
  const config = usePublicConfig();
  const announcements = useAsync(() => api.courses.announcements(courseId), [courseId]);
  const commonQuestions = useAsync(() => api.courses.commonQuestions(courseId), [courseId]);
  const quizzes = useAsync(() => api.quizzes.list(courseId), [courseId]);
  const videoParam = useQueryParam('video');
  const tabParam = useQueryParam('tab');
  // ?video=…&t=90 (from a graded quiz): that video opens at that second instead of the resume point.
  const linkedStart = useRef(undefined);
  if (linkedStart.current === undefined) {
    const t = new URLSearchParams(window.location.search).get('t');
    linkedStart.current = videoParam && /^\d+$/.test(t || '') ? { videoId: videoParam, sec: Number(t) } : null;
  }
  const [currentTime, setCurrentTime] = useState(0);
  const [tab, setTab] = useState(LINKED_TABS.includes(tabParam) ? tabParam : 'transcript');
  const [practiceSeed, setPracticeSeed] = useState(null);
  const [assistantPrefill, setAssistantPrefill] = useState(null);
  const [teacherPrefill, setTeacherPrefill] = useState(null);
  const [askVersion, setAskVersion] = useState(0);
  // Narrow screens show the assistant as a bottom sheet; wide screens ignore this flag.
  const [sheetOpen, setSheetOpen] = useState(false);
  const tabsRef = useRef(null);
  const playerBox = useRef(null);
  const assistantBox = useRef(null);
  useEffect(() => {
    if (!sheetOpen) return undefined;
    document.body.classList.add('sheet-open');
    // Into the sheet for keyboard and screen-reader users, unless a prefill already focused the box.
    if (!assistantBox.current?.contains(document.activeElement)) assistantBox.current?.focus({ preventScroll: true });
    const onKey = (event) => event.key === 'Escape' && setSheetOpen(false);
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.classList.remove('sheet-open');
      document.removeEventListener('keydown', onKey);
    };
  }, [sheetOpen]);
  // A notification for this same course (?tab=announcements / ?tab=ask for a teacher's reply)
  // switches the open page too, with fresh data.
  useEffect(() => {
    if (tabParam === 'announcements') {
      setTab('announcements');
      announcements.reload({ silent: true });
    } else if (tabParam === 'ask') {
      setTab('ask');
      setAskVersion((n) => n + 1);
    } else if (tabParam === 'faq') {
      setTab('faq');
      commonQuestions.reload({ silent: true });
    } else if (tabParam === 'quiz' && user.role === 'student') {
      // Students take quizzes on their own page; notifications sent earlier still link here.
      const quizId = new URLSearchParams(window.location.search).get('quiz');
      navigate(quizId ? `/quizzes?quiz=${encodeURIComponent(quizId)}` : '/quizzes', { replace: true });
    } else if (LINKED_TABS.includes(tabParam)) {
      setTab(tabParam);
    }
  }, [tabParam]); // eslint-disable-line react-hooks/exhaustive-deps
  // On narrow screens the tabs sit above the assistant: bring the tab into view.
  const showTab = (value) => {
    setSheetOpen(false);
    setTab(value);
    setTimeout(() => tabsRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0);
  };
  const openAskTeacher = (text) => {
    setTeacherPrefill({ text, nonce: Date.now() });
    showTab('ask');
  };
  const player = useRef(null);
  const pendingSeek = useRef(null);
  // Id of the video a citation is opening: that video starts at the citation, not the resume point.
  const citationTarget = useRef(null);
  const [resumedFrom, setResumedFrom] = useState(null);
  const [focusMode, setFocusMode] = useFocusMode({ remote: user.role === 'student' });
  const [playing, setPlaying] = useState(false);
  // The lecture that just ended: its quiz is offered right away.
  const [doneVideoId, setDoneVideoId] = useState(null);
  const toast = useToast();
  useDocumentTitle(course.data?.title);

  const list = useMemo(() => (videos.data || []).filter((v) => v.processing?.status === 'completed'), [videos.data]);
  const sandbox = course.data?.sandbox || {};
  const hasPractice = Boolean(sandbox.sqlEnabled || sandbox.pythonEnabled);
  // Code blocks in AI answers can run here (SQL on the sample database, Python in the browser).
  const codeRunner = useMemo(
    () =>
      hasPractice
        ? {
            canRun: (language) => (language === 'sql' && sandbox.sqlEnabled) || (language === 'python' && sandbox.pythonEnabled),
            run: (language, code) => runCode(courseId, language, code),
            openInPractice: (language, code) => {
              setSheetOpen(false);
              setTab('practice');
              setTimeout(() => tabsRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0);
              setPracticeSeed({ language, code, nonce: Date.now() });
            },
          }
        : null,
    [hasPractice, sandbox.sqlEnabled, sandbox.pythonEnabled, courseId],
  );
  const groups = useMemo(() => groupByWeek(list), [list]);
  const ordered = useMemo(() => groups.flatMap(([, items]) => items), [groups]);
  // Without ?video= the page opens where the student left off (first unfinished video).
  const startVideoId = useRef(null);
  if (!startVideoId.current && ordered.length) startVideoId.current = pickStartVideo(ordered)?.id || null;
  const selected = list.find((v) => v.id === videoParam) || list.find((v) => v.id === startVideoId.current) || ordered[0] || null;
  // Focus mode needs a video to focus on: without one the page keeps its menus and side panels.
  const focusOn = focusMode && Boolean(selected);
  const focusOnRef = useRef(focusOn);
  focusOnRef.current = focusOn;
  const focusSeconds = useFocusTimer(focusOn, playing);
  // A question handed over from 程式練習 / 常見問題: ready to send in the assistant.
  const askAi = (text) => {
    setAssistantPrefill({ text, nonce: Date.now() });
    if (window.matchMedia?.('(max-width: 980px)').matches) setSheetOpen(true);
  };
  const isStudent = user.role === 'student';
  const faqCount = commonQuestions.data?.length || 0;
  // Students see the tab once the teacher has answers; teachers always (to preview it).
  const showFaq = !isStudent || faqCount > 0 || tab === 'faq';

  useEffect(() => {
    if (!selected) return;
    const fromCitation = citationTarget.current === selected.id;
    citationTarget.current = null;
    // The link's start time counts once: later visits to that video resume as usual.
    if (linkedStart.current && linkedStart.current.videoId !== selected.id) linkedStart.current = null;
    const linked = linkedStart.current;
    const resume = !fromCitation && !linked && selected.resumeSec ? selected.resumeSec : null;
    setResumedFrom(resume);
    setCurrentTime(linked?.sec ?? resume ?? 0);
    if (linked) setQueryParam('t', null);
    if (isStudent) api.courses.videoOpened(courseId, selected.id).catch(() => {});
  }, [selected?.id, courseId, isStudent]); // eslint-disable-line react-hooks/exhaustive-deps

  // A seek requested before the player is ready (e.g. citation of another video) retries briefly.
  const trySeek = useCallback((sec, attempt = 0) => {
    if (player.current?.seekTo(sec)) {
      pendingSeek.current = null;
      setCurrentTime(sec);
      return;
    }
    pendingSeek.current = sec;
    if (attempt < 25) setTimeout(() => pendingSeek.current === sec && trySeek(sec, attempt + 1), 200);
  }, []);

  const jumpTo = (source) => {
    const target = list.find((v) => v.id === source.videoId);
    if (!target) {
      if (source.jumpUrl) window.open(source.jumpUrl, '_blank', 'noopener');
      else toast('出處影片不在此課程的可播放清單中', 'critical');
      return;
    }
    setResumedFrom(null);
    setSheetOpen(false);
    if (target.id !== selected?.id) {
      citationTarget.current = target.id;
      setQueryParam('video', target.id);
    }
    setTimeout(() => {
      trySeek(Math.floor(source.startSec || 0));
      playerBox.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 50);
  };

  // The resume note is a heads-up when the video opens; it goes once playback moves on.
  // (0 s is ignored: YouTube reports it before the first play even when starting later.)
  useEffect(() => {
    if (resumedFrom && currentTime > 0 && Math.abs(currentTime - resumedFrom) > 20) setResumedFrom(null);
  }, [currentTime, resumedFrom]);

  const startOver = () => {
    setResumedFrom(null);
    trySeek(0);
  };

  // Errors reach the player's reporter, which resends the report after network/server errors.
  const report = useCallback(
    (videoId) => async (payload) => {
      if (!isStudent) return;
      const result = await api.courses.videoProgress(courseId, videoId, { ...payload, focusMode: focusOnRef.current });
      const changed = (v) => v.watched !== result.watched || v.watchedPercent !== result.watchedPercent || v.resumeSec !== result.resumeSec;
      videos.setData((items) =>
        items?.map((v) => (v.id === videoId && changed(v) ? { ...v, watched: result.watched, watchedPercent: result.watchedPercent, resumeSec: result.resumeSec } : v)),
      );
    },
    [courseId, isStudent], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const onReport = useMemo(() => (selected ? report(selected.id) : null), [report, selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (course.error) {
    return (
      <LoadError
        error={course.error}
        onRetry={course.reload}
        missingTitle="找不到這門課"
        missingText={isStudent ? '這門課可能已被移除或尚未發布，也可能你還沒有加入。' : '這門課可能已被移除，或你沒有權限查看。'}
        action={
          <Link to="/courses" className="btn btn-primary">
            回課程列表
          </Link>
        }
      />
    );
  }
  if (course.loading || videos.loading) return <Spinner />;

  const watchedCount = list.filter((v) => v.watched).length;
  const watchedPct = list.length ? Math.round((watchedCount / list.length) * 100) : 0;
  // A quiz on this lecture the student has not taken yet, offered under the player.
  const lectureQuiz = isStudent && selected ? (quizzes.data || []).find((q) => q.status === 'published' && !q.mine && q.videoId === selected.id) : null;
  const doneVideo = doneVideoId ? list.find((v) => v.id === doneVideoId) : null;
  const doneQuiz = doneVideo ? (quizzes.data || []).find((q) => q.status === 'published' && q.videoId === doneVideo.id) : null;
  const doneIndex = doneVideo ? ordered.findIndex((v) => v.id === doneVideo.id) : -1;
  const doneNext = doneIndex >= 0 && doneIndex < ordered.length - 1 ? ordered[doneIndex + 1] : null;
  const studyTabs = [
    ['transcript', '逐字稿'],
    ['outline', '章節重點'],
    ['notes', '筆記'],
    // Teachers preview quizzes here; students have them in the side menu.
    ...(isStudent ? [] : [['quiz', '測驗']]),
    ['discuss', '討論區'],
    ['announcements', '課程公告', announcements.data?.length],
    ['about', '課程介紹'],
    ...(hasPractice ? [['practice', '程式練習']] : []),
    ...(showFaq ? [['faq', '常見問題', faqCount]] : []),
    ...(isStudent ? [['ask', '問老師']] : []),
  ];
  const focusTab = studyTabs.some(([value]) => value === tab) ? tab : 'transcript';
  return (
    <div className={`study${sheetOpen ? ' assistant-sheet-open' : ''}${focusOn ? ' study-focus' : ''}`}>
      <ErrorBox error={videos.error} onRetry={videos.reload} />
      <div className="study-grid">
        <section className="study-main">
          <header className="study-head">
            <div className="study-head-text">
              <Link to="/courses" className="back-link">
                ← 課程列表
              </Link>
              <h1>{course.data.title}</h1>
            </div>
            {selected ? <FocusToggle enabled={focusMode} onChange={setFocusMode} /> : null}
            {isStudent && list.length ? (
              <div className="study-progress" title="實際播放的部分涵蓋影片 80% 才算看完，拖曳進度條跳過的部分不算">
                <span className="small">
                  已看完 <strong>{watchedCount}</strong> / {list.length} 支影片
                </span>
                <span className="meter-track" aria-hidden="true">
                  <span className="meter-fill" style={{ width: `${watchedPct}%` }} />
                </span>
              </div>
            ) : null}
          </header>
          {selected ? (
            <>
              {/* startAt is read once, when the player mounts for this video (key): a video opened
                  by a citation starts there instead of at the resume point. */}
              {focusOn ? <FocusBar seconds={focusSeconds} playing={playing} onExit={() => setFocusMode(false)} fullscreenTarget={playerBox} /> : null}
              <div className="player-anchor" ref={playerBox}>
                <VideoPlayer
                  key={selected.id}
                  ref={player}
                  video={selected}
                  startAt={citationTarget.current === selected.id ? null : linkedStart.current?.videoId === selected.id ? linkedStart.current.sec : selected.resumeSec ?? null}
                  onReport={onReport}
                  onTime={setCurrentTime}
                  onPlayingChange={setPlaying}
                  onEnded={() => {
                    setPlaying(false);
                    if (isStudent) {
                      quizzes.reload({ silent: true });
                      setDoneVideoId(selected.id);
                    }
                  }}
                />
              </div>
              <LectureBar
                ordered={ordered}
                groups={groups}
                selected={selected}
                onSelect={(id) => setQueryParam('video', id)}
                resumedFrom={resumedFrom}
                onStartOver={startOver}
              />
              {lectureQuiz ? (
                <div className="lecture-quiz">
                  <Icon name="quiz" size={16} />
                  <span className="grow">
                    這一講有隨堂測驗：<strong>{lectureQuiz.title}</strong>（{lectureQuiz.questionCount} 題）
                  </span>
                  <Link to={`/quizzes?quiz=${lectureQuiz.id}`} className="btn btn-primary btn-sm">
                    開始作答
                  </Link>
                </div>
              ) : null}
            </>
          ) : (
            <div className="card">
              <Empty icon="video" title="尚無可觀看影片">
                老師上傳的影片處理完成後會出現在這裡；在那之前仍可向右側的 AI 助教提問。
              </Empty>
            </div>
          )}
          <div className="tabs" role="tablist" aria-label="學習內容" ref={tabsRef} onKeyDown={onTabListKeyDown}>
            {studyTabs.map(([value, label, count]) => (
              <button key={value} type="button" role="tab" aria-selected={tab === value} tabIndex={focusTab === value ? 0 : -1} className={`tab${tab === value ? ' tab-active' : ''}`} onClick={() => setTab(value)}>
                {label}
                {count ? <span className="tab-count">{count}</span> : null}
              </button>
            ))}
          </div>
          {tab === 'transcript' ? (
            selected ? (
              <Transcript videoId={selected.id} currentTime={currentTime} onSeek={(sec) => trySeek(sec)} />
            ) : (
              <p className="muted pad">選擇影片後會顯示逐字稿。</p>
            )
          ) : tab === 'outline' ? (
            selected ? (
              <LectureOutline videoId={selected.id} currentTime={currentTime} onSeek={(sec) => trySeek(sec)} />
            ) : (
              <p className="muted pad">選擇影片後會顯示章節與重點。</p>
            )
          ) : tab === 'notes' ? (
            <NotesPanel
              courseId={courseId}
              courseTitle={course.data.title}
              video={selected}
              videoOrder={ordered.map((v) => v.id)}
              currentTime={currentTime}
              onJump={jumpTo}
            />
          ) : tab === 'quiz' && !isStudent ? (
            <QuizPanel state={quizzes} isStudent={false} onJump={jumpTo} />
          ) : tab === 'discuss' ? (
            <DiscussionBoard courseId={courseId} video={selected} currentTime={currentTime} onJump={jumpTo} />
          ) : tab === 'announcements' ? (
            <Announcements state={announcements} />
          ) : tab === 'practice' && hasPractice ? (
            <CodePractice
              courseId={courseId}
              sandbox={sandbox}
              seed={practiceSeed}
              maxQuestionLength={config?.maxQuestionLength || 500}
              onAskAi={askAi}
            />
          ) : tab === 'faq' && showFaq ? (
            <CommonQuestions
              courseId={courseId}
              state={commonQuestions}
              onAskAi={askAi}
              onAskTeacher={isStudent ? openAskTeacher : null}
            />
          ) : tab === 'ask' && isStudent ? (
            <AskTeacher key={askVersion} courseId={courseId} video={selected} currentTime={currentTime} prefill={teacherPrefill} onJump={jumpTo} />
          ) : (
            <p className="pad prewrap">{course.data.description || '—'}</p>
          )}
        </section>
        <CodeRunContext.Provider value={codeRunner}>
          <AssistantPanel
            courseId={courseId}
            video={selected}
            canAskTeacher={isStudent}
            onJump={jumpTo}
            maxLength={config?.maxQuestionLength || 500}
            prefill={assistantPrefill}
            onAskTeacher={openAskTeacher}
            onOpenFaq={faqCount ? () => showTab('faq') : null}
            onClose={() => setSheetOpen(false)}
            panelRef={assistantBox}
          />
        </CodeRunContext.Provider>
      </div>
      {doneVideo ? (
        <LectureDoneModal
          video={doneVideo}
          quiz={doneQuiz}
          next={doneNext}
          courseId={courseId}
          onClose={() => setDoneVideoId(null)}
          onNext={() => {
            setDoneVideoId(null);
            setQueryParam('video', doneNext.id);
          }}
        />
      ) : null}
      {/* Narrow screens: the assistant is a bottom sheet opened from this button. */}
      <div className="assistant-scrim" onClick={() => setSheetOpen(false)} aria-hidden="true" />
      <button type="button" className="assistant-fab" onClick={() => setSheetOpen(true)} aria-controls="assistant" aria-expanded={sheetOpen}>
        <Icon name="sparkle" size={18} />
        問 AI 助教
      </button>
    </div>
  );
}
