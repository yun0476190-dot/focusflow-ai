import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync, usePublicConfig } from '../../lib/hooks.js';
import { formatDateTime, formatRelative, formatSeconds, parseClock } from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Alert, Badge, Button, Card, Empty, ErrorBox, Field, Modal, Spinner, useConfirm, useToast } from '../../components/ui.jsx';

const LETTERS = 'ABCDEF';
const MAX_QUESTIONS = 30;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;

const STATUS = {
  draft: { tone: 'warning', label: '草稿' },
  published: { tone: 'good', label: '發布中' },
  closed: { tone: 'neutral', label: '已關閉' },
};

let keySeed = 0;
const nextKey = () => `k${(keySeed += 1)}`;

function blankQuestion(videoId = '') {
  return { key: nextKey(), id: null, prompt: '', options: ['', '', '', ''], answerIndex: 0, explanation: '', videoId, start: '' };
}

/** A quiz from the API -> the editor's form state (times as "mm:ss" text). */
export function toDraft(quiz) {
  return {
    title: quiz.title || '',
    videoId: quiz.videoId || '',
    questions: (quiz.questions || []).map((q) => ({
      key: nextKey(),
      id: q.id || null,
      prompt: q.prompt || '',
      options: [...(q.options || [])],
      answerIndex: q.answerIndex ?? 0,
      explanation: q.explanation || '',
      videoId: q.videoId || '',
      start: q.videoId && q.startSec !== null && q.startSec !== undefined ? formatSeconds(q.startSec) : '',
    })),
  };
}

/** The first problem that would stop the server accepting the draft, in the same words; null if none. */
export function checkDraft(draft) {
  if (!draft.title.trim()) return '請輸入測驗名稱';
  if (draft.questions.length > MAX_QUESTIONS) return `一份測驗最多 ${MAX_QUESTIONS} 題`;
  for (const [index, q] of draft.questions.entries()) {
    const label = `第 ${index + 1} 題`;
    if (!q.prompt.trim()) return `${label}需要題目`;
    const options = q.options.map((o) => o.trim());
    if (options.length < MIN_OPTIONS) return `${label}至少要有 ${MIN_OPTIONS} 個選項`;
    if (options.some((o) => !o)) return `${label}有空白的選項`;
    if (new Set(options).size !== options.length) return `${label}有重複的選項`;
    if (!(q.answerIndex >= 0 && q.answerIndex < options.length)) return `${label}需要選出正確答案`;
    if (q.videoId && q.start.trim() && parseClock(q.start) === null) return `${label}的影片時間格式不正確（例如 05:30）`;
  }
  return null;
}

/** The editor's form state -> the PATCH body. */
export function toPayload(draft) {
  return {
    title: draft.title.trim(),
    videoId: draft.videoId || null,
    questions: draft.questions.map((q) => ({
      ...(q.id ? { id: q.id } : {}),
      prompt: q.prompt.trim(),
      options: q.options.map((o) => o.trim()),
      answerIndex: q.answerIndex,
      explanation: q.explanation.trim(),
      videoId: q.videoId || null,
      startSec: q.videoId && q.start.trim() ? parseClock(q.start) : null,
    })),
  };
}

