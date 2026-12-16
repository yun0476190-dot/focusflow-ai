import { useEffect, useRef, useState } from 'react';
import { api, fetchObjectUrl } from '../lib/api.js';
import { clearSession } from '../lib/session.js';
import { Link, navigate, useLocation } from '../lib/router.jsx';
import { useInterval } from '../lib/hooks.js';
import { formatRelative, ROLE_LABELS } from '../lib/format.js';
import { Icon } from './Icons.jsx';
import { Avatar, Button, Modal, Field, useToast } from './ui.jsx';
import { IssueReportLauncher } from './IssueReport.jsx';

export const NAV = {
  // The core features come first, in their original order; the rest follow, closest to
  // studying a course first.
  student: [
    { to: '/', label: '學習總覽', icon: 'home' },
    { to: '/courses', label: '我的課程', icon: 'book' },
    { to: '/line', label: 'LINE 助教', icon: 'line' },
    { to: '/shorts', label: '短影片牆', icon: 'film' },
    { to: '/quizzes', label: '測驗', icon: 'quiz' },
    { to: '/history', label: '觀看紀錄', icon: 'playlist' },
    { to: '/planner', label: '學習計畫', icon: 'calendar' },
    { to: '/focus', label: '專注打卡', icon: 'list' },
    { to: '/friends', label: '學習好友', icon: 'users' },
    { to: '/leaderboard', label: '排行榜', icon: 'chart' },
  ],
  teacher: [
    { to: '/', label: '教學儀表板', icon: 'chart' },
    { to: '/courses', label: '課程管理', icon: 'book' },
    { to: '/studio', label: '短影片工作室', icon: 'sparkle' },
    { to: '/shorts', label: '短影片牆', icon: 'film' },
  ],
  admin: [
    { to: '/admin', label: '系統總覽', icon: 'chart' },
    { to: '/admin/users', label: '使用者', icon: 'users' },
    { to: '/admin/courses', label: '課程', icon: 'book' },
    { to: '/admin/videos', label: '影片', icon: 'video' },
    { to: '/admin/activity', label: '提問與事件', icon: 'list' },
    { to: '/admin/feedback', label: '問題回報', icon: 'bug' },
    { to: '/admin/system', label: '系統狀態', icon: 'server' },
    { to: '/studio', label: '短影片工作室', icon: 'sparkle' },
  ],
};

function isActive(to, path) {
  if (to === '/' || to === '/admin') return path === to;
  return path === to || path.startsWith(`${to}/`);
}

