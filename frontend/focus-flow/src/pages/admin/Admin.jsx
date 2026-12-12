import { useEffect, useState } from 'react';
import { api, fetchObjectUrl } from '../../lib/api.js';
import { Markdown } from '../../components/Markdown.jsx';
import { useAsync, useDocumentTitle } from '../../lib/hooks.js';
import { Link } from '../../lib/router.jsx';
import {
  EVENT_LABELS,
  FEEDBACK_CATEGORY_LABELS,
  FEEDBACK_SEVERITY_LABELS,
  FEEDBACK_STATUS_LABELS,
  formatDateTime,
  formatDuration,
  formatPercent,
  formatRelative,
  PROCESSING_LABELS,
  QUESTION_STATUS_LABELS,
  ROLE_LABELS,
  SOURCE_LABELS,
} from '../../lib/format.js';
import { Alert, Badge, Button, Card, Empty, ErrorBox, Field, Modal, PageHeader, Spinner, StatTile, Tabs, useToast } from '../../components/ui.jsx';
import { DailyQuestionsChart } from '../../components/Charts.jsx';

function useDebounced(value, delay = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

/** Cursor-paginated list: keeps appended pages, resets when the filter changes. */
function useCursorList(loader, deps) {
  const first = useAsync(() => loader(undefined), deps);
  const [extra, setExtra] = useState({ items: [], cursor: undefined, key: null });
  const key = JSON.stringify(deps);
  const pages = extra.key === key ? extra : { items: [], cursor: undefined };
  const items = [...(first.data?.items || []), ...pages.items];
  const nextCursor = pages.cursor !== undefined ? pages.cursor : first.data?.nextCursor;
  const [loadingMore, setLoadingMore] = useState(false);
  const more = async () => {
    setLoadingMore(true);
    try {
      const next = await loader(nextCursor);
      setExtra({ items: [...pages.items, ...next.items], cursor: next.nextCursor, key });
    } finally {
      setLoadingMore(false);
    }
  };
  const reload = () => {
    setExtra({ items: [], cursor: undefined, key: null });
    return first.reload({ silent: true });
  };
  return { ...first, items, nextCursor, more, loadingMore, reload };
}

function MoreButton({ list }) {
  if (!list.nextCursor) return null;
  return (
    <div className="center pad">
      <Button loading={list.loadingMore} onClick={list.more}>
        載入更多
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ overview */

export function AdminHome() {
  useDocumentTitle('系統總覽');
  const stats = useAsync(() => api.admin.stats(), []);
  if (stats.loading) return <Spinner />;
  if (stats.error) return <ErrorBox error={stats.error} onRetry={stats.reload} />;
  const d = stats.data;
  const tokenPct = d.tokens?.limit ? d.tokens.used / d.tokens.limit : null;
  return (
    <>
      <PageHeader title="系統總覽" subtitle="使用者、課程、影片處理與 AI 問答的整體狀況" />
      <div className="stats-grid">
        <StatTile icon="users" label="使用者" value={d.users.total} hint={`學生 ${d.users.students}・教師 ${d.users.teachers}・管理員 ${d.users.admins}`} />
        <StatTile icon="user" label="今日活躍" value={d.users.activeToday} hint={`LINE 綁定 ${d.users.lineBound} 人`} />
        <StatTile icon="book" label="課程" value={Object.values(d.courses).reduce((a, b) => a + b, 0)} hint={`已發布 ${d.courses.published}・草稿 ${d.courses.draft}`} />
        <StatTile icon="video" label="影片" value={Object.values(d.videos).reduce((a, b) => a + b, 0)} hint={`處理中 ${d.videos.queued + d.videos.processing}・失敗 ${d.videos.failed}`} />
        <StatTile icon="chat" label="今日提問" value={d.questionsToday} hint={`累計 ${d.questions.total}・回答率 ${formatPercent(d.questions.answerRate)}`} />
        <StatTile icon="sparkle" label="本月 Token" value={d.tokens ? d.tokens.used.toLocaleString() : '—'} hint={d.tokens?.limit ? `上限 ${d.tokens.limit.toLocaleString()}（${formatPercent(tokenPct)}）` : '未設上限'} />
        <StatTile icon="bug" label="待處理回報" value={d.feedbackOpen} />
        <StatTile icon="film" label="已發布短影片" value={d.shortsPublished} />
      </div>
      {d.videos.failed ? (
        <Alert tone="warning">
          有 {d.videos.failed} 支影片處理失敗。<Link to="/admin/videos?status=failed" className="link">查看影片</Link>
        </Alert>
      ) : null}
      <Card>
        <DailyQuestionsChart daily={d.questions.daily} title="全站每日提問（近 14 天）" />
      </Card>
    </>
  );
}

/* ------------------------------------------------------------------ users */

function UserModal({ user, onClose, onSaved, selfId }) {
  const creating = user === 'new';
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!user) return;
    setError(null);
    setForm(
      creating
        ? { name: '', email: '', password: '', role: 'student' }
        : { name: user.name, role: user.role, isActive: user.isActive, dailyAskLimitOverride: user.dailyAskLimitOverride ?? '', password: '' },
    );
  }, [user, creating]);
  if (!user) return null;
  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (creating) await api.admin.createUser({ ...form, name: form.name.trim(), email: form.email.trim() });
      else {
        const body = { name: form.name.trim() };
        if (form.role !== user.role) body.role = form.role;
        if (form.isActive !== user.isActive) body.isActive = form.isActive;
        if (form.role === 'student' && String(form.dailyAskLimitOverride ?? '') !== String(user.dailyAskLimitOverride ?? '')) {
          body.dailyAskLimitOverride = form.dailyAskLimitOverride === '' ? null : Number(form.dailyAskLimitOverride);
        }
        if (form.password) body.password = form.password;
        await api.admin.updateUser(user.id, body);
      }
      onSaved(creating ? '帳號已建立' : '已更新');
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const self = !creating && user.id === selfId;
  return (
    <Modal
      open
      title={creating ? '新增帳號' : `編輯 ${user.name}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" type="submit" form="user-form" loading={busy}>
            儲存
          </Button>
        </>
      }
    >
      <form id="user-form" className="stack" onSubmit={save}>
        <Field label="姓名" required>
          {(id) => <input id={id} className="input" maxLength={50} required value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />}
        </Field>
        {creating ? (
          <Field label="Email" required>
            {(id) => <input id={id} className="input" type="email" required value={form.email || ''} onChange={(e) => setForm({ ...form, email: e.target.value })} />}
          </Field>
        ) : (
          <p className="muted small">{user.email}</p>
        )}
        <div className="grid-2">
          <Field label="角色" hint={self ? '不能變更自己的角色' : null}>
            {(id) => (
              <select id={id} className="input" disabled={self} value={form.role || 'student'} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                {Object.entries(ROLE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {!creating && form.role === 'student' ? (
            <Field label="每日提問上限" hint="空白＝系統預設，-1＝不限">
              {(id) => <input id={id} className="input" type="number" min={-1} max={1000} value={form.dailyAskLimitOverride ?? ''} onChange={(e) => setForm({ ...form, dailyAskLimitOverride: e.target.value })} />}
            </Field>
          ) : null}
        </div>
        <Field label={creating ? '密碼' : '重設密碼（選填）'} required={creating} hint="至少 8 個字元">
          {(id) => <input id={id} className="input" type="password" autoComplete="new-password" minLength={8} required={creating} value={form.password || ''} onChange={(e) => setForm({ ...form, password: e.target.value })} />}
        </Field>
        {!creating ? (
          <label className="check">
            <input type="checkbox" disabled={self} checked={Boolean(form.isActive)} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
            帳號啟用中（停用後無法登入，LINE 也不會回覆）
          </label>
        ) : null}
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

export function AdminUsers({ user: me }) {
  useDocumentTitle('使用者');
  const [filter, setFilter] = useState({ role: '', status: '', q: '', page: 1 });
  const q = useDebounced(filter.q);
  const users = useAsync(() => api.admin.users({ role: filter.role || undefined, status: filter.status || undefined, q: q || undefined, page: filter.page, pageSize: 20 }), [filter.role, filter.status, q, filter.page]);
  const [editing, setEditing] = useState(null);
  const toast = useToast();
  const total = users.data?.total || 0;
  const pages = Math.max(1, Math.ceil(total / 20));
  return (
    <>
      <PageHeader
        title="使用者"
        subtitle={`共 ${total} 個帳號`}
        actions={
          <Button variant="primary" icon="plus" onClick={() => setEditing('new')}>
            新增帳號
          </Button>
        }
      />
      <div className="filters">
        <input className="input" type="search" placeholder="搜尋姓名或 Email" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value, page: 1 })} aria-label="搜尋" />
        <select className="input" value={filter.role} onChange={(e) => setFilter({ ...filter, role: e.target.value, page: 1 })} aria-label="角色">
          <option value="">全部角色</option>
          {Object.entries(ROLE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select className="input" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value, page: 1 })} aria-label="狀態">
          <option value="">全部狀態</option>
          <option value="active">啟用</option>
          <option value="inactive">停用</option>
        </select>
      </div>
      <ErrorBox error={users.error} onRetry={users.reload} />
      {users.loading && !users.data ? (
        <Spinner />
      ) : (
        <div className="table-wrap card">
          <table className="table">
            <thead>
              <tr>
                <th>姓名</th>
                <th>角色</th>
                <th>狀態</th>
                <th>LINE</th>
                <th>每日上限</th>
                <th>建立時間</th>
                <th className="actions-col" />
              </tr>
            </thead>
            <tbody>
              {(users.data?.items || []).map((u) => (
                <tr key={u.id}>
                  <td>
                    <strong>{u.name}</strong>
                    <div className="muted small">{u.email}</div>
                  </td>
                  <td>{ROLE_LABELS[u.role]}</td>
                  <td>{u.isActive ? <Badge tone="good" label="啟用" /> : <Badge tone="critical" label="停用" />}</td>
                  <td>{u.lineBound ? '已綁定' : <span className="muted">—</span>}</td>
                  <td className="muted">{u.role === 'student' ? (u.dailyAskLimitOverride === null || u.dailyAskLimitOverride === undefined ? '預設' : u.dailyAskLimitOverride === -1 ? '不限' : u.dailyAskLimitOverride) : '—'}</td>
                  <td className="muted">{formatDateTime(u.createdAt)}</td>
                  <td className="actions-col">
                    <Button size="sm" variant="ghost" icon="edit" onClick={() => setEditing(u)}>
                      編輯
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 ? (
        <div className="pager">
          <Button size="sm" disabled={filter.page <= 1} onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>
            上一頁
          </Button>
          <span className="muted small">
            {filter.page} / {pages}
          </span>
          <Button size="sm" disabled={filter.page >= pages} onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>
            下一頁
          </Button>
        </div>
      ) : null}
      <UserModal
        user={editing}
        selfId={me.id}
        onClose={() => setEditing(null)}
        onSaved={(message) => {
          setEditing(null);
          toast(message);
          users.reload({ silent: true });
        }}
      />
    </>
  );
}

/* ------------------------------------------------------------------ videos */

export function AdminVideos() {
  useDocumentTitle('影片');
  const initialStatus = new URLSearchParams(window.location.search).get('status') || '';
  const [filter, setFilter] = useState({ status: initialStatus, q: '', page: 1 });
  const q = useDebounced(filter.q);
  const videos = useAsync(() => api.admin.videos({ status: filter.status || undefined, q: q || undefined, page: filter.page, pageSize: 20 }), [filter.status, q, filter.page]);
  const [busyId, setBusyId] = useState(null);
  const toast = useToast();
  const d = videos.data;
  const pages = d ? Math.max(1, Math.ceil(d.total / 20)) : 1;
  const retry = async (video) => {
    setBusyId(video.id);
    try {
      await api.videos.retry(video.id);
      toast('已重新排入處理');
      videos.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusyId(null);
    }
  };
  return (
    <>
      <PageHeader title="影片" subtitle="所有課程的影片與 AI Pipeline 處理狀態" actions={<Button icon="refresh" onClick={() => videos.reload()}>重新整理</Button>} />
      {d ? (
        <Tabs
          value={filter.status}
          onChange={(status) => setFilter({ ...filter, status, page: 1 })}
          tabs={[{ value: '', label: '全部', count: Object.values(d.counts).reduce((a, b) => a + b, 0) }, ...Object.entries(PROCESSING_LABELS).map(([value, label]) => ({ value, label, count: d.counts[value] }))]}
        />
      ) : null}
      <div className="filters">
        <input className="input" type="search" placeholder="搜尋影片標題" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value, page: 1 })} aria-label="搜尋影片" />
      </div>
      <ErrorBox error={videos.error} onRetry={videos.reload} />
      {videos.loading && !d ? (
        <Spinner />
      ) : !d?.items.length ? (
        <Empty icon="video" title="沒有符合的影片" />
      ) : (
        <div className="table-wrap card">
          <table className="table">
            <thead>
              <tr>
                <th>影片</th>
                <th>課程</th>
                <th>狀態</th>
                <th>嘗試</th>
                <th>更新</th>
                <th className="actions-col" />
              </tr>
            </thead>
            <tbody>
              {d.items.map((v) => (
                <tr key={v.id}>
                  <td>
                    <strong>{v.title}</strong>
                    <div className="muted small">{v.sourceType}</div>
                  </td>
                  <td>
                    <Link to={`/admin/courses/${v.courseId}`} className="link">
                      {v.courseTitle}
                    </Link>
                  </td>
                  <td>
                    <Badge status={v.processing.status} label={PROCESSING_LABELS[v.processing.status]} />
                    {v.processing.errorCode ? <div className="small text-critical">{v.processing.errorCode}：{v.processing.errorMessage}</div> : null}
                  </td>
                  <td className="num">{v.processing.attemptCount}</td>
                  <td className="muted">{formatRelative(v.updatedAt)}</td>
                  <td className="actions-col">
                    {v.processing.status === 'failed' ? (
                      <Button size="sm" icon="refresh" loading={busyId === v.id} onClick={() => retry(v)}>
                        重試
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 ? (
        <div className="pager">
          <Button size="sm" disabled={filter.page <= 1} onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>
            上一頁
          </Button>
          <span className="muted small">
            {filter.page} / {pages}
          </span>
          <Button size="sm" disabled={filter.page >= pages} onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>
            下一頁
          </Button>
        </div>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ activity */

function QuestionsLog() {
  const [filter, setFilter] = useState({ status: '', source: '', q: '' });
  const q = useDebounced(filter.q);
  const list = useCursorList((cursor) => api.admin.questions({ status: filter.status || undefined, source: filter.source || undefined, q: q || undefined, cursor, limit: 30 }), [filter.status, filter.source, q]);
  const [open, setOpen] = useState(null);
  const [exporting, setExporting] = useState(false);
  const toast = useToast();
  const exportCsv = async () => {
    setExporting(true);
    try {
      toast(`已下載 ${await api.admin.exportQuestions({ status: filter.status || undefined, source: filter.source || undefined, q: q || undefined })}`);
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setExporting(false);
    }
  };
  return (
    <>
      <div className="filters">
        <input className="input" type="search" placeholder="搜尋問題" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} aria-label="搜尋問題" />
        <select className="input" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })} aria-label="狀態">
          <option value="">全部狀態</option>
          {Object.entries(QUESTION_STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select className="input" value={filter.source} onChange={(e) => setFilter({ ...filter, source: e.target.value })} aria-label="來源">
          <option value="">全部來源</option>
          <option value="api">網站</option>
          <option value="line">LINE</option>
        </select>
        <Button icon="download" loading={exporting} onClick={exportCsv} title="依目前的篩選條件匯出，最多 5000 筆">
          匯出 CSV
        </Button>
      </div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? (
        <Spinner />
      ) : !list.items.length ? (
        <Empty icon="chat" title="沒有提問紀錄" />
      ) : (
        <div className="table-wrap card">
          <table className="table">
            <thead>
              <tr>
                <th>問題</th>
                <th>學生／課程</th>
                <th>狀態</th>
                <th>來源</th>
                <th>耗時</th>
                <th>時間</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((item) => (
                <tr key={item.id} className="row-link" onClick={() => setOpen(item)}>
                  <td className="clamp-cell">{item.question}</td>
                  <td>
                    {item.userName}
                    <div className="muted small">{item.courseTitle}</div>
                  </td>
                  <td>
                    <Badge status={item.status} label={QUESTION_STATUS_LABELS[item.status]} />
                    {item.runtime.cache ? <div className="muted small">快取（{item.runtime.cache}）</div> : null}
                    {item.rating ? <div className="small">{item.rating.value === 'up' ? '👍 有幫助' : '👎 沒幫助'}</div> : null}
                  </td>
                  <td>{SOURCE_LABELS[item.source] || item.source}</td>
                  <td className="muted">{item.runtime.latencyMs !== null ? `${item.runtime.latencyMs} ms` : '—'}</td>
                  <td className="muted">{formatDateTime(item.askedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <MoreButton list={list} />
      <Modal open={Boolean(open)} title="提問詳情" onClose={() => setOpen(null)} wide>
        {open ? (
          <div className="stack">
            <p>
              <strong>問題：</strong>
              {open.question}
            </p>
            <div>
              <strong>回答：</strong>
              {open.answer ? <Markdown className="answer-md" text={open.answer} /> : '—'}
            </div>
            <p className="muted small">
              {open.userName}・{open.courseTitle}・{formatDateTime(open.askedAt)}・引用 {open.matchCount ?? 0} 段・{open.runtime.provider || '—'}
              {open.runtime.errorCode ? `・錯誤 ${open.runtime.errorCode}` : ''}
            </p>
            {open.rating ? (
              <p className="small">
                <strong>學生評價：</strong>
                {open.rating.value === 'up' ? '👍 有幫助' : '👎 沒幫助'}
                {open.rating.comment ? `：「${open.rating.comment}」` : ''}
              </p>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </>
  );
}

function EventsLog() {
  const [event, setEvent] = useState('');
  const list = useCursorList((cursor) => api.admin.events({ event: event || undefined, cursor, limit: 40 }), [event]);
  return (
    <>
      <div className="filters">
        <select className="input" value={event} onChange={(e) => setEvent(e.target.value)} aria-label="事件類型">
          <option value="">全部事件</option>
          {Object.entries(EVENT_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? (
        <Spinner />
      ) : !list.items.length ? (
        <Empty icon="list" title="沒有事件" />
      ) : (
        <div className="table-wrap card">
          <table className="table table-compact">
            <thead>
              <tr>
                <th>時間</th>
                <th>事件</th>
                <th>使用者</th>
                <th>課程</th>
                <th>細節</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((item) => (
                <tr key={item.id}>
                  <td className="muted">{formatDateTime(item.timestamp)}</td>
                  <td>{EVENT_LABELS[item.event] || item.event}</td>
                  <td>
                    {item.user.name}
                    {item.user.role ? <span className="muted small">（{ROLE_LABELS[item.user.role]}）</span> : null}
                  </td>
                  <td className="muted">{item.course?.title || '—'}</td>
                  <td className="muted small">
                    {item.durationSec ? `${formatDuration(item.durationSec)} ` : ''}
                    {item.metadata?.source ? `${SOURCE_LABELS[item.metadata.source] || item.metadata.source} ` : ''}
                    {item.metadata?.status ? QUESTION_STATUS_LABELS[item.metadata.status] || item.metadata.status : ''}
                    {item.metadata?.totalTokens ? ` ${item.metadata.totalTokens} tokens` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <MoreButton list={list} />
    </>
  );
}

export function AdminActivity() {
  useDocumentTitle('提問與事件');
  const [tab, setTab] = useState('questions');
  return (
    <>
      <PageHeader title="提問與事件" subtitle="所有 AI 問答與使用事件紀錄（含 LINE）" />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'questions', label: '提問紀錄', icon: 'chat' },
          { value: 'events', label: '使用事件', icon: 'list' },
        ]}
      />
      {tab === 'questions' ? <QuestionsLog /> : <EventsLog />}
    </>
  );
}

/* ------------------------------------------------------------------ feedback */

function Attachment({ attachment }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    let created = null;
    let alive = true;
    fetchObjectUrl(attachment.url)
      .then((u) => {
        created = u;
        if (alive) setUrl(u);
        else URL.revokeObjectURL(u);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [attachment.url]);
  if (!url) return <span className="attachment-placeholder">{attachment.originalName}</span>;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="attachment">
      <img src={url} alt={attachment.originalName || '截圖'} />
    </a>
  );
}

function FeedbackItem({ item, onSaved }) {
  const [status, setStatus] = useState(item.status);
  const [note, setNote] = useState(item.adminNote || '');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const save = async () => {
    setBusy(true);
    try {
      await api.admin.updateFeedback(item.id, { status, adminNote: note });
      toast('已更新');
      onSaved();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="feedback-item card">
      <div className="row spread wrap">
        <div className="row wrap">
          <Badge status={item.status} label={FEEDBACK_STATUS_LABELS[item.status]} />
          <strong>{FEEDBACK_CATEGORY_LABELS[item.category]}</strong>
          <Badge tone={item.severity === 'blocking' ? 'critical' : item.severity === 'partial' ? 'warning' : 'neutral'} label={FEEDBACK_SEVERITY_LABELS[item.severity]} />
        </div>
        <span className="muted small">
          {item.user?.name || '(已刪除)'}（{ROLE_LABELS[item.role]}）・{formatDateTime(item.createdAt)}
        </span>
      </div>
      <p className="prewrap">{item.description}</p>
      <p className="muted small">
        頁面：{item.pageContext || '—'}
        {item.courseVideoName ? `・課程／影片：${item.courseVideoName}` : ''}
      </p>
      {item.attachments.length ? (
        <div className="attachments">
          {item.attachments.map((a) => (
            <Attachment key={a.id} attachment={a} />
          ))}
        </div>
      ) : null}
      <div className="row wrap">
        <select className="input input-sm" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="處理狀態">
          {Object.entries(FEEDBACK_STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <input className="input input-sm grow" maxLength={1000} placeholder="處理備註" value={note} onChange={(e) => setNote(e.target.value)} aria-label="處理備註" />
        <Button size="sm" variant="primary" loading={busy} onClick={save} disabled={status === item.status && note === (item.adminNote || '')}>
          儲存
        </Button>
      </div>
    </li>
  );
}

export function AdminFeedback() {
  useDocumentTitle('問題回報');
  const [status, setStatus] = useState('open');
  const list = useCursorList((cursor) => api.admin.feedback({ status: status || undefined, cursor, limit: 20 }), [status]);
  const counts = list.data?.counts;
  return (
    <>
      <PageHeader title="問題回報" subtitle="使用者從右上角「回報問題」送出的內容" />
      <Tabs
        value={status}
        onChange={setStatus}
        tabs={[...Object.entries(FEEDBACK_STATUS_LABELS).map(([value, label]) => ({ value, label, count: counts?.[value] })), { value: '', label: '全部' }]}
      />
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? (
        <Spinner />
      ) : !list.items.length ? (
        <Empty icon="bug" title="沒有回報" />
      ) : (
        <ul className="feedback-list">
          {list.items.map((item) => (
            <FeedbackItem key={`${item.id}-${item.updatedAt}`} item={item} onSaved={list.reload} />
          ))}
        </ul>
      )}
      <MoreButton list={list} />
    </>
  );
}

/* ------------------------------------------------------------------ system */

function StatusRow({ label, ok, children }) {
  return (
    <div className="status-row">
      <span className="status-label">{label}</span>
      <Badge tone={ok === null ? 'neutral' : ok ? 'good' : 'warning'} label={ok === null ? '—' : ok ? '正常' : '需注意'} />
      <span className="muted small">{children}</span>
    </div>
  );
}

export function AdminSystem() {
  useDocumentTitle('系統狀態');
  const status = useAsync(() => api.admin.systemStatus(), []);
  const [syncing, setSyncing] = useState(false);
  const toast = useToast();
  const sync = async () => {
    setSyncing(true);
    try {
      const result = await api.admin.syncShorts();
      toast(`已檢查 ${result.checked} 支：可播放 ${result.playable}、無法播放 ${result.unavailable}`);
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setSyncing(false);
    }
  };
  if (status.loading) return <Spinner />;
  if (status.error) return <ErrorBox error={status.error} onRetry={status.reload} />;
  const s = status.data;
  const queue = s.pipeline.queue || {};
  return (
    <>
      <PageHeader
        title="系統狀態"
        subtitle={`版本 ${s.version}・Node ${s.nodeVersion}・${s.environment}・已運行 ${formatDuration(s.uptimeSec)}`}
        actions={
          <>
            <Button icon="film" loading={syncing} onClick={sync}>
              同步短影片狀態
            </Button>
            <Button icon="refresh" onClick={() => status.reload()}>
              重新整理
            </Button>
          </>
        }
      />
      {s.warnings.length ? (
        <Alert tone="warning">
          <ul className="warnings">
            {s.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Alert>
      ) : (
        <Alert tone="info" icon="check">
          所有整合服務設定正常。
        </Alert>
      )}
      <div className="grid-2 gap-lg align-start">
        <Card title="資料與檢索">
          <StatusRow label="MongoDB" ok={s.database.state === 'connected'}>
            {s.database.state}・{s.database.name}
            {s.database.memory ? '（記憶體）' : ''}
          </StatusRow>
          <StatusRow label="向量檢索" ok={s.retrieval.vectorSearchMode !== 'atlas' || s.retrieval.atlasIndexConfigured}>
            {s.retrieval.vectorSearchMode}・topK {s.retrieval.topK}
            {s.retrieval.hierarchical ? '・階層式' : ''}
          </StatusRow>
          <StatusRow label="Embedding" ok={s.retrieval.embedding.provider !== 'mock'}>
            {s.retrieval.embedding.provider} / {s.retrieval.embedding.model}（{s.retrieval.embedding.dimension} 維）
          </StatusRow>
          <StatusRow label="片段相容性" ok={s.retrieval.segments ? s.retrieval.segments.incompatible === 0 : null}>
            {s.retrieval.segments ? `${s.retrieval.segments.compatible} / ${s.retrieval.segments.total} 相容` : '—'}
          </StatusRow>
        </Card>
        <Card title="AI 回答">
          <StatusRow label="回答模型" ok={s.answer.provider !== 'template'}>
            {s.answer.provider} / {s.answer.model}・{s.answer.promptVersion}
          </StatusRow>
          <StatusRow label="FAQ 快取" ok={s.answer.faqCacheEnabled}>
            {s.answer.faqCacheEnabled ? '啟用' : '停用'}
          </StatusRow>
          <StatusRow label="每日提問上限" ok={null}>
            {s.answer.dailyLimit < 0 ? '不限' : `${s.answer.dailyLimit} 題／人`}
          </StatusRow>
          <StatusRow label="本月 Token" ok={s.answer.tokens ? !s.answer.tokens.limit || s.answer.tokens.used < s.answer.tokens.limit : null}>
            {s.answer.tokens ? `${s.answer.tokens.used.toLocaleString()}${s.answer.tokens.limit ? ` / ${s.answer.tokens.limit.toLocaleString()}` : ''}` : '—'}
          </StatusRow>
        </Card>
        <Card title="AI Pipeline（影片處理）">
          <StatusRow label="Python 環境" ok={s.pipeline.pythonFound !== false && s.pipeline.scriptFound}>
            {s.pipeline.python || '—'}
          </StatusRow>
          <StatusRow label="處理佇列" ok={null}>
            執行中 {queue.running?.length ?? 0}・等待 {queue.pending?.length ?? 0}・併發 {queue.concurrency ?? '—'}
            {s.pipeline.autoProcess === false ? '・自動處理已關閉' : ''}
          </StatusRow>
          <StatusRow label="上傳目錄" ok={s.uploads.writable}>
            {s.uploads.writable ? '可寫入' : '無法寫入'}・單檔上限 {s.uploads.maxVideoSizeMb} MB
          </StatusRow>
        </Card>
        <Card title="外部服務">
          <StatusRow label="YouTube 上傳" ok={s.youtube ? s.youtube.enabled && s.youtube.mode !== 'mock' : null}>
            {s.youtube ? `${s.youtube.mode}${s.youtube.mode === 'mock' ? '（模擬，不會真的上傳）' : ''}` : '—'}
          </StatusRow>
          <StatusRow label="LINE Bot" ok={s.line.configured}>
            {s.line.configured ? s.line.basicId || '已設定' : '未設定'}
            {s.line.simulator ? '・學生頁面的 LINE 模擬器啟用中' : ''}
          </StatusRow>
          <StatusRow label="Email" ok={s.mail.configured}>
            {s.mail.transport}
          </StatusRow>
          <StatusRow label="短影片腳本自動化" ok={null}>
            {s.shortScripts.enabled ? '啟用' : '停用'}
          </StatusRow>
          {s.shortVoice ? (
            <StatusRow label="短影片 AI 配音" ok={s.shortVoice.provider === 'gemini' ? true : s.shortVoice.setting === 'disabled' ? null : false}>
              {s.shortVoice.provider === 'gemini'
                ? `Gemini 語音・${s.shortVoice.model}・每位老師每天 ${s.shortVoice.dailyLimit < 0 ? '不限' : `${s.shortVoice.dailyLimit} 段`}`
                : s.shortVoice.provider === 'mock'
                  ? '模擬（提示音，不是真人語音）'
                  : s.shortVoice.setting === 'disabled'
                    ? '停用'
                    : '未設定 GEMINI_API_KEY'}
            </StatusRow>
          ) : null}
        </Card>
      </div>
      <p className="muted small">產生時間 {formatDateTime(s.generatedAt)}</p>
    </>
  );
}