function QuestionEditor({ question, index, count, videos, locked, onChange, onMove, onRemove }) {
  const set = (patch) => onChange({ ...question, ...patch });
  const setOption = (i, text) => set({ options: question.options.map((o, j) => (j === i ? text : o)) });
  const removeOption = (i) => {
    const options = question.options.filter((_, j) => j !== i);
    const answerIndex = question.answerIndex === i ? 0 : question.answerIndex > i ? question.answerIndex - 1 : question.answerIndex;
    set({ options, answerIndex });
  };
  return (
    <fieldset className="qe-question" disabled={locked}>
      <legend className="sr-only">第 {index + 1} 題</legend>
      <div className="qe-question-head">
        <strong>第 {index + 1} 題</strong>
        {!locked ? (
          <div className="row">
            <Button size="sm" variant="ghost" icon="chevronUp" disabled={index === 0} onClick={() => onMove(-1)} aria-label="上移" title="上移" />
            <Button size="sm" variant="ghost" icon="chevronDown" disabled={index === count - 1} onClick={() => onMove(1)} aria-label="下移" title="下移" />
            <Button size="sm" variant="ghost" icon="trash" onClick={onRemove} aria-label={`刪除第 ${index + 1} 題`} title="刪除這題" />
          </div>
        ) : null}
      </div>
      <textarea className="input" rows={2} value={question.prompt} onChange={(e) => set({ prompt: e.target.value })} placeholder="題目" aria-label={`第 ${index + 1} 題題目`} maxLength={500} />
      <div className="qe-options" role="radiogroup" aria-label={`第 ${index + 1} 題的選項（選取的是正確答案）`}>
        {question.options.map((option, i) => (
          <div key={i} className={`qe-option${question.answerIndex === i ? ' correct' : ''}`}>
            <label className="qe-answer" title="設為正確答案">
              <input type="radio" name={`answer-${question.key}`} checked={question.answerIndex === i} onChange={() => set({ answerIndex: i })} />
              <span className="quiz-letter">{LETTERS[i]}</span>
            </label>
            <input className="input" value={option} onChange={(e) => setOption(i, e.target.value)} placeholder={`選項 ${LETTERS[i]}`} aria-label={`選項 ${LETTERS[i]}`} maxLength={200} />
            {question.options.length > MIN_OPTIONS && !locked ? (
              <Button size="sm" variant="ghost" icon="x" onClick={() => removeOption(i)} aria-label={`刪除選項 ${LETTERS[i]}`} title="刪除選項" />
            ) : null}
          </div>
        ))}
        {question.options.length < MAX_OPTIONS && !locked ? (
          <button type="button" className="link-btn small" onClick={() => set({ options: [...question.options, ''] })}>
            ＋ 新增選項
          </button>
        ) : null}
      </div>
      <textarea
        className="input"
        rows={2}
        value={question.explanation}
        onChange={(e) => set({ explanation: e.target.value })}
        placeholder="解析（交卷後顯示，可留白）"
        aria-label={`第 ${index + 1} 題解析`}
        maxLength={1000}
      />
      <div className="qe-source">
        <span className="muted small">講解位置</span>
        <select className="input" value={question.videoId} onChange={(e) => set({ videoId: e.target.value })} aria-label={`第 ${index + 1} 題對應的影片`}>
          <option value="">（不指定）</option>
          {videos.map((v) => (
            <option key={v.id} value={v.id}>
              {v.title}
            </option>
          ))}
        </select>
        {question.videoId ? (
          <input className="input qe-time" value={question.start} onChange={(e) => set({ start: e.target.value })} placeholder="05:30" aria-label={`第 ${index + 1} 題的影片時間`} />
        ) : null}
      </div>
    </fieldset>
  );
}