function useAvatarUrl(user) {
  const [url, setUrl] = useState(null);
  const version = user?.avatar?.updatedAt;
  useEffect(() => {
    if (!version) {
      setUrl(null);
      return undefined;
    }
    let alive = true;
    let created = null;
    fetchObjectUrl(`${api.auth.avatarPath}?v=${encodeURIComponent(version)}`)
      .then((objectUrl) => {
        created = objectUrl;
        if (alive) setUrl(objectUrl);
        else URL.revokeObjectURL(objectUrl);
      })
      .catch(() => alive && setUrl(null));
    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [version]);
  return url;
}

function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({ items: [], unreadCount: 0, nextCursor: null });
  const box = useRef(null);

  const load = async () => {
    try {
      setData(await api.notifications.list({ limit: 15 }));
    } catch {
      /* the bell stays quiet when offline */
    }
  };
  useEffect(() => {
    load();
  }, []);
  useInterval(load, 60000);
  useEffect(() => {
    if (!open) return undefined;
    const onClick = (event) => !box.current?.contains(event.target) && setOpen(false);
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  const openItem = async (item) => {
    if (!item.readAt) {
      await api.notifications.read(item.id).catch(() => {});
      load();
    }
    setOpen(false);
    if (item.link) navigate(item.link);
    else if (item.videoId && item.courseIds?.[0]) navigate(`/courses/${item.courseIds[0]}?video=${item.videoId}`);
    else if (item.source === 'course_announcement' && item.courseIds?.[0]) navigate(`/courses/${item.courseIds[0]}?tab=announcements`);
    else if (item.source === 'student_question' && item.courseIds?.[0]) navigate(`/courses/${item.courseIds[0]}?tab=questions`);
    else if (item.source === 'teacher_reply' && item.courseIds?.[0]) navigate(`/courses/${item.courseIds[0]}?tab=ask`);
    else if (item.source === 'study_reminder') navigate('/focus');
    else if (item.source === 'friend_request' || item.source === 'friend_accepted') navigate('/friends');
    else if (item.scriptId) navigate('/studio');
  };

  const loadMore = async () => {
    try {
      const more = await api.notifications.list({ limit: 15, cursor: data.nextCursor });
      setData((d) => ({ ...more, items: [...d.items, ...more.items] }));
    } catch {
      /* ignore */
    }
  };

  return (
    <div className="popover-anchor" ref={box}>
      <button type="button" className="btn btn-ghost btn-icon bell" onClick={() => setOpen((v) => !v)} aria-label={`通知，${data.unreadCount} 則未讀`} aria-expanded={open}>
        <Icon name="bell" />
        {data.unreadCount ? <span className="bell-count">{data.unreadCount > 99 ? '99+' : data.unreadCount}</span> : null}
      </button>
      {open ? (
        <div className="popover notifications" role="dialog" aria-label="通知">
          <header className="popover-head">
            <strong>通知</strong>
            {data.unreadCount ? (
              <button
                type="button"
                className="link-btn"
                onClick={async () => {
                  await api.notifications.readAll().catch(() => {});
                  load();
                }}
              >
                全部標為已讀
              </button>
            ) : null}
          </header>
          {data.items.length === 0 ? (
            <p className="muted pad">目前沒有通知</p>
          ) : (
            <ul className="notification-list">
              {data.items.map((item) => (
                <li key={item.id}>
                  <button type="button" className={`notification${item.readAt ? '' : ' unread'}${item.urgent ? ' urgent' : ''}`} onClick={() => openItem(item)}>
                    <span className="notification-title">
                      {item.urgent ? <Icon name="alert" size={14} /> : null}
                      {item.title}
                    </span>
                    <span className="notification-content">{item.content}</span>
                    <span className="muted small">{formatRelative(item.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {data.nextCursor ? (
            <button type="button" className="link-btn pad" onClick={loadMore}>
              載入更多
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function BroadcastButton() {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ title: '', content: '', urgent: false });
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      const result = await api.admin.broadcast(form);
      toast(`已發送公告給 ${result.recipients} 位學生`);
      setOpen(false);
      setForm({ title: '', content: '', urgent: false });
    } catch (error) {
      toast(error.message, 'critical');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="ghost" icon="megaphone" onClick={() => setOpen(true)} title="發送系統公告" aria-label="發送系統公告" />
      <Modal
        open={open}
        title="發送系統公告"
        onClose={() => setOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button variant="primary" type="submit" form="broadcast-form" loading={busy}>
              發送
            </Button>
          </>
        }
      >
        <form id="broadcast-form" onSubmit={submit} className="stack">
          <Field label="標題" required>
            {(id) => <input id={id} className="input" value={form.title} maxLength={80} required onChange={(e) => setForm({ ...form, title: e.target.value })} />}
          </Field>
          <Field label="內容" required>
            {(id) => <textarea id={id} className="input" rows={4} value={form.content} maxLength={1000} required onChange={(e) => setForm({ ...form, content: e.target.value })} />}
          </Field>
          <label className="check">
            <input type="checkbox" checked={form.urgent} onChange={(e) => setForm({ ...form, urgent: e.target.checked })} />
            標示為緊急（學生通知中以警示圖示顯示）
          </label>
        </form>
      </Modal>
    </>
  );
}

export function Layout({ user, children }) {
  const { path } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const avatarUrl = useAvatarUrl(user);
  const nav = NAV[user.role] || [];

  useEffect(() => setMenuOpen(false), [path]);

  const logout = async () => {
    await api.auth.logout().catch(() => {});
    const admin = user.role === 'admin';
    clearSession();
    navigate(admin ? '/admin/login' : '/login', { replace: true });
  };

  return (
    <div className={`shell${menuOpen ? ' nav-open' : ''}`}>
      <aside className="sidebar" aria-label="主選單">
        <Link to={user.role === 'admin' ? '/admin' : '/'} className="brand">
          <span className="brand-mark" aria-hidden="true">F</span>
          <span>
            FocusFlow <b>AI</b>
          </span>
        </Link>
        <nav>
          {nav.map((item) => (
            <Link key={item.to} to={item.to} className={`nav-item${isActive(item.to, path) ? ' active' : ''}`} aria-current={isActive(item.to, path) ? 'page' : undefined}>
              <Icon name={item.icon} />
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="sidebar-foot">
          <Link to="/profile" className={`nav-item${path === '/profile' ? ' active' : ''}`}>
            <Icon name="user" />
            個人設定
          </Link>
          <button type="button" className="nav-item" onClick={logout}>
            <Icon name="logout" />
            登出
          </button>
        </div>
      </aside>
      <div className="sidebar-scrim" onClick={() => setMenuOpen(false)} aria-hidden="true" />
      <div className="main">
        <header className="topbar">
          <button type="button" className="btn btn-ghost btn-icon menu-btn" onClick={() => setMenuOpen((v) => !v)} aria-label="開啟選單">
            <Icon name="menu" />
          </button>
          <Link to={user.role === 'admin' ? '/admin' : '/'} className="brand topbar-brand" aria-label="FocusFlow AI 首頁">
            <span className="brand-mark" aria-hidden="true">F</span>
          </Link>
          <div className="topbar-spacer" />
          {user.role === 'admin' ? <BroadcastButton /> : null}
          <IssueReportLauncher />
          <NotificationBell />
          <Link to="/profile" className="topbar-user">
            <Avatar name={user.name} src={avatarUrl} />
            <span className="topbar-user-text">
              <strong>{user.name}</strong>
              <span className="muted small">{ROLE_LABELS[user.role]}</span>
            </span>
          </Link>
        </header>
        <main className="content" id="main">
          {children}
        </main>
      </div>
    </div>
  );
}

export { useAvatarUrl };
