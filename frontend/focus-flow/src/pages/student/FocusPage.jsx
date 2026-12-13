import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { Button, Card, ErrorBox, PageHeader, Spinner, StatTile } from '../../components/ui.jsx';

/** Why today counts as checked in (the first learning activity of the day). */
const REASONS = { focus: '完成一次專注', video: '看完一部影片', question: '問了 AI 一題' };

export function FocusPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [minutes, setMinutes] = useState(25);
  const [label, setLabel] = useState('');
  const [endAt, setEndAt] = useState(0);
  const [left, setLeft] = useState(0);

  const run = async (request) => {
    setBusy(true);
    setError(null);
    try {
      const next = await request();
      setData(next);
      setEndAt(next.active ? Date.now() + next.active.remainingSec * 1000 : 0);
      setLeft(next.active?.remainingSec ?? 0);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { run(api.focus.overview); }, []);

  useEffect(() => {
    if (!endAt) return undefined;
    const tick = () => {
      const sec = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      setLeft(sec);
      if (!sec) {
        clearInterval(timer);
        run(() => api.focus.finish(false));
      }
    };
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [endAt]);

  if (!data) return error ? <ErrorBox error={error} onRetry={() => run(api.focus.overview)} /> : <Spinner />;
  const clock = `${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')}`;
  // 最近 28 天（舊到新）
  const recent = Array.from({ length: 28 }, (_, i) => new Date(Date.parse(data.today) - (27 - i) * 86400000).toISOString().slice(0, 10));

  return (
    <>
      <PageHeader title="專注打卡" subtitle="今天也一起專心一下吧" />
      {error && <ErrorBox error={error} />}
      <div className="stats-grid">
        <StatTile icon="chart" label="今日專注" value={`${data.todayMinutes} 分鐘`} />
        <StatTile icon="book" label="連續打卡" value={`${data.streak} 天`} />
        <StatTile
          icon="chat"
          label="今日打卡"
          value={data.checkedIn ? '已完成' : '尚未打卡'}
          hint={data.checkedIn ? REASONS[data.checkInReason] || '今天有學習' : '看影片、問 AI 或專注都算'}
        />
      </div>
      <div className="grid-2 gap-lg focus-grid">
        <Card title="專注計時器">
          <div className="focus-timer">
            <div className="focus-clock" role="timer">{data.active ? clock : `${String(minutes || 0).padStart(2, '0')}:00`}</div>
            {data.active ? (
              <>
                <p className="muted">{data.active.label || '專注中'}</p>
                <Button loading={busy} onClick={() => run(() => api.focus.finish(Boolean(left)))}>{left ? '放棄這次' : '完成'}</Button>
              </>
            ) : (
              <>
                <div className="focus-row">
                  {[25, 50].map((m) => (
                    <Button key={m} variant={Number(minutes) === m ? 'primary' : 'secondary'} onClick={() => setMinutes(m)}>{m} 分鐘</Button>
                  ))}
                  <input className="input focus-minutes" type="number" min="1" max="120" value={minutes} aria-label="自訂分鐘" onChange={(e) => setMinutes(e.target.value)} />
                </div>
                <input className="input" value={label} maxLength={60} placeholder="這次要做什麼？" onChange={(e) => setLabel(e.target.value)} />
                <Button variant="primary" loading={busy} onClick={() => run(() => api.focus.start({ minutes: Number(minutes), label }))}>開始專注</Button>
              </>
            )}
          </div>
        </Card>
        <Card title="每日打卡" subtitle="最近 28 天">
          <div className="focus-days">
            {recent.map((day) => (
              <span key={day} title={day} className={data.days.includes(day) ? 'done' : ''}>{Number(day.slice(8))}</span>
            ))}
          </div>
          <p className={`focus-checkin${data.checkedIn ? ' done' : ''}`}>
            {data.checkedIn
              ? `今天已打卡 ✓（${REASONS[data.checkInReason] || '今天有學習'}）`
              : '今天還沒打卡：看完一部課程影片、問 AI 一題，或完成一次專注計時，就會自動打卡。'}
          </p>
          <label className="focus-nag muted small">
            <input type="checkbox" checked={data.nagEnabled} disabled={busy} onChange={(e) => run(() => api.focus.setNag(e.target.checked))} />
            晚上 6、9、11 點還沒打卡就情勒我（網站通知）
          </label>
        </Card>
      </div>
    </>
  );
}
