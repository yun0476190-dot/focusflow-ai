import { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle, useInterval } from '../../lib/hooks.js';
import { formatDateTime } from '../../lib/format.js';
import { Alert, Badge, Button, Card, CopyButton, ErrorBox, PageHeader, Spinner, useConfirm, useToast } from '../../components/ui.jsx';
import { Icon } from '../../components/Icons.jsx';
import { LineSimulator } from './LineSimulator.jsx';

/** Numbered step heading: orange while it is the next thing to do, green once done. */
function StepTitle({ n, state, children }) {
  return (
    <span className="step-title">
      <span className={`step-no ${state}`} aria-hidden="true">
        {state === 'done' ? <Icon name="check" size={13} /> : n}
      </span>
      <span>
        <span className="sr-only">第 {n} 步：</span>
        {children}
      </span>
    </span>
  );
}

function Countdown({ until, onExpire }) {
  const [now, setNow] = useState(Date.now());
  useInterval(() => setNow(Date.now()), 1000);
  const left = Math.max(0, Math.floor((new Date(until).getTime() - now) / 1000));
  useEffect(() => {
    if (left === 0) onExpire?.();
  }, [left, onExpire]);
  return (
    <span className={left < 60 ? 'text-warning' : 'muted'}>
      {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} 後失效
    </span>
  );
}

const COMMANDS = [
  ['直接輸入問題', '在目前課程中提問，回覆會附上影片時間點連結'],
  ['切換課程', '選擇要提問的課程'],
  ['額度', '查看今日剩餘提問次數'],
  ['說明', '顯示使用說明'],
];

