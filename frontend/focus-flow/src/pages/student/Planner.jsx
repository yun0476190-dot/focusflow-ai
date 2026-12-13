import { useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle } from '../../lib/hooks.js';
import { addMonths, dayLabel, monthGrid, monthLabel, taipeiToday, WEEKDAYS, addDays } from '../../lib/calendar.js';
import { Link } from '../../lib/router.jsx';
import { Button, Card, Empty, ErrorBox, Field, Meter, Modal, PageHeader, Spinner, useConfirm, useToast } from '../../components/ui.jsx';
import { Icon } from '../../components/Icons.jsx';

/** Done / total of each day, derived from the loaded goals so a tick updates the calendar at once. */
export function summarizeDays(items) {
  const days = {};
  for (const goal of items) {
    const day = (days[goal.date] ||= { total: 0, done: 0 });
    day.total += 1;
    if (goal.isDone) day.done += 1;
  }
  return days;
}

function GoalModal({ open, date, goal, onClose, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState({ title: '', content: '', startTime: '', courseId: '', videoId: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const courses = useAsync(() => api.courses.list(), [], { skip: !open });
  const videos = useAsync(() => api.courses.videos(form.courseId), [form.courseId], { skip: !open || !form.courseId });

  useEffect(() => {
    if (!open) return;
    setError(null);
    setForm({
      title: goal?.title || '',
      content: goal?.content || '',
      startTime: goal?.startTime || '',
      courseId: goal?.courseId || '',
      videoId: goal?.videoId || '',
      note: goal?.note || '',
    });
  }, [open, goal]);

  const set = (key) => (event) => setForm((f) => ({ ...f, [key]: event.target.value, ...(key === 'courseId' ? { videoId: '' } : {}) }));
  const videoList = (videos.data || []).filter((v) => v.processing?.status === 'completed');

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      title: form.title,
      content: form.content,
      note: form.note,
      startTime: form.startTime || null,
      courseId: form.courseId || null,
      videoId: form.videoId || null,
    };
    try {
      const saved = goal ? await api.studyGoals.update(goal.id, body) : await api.studyGoals.create({ ...body, date });
      toast(goal ? '已更新目標' : '已新增目標');
      onSaved(saved);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={goal ? '編輯學習目標' : `新增學習目標 · ${date ? dayLabel(date) : ''}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" type="submit" form="goal-form" loading={busy} disabled={!form.title.trim()}>
            儲存
          </Button>
        </>
      }
    >
      <form id="goal-form" className="stack" onSubmit={submit}>
        {error ? <div className="field-msg" role="alert">{error}</div> : null}
        <Field label="目標" required>
          {(id) => <input id={id} className="input" maxLength={100} value={form.title} onChange={set('title')} placeholder="例如：複習第 2 講的 3NF" />}
        </Field>
        <Field label="要學的範圍或內容" hint="可以寫章節、頁數、影片時間或任何你想提醒自己的細節">
          {(id) => <textarea id={id} className="input" rows={3} maxLength={500} value={form.content} onChange={set('content')} placeholder="例如：第 2 講 03:10–18:40，重做課後習題 1–3" />}
        </Field>
        <div className="grid-2">
          <Field label="預計時間（選填）">{(id) => <input id={id} type="time" className="input" value={form.startTime} onChange={set('startTime')} />}</Field>
          <Field label="連結課程（選填）">
            {(id) => (
              <select id={id} className="input" value={form.courseId} onChange={set('courseId')}>
                <option value="">不連結</option>
                {(courses.data || []).map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        {form.courseId ? (
          <Field label="連結影片（選填）">
            {(id) => (
              <select id={id} className="input" value={form.videoId} onChange={set('videoId')} disabled={videos.loading}>
                <option value="">整門課</option>
                {videoList.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title}
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : null}
      </form>
    </Modal>
  );
}

function GoalItem({ goal, courseTitles, onToggle, onEdit, onDelete, onNote }) {
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState(goal.note);
  useEffect(() => setNote(goal.note), [goal.note]);
  const link = goal.courseId ? `/courses/${goal.courseId}${goal.videoId ? `?video=${goal.videoId}` : ''}` : null;
  return (
    <li className={`goal${goal.isDone ? ' goal-done' : ''}`}>
      <label className="goal-check">
        <input type="checkbox" checked={goal.isDone} onChange={(event) => onToggle(goal, event.target.checked)} aria-label={`${goal.title}：完成`} />
      </label>
      <div className="goal-main">
        <div className="goal-title">
          {goal.startTime ? <span className="goal-time">{goal.startTime}</span> : null}
          <strong>{goal.title}</strong>
        </div>
        {goal.content ? <p className="goal-content">{goal.content}</p> : null}
        {link ? (
          <Link to={link} className="link small">
            <Icon name="play" size={12} /> {courseTitles[goal.courseId] || '前往課程'}
          </Link>
        ) : null}
        {noting ? (
          <div className="goal-note-edit">
            <textarea className="input" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="學完之後的心得、疑問或待辦…" aria-label="註解" />
            <div className="row">
              <Button
                size="sm"
                variant="primary"
                onClick={async () => {
                  await onNote(goal, note);
                  setNoting(false);
                }}
              >
                儲存註解
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setNoting(false)}>
                取消
              </Button>
            </div>
          </div>
        ) : goal.note ? (
          <p className="goal-note">
            <Icon name="edit" size={12} /> {goal.note}
          </p>
        ) : null}
      </div>
      <div className="goal-actions">
        <Button size="sm" variant="ghost" icon="edit" onClick={() => setNoting((v) => !v)} aria-label="寫註解" title="寫註解" />
        <Button size="sm" variant="ghost" icon="list" onClick={() => onEdit(goal)} aria-label="編輯目標" title="編輯目標" />
        <Button size="sm" variant="ghost" icon="trash" onClick={() => onDelete(goal)} aria-label="刪除目標" title="刪除目標" />
      </div>
    </li>
  );
}

export function Planner() {
  useDocumentTitle('學習計畫');
  const toast = useToast();
  const confirm = useConfirm();
  const [today, setToday] = useState(taipeiToday);
  const [month, setMonth] = useState(() => taipeiToday().slice(0, 7));
  const [selected, setSelected] = useState(taipeiToday);
  const [editing, setEditing] = useState(null); // { goal } | { goal: null }
  const weeks = useMemo(() => monthGrid(month), [month]);
  const from = weeks[0][0].date;
  const to = weeks[weeks.length - 1][6].date;
  const goals = useAsync(() => api.studyGoals.list({ from, to }), [from, to]);
  const courses = useAsync(() => api.courses.list(), []);
  const courseTitles = useMemo(() => Object.fromEntries((courses.data || []).map((c) => [c.id, c.title])), [courses.data]);

  useEffect(() => {
    if (goals.data?.today) setToday(goals.data.today);
  }, [goals.data?.today]);

  const items = goals.data?.items || [];
  const days = useMemo(() => summarizeDays(items), [items]);
  const dayItems = items.filter((g) => g.date === selected);
  const dayStat = days[selected] || { total: 0, done: 0 };
  const openCount = dayStat.total - dayStat.done;

  const patchLocal = (id, changes) => goals.setData((d) => ({ ...d, items: d.items.map((g) => (g.id === id ? { ...g, ...changes } : g)) }));

  const toggle = async (goal, isDone) => {
    patchLocal(goal.id, { isDone });
    try {
      patchLocal(goal.id, await api.studyGoals.update(goal.id, { isDone }));
    } catch (e) {
      patchLocal(goal.id, { isDone: goal.isDone });
      toast(e.message, 'critical');
    }
  };
  const saveNote = async (goal, note) => {
    try {
      patchLocal(goal.id, await api.studyGoals.update(goal.id, { note }));
    } catch (e) {
      toast(e.message, 'critical');
    }
  };
  const remove = async (goal) => {
    if (!(await confirm({ title: '刪除學習目標', message: `確定要刪除「${goal.title}」嗎？`, confirmText: '刪除', danger: true }))) return;
    try {
      await api.studyGoals.remove(goal.id);
      goals.setData((d) => ({ ...d, items: d.items.filter((g) => g.id !== goal.id) }));
    } catch (e) {
      toast(e.message, 'critical');
    }
  };
  const carryOver = async () => {
    try {
      const result = await api.studyGoals.carryOver(selected, addDays(selected, 1));
      toast(`已把 ${result.moved} 個未完成的目標移到 ${dayLabel(result.to)}`);
      goals.reload({ silent: true });
    } catch (e) {
      toast(e.message, 'critical');
    }
  };
  const saved = () => {
    setEditing(null);
    goals.reload({ silent: true });
  };
  const goToday = () => {
    setMonth(today.slice(0, 7));
    setSelected(today);
  };

  return (
    <>
      <PageHeader title="學習計畫" subtitle="安排每天要學的內容，學完打勾、寫下心得" actions={<Button icon="calendar" onClick={goToday}>回到今天</Button>} />
      <ErrorBox error={goals.error} onRetry={goals.reload} />
      <div className="planner">
        <Card className="planner-calendar">
          <div className="row spread planner-nav">
            <Button variant="ghost" onClick={() => setMonth(addMonths(month, -1))} aria-label="上個月">
              ‹
            </Button>
            <h2 className="card-title" aria-live="polite">
              {monthLabel(month)}
            </h2>
            <Button variant="ghost" onClick={() => setMonth(addMonths(month, 1))} aria-label="下個月">
              ›
            </Button>
          </div>
          <div className="cal" role="grid" aria-label={monthLabel(month)}>
            <div className="cal-row cal-head" role="row">
              {WEEKDAYS.map((w) => (
                <span key={w} role="columnheader">
                  {w}
                </span>
              ))}
            </div>
            {weeks.map((week) => (
              <div className="cal-row" role="row" key={week[0].date}>
                {week.map(({ date, inMonth }) => {
                  const stat = days[date];
                  const all = stat && stat.total > 0 && stat.done === stat.total;
                  const cls = ['cal-day', inMonth ? '' : 'cal-out', date === today ? 'cal-today' : '', date === selected ? 'cal-selected' : '', all ? 'cal-complete' : ''].filter(Boolean).join(' ');
                  return (
                    <button
                      type="button"
                      key={date}
                      role="gridcell"
                      className={cls}
                      aria-selected={date === selected}
                      aria-label={`${dayLabel(date)}${stat ? `，${stat.done}/${stat.total} 完成` : '，沒有目標'}${date === today ? '，今天' : ''}`}
                      onClick={() => setSelected(date)}
                    >
                      <span className="cal-num">{Number(date.slice(8, 10))}</span>
                      {stat ? (
                        <span className="cal-count">
                          {all ? <Icon name="check" size={12} /> : null}
                          {stat.done}/{stat.total}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </Card>

        <Card
          className="planner-day"
          title={dayLabel(selected)}
          subtitle={selected === today ? '今天' : selected < today ? '過去的日子' : '之後的日子'}
          actions={
            <Button variant="primary" icon="plus" onClick={() => setEditing({ goal: null })}>
              新增目標
            </Button>
          }
        >
          {goals.loading && !goals.data ? (
            <Spinner />
          ) : dayItems.length === 0 ? (
            <Empty icon="calendar" title="這天還沒有目標">
              點「新增目標」，安排這天想學的範圍或內容。
            </Empty>
          ) : (
            <>
              <Meter value={dayStat.done} max={dayStat.total} label={`${dayLabel(selected)} 完成進度`} />
              <p className="muted small">
                已完成 {dayStat.done} / {dayStat.total}
              </p>
              <ul className="goal-list">
                {dayItems.map((goal) => (
                  <GoalItem key={goal.id} goal={goal} courseTitles={courseTitles} onToggle={toggle} onEdit={(g) => setEditing({ goal: g })} onDelete={remove} onNote={saveNote} />
                ))}
              </ul>
              {openCount > 0 && selected <= today ? (
                <Button size="sm" icon="refresh" onClick={carryOver}>
                  把 {openCount} 個未完成的移到隔天
                </Button>
              ) : null}
            </>
          )}
        </Card>
      </div>
      <GoalModal open={Boolean(editing)} date={selected} goal={editing?.goal || null} onClose={() => setEditing(null)} onSaved={saved} />
    </>
  );
}
