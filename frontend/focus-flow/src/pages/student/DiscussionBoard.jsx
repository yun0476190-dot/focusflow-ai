import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync } from '../../lib/hooks.js';
import { setQueryParam, useQueryParam } from '../../lib/router.jsx';
import { formatDateTime, formatRelative, formatSeconds } from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Avatar, Badge, Button, Empty, ErrorBox, Field, LoadError, Spinner, useConfirm, useToast } from '../../components/ui.jsx';

/** Same limits as the server (discussion.service.js). */
export const MAX_THREAD_TITLE = 120;
export const MAX_POST_BODY = 4000;

function charCount(text) {
  return [...text.trim()].length;
}

function Author({ author, at }) {
  return (
    <span className="post-author">
      <Avatar name={author.name} size={26} />
      <strong>{author.name}</strong>
      {author.isTeacher ? <span className="chip chip-sm chip-teacher">老師</span> : null}
      {at ? (
        <time className="muted small" dateTime={at} title={formatDateTime(at)}>
          {formatRelative(at)}
        </time>
      ) : null}
    </span>
  );
}

function VideoRef({ video, onJump }) {
  if (!video) return null;
  const text = `${video.title || '影片'}${video.atSec !== null ? ` ${formatSeconds(video.atSec)}` : ''}`;
  return onJump ? (
    <button type="button" className="citation" onClick={() => onJump({ videoId: video.id, startSec: video.atSec || 0 })}>
      <Icon name="play" size={13} />
      <span className="citation-title">{text}</span>
    </button>
  ) : (
    <span className="chip chip-sm">
      <Icon name="video" size={13} /> {text}
    </span>
  );
}

