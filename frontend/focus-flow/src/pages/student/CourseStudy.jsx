import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle, usePublicConfig } from '../../lib/hooks.js';
import { Link, setQueryParam, useQueryParam } from '../../lib/router.jsx';
import { formatDateTime, formatSeconds } from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Badge, Button, Empty, ErrorBox, Spinner, useConfirm, useToast } from '../../components/ui.jsx';
import { VideoPlayer } from '../../components/VideoPlayer.jsx';
import { quotaText } from './StudentHome.jsx';

function groupByWeek(videos) {
  const groups = new Map();
  for (const video of videos) {
    const key = video.week ?? null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(video);
  }
  return [...groups.entries()];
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

function MessageBubble({ message, conversationId, onJump, onRetry, retrying, onRated }) {
  const isUser = message.role === 'user';
  const pending = message.status === 'pending';
  const failed = message.status === 'failed';
  const noMatch = message.answerStatus === 'no_match';
  const ratable = !isUser && message.status === 'completed' && conversationId && !String(message.id).startsWith('tmp-');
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
        ) : (
          <div className="msg-text">{message.content}</div>
        )}
        {message.standaloneQuestion && !isUser && !pending ? <div className="msg-note">理解為：「{message.standaloneQuestion}」</div> : null}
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
        {message.fromCache && !isUser ? <div className="msg-note">常見問題快取</div> : null}
        {ratable ? <RateAnswer conversationId={conversationId} message={message} onRated={onRated} /> : null}
      </div>
    </li>
  );
}

