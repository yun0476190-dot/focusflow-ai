import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync } from '../../lib/hooks.js';
import { weekLabel } from '../../lib/calendar.js';
import { Link } from '../../lib/router.jsx';
import { Alert, Button, Card, Empty, ErrorBox, Spinner, useConfirm, useToast } from '../../components/ui.jsx';
import { Icon } from '../../components/Icons.jsx';

const SOURCE_LABELS = { video: '課程影片', qa: 'AI 助教問答' };

function sourceLink(question) {
  return question.courseId && question.videoId ? `/courses/${question.courseId}?video=${question.videoId}` : null;
}

function TrueFalse({ value, onChange, name, disabled }) {
  return (
    <div className="tf" role="radiogroup" aria-label={name}>
      {[
        [true, '對', 'check'],
        [false, '錯', 'x'],
      ].map(([option, label, icon]) => (
        <button key={label} type="button" role="radio" aria-checked={value === option} disabled={disabled} className={`tf-btn${value === option ? ' tf-on' : ''}`} onClick={() => onChange(option)}>
          <Icon name={icon} size={14} /> {label}
        </button>
      ))}
    </div>
  );
}

function AnswerSheet({ quiz, onSubmitted }) {
  const toast = useToast();
  const [answers, setAnswers] = useState({});
  const [busy, setBusy] = useState(false);
  const answered = quiz.questions.filter((q) => typeof answers[q.id] === 'boolean').length;
  const submit = async () => {
    setBusy(true);
    try {
      onSubmitted(await api.weeklyQuizzes.submit(quiz.id, answers));
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <ol className="weekly-list">
        {quiz.questions.map((q, index) => (
          <li key={q.id} className="weekly-q">
            <div className="weekly-statement">
              <span className="weekly-no">{index + 1}</span>
              <span>{q.statement}</span>
            </div>
            <TrueFalse name={`第 ${index + 1} 題`} value={answers[q.id]} onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))} />
          </li>
        ))}
      </ol>
      <div className="weekly-submit">
        <span className="muted">
          已作答 {answered} / {quiz.questions.length}
        </span>
        <Button variant="primary" icon="send" loading={busy} disabled={answered < quiz.questions.length} onClick={submit}>
          送出答案
        </Button>
      </div>
    </>
  );
}

