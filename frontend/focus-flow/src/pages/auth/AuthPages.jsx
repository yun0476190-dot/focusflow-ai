import { useState } from 'react';
import { api } from '../../lib/api.js';
import { setSession } from '../../lib/session.js';
import { Link, navigate } from '../../lib/router.jsx';
import { useDocumentTitle } from '../../lib/hooks.js';
import { Icon } from '../../components/Icons.jsx';
import { Button, Field, Modal } from '../../components/ui.jsx';

const DEMO = import.meta.env.DEV
  ? {
      student: { email: 'student@focusflow.local', password: 'Student1234!' },
      teacher: { email: 'teacher@focusflow.local', password: 'Teacher1234!' },
      admin: { email: 'admin@focusflow.local', password: 'Admin1234!' },
    }
  : null;

function AuthFrame({ title, subtitle, children, aside }) {
  return (
    <div className="auth">
      <section className="auth-hero" aria-hidden="true">
        <div className="auth-brand">
          <span className="brand-mark">F</span>
          FocusFlow <b>AI</b>
        </div>
        <h2>把課程影片變成隨問隨答的助教</h2>
        <div className="hero-demo">
          <p className="hero-demo-q">交易的 ACID 是什麼？</p>
          <div className="hero-demo-a">
            <span className="hero-demo-head">
              <Icon name="sparkle" size={15} /> AI 助教
              <span className="hero-demo-tag">影片內容</span>
            </span>
            <p>
              ACID 是交易的四個特性：<b>原子性</b>、<b>一致性</b>、<b>隔離性</b>與<b>持久性</b>，確保交易要嘛全部完成、要嘛完全不做。
            </p>
            <span className="hero-demo-cite">
              <Icon name="play" size={12} /> 第 3 講：索引與交易 <b>03:45</b>
            </span>
          </div>
        </div>
        <ul className="auth-points">
          <li>
            <Icon name="sparkle" /> 依據課程逐字稿回答，附上影片時間點
          </li>
          <li>
            <Icon name="line" /> 在 LINE 上也能問同一門課
          </li>
          <li>
            <Icon name="film" /> 從同學常問的問題產生一分鐘短影片
          </li>
        </ul>
        {aside}
      </section>
      <main className="auth-panel">
        <div className="auth-card">
          <div className="auth-mobile-brand" aria-hidden="true">
            <span className="brand-mark">F</span>
            FocusFlow <b>AI</b>
          </div>
          <h1>{title}</h1>
          {subtitle ? <p className="muted">{subtitle}</p> : null}
          {children}
        </div>
      </main>
    </div>
  );
}

