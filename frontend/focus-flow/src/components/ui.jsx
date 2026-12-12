import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icons.jsx';
import { statusTone } from '../lib/format.js';

export function Button({ variant = 'secondary', size, icon, loading = false, children, className = '', disabled, type = 'button', ...rest }) {
  return (
    <button
      type={type}
      className={`btn btn-${variant}${size ? ` btn-${size}` : ''}${!children ? ' btn-icon' : ''} ${className}`}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className="spinner spinner-sm" aria-hidden="true" /> : icon ? <Icon name={icon} size={size === 'sm' ? 15 : 17} /> : null}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

export function Spinner({ label = '載入中…' }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorBox({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="alert alert-critical" role="alert">
      <Icon name="alert" />
      <div className="alert-body">
        <strong>{error.message || '發生錯誤'}</strong>
        {error.code && error.code !== 'UNKNOWN_ERROR' ? <span className="muted small"> （{error.code}）</span> : null}
      </div>
      {onRetry ? (
        <Button size="sm" variant="ghost" icon="refresh" onClick={() => onRetry()}>
          重試
        </Button>
      ) : null}
    </div>
  );
}

export function Alert({ tone = 'info', children, icon }) {
  const iconName = icon || (tone === 'critical' || tone === 'warning' ? 'alert' : tone === 'good' ? 'check' : 'info');
  return (
    <div className={`alert alert-${tone}`} role={tone === 'critical' ? 'alert' : 'status'}>
      <Icon name={iconName} />
      <div className="alert-body">{children}</div>
    </div>
  );
}

export function Empty({ icon = 'info', title, children, action }) {
  return (
    <div className="empty">
      <Icon name={icon} size={28} />
      <strong>{title}</strong>
      {children ? <p className="muted">{children}</p> : null}
      {action}
    </div>
  );
}

/** Status pill: a dot + text label, so state never relies on color alone. */
export function Badge({ status, label, tone }) {
  const t = tone || statusTone(status);
  return (
    <span className={`badge badge-${t}`}>
      <span className="badge-dot" aria-hidden="true" />
      {label ?? status}
    </span>
  );
}

export function Card({ title, actions, children, className = '', subtitle }) {
  return (
    <section className={`card ${className}`}>
      {title || actions ? (
        <header className="card-head">
          <div>
            {title ? <h2 className="card-title">{title}</h2> : null}
            {subtitle ? <p className="muted small">{subtitle}</p> : null}
          </div>
          {actions ? <div className="card-actions">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions, back }) {
  return (
    <header className="page-head">
      <div>
        {back}
        <h1>{title}</h1>
        {subtitle ? <p className="muted">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-actions">{actions}</div> : null}
    </header>
  );
}

export function StatTile({ label, value, hint, icon }) {
  return (
    <div className="stat">
      <div className="stat-label">
        {icon ? <Icon name={icon} size={15} /> : null}
        {label}
      </div>
      <div className="stat-value">{value ?? '—'}</div>
      {hint ? <div className="stat-hint">{hint}</div> : null}
    </div>
  );
}

/** Progress meter: the number is always printed, the bar only reinforces it. */
export function Meter({ value, max = 100, label }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, Math.round((Number(value) / max) * 100))) : 0;
  return (
    <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={Number(value) || 0} aria-label={label}>
      <div className="meter-track">
        <div className="meter-fill" style={{ width: `${pct}%` }} />
      </div>
      <span className="meter-text">{pct}%</span>
    </div>
  );
}

export function Field({ label, hint, error, children, required }) {
  const id = useId();
  const child = typeof children === 'function' ? children(id) : children;
  return (
    <div className={`field${error ? ' field-error' : ''}`}>
      {label ? (
        <label htmlFor={id}>
          {label}
          {required ? <span className="req" aria-hidden="true"> *</span> : null}
        </label>
      ) : null}
      {child}
      {error ? <div className="field-msg">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
    </div>
  );
}

export function Modal({ open, title, onClose, children, footer, wide = false }) {
  const panel = useRef(null);
  // Callers pass inline handlers (a new function on every keystroke). The open/focus effect
  // must run only when `open` changes, or each re-render would move focus back to the first
  // field and break typing (and Chinese IME composition) in the dialog.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    const onKey = (event) => {
      if (event.key === 'Escape') onCloseRef.current?.();
    };
    document.addEventListener('keydown', onKey);
    const focusable = panel.current?.querySelector('input, textarea, select, button:not(.modal-close)');
    (focusable || panel.current)?.focus();
    document.body.classList.add('modal-open');
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
      previous?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  // Rendered into <body>: an ancestor with backdrop-filter/transform (the sticky topbar
  // hosting the issue-report and broadcast buttons) would otherwise become the containing
  // block of the fixed backdrop and squeeze it to the bar's 60px height.
  return createPortal(
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose?.()}>
      <div className={`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={panel} tabIndex={-1}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="modal-close btn btn-ghost btn-icon" onClick={onClose} aria-label="關閉">
            <Icon name="x" />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer ? <footer className="modal-foot">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}

const ConfirmContext = createContext(null);
const ToastContext = createContext(null);

/** Provides toast() and confirm() to the whole app. */
export function FeedbackProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [dialog, setDialog] = useState(null);
  const counter = useRef(0);

  const toast = useCallback((message, tone = 'good') => {
    const id = ++counter.current;
    setToasts((list) => [...list.slice(-3), { id, message, tone }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), tone === 'critical' ? 6500 : 3500);
  }, []);

  const confirm = useCallback(
    (options) =>
      new Promise((resolve) => {
        setDialog({ ...options, resolve });
      }),
    [],
  );

  const close = (value) => {
    dialog?.resolve(value);
    setDialog(null);
  };

  return (
    <ToastContext.Provider value={toast}>
      <ConfirmContext.Provider value={confirm}>
        {children}
        <div className="toasts" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast toast-${t.tone}`}>
              <Icon name={t.tone === 'critical' ? 'alert' : t.tone === 'good' ? 'check' : 'info'} />
              <span>{t.message}</span>
            </div>
          ))}
        </div>
        <Modal
          open={Boolean(dialog)}
          title={dialog?.title || '請確認'}
          onClose={() => close(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => close(false)}>
                取消
              </Button>
              <Button variant={dialog?.danger ? 'danger' : 'primary'} onClick={() => close(true)}>
                {dialog?.confirmText || '確定'}
              </Button>
            </>
          }
        >
          <p>{dialog?.message}</p>
        </Modal>
      </ConfirmContext.Provider>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

export function useConfirm() {
  return useContext(ConfirmContext);
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((tab) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          aria-selected={value === tab.value}
          className={`tab${value === tab.value ? ' tab-active' : ''}`}
          onClick={() => onChange(tab.value)}
        >
          {tab.icon ? <Icon name={tab.icon} size={16} /> : null}
          {tab.label}
          {tab.count !== undefined && tab.count !== null ? <span className="tab-count">{tab.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Avatar({ name, src, size = 34 }) {
  const initial = (name || '?').trim().slice(0, 1).toUpperCase();
  return src ? (
    <img className="avatar" src={src} alt="" width={size} height={size} />
  ) : (
    <span className="avatar avatar-initial" style={{ width: size, height: size, fontSize: size * 0.42 }} aria-hidden="true">
      {initial}
    </span>
  );
}

export function CopyButton({ text, label = '複製' }) {
  const toast = useToast();
  return (
    <Button
      size="sm"
      icon="copy"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast('已複製');
        } catch {
          toast('無法存取剪貼簿，請手動選取複製', 'critical');
        }
      }}
    >
      {label}
    </Button>
  );
}