function NewThread({ courseId, video, currentTime, onCreated, onCancel }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [withVideo, setWithVideo] = useState(Boolean(video));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const at = Math.max(0, Math.floor(currentTime || 0));
  const titleLength = charCount(title);
  const bodyLength = charCount(body);
  const invalid = !title.trim() || !body.trim() || titleLength > MAX_THREAD_TITLE || bodyLength > MAX_POST_BODY;

  const submit = async (event) => {
    event.preventDefault();
    if (invalid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const thread = await api.discussions.create(courseId, {
        title: title.trim(),
        body: body.trim(),
        ...(withVideo && video ? { videoId: video.id, atSec: at } : {}),
      });
      onCreated(thread);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  return (
    <form className="card thread-form stack" onSubmit={submit}>
      <Field label="標題" required error={titleLength > MAX_THREAD_TITLE ? `標題不可超過 ${MAX_THREAD_TITLE} 字` : null}>
        {(id) => <input id={id} className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：第二正規化跟第三正規化差在哪？" />}
      </Field>
      <Field label="內容" required>
        {(id) => (
          <textarea
            id={id}
            className="input"
            rows={5}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="把你的想法、卡住的地方或補充資料寫下來，全班都看得到。"
          />
        )}
      </Field>
      {video ? (
        <label className="check small">
          <input type="checkbox" checked={withVideo} onChange={(e) => setWithVideo(e.target.checked)} />
          <span>
            附上目前看到的位置：{video.title} {formatSeconds(at)}
          </span>
        </label>
      ) : null}
      <div className="composer-foot">
        <span className={`small ${bodyLength > MAX_POST_BODY ? 'text-critical' : 'muted'}`}>
          {bodyLength}/{MAX_POST_BODY}
        </span>
        <div className="row">
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" type="submit" icon="send" loading={busy} disabled={invalid}>
            發布
          </Button>
        </div>
      </div>
      <ErrorBox error={error} />
    </form>
  );
}

function ThreadView({ threadId, onBack, onJump, onChanged }) {
  const thread = useAsync(() => api.discussions.get(threadId), [threadId]);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();

  if (thread.loading && !thread.data) return <Spinner />;
  if (thread.error) {
    return (
      <LoadError
        error={thread.error}
        onRetry={thread.reload}
        missingTitle="找不到這則討論"
        missingText="作者或老師可能已經刪除它。"
        action={
          <Button variant="primary" onClick={onBack}>
            回討論列表
          </Button>
        }
      />
    );
  }
  const data = thread.data;
  const length = charCount(reply);

  const run = async (action, done) => {
    try {
      const next = await action();
      if (next) thread.setData(next);
      onChanged();
      if (done) toast(done);
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  const send = async (event) => {
    event.preventDefault();
    if (!reply.trim() || length > MAX_POST_BODY || busy) return;
    setBusy(true);
    setError(null);
    try {
      thread.setData(await api.discussions.reply(threadId, reply.trim()));
      setReply('');
      onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const removeThread = async () => {
    const ok = await confirm({
      title: '刪除討論',
      message: data.mine ? '確定刪除這則討論？底下的回覆也會一起刪除。' : `確定刪除 ${data.author.name} 的討論？底下的回覆也會一起刪除。`,
      danger: true,
      confirmText: '刪除',
    });
    if (!ok) return;
    try {
      await api.discussions.remove(threadId);
      toast('已刪除討論');
      onChanged();
      onBack();
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  const removeReply = async (item) => {
    const ok = await confirm({ title: '刪除回覆', message: item.mine ? '確定刪除你的回覆？' : `確定刪除 ${item.author.name} 的回覆？`, danger: true, confirmText: '刪除' });
    if (ok) run(() => api.discussions.removeReply(threadId, item.id), '已刪除回覆');
  };

  return (
    <div className="thread">
      <button type="button" className="link-btn" onClick={onBack}>
        ← 討論列表
      </button>
      <article className="thread-post">
        <header className="thread-post-head">
          <h3>
            {data.pinned ? <Icon name="pin" size={15} className="thread-pin" /> : null}
            {data.title}
          </h3>
          <div className="row">
            {data.canModerate ? (
              <Button size="sm" variant="ghost" icon="pin" onClick={() => run(() => api.discussions.pin(threadId, !data.pinned), data.pinned ? '已取消置頂' : '已置頂')}>
                {data.pinned ? '取消置頂' : '置頂'}
              </Button>
            ) : null}
            {data.canDelete ? (
              <Button size="sm" variant="ghost" icon="trash" onClick={removeThread}>
                刪除
              </Button>
            ) : null}
          </div>
        </header>
        <Author author={data.author} at={data.createdAt} />
        <p className="thread-body prewrap">{data.body}</p>
        <VideoRef video={data.video} onJump={onJump} />
      </article>

      <h4 className="thread-replies-title">{data.replies.length ? `${data.replies.length} 則回覆` : '還沒有人回覆'}</h4>
      {data.replies.length ? (
        <ul className="thread-replies">
          {data.replies.map((item) => (
            <li key={item.id} className={`thread-reply${item.author.isTeacher ? ' from-teacher' : ''}`}>
              <div className="thread-reply-head">
                <Author author={item.author} at={item.createdAt} />
                {item.canDelete ? (
                  <button type="button" className="link-btn small" onClick={() => removeReply(item)}>
                    刪除
                  </button>
                ) : null}
              </div>
              <p className="prewrap">{item.body}</p>
            </li>
          ))}
        </ul>
      ) : null}

      <form className="stack thread-reply-form" onSubmit={send}>
        <textarea className="input" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="寫下你的回覆…" aria-label="回覆內容" />
        <div className="composer-foot">
          <span className={`small ${length > MAX_POST_BODY ? 'text-critical' : 'muted'}`}>
            {length}/{MAX_POST_BODY}
          </span>
          <Button variant="primary" type="submit" icon="send" loading={busy} disabled={!reply.trim() || length > MAX_POST_BODY}>
            回覆
          </Button>
        </div>
        <ErrorBox error={error} />
      </form>
    </div>
  );
}

function ThreadItem({ thread, onOpen }) {
  return (
    <li>
      <button type="button" className={`thread-item${thread.pinned ? ' pinned' : ''}`} onClick={() => onOpen(thread.id)}>
        <span className="thread-item-main">
          <span className="thread-item-title">
            {thread.pinned ? <Icon name="pin" size={14} className="thread-pin" /> : null}
            <strong>{thread.title}</strong>
          </span>
          <span className="muted small thread-preview">{thread.preview}</span>
          <span className="thread-meta small muted">
            {thread.author.name}
            {thread.author.isTeacher ? <span className="chip chip-sm chip-teacher">老師</span> : null}
            <span>・{formatRelative(thread.lastActivityAt)}</span>
            {thread.video ? (
              <span className="thread-meta-video">
                ・<Icon name="video" size={12} /> {thread.video.title}
                {thread.video.atSec !== null ? ` ${formatSeconds(thread.video.atSec)}` : ''}
              </span>
            ) : null}
          </span>
        </span>
        <span className="thread-item-side">
          {thread.teacherReplied && !thread.author.isTeacher ? <Badge tone="good" label="老師已回覆" /> : null}
          <span className="thread-count" title={`${thread.replyCount} 則回覆`}>
            <Icon name="chat" size={14} /> {thread.replyCount}
          </span>
        </span>
      </button>
    </li>
  );
}

/**
 * The course's discussion board, shared by everyone in the course (unlike 問老師, which only
 * the teacher reads). Used on the study page and on the teacher's course page.
 *   video / currentTime: the lecture being watched, offered as the moment a new thread is about.
 *   onJump({ videoId, startSec }): opens a thread's lecture moment; omitted, it is shown as text.
 */
export function DiscussionBoard({ courseId, video = null, currentTime = 0, onJump = null }) {
  const threadParam = useQueryParam('thread');
  const [openId, setOpenId] = useState(threadParam || null);
  const [composing, setComposing] = useState(false);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const list = useAsync(() => api.discussions.list(courseId, { q: query || undefined, page }), [courseId, query, page]);
  const top = useRef(null);
  const toast = useToast();

  // A notification for a thread (?thread=) opens it, also when this page is already showing.
  useEffect(() => {
    if (threadParam) {
      setOpenId(threadParam);
      setComposing(false);
    }
  }, [threadParam]);

  const open = (id) => {
    setOpenId(id);
    setQueryParam('thread', id);
    setTimeout(() => top.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }), 0);
  };
  const back = () => {
    setOpenId(null);
    setQueryParam('thread', null);
  };
  const refresh = () => list.reload({ silent: true });

  if (openId) {
    return (
      <div ref={top} className="discussions">
        <ThreadView key={openId} threadId={openId} onBack={back} onJump={onJump} onChanged={refresh} />
      </div>
    );
  }

  const submitSearch = (event) => {
    event.preventDefault();
    setPage(1);
    setQuery(search.trim());
  };
  const data = list.data;
  const items = data?.items || [];
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div ref={top} className="discussions">
      <div className="discussions-bar">
        <form className="discussions-search" role="search" onSubmit={submitSearch}>
          <Icon name="search" size={15} />
          <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜尋討論" aria-label="搜尋討論" maxLength={50} />
        </form>
        {!composing ? (
          <Button variant="primary" icon="plus" onClick={() => setComposing(true)}>
            發起討論
          </Button>
        ) : null}
      </div>
      {composing ? (
        <NewThread
          courseId={courseId}
          video={video}
          currentTime={currentTime}
          onCancel={() => setComposing(false)}
          onCreated={(thread) => {
            setComposing(false);
            toast('已發布，回覆會通知你');
            refresh();
            open(thread.id);
          }}
        />
      ) : null}
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !data ? (
        <Spinner />
      ) : !items.length ? (
        query ? (
          <Empty icon="search" title={`找不到符合「${query}」的討論`}>
            <button type="button" className="link-btn" onClick={() => { setSearch(''); setQuery(''); }}>
              清除搜尋
            </button>
          </Empty>
        ) : (
          <Empty icon="forum" title="還沒有人發起討論">
            看影片時有想法或卡住的地方，都可以在這裡和同學、老師一起討論。
          </Empty>
        )
      ) : (
        <>
          <ul className="thread-list" aria-busy={list.loading || undefined}>
            {items.map((thread) => (
              <ThreadItem key={thread.id} thread={thread} onOpen={open} />
            ))}
          </ul>
          {pages > 1 ? (
            <div className="pager">
              <Button size="sm" icon="chevronLeft" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                上一頁
              </Button>
              <span className="muted small">
                第 {page} / {pages} 頁・共 {data.total} 則
              </span>
              <Button size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                下一頁
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