function ForgotPasswordModal({ open, onClose, initialEmail }) {
  const [step, setStep] = useState(1);
  const [email, setEmail] = useState(initialEmail || '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState(null);
  const [busy, setBusy] = useState(false);

  const close = () => {
    setStep(1);
    setCode('');
    setPassword('');
    setMessage(null);
    onClose();
  };

  const request = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await api.auth.requestReset(email.trim());
      setStep(2);
      setMessage({ tone: 'info', text: '若此 Email 已註冊，6 位數驗證碼已寄出，10 分鐘內有效。' });
    } catch (error) {
      setMessage({ tone: 'critical', text: error.message });
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (event) => {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await api.auth.confirmReset({ email: email.trim(), code: code.trim(), newPassword: password });
      setStep(3);
    } catch (error) {
      setMessage({ tone: 'critical', text: error.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} title="忘記密碼" onClose={close}>
      {step === 1 ? (
        <form className="stack" onSubmit={request}>
          <p className="muted">輸入註冊時的 Email，我們會寄送驗證碼。</p>
          <Field label="Email" required>
            {(id) => <input id={id} className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          {message ? <p className={`form-${message.tone === 'critical' ? 'error' : 'note'}`}>{message.text}</p> : null}
          <Button variant="primary" type="submit" loading={busy}>
            寄送驗證碼
          </Button>
        </form>
      ) : step === 2 ? (
        <form className="stack" onSubmit={confirm}>
          {message ? <p className={`form-${message.tone === 'critical' ? 'error' : 'note'}`}>{message.text}</p> : null}
          <Field label="驗證碼" required>
            {(id) => <input id={id} className="input" inputMode="numeric" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value)} />}
          </Field>
          <Field label="新密碼" required hint="至少 8 個字元">
            {(id) => <input id={id} className="input" type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          <div className="row">
            <Button variant="ghost" onClick={() => setStep(1)}>
              重新寄送
            </Button>
            <Button variant="primary" type="submit" loading={busy}>
              重設密碼
            </Button>
          </div>
        </form>
      ) : (
        <div className="stack">
          <p>密碼已重設，請使用新密碼登入。</p>
          <Button variant="primary" onClick={close}>
            回到登入
          </Button>
        </div>
      )}
    </Modal>
  );
}

export function LoginPage() {
  useDocumentTitle('登入');
  const [role, setRole] = useState('student');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.auth.login({ email: email.trim(), password, role });
      setSession(result);
      navigate('/', { replace: true });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthFrame title="登入" subtitle="選擇身分後以 Email 登入">
      <div className="segmented" role="radiogroup" aria-label="登入身分">
        {[
          ['student', '學生'],
          ['teacher', '教師'],
        ].map(([value, label]) => (
          <button key={value} type="button" role="radio" aria-checked={role === value} className={role === value ? 'active' : ''} onClick={() => setRole(value)}>
            {label}
          </button>
        ))}
      </div>
      <form className="stack" onSubmit={submit}>
        <Field label="Email" required>
          {(id) => <input id={id} className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label="密碼" required>
          {(id) => <input id={id} className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <Button variant="primary" type="submit" loading={busy} className="btn-block">
          登入
        </Button>
      </form>
      <div className="auth-links">
        <button type="button" className="link-btn" onClick={() => setForgot(true)}>
          忘記密碼？
        </button>
        {role === 'student' ? <Link to="/register">還沒有帳號？註冊</Link> : <span className="muted small">教師帳號由管理員建立</span>}
      </div>
      {DEMO ? (
        <div className="demo-box">
          <span className="muted small">開發模式示範帳號：</span>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setEmail(DEMO[role].email);
              setPassword(DEMO[role].password);
            }}
          >
            填入{role === 'student' ? '學生' : '教師'}帳號
          </button>
        </div>
      ) : null}
      <ForgotPasswordModal open={forgot} onClose={() => setForgot(false)} initialEmail={email} />
    </AuthFrame>
  );
}

export function RegisterPage() {
  useDocumentTitle('註冊');
  const [form, setForm] = useState({ name: '', email: '', password: '', confirm: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setError(null);
    if (form.password !== form.confirm) return setError('兩次輸入的密碼不一致');
    setBusy(true);
    try {
      const result = await api.auth.register({ name: form.name.trim(), email: form.email.trim(), password: form.password });
      setSession(result);
      navigate('/', { replace: true });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  return (
    <AuthFrame title="建立學生帳號" subtitle="註冊後由授課教師將你加入課程">
      <form className="stack" onSubmit={submit}>
        <Field label="姓名" required>
          {(id) => <input id={id} className="input" autoComplete="name" maxLength={50} required value={form.name} onChange={set('name')} />}
        </Field>
        <Field label="Email" required>
          {(id) => <input id={id} className="input" type="email" autoComplete="email" required value={form.email} onChange={set('email')} />}
        </Field>
        <Field label="密碼" required hint="至少 8 個字元">
          {(id) => <input id={id} className="input" type="password" autoComplete="new-password" minLength={8} required value={form.password} onChange={set('password')} />}
        </Field>
        <Field label="確認密碼" required>
          {(id) => <input id={id} className="input" type="password" autoComplete="new-password" required value={form.confirm} onChange={set('confirm')} />}
        </Field>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <Button variant="primary" type="submit" loading={busy} className="btn-block">
          註冊
        </Button>
      </form>
      <div className="auth-links">
        <Link to="/login">已有帳號？登入</Link>
      </div>
    </AuthFrame>
  );
}

export function AdminLoginPage() {
  useDocumentTitle('管理員登入');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.auth.adminLogin({ email: email.trim(), password });
      setSession(result);
      navigate('/admin', { replace: true });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthFrame title="管理員入口" subtitle="僅限系統管理員">
      <form className="stack" onSubmit={submit}>
        <Field label="Email" required>
          {(id) => <input id={id} className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label="密碼" required>
          {(id) => <input id={id} className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <Button variant="primary" type="submit" loading={busy} className="btn-block" icon="shield">
          登入管理後台
        </Button>
      </form>
      <div className="auth-links">
        <Link to="/login">學生／教師登入</Link>
        {DEMO ? (
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              setEmail(DEMO.admin.email);
              setPassword(DEMO.admin.password);
            }}
          >
            填入示範管理員
          </button>
        ) : null}
      </div>
    </AuthFrame>
  );
}