function ReviewSheet({ quiz, onRetake }) {
  const byId = Object.fromEntries(quiz.review.map((r) => [r.id, r]));
  const { score, total } = quiz.lastAttempt;
  const wrong = total - score;
  return (
    <>
      <div className="weekly-score" role="status">
        <strong>
          {score} / {total}
        </strong>
        <span className="muted">{wrong === 0 ? '全對！這週的內容掌握得很好' : `答錯 ${wrong} 題，看看下面的解釋再複習一次`}</span>
        <Button icon="refresh" onClick={onRetake}>
          再做一次
        </Button>
      </div>
      <ol className="weekly-list">
        {quiz.questions.map((q, index) => {
          const r = byId[q.id];
          const link = sourceLink(q);
          return (
            <li key={q.id} className={`weekly-q ${r.correct ? 'weekly-right' : 'weekly-wrong'}`}>
              <div className="weekly-statement">
                <span className="weekly-no">{index + 1}</span>
                <span>{q.statement}</span>
              </div>
              <p className="weekly-result">
                <Icon name={r.correct ? 'check' : 'x'} size={14} />
                {r.correct ? '答對了' : `你答「${r.yourAnswer ? '對' : '錯'}」，正確答案是「${r.answer ? '對' : '錯'}」`}
              </p>
              {r.explanation ? <p className="weekly-explain">{r.explanation}</p> : null}
              <p className="muted small">
                來源：{q.sourceTitle || SOURCE_LABELS[q.sourceType]}
                {link ? (
                  <>
                    {' · '}
                    <Link to={link} className="link">
                      回去看影片
                    </Link>
                  </>
                ) : null}
              </p>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/**
 * "自我複習" on the quiz page: true/false questions written by the language model from what this
 * student watched and asked the AI assistant this week (or last week). Only the student sees them.
 */
export function SelfReview() {
  const toast = useToast();
  const confirm = useConfirm();
  const list = useAsync(() => api.weeklyQuizzes.list(), []);
  const [week, setWeek] = useState('current');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [retaking, setRetaking] = useState(false);

  const weekStart = list.data ? (week === 'current' ? list.data.currentWeekStart : list.data.previousWeekStart) : null;
  const summary = list.data?.items.find((item) => item.weekStart === weekStart) || null;
  const detail = useAsync(() => api.weeklyQuizzes.get(summary.id), [summary?.id], { skip: !summary });
  const quiz = summary && detail.data?.id === summary.id ? detail.data : null;

  useEffect(() => {
    setNotice(null);
    setRetaking(false);
  }, [week]);

  const generate = async (regenerate = false) => {
    if (regenerate && !(await confirm({ title: '重新出題', message: '會用同樣的學習內容重新產生題目，目前的作答紀錄會被清除。確定嗎？', confirmText: '重新出題' }))) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.weeklyQuizzes.generate({ week, regenerate });
      detail.setData(result.quiz);
      setRetaking(false);
      await list.reload({ silent: true });
      if (result.created) toast(`已產生 ${result.quiz.questions.length} 題`);
    } catch (e) {
      if (e.code === 'NO_STUDY_MATERIAL') setNotice(e.message);
      else toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };

  const submitted = (next) => {
    detail.setData(next);
    setRetaking(false);
    list.reload({ silent: true });
  };

  return (
    <>
      <div className="review-intro">
        <p className="muted">AI 用你看過的影片和問過 AI 助教的問題，出是非題幫你複習。只有你自己看得到題目，不算老師的成績。</p>
        <div className="segmented segmented-sm" role="group" aria-label="複習哪一週">
          {[
            ['current', '本週'],
            ['previous', '上週'],
          ].map(([value, label]) => (
            <button key={value} type="button" className={week === value ? 'active' : ''} aria-pressed={week === value} onClick={() => setWeek(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? (
        <Spinner />
      ) : weekStart ? (
        <Card title={`${weekLabel(weekStart)} 的複習題`} subtitle={quiz ? `根據 ${quiz.sourceSummary?.videos ?? 0} 支影片與 ${quiz.sourceSummary?.qa ?? 0} 則 AI 問答出題` : undefined}>
          {notice ? <Alert tone="info">{notice}</Alert> : null}
          {!summary ? (
            busy ? (
              <Spinner label="AI 正在根據你的學習紀錄出題，大約需要 10–30 秒…" />
            ) : (
              <Empty
                icon="quiz"
                title={week === 'current' ? '本週還沒有複習題' : '上週還沒有複習題'}
                action={
                  <Button variant="primary" icon="sparkle" onClick={() => generate(false)}>
                    幫我出題
                  </Button>
                }
              >
                會從你{week === 'current' ? '這週' : '上週'}實際播放過的影片段落，以及你問過 AI 助教的問題中出 5–10 題是非題。
              </Empty>
            )
          ) : detail.loading && !quiz ? (
            <Spinner />
          ) : quiz ? (
            <>
              <ErrorBox error={detail.error} onRetry={detail.reload} />
              {quiz.review && !retaking ? <ReviewSheet quiz={quiz} onRetake={() => setRetaking(true)} /> : <AnswerSheet key={`${quiz.id}-${quiz.attemptCount}`} quiz={quiz} onSubmitted={submitted} />}
              {busy ? <Spinner label="重新出題中…" /> : null}
              {quiz.canRegenerate ? (
                <div className="weekly-footer">
                  <Button size="sm" variant="ghost" icon="refresh" disabled={busy} onClick={() => generate(true)}>
                    不滿意？重新出題
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}
        </Card>
      ) : null}
    </>
  );
}