function AssistantPanel({ courseId, onJump, maxLength }) {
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
  const freshConversation = useRef(null);
  const toast = useToast();
  const confirm = useConfirm();

  useEffect(() => {
    api.qa.quota().then(setQuota).catch(() => {});
  }, []);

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

  const send = async (event) => {
    event?.preventDefault();
    const content = draft.trim();
    if (!content || sending) return;
    if (content.length > maxLength) {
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
      setDraft('');
      const result = await api.conversations.send(conversationId, content);
      setMessages((list) => [...list.filter((m) => !m.id.startsWith(tempId)), result.userMessage, result.assistantMessage]);
      if (result.quota) setQuota(result.quota);
      conversations.setData((list) => (list || []).map((c) => (c.id === result.conversation.id ? result.conversation : c)));
    } catch (e) {
      setMessages((list) => list.filter((m) => !m.id.startsWith(tempId)));
      setDraft(content);
      setError(e);
      if (e.code === 'DAILY_ASK_LIMIT_REACHED' && e.details) setQuota(e.details);
    } finally {
      setSending(false);
    }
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
  const tooLong = draft.trim().length > maxLength;

  return (
    <section className="assistant" aria-label="AI 助教">
      <header className="assistant-head">
        <div className="assistant-title">
          <Icon name="sparkle" />
          <strong>AI 助教</strong>
          <span className="muted small">今日剩餘 {quotaText(quota)}</span>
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
              {['這門課的重點是什麼？', '可以舉個例子嗎？'].map((s) => (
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
              onRated={(updated) => setMessages((list) => list.map((m) => (m.id === updated.id ? updated : m)))}
            />
          ))
        )}
      </ol>
      {error ? (
        <div className="assistant-error" role="alert">
          {error.message}
        </div>
      ) : null}
      <form className="composer" onSubmit={send}>
        <textarea
          className="input"
          rows={2}
          value={draft}
          placeholder={remaining === 0 ? '今日提問次數已用完，明天再來吧' : '輸入問題（Enter 送出，Shift+Enter 換行）'}
          disabled={remaining === 0}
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
            {draft.trim().length}/{maxLength}
          </span>
          <Button variant="primary" type="submit" icon="send" loading={sending} disabled={!draft.trim() || tooLong || remaining === 0}>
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
  const videoParam = useQueryParam('video');
  const tabParam = useQueryParam('tab');
  const [currentTime, setCurrentTime] = useState(0);
  const [tab, setTab] = useState(tabParam === 'announcements' ? 'announcements' : 'transcript');
  // A notification for this same course (?tab=announcements) switches the open page too.
  useEffect(() => {
    if (tabParam === 'announcements') {
      setTab('announcements');
      announcements.reload({ silent: true });
    }
  }, [tabParam]); // eslint-disable-line react-hooks/exhaustive-deps
  const player = useRef(null);
  const pendingSeek = useRef(null);
  const toast = useToast();
  useDocumentTitle(course.data?.title);

  const list = useMemo(() => (videos.data || []).filter((v) => v.processing?.status === 'completed'), [videos.data]);
  const selected = list.find((v) => v.id === videoParam) || list[0] || null;
  const isStudent = user.role === 'student';

  useEffect(() => {
    if (!selected) return;
    setCurrentTime(0);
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
    if (target.id !== selected?.id) setQueryParam('video', target.id);
    setTimeout(() => trySeek(Math.floor(source.startSec || 0)), 50);
  };

  const report = useCallback(
    (videoId) => async (payload) => {
      if (!isStudent) return;
      try {
        const result = await api.courses.videoProgress(courseId, videoId, payload);
        if (result.watched) videos.setData((items) => items?.map((v) => (v.id === videoId ? { ...v, watched: true } : v)));
      } catch {
        /* progress is best effort */
      }
    },
    [courseId, isStudent], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const onReport = useMemo(() => (selected ? report(selected.id) : null), [report, selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (course.error) return <ErrorBox error={course.error} onRetry={course.reload} />;
  if (course.loading || videos.loading) return <Spinner />;

  const watchedCount = list.filter((v) => v.watched).length;
  return (
    <div className="study">
      <header className="study-head">
        <div>
          <Link to="/courses" className="back-link">
            ← 課程列表
          </Link>
          <h1>{course.data.title}</h1>
        </div>
        {isStudent && list.length ? (
          <span className="muted">
            已看完 {watchedCount} / {list.length} 支影片
          </span>
        ) : null}
      </header>
      <ErrorBox error={videos.error} onRetry={videos.reload} />
      <div className="study-grid">
        <aside className="video-list" aria-label="課程影片">
          {list.length === 0 ? (
            <Empty icon="video" title="尚無可觀看影片">老師上傳的影片處理完成後會出現在這裡。</Empty>
          ) : (
            groupByWeek(list).map(([week, items]) => (
              <div key={String(week)} className="video-group">
                <h3>{week ? `第 ${week} 週` : '其他'}</h3>
                <ul>
                  {items.map((video) => (
                    <li key={video.id}>
                      <button type="button" className={`video-item${video.id === selected?.id ? ' active' : ''}`} onClick={() => setQueryParam('video', video.id)} aria-current={video.id === selected?.id ? 'true' : undefined}>
                        <span className={`video-check${video.watched ? ' done' : ''}`} aria-label={video.watched ? '已看完' : '未看完'}>
                          {video.watched ? <Icon name="check" size={13} /> : <Icon name="play" size={11} />}
                        </span>
                        <span className="video-item-title">{video.title}</span>
                        {video.durationSec ? <span className="muted small">{formatSeconds(video.durationSec)}</span> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </aside>
        <section className="study-main">
          {selected ? (
            <>
              <VideoPlayer key={selected.id} ref={player} video={selected} onReport={onReport} onTime={setCurrentTime} />
              <div className="study-video-title">
                <h2>{selected.title}</h2>
                {selected.mounted ? <span className="muted small">（引用自其他課程）</span> : null}
              </div>
            </>
          ) : (
            <Empty icon="video" title="請選擇影片" />
          )}
          <div className="tabs" role="tablist">
            {[
              ['transcript', '逐字稿'],
              ['announcements', '課程公告', announcements.data?.length],
              ['about', '課程介紹'],
            ].map(([value, label, count]) => (
              <button key={value} type="button" role="tab" aria-selected={tab === value} className={`tab${tab === value ? ' tab-active' : ''}`} onClick={() => setTab(value)}>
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
          ) : tab === 'announcements' ? (
            <Announcements state={announcements} />
          ) : (
            <p className="pad prewrap">{course.data.description || '—'}</p>
          )}
        </section>
        <AssistantPanel courseId={courseId} onJump={jumpTo} maxLength={config?.maxQuestionLength || 50} />
      </div>
    </div>
  );
}