function QuizEditor({ quizId, videos, locked, onClose, onSaved }) {
  const quiz = useAsync(() => (quizId ? api.quizzes.get(quizId) : Promise.resolve(null)), [quizId]);
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const bottom = useRef(null);

  useEffect(() => {
    setDraft(quiz.data ? toDraft(quiz.data) : null);
    setError(null);
  }, [quiz.data]);

  const setQuestion = (index, next) => setDraft((d) => ({ ...d, questions: d.questions.map((q, i) => (i === index ? next : q)) }));
  const move = (index, step) =>
    setDraft((d) => {
      const questions = [...d.questions];
      const [item] = questions.splice(index, 1);
      questions.splice(index + step, 0, item);
      return { ...d, questions };
    });
  const add = () => {
    setDraft((d) => ({ ...d, questions: [...d.questions, blankQuestion(d.videoId)] }));
    setTimeout(() => bottom.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }), 0);
  };

  const save = async () => {
    const problem = checkDraft(draft);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const body = toPayload(draft);
      // With answers on record only the name and video can change (the server refuses new questions).
      await api.quizzes.update(quizId, locked ? { title: body.title, videoId: body.videoId } : body);
      onSaved();
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={Boolean(quizId)}
      title="編輯測驗"
      onClose={onClose}
      wide
      footer={
        draft ? (
          <>
            <span className={`grow small ${error ? 'text-critical' : 'muted'}`} role={error ? 'alert' : undefined}>
              {error || `${draft.questions.length} 題`}
            </span>
            <Button variant="ghost" onClick={onClose} disabled={saving}>
              取消
            </Button>
            <Button variant="primary" onClick={save} loading={saving}>
              儲存
            </Button>
          </>
        ) : null
      }
    >
      {quiz.loading ? (
        <Spinner />
      ) : quiz.error ? (
        <ErrorBox error={quiz.error} onRetry={quiz.reload} />
      ) : draft ? (
        <div className="stack quiz-editor">
          {locked ? <Alert tone="info">已經有學生作答，題目不能再修改（分數才能互相比較），只能改名稱。需要改題目時，可以關閉這份測驗後另外建立。</Alert> : null}
          {quiz.data?.source === 'ai' && !locked ? <Alert tone="info">題目由 AI 依逐字稿產生，發布前請逐題確認答案與解析。</Alert> : null}
          <div className="grid-2">
            <Field label="測驗名稱" required>
              {(id) => <input id={id} className="input" value={draft.title} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} maxLength={120} />}
            </Field>
            <Field label="對應的影片" hint="學生看這支影片時，下方會提示有測驗可做">
              {(id) => (
                <select id={id} className="input" value={draft.videoId} onChange={(e) => setDraft((d) => ({ ...d, videoId: e.target.value }))}>
                  <option value="">（整門課，不指定）</option>
                  {videos.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.title}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          {draft.questions.length ? (
            draft.questions.map((question, index) => (
              <QuestionEditor
                key={question.key}
                question={question}
                index={index}
                count={draft.questions.length}
                videos={videos}
                locked={locked}
                onChange={(next) => setQuestion(index, next)}
                onMove={(step) => move(index, step)}
                onRemove={() => setDraft((d) => ({ ...d, questions: d.questions.filter((_, i) => i !== index) }))}
              />
            ))
          ) : (
            <p className="muted">還沒有題目。</p>
          )}
          <div ref={bottom}>
            {!locked && draft.questions.length < MAX_QUESTIONS ? (
              <Button icon="plus" onClick={add}>
                新增題目
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

function QuizResults({ quizId, onClose }) {
  const results = useAsync(() => (quizId ? api.quizzes.results(quizId) : Promise.resolve(null)), [quizId]);
  const data = results.data;
  return (
    <Modal open={Boolean(quizId)} title={data ? `作答結果：${data.quiz.title}` : '作答結果'} onClose={onClose} wide>
      {results.loading ? (
        <Spinner />
      ) : results.error ? (
        <ErrorBox error={results.error} onRetry={results.reload} />
      ) : data ? (
        <div className="stack">
          <div className="quiz-stats">
            <div>
              <span className="muted small">作答人數</span>
              <strong>
                {data.summary.studentCount} / {data.summary.enrolledCount}
              </strong>
            </div>
            <div>
              <span className="muted small">第一次作答平均</span>
              <strong>{data.summary.averageFirstPercent === null ? '—' : `${data.summary.averageFirstPercent} 分`}</strong>
            </div>
            <div>
              <span className="muted small">總作答次數</span>
              <strong>{data.summary.attemptCount}</strong>
            </div>
          </div>
          {!data.summary.studentCount ? (
            <Empty icon="quiz" title="還沒有學生作答" />
          ) : (
            <>
              <h3 className="section-title">各題答對率（以第一次作答計）</h3>
              <ol className="quiz-result-list">
                {data.questions.map((q, index) => (
                  <li key={q.id} className={q.correctRate !== null && q.correctRate < 50 ? 'hard' : ''}>
                    <div className="quiz-result-head">
                      <span className="grow">
                        {index + 1}. {q.prompt}
                      </span>
                      <strong>{q.correctRate === null ? '—' : `${q.correctRate}%`}</strong>
                    </div>
                    <ul className="choice-bars">
                      {q.options.map((option, i) => {
                        const share = q.answered ? Math.round((q.choiceCounts[i] / q.answered) * 100) : 0;
                        return (
                          <li key={i} className={i === q.answerIndex ? 'right' : ''}>
                            <span className="choice-label">
                              {LETTERS[i]}. {option}
                              {i === q.answerIndex ? <span className="sr-only">（正確答案）</span> : null}
                            </span>
                            <span className="meter-track" aria-hidden="true">
                              <span className="meter-fill" style={{ width: `${share}%` }} />
                            </span>
                            <span className="small muted choice-count">{q.choiceCounts[i]} 人</span>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ))}
              </ol>
              <h3 className="section-title">學生成績</h3>
              <div className="table-wrap">
                <table className="table table-stack">
                  <thead>
                    <tr>
                      <th>學生</th>
                      <th>第一次</th>
                      <th>最高</th>
                      <th>次數</th>
                      <th>最後作答</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.students.map((row) => (
                      <tr key={row.student.id}>
                        <td className="stack-primary">
                          <strong>{row.student.name}</strong>
                          {row.student.email ? <div className="muted small">{row.student.email}</div> : null}
                        </td>
                        <td data-label="第一次">
                          {row.firstScore} / {row.total}
                        </td>
                        <td data-label="最高">
                          {row.bestScore} / {row.total}
                        </td>
                        <td data-label="次數">{row.attempts}</td>
                        <td className="muted" data-label="最後作答" title={formatDateTime(row.lastAt)}>
                          {formatRelative(row.lastAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      ) : null}
    </Modal>
  );
}

/**
 * Course page "測驗" tab: the AI drafts questions from a lecture's transcript, the teacher
 * checks and edits them, publishes (students are notified), and reads the results.
 */
export function QuizzesTab({ courseId, course, videos }) {
  const quizzes = useAsync(() => api.quizzes.list(courseId), [courseId]);
  const config = usePublicConfig();
  const ready = videos.filter((v) => v.processing?.status === 'completed');
  const [videoId, setVideoId] = useState('');
  const [count, setCount] = useState(5);
  const [generating, setGenerating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(null);
  const [resultsOf, setResultsOf] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();
  // Unknown (config not loaded) counts as available: the server answers with a clear error anyway.
  const aiAvailable = !config?.answerProvider || ['gemini', 'openai'].includes(config.answerProvider);
  const chosen = videoId || ready[0]?.id || '';
  const refresh = () => quizzes.reload({ silent: true });

  const generate = async () => {
    if (!chosen) return;
    setGenerating(true);
    try {
      const quiz = await api.quizzes.generate(courseId, { videoId: chosen, count });
      toast(`AI 出了 ${quiz.questionCount} 題，請檢查後再發布`);
      refresh();
      setEditing({ id: quiz.id, locked: false });
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setGenerating(false);
    }
  };

  const createManual = async () => {
    setCreating(true);
    try {
      const video = ready.find((v) => v.id === videoId);
      const quiz = await api.quizzes.create(courseId, {
        title: video ? `《${video.title}》隨堂測驗` : '隨堂測驗',
        videoId: video ? video.id : null,
        questions: [],
      });
      refresh();
      setEditing({ id: quiz.id, locked: false });
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setCreating(false);
    }
  };

  const act = async (quiz, action, message) => {
    setBusyId(quiz.id);
    try {
      await action();
      toast(message);
      refresh();
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusyId(null);
    }
  };

  const publish = async (quiz) => {
    if (!quiz.questionCount) {
      toast('測驗至少要有一題才能發布', 'critical');
      return;
    }
    const first = !quiz.publishedAt;
    const ok = await confirm({
      title: first ? '發布測驗' : '重新開放作答',
      message: first ? `發布「${quiz.title}」？修課學生會收到通知，發布後有人作答就不能再改題目。` : `重新開放「${quiz.title}」讓學生作答？（不會再通知一次）`,
      confirmText: first ? '發布' : '開放',
    });
    if (ok) act(quiz, () => api.quizzes.publish(quiz.id), first ? '已發布並通知學生' : '已重新開放');
  };

  const close = async (quiz) => {
    const ok = await confirm({ title: '關閉測驗', message: `關閉「${quiz.title}」？學生仍看得到自己的成績與解析，但不能再作答。`, confirmText: '關閉' });
    if (ok) act(quiz, () => api.quizzes.close(quiz.id), '已關閉測驗');
  };

  const remove = async (quiz) => {
    const attempts = quiz.stats?.attemptCount || 0;
    const ok = await confirm({
      title: '刪除測驗',
      message: attempts ? `刪除「${quiz.title}」？${attempts} 筆學生作答紀錄也會一起刪除，且無法復原。` : `刪除「${quiz.title}」？`,
      danger: true,
      confirmText: '刪除',
    });
    if (ok) act(quiz, () => api.quizzes.remove(quiz.id), '已刪除測驗');
  };

  const list = quizzes.data || [];
  return (
    <div className="stack">
      <Card title="出題" subtitle="AI 會讀影片逐字稿出單選題，並附上解析與影片中講解的時間點；產生的是草稿，檢查後再發布。">
        {course.status !== 'published' ? <Alert tone="info">課程發布後才能發布測驗；現在可以先出題存成草稿。</Alert> : null}
        {!aiAvailable ? <Alert tone="warning">伺服器沒有設定語言模型（GEMINI_API_KEY），AI 出題無法使用；仍可以手動出題。</Alert> : null}
        {ready.length ? (
          <div className="quiz-generate">
            <Field label="影片">
              {(id) => (
                <select id={id} className="input" value={chosen} onChange={(e) => setVideoId(e.target.value)}>
                  {ready.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.week ? `W${v.week}${v.lesson ? `-${v.lesson}` : ''} ` : ''}
                      {v.title}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="題數">
              {(id) => (
                <select id={id} className="input" value={count} onChange={(e) => setCount(Number(e.target.value))}>
                  {[3, 5, 8, 10].map((n) => (
                    <option key={n} value={n}>
                      {n} 題
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <div className="row quiz-generate-actions">
              <Button variant="primary" icon="sparkle" loading={generating} disabled={!aiAvailable || !chosen} onClick={generate}>
                {generating ? 'AI 出題中…' : 'AI 出題'}
              </Button>
              <Button icon="plus" loading={creating} onClick={createManual}>
                手動出題
              </Button>
            </div>
          </div>
        ) : (
          <div className="row">
            <span className="muted grow">影片處理完成（有逐字稿）後才能用 AI 出題；也可以先手動出題。</span>
            <Button icon="plus" loading={creating} onClick={createManual}>
              手動出題
            </Button>
          </div>
        )}
        {generating ? <p className="muted small">通常需要 10–60 秒，請不要關閉頁面。</p> : null}
      </Card>

      <ErrorBox error={quizzes.error} onRetry={quizzes.reload} />
      {quizzes.loading && !quizzes.data ? (
        <Spinner />
      ) : !list.length ? (
        <Empty icon="quiz" title="還沒有測驗">
          選一支影片讓 AI 出題，或手動出題。
        </Empty>
      ) : (
        <div className="table-wrap card">
          <table className="table table-stack">
            <thead>
              <tr>
                <th>測驗</th>
                <th>狀態</th>
                <th>作答</th>
                <th className="actions-col">操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((quiz) => {
                const status = STATUS[quiz.status] || STATUS.draft;
                const stats = quiz.stats || { studentCount: 0, attemptCount: 0, averagePercent: 0 };
                return (
                  <tr key={quiz.id}>
                    <td className="stack-primary">
                      <strong>{quiz.title}</strong>
                      <div className="muted small">
                        {quiz.questionCount} 題{quiz.videoTitle ? `・《${quiz.videoTitle}》` : ''}
                        {quiz.source === 'ai' ? '・AI 出題' : ''}
                      </div>
                    </td>
                    <td data-label="狀態">
                      <Badge tone={status.tone} label={status.label} />
                    </td>
                    <td data-label="作答">
                      {stats.studentCount ? (
                        <span>
                          {stats.studentCount} 人・平均 {stats.averagePercent} 分
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="actions-col">
                      <div className="row-actions">
                        <Button size="sm" variant="ghost" icon="edit" onClick={() => setEditing({ id: quiz.id, locked: stats.attemptCount > 0 })}>
                          {stats.attemptCount > 0 ? '查看' : '編輯'}
                        </Button>
                        {quiz.status === 'published' ? (
                          <Button size="sm" loading={busyId === quiz.id} onClick={() => close(quiz)}>
                            關閉
                          </Button>
                        ) : (
                          <Button size="sm" variant={quiz.status === 'draft' ? 'primary' : 'secondary'} loading={busyId === quiz.id} onClick={() => publish(quiz)}>
                            {quiz.publishedAt ? '重新開放' : '發布'}
                          </Button>
                        )}
                        {quiz.status !== 'draft' ? (
                          <Button size="sm" variant="ghost" icon="chart" onClick={() => setResultsOf(quiz.id)}>
                            結果
                          </Button>
                        ) : null}
                        <Button size="sm" variant="ghost" icon="trash" onClick={() => remove(quiz)} aria-label={`刪除「${quiz.title}」`} title="刪除" />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <QuizEditor
        quizId={editing?.id || null}
        locked={Boolean(editing?.locked)}
        videos={ready}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          toast('已儲存測驗');
          refresh();
        }}
      />
      <QuizResults quizId={resultsOf} onClose={() => setResultsOf(null)} />
    </div>
  );
}

/* ------------------------------------------------------------------ outline */

/** Teacher's edit of a lecture's "章節與重點" (replaces the AI / extracted version). */
export function OutlineEditor({ video, onClose }) {
  const outline = useAsync(() => (video ? api.videos.outline(video.id) : Promise.resolve(null)), [video?.id]);
  const [summary, setSummary] = useState('');
  const [chapters, setChapters] = useState([]);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();

  const load = (data) => {
    setSummary((data?.summary || []).join('\n'));
    setChapters((data?.chapters || []).map((c) => ({ key: nextKey(), start: formatSeconds(c.startSec), title: c.title })));
    setError(null);
  };
  useEffect(() => {
    load(outline.data);
  }, [outline.data]);

  const setChapter = (index, patch) => setChapters((list) => list.map((c, i) => (i === index ? { ...c, ...patch } : c)));

  const save = async () => {
    for (const [index, chapter] of chapters.entries()) {
      if (parseClock(chapter.start) === null) return setError(`第 ${index + 1} 個章節的時間格式不正確（例如 05:30）`);
      if (!chapter.title.trim()) return setError(`第 ${index + 1} 個章節需要標題`);
    }
    setBusy('save');
    setError(null);
    try {
      await api.videos.updateOutline(video.id, {
        summary: summary.split('\n').map((s) => s.replace(/^\s*[-•*・\d.、]+\s*/, '').trim()).filter(Boolean),
        chapters: chapters.map((c) => ({ startSec: parseClock(c.start), title: c.title.trim() })),
      });
      toast('已儲存章節與重點');
      onClose();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const regenerate = async () => {
    const ok = await confirm({ title: '重新整理', message: '依逐字稿重新產生章節與重點？目前的內容（包含你的修改）會被取代。', confirmText: '重新整理' });
    if (!ok) return;
    setBusy('regenerate');
    try {
      const fresh = await api.videos.regenerateOutline(video.id);
      outline.setData(fresh);
      toast('已重新整理');
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      open={Boolean(video)}
      title={video ? `章節與重點：${video.title}` : '章節與重點'}
      onClose={onClose}
      wide
      footer={
        <>
          <span className={`grow small ${error ? 'text-critical' : 'muted'}`} role={error ? 'alert' : undefined}>
            {error || ''}
          </span>
          <Button variant="ghost" icon="refresh" loading={busy === 'regenerate'} disabled={Boolean(busy) || outline.loading} onClick={regenerate}>
            重新整理
          </Button>
          <Button variant="primary" loading={busy === 'save'} disabled={Boolean(busy) || outline.loading} onClick={save}>
            儲存
          </Button>
        </>
      }
    >
      {outline.loading ? (
        <Spinner label="正在整理章節與重點…" />
      ) : outline.error ? (
        <ErrorBox error={outline.error} onRetry={outline.reload} />
      ) : (
        <div className="stack">
          <p className="muted small">
            學生在學習頁的「章節重點」分頁看到這些內容，點章節會跳到該時間。
            {outline.data?.source === 'ai' ? '目前是 AI 依逐字稿整理的版本。' : outline.data?.source === 'extractive' ? '目前是從逐字稿擷取的句子（設定語言模型後可按「重新整理」改由 AI 整理）。' : outline.data?.source === 'teacher' ? '目前是你修改過的版本。' : ''}
          </p>
          <Field label="重點" hint="一行一點，最多 8 點">
            {(id) => <textarea id={id} className="input" rows={6} value={summary} onChange={(e) => setSummary(e.target.value)} />}
          </Field>
          <div className="field">
            <span className="field-label">章節</span>
            {chapters.length ? (
              <ol className="outline-rows">
                {chapters.map((chapter, index) => (
                  <li key={chapter.key} className="outline-row">
                    <input className="input qe-time" value={chapter.start} onChange={(e) => setChapter(index, { start: e.target.value })} placeholder="05:30" aria-label={`第 ${index + 1} 個章節的時間`} />
                    <input className="input grow" value={chapter.title} onChange={(e) => setChapter(index, { title: e.target.value })} placeholder="章節標題" aria-label={`第 ${index + 1} 個章節的標題`} maxLength={80} />
                    <Button size="sm" variant="ghost" icon="x" onClick={() => setChapters((list) => list.filter((_, i) => i !== index))} aria-label={`刪除第 ${index + 1} 個章節`} title="刪除章節" />
                  </li>
                ))}
              </ol>
            ) : (
              <p className="muted small">沒有章節。</p>
            )}
            {chapters.length < 20 ? (
              <button
                type="button"
                className="link-btn small"
                onClick={() => setChapters((list) => [...list, { key: nextKey(), start: list.length ? '' : '00:00', title: '' }])}
              >
                ＋ 新增章節
              </button>
            ) : null}
          </div>
          <p className="muted small">
            <Icon name="info" size={13} /> 儲存時章節會依時間排序。
          </p>
        </div>
      )}
    </Modal>
  );
}