export function LinePage({ user }) {
  useDocumentTitle('LINE 助教');
  const status = useAsync(() => api.line.status(), []);
  const courses = useAsync(() => api.courses.list(), []);
  const [courseId, setCourseId] = useState('');
  const [bind, setBind] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [outgoing, setOutgoing] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();
  const data = status.data;
  const wasBound = useRef(false);

  useEffect(() => {
    wasBound.current = Boolean(data?.bound);
  }, [data?.bound]);

  /** Status from polling or from a simulator reply; announces a new binding once. */
  const applyStatus = (next) => {
    if (!next) return;
    if (next.bound && !wasBound.current) {
      setBind(null);
      toast('LINE 綁定成功！');
    }
    wasBound.current = Boolean(next.bound);
    status.setData(next);
  };

  // While a bind code is outstanding, watch for the webhook to complete the binding.
  useInterval(
    async () => {
      const next = await api.line.status().catch(() => null);
      if (next?.bound) applyStatus(next);
    },
    bind && !data?.bound ? 4000 : null,
  );

  const sendToSimulator = (text) => setOutgoing({ id: Date.now(), text });

  const createToken = async () => {
    setBusy(true);
    setError(null);
    try {
      setBind(await api.line.bindToken(courseId || undefined));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const unbind = async () => {
    if (!(await confirm({ title: '解除 LINE 綁定', message: '解除後將無法在 LINE 提問與接收通知，確定解除？', danger: true, confirmText: '解除綁定' }))) return;
    try {
      await api.line.unbind();
      toast('已解除綁定');
      status.reload();
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  const changeCourse = async (id) => {
    try {
      await api.line.setActiveCourse(id);
      toast('已切換 LINE 提問課程');
      status.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
    }
  };

  if (status.loading) return <Spinner />;
  return (
    <>
      <PageHeader title="LINE 助教" subtitle="綁定後可在 LINE 直接詢問課程問題，提問次數與網站合併計算" />
      <ErrorBox error={status.error} onRetry={status.reload} />
      {data && !data.configured && data.simulator ? (
        <Alert tone="info">伺服器尚未設定 LINE Messaging API 金鑰，目前以下方的「LINE 模擬器」代替真正的 LINE：綁定、切換課程與提問流程都相同，提問次數照常計算。</Alert>
      ) : null}
      {data && !data.configured && !data.simulator ? (
        <Alert tone="warning">伺服器尚未設定 LINE Messaging API 金鑰，綁定碼仍可產生，但需完成設定後 LINE 才會回覆。</Alert>
      ) : null}
      {data?.bound ? (
        <div className="grid-2 gap-lg">
          <Card title="綁定狀態">
            <div className="stack">
              <div className="row">
                <Badge tone="good" label="已綁定" />
                {data.simulated ? <Badge tone="info" label="模擬 LINE" /> : null}
                <span className="muted small">綁定時間 {formatDateTime(data.lineBindAt)}</span>
              </div>
              <label className="field">
                <span>LINE 提問課程</span>
                <select className="input" value={data.activeCourse?.id || ''} onChange={(e) => e.target.value && changeCourse(e.target.value)}>
                  <option value="">尚未選擇</option>
                  {(courses.data || []).map((course) => (
                    <option key={course.id} value={course.id}>
                      {course.title}
                    </option>
                  ))}
                </select>
              </label>
              <div>
                <Button variant="danger" icon="x" onClick={unbind}>
                  解除綁定
                </Button>
              </div>
            </div>
          </Card>
          <Card title="LINE 指令">
            <dl className="commands">
              {COMMANDS.map(([cmd, desc]) => (
                <div key={cmd}>
                  <dt>{cmd}</dt>
                  <dd className="muted">{desc}</dd>
                </div>
              ))}
            </dl>
          </Card>
        </div>
      ) : (
        <div className="grid-2 gap-lg">
          <Card title={<StepTitle n={1} state={bind ? 'done' : 'on'}>產生綁定碼</StepTitle>}>
            <div className="stack">
              <p className="muted">選擇要在 LINE 上提問的課程（之後可在 LINE 輸入「切換課程」更換），再產生 10 分鐘內有效的一次性綁定碼。</p>
              <label className="field">
                <span>課程</span>
                <select className="input" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
                  <option value="">稍後在 LINE 中選擇</option>
                  {(courses.data || []).map((course) => (
                    <option key={course.id} value={course.id}>
                      {course.title}
                    </option>
                  ))}
                </select>
              </label>
              <ErrorBox error={error} />
              <div>
                <Button variant={bind ? 'secondary' : 'primary'} icon={bind ? 'refresh' : 'line'} loading={busy} onClick={createToken}>
                  {bind ? '重新產生綁定碼' : '產生綁定碼'}
                </Button>
              </div>
            </div>
          </Card>
          <Card title={<StepTitle n={2} state={bind ? 'on' : ''}>在 LINE 傳送綁定碼</StepTitle>}>
            {bind ? (
              <div className="bind">
                {bind.lineMessageUrl || bind.addFriendUrl ? (
                  <div className="qr">
                    <QRCodeSVG value={bind.lineMessageUrl || bind.addFriendUrl} size={176} marginSize={2} bgColor="#ffffff" fgColor="#1a1416" />
                    <span className="muted small">{bind.lineMessageUrl ? '手機掃描後會開啟 LINE 並帶入綁定訊息' : '掃描加入 LINE 助教好友'}</span>
                  </div>
                ) : null}
                <div className="stack">
                  {data?.simulator ? (
                    <div>
                      <Button variant="primary" icon="send" onClick={() => sendToSimulator(bind.bindMessage)}>
                        傳送到 LINE 模擬器
                      </Button>
                    </div>
                  ) : null}
                  {bind.lineMessageUrl ? (
                    <a className="btn btn-primary" href={bind.lineMessageUrl} target="_blank" rel="noreferrer">
                      在 LINE 開啟並傳送
                    </a>
                  ) : null}
                  <div>
                    <span className="muted small">{bind.lineMessageUrl ? '或' : '請'}手動傳送以下訊息給 LINE 助教{bind.botBasicId ? `（${bind.botBasicId}）` : ''}：</span>
                    <code className="bind-code">{bind.bindMessage}</code>
                  </div>
                  <div className="row">
                    <CopyButton text={bind.bindMessage} label="複製綁定訊息" />
                    <Countdown until={bind.expiresAt} onExpire={() => setBind(null)} />
                  </div>
                  <p className="muted small">完成後此頁會自動更新。</p>
                </div>
              </div>
            ) : (
              <div className="step-placeholder">
                <Icon name="line" size={28} />
                <p>{data?.simulator ? '產生綁定碼後，可一鍵傳送到下方的 LINE 模擬器完成綁定。' : '產生綁定碼後，這裡會顯示 QR Code 與要傳送的訊息。'}</p>
              </div>
            )}
          </Card>
        </div>
      )}
      {data?.simulator ? (
        <Card title="LINE 模擬器" subtitle="與真正的 LINE 助教使用同一套對話邏輯；設定 LINE 金鑰後此區會自動隱藏">
          <LineSimulator storageKey={`focusflow:line-sim:${user?.id || 'me'}`} bound={data.bound} outgoing={outgoing} onStatus={applyStatus} />
        </Card>
      ) : null}
    </>
  );
}
