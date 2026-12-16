import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync } from '../../lib/hooks.js';
import { navigate, setQueryParam, useQueryParam } from '../../lib/router.jsx';
import { formatDateTime, formatSeconds } from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Alert, Badge, Button, ErrorBox, LoadError, Spinner, useToast } from '../../components/ui.jsx';

const LETTERS = 'ABCDEF';

/** A word of encouragement for a graded attempt, by the share answered correctly. */
export function cheerFor(score, total) {
  const ratio = total ? score / total : 0;
  if (ratio === 1) return '全對！這一講你完全掌握了 🎉';
  if (ratio >= 0.8) return '很棒！只差一點點，看看解析就能全對。';
  if (ratio >= 0.6) return '不錯的開始，把答錯的題目回到影片再看一次吧。';
  return '別灰心，看完解析再挑戰一次，一定會進步！';
}

/** Where "返回課程" goes: only a course page link passed in ?back= is followed. */
export function safeBackLink(search = typeof window !== 'undefined' ? window.location.search : '') {
  const back = new URLSearchParams(search).get('back');
  return back && /^\/courses\/[A-Za-z0-9]+(\?[A-Za-z0-9=&_-]*)?$/.test(back) ? back : null;
}

export function scoreText(score, total) {
  return `${score} / ${total}`;
}

/** The graded sheet: every question with the right answer, the student's choice and why. */
export function QuizReview({ result, onJump }) {
  const { attempt, results } = result;
  const percent = attempt.total ? Math.round((attempt.score / attempt.total) * 100) : 0;
  return (
    <div className="quiz-review">
      <div className={`quiz-score${percent >= 80 ? ' good' : percent >= 60 ? ' ok' : ' low'}`}>
        <strong>
          答對 {attempt.score} / {attempt.total} 題
        </strong>
        <span>
          {percent} 分・正確率 {percent}%
        </span>
      </div>
      <p className="quiz-cheer">{cheerFor(attempt.score, attempt.total)}</p>
      <ol className="quiz-questions">
        {results.map((q, index) => (
          <li key={q.id} className={`quiz-question ${q.correct ? 'is-correct' : 'is-wrong'}`}>
            <p className="quiz-prompt">
              <span className="quiz-no">{index + 1}.</span> {q.prompt}
              <span className="sr-only">{q.correct ? '（答對）' : '（答錯）'}</span>
            </p>
            <ul className="quiz-options">
              {q.options.map((option, i) => {
                const right = i === q.answerIndex;
                const chosen = i === q.choice;
                return (
                  <li key={i} className={`quiz-option${right ? ' right' : ''}${chosen && !right ? ' chosen-wrong' : ''}`}>
                    <span className="quiz-letter">{LETTERS[i]}</span>
                    <span className="grow">{option}</span>
                    {right ? (
                      <span className="quiz-mark">
                        <Icon name="check" size={14} /> 正確答案
                      </span>
                    ) : chosen ? (
                      <span className="quiz-mark">
                        <Icon name="x" size={14} /> 你的答案
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {q.explanation ? <p className="quiz-explanation">{q.explanation}</p> : null}
            {q.videoId && q.startSec !== null && onJump ? (
              <button type="button" className="citation" onClick={() => onJump({ videoId: q.videoId, startSec: q.startSec })}>
                <Icon name="play" size={13} />
                <span className="citation-title">回到影片講解</span>
                <span className="timestamp">{formatSeconds(q.startSec)}</span>
              </button>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

function QuizTake({ quizId, onBack, onSaved, onJump, isStudent }) {
  const quiz = useAsync(() => api.quizzes.get(quizId), [quizId]);
  const [backToCourse] = useState(() => safeBackLink());
  const [answers, setAnswers] = useState({});
  const [result, setResult] = useState(null);
  const [answering, setAnswering] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const toast = useToast();

  useEffect(() => {
    if (!quiz.data) return;
    setResult(quiz.data.review || null);
    setAnswering(!quiz.data.review && quiz.data.status === 'published');
  }, [quiz.data]);

  if (quiz.loading && !quiz.data) return <Spinner />;
  if (quiz.error) {
    return (
      <LoadError
        error={quiz.error}
        onRetry={quiz.reload}
        missingTitle="找不到這份測驗"
        missingText="老師可能已經刪除這份測驗。"
        action={
          <Button variant="primary" onClick={onBack}>
            回測驗列表
          </Button>
        }
      />
    );
  }
  const data = quiz.data;
  const questions = data.questions || [];
  const answered = questions.filter((q) => answers[q.id] !== undefined).length;
  const open = data.status === 'published' || (!isStudent && data.status === 'draft');

  const submit = async (event) => {
    event.preventDefault();
    if (answered < questions.length) {
      setError(`還有 ${questions.length - answered} 題沒有作答`);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const graded = await api.quizzes.submit(quizId, questions.map((q) => answers[q.id]));
      setResult(graded);
      setAnswering(false);
      setAnswers({});
      if (graded.saved) {
        quiz.reload({ silent: true });
        onSaved();
      }
      window.scrollTo?.({ top: 0, behavior: 'smooth' });
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="quiz">
      <div className="quiz-head">
        <button type="button" className="link-btn" onClick={onBack}>
          ← 測驗列表
        </button>
        <h3>{data.title}</h3>
        {data.videoTitle ? <p className="small">單元：《{data.videoTitle}》</p> : null}
        <p className="muted small">
          {questions.length} 題{data.videoTitle ? `・《${data.videoTitle}》` : ''}
          {data.attempts?.length ? `・已作答 ${data.attempts.length} 次，最高 ${Math.max(...data.attempts.map((a) => a.score))} / ${questions.length}` : ''}
        </p>
      </div>
      {!isStudent ? <Alert tone="info">預覽模式：會批改，但不會保存作答。</Alert> : null}
      {data.status === 'closed' ? <Alert tone="info">這份測驗已經關閉，不能再作答。</Alert> : null}
      {answering ? (
        <form onSubmit={submit}>
          <ol className="quiz-questions">
            {questions.map((q, index) => (
              <li key={q.id} className="quiz-question">
                <fieldset>
                  <legend className="quiz-prompt">
                    <span className="quiz-count muted small">
                      第 {index + 1} / {questions.length} 題
                    </span>
                    <span className="quiz-no">{index + 1}.</span> {q.prompt}
                  </legend>
                  <ul className="quiz-options">
                    {q.options.map((option, i) => (
                      <li key={i}>
                        <label className={`quiz-option selectable${answers[q.id] === i ? ' selected' : ''}`}>
                          <input type="radio" name={`q-${q.id}`} checked={answers[q.id] === i} onChange={() => setAnswers((a) => ({ ...a, [q.id]: i }))} />
                          <span className="quiz-letter">{LETTERS[i]}</span>
                          <span className="grow">{option}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              </li>
            ))}
          </ol>
          <div className="quiz-submit">
            <span className={`small ${error ? 'text-critical' : 'muted'}`} role={error ? 'alert' : undefined}>
              {error || `已作答 ${answered} / ${questions.length} 題`}
            </span>
            <div className="row">
              {result ? (
                <Button onClick={() => setAnswering(false)} disabled={submitting}>
                  取消
                </Button>
              ) : null}
              <Button variant="primary" type="submit" icon="send" loading={submitting}>
                交卷
              </Button>
            </div>
          </div>
        </form>
      ) : result ? (
        <>
          <QuizReview result={result} onJump={onJump ? (source) => onJump({ ...source, courseId: data.courseId }) : null} />
          {open ? (
            <div className="quiz-submit">
              <span className="muted small">{result.saved === false ? '預覽結果沒有保存。' : `作答時間 ${formatDateTime(result.attempt.createdAt)}`}</span>
              <div className="row">
                {data.courseId ? (
                  <Button icon="book" onClick={() => navigate(backToCourse || `/courses/${data.courseId}${data.videoId ? `?video=${data.videoId}` : ''}`)}>
                    返回課程
                  </Button>
                ) : null}
                <Button variant="primary" icon="refresh" onClick={() => setAnswering(true)}>
                  重新挑戰
                </Button>
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <p className="muted pad">這份測驗已經關閉，你沒有作答紀錄。</p>
      )}
    </div>
  );
}

function QuizCard({ quiz, onOpen }) {
  const mine = quiz.mine;
  return (
    <li className="quiz-card">
      <div className="grow">
        <strong>{quiz.title}</strong>
        <div className="muted small">
          {quiz.courseTitle ? `${quiz.courseTitle}・` : ''}
          {quiz.questionCount} 題{quiz.videoTitle ? `・《${quiz.videoTitle}》` : ''}
        </div>
      </div>
      <div className="quiz-card-status">
        {quiz.status === 'closed' ? <Badge tone="neutral" label="已關閉" /> : null}
        {quiz.status === 'draft' ? <Badge tone="warning" label="草稿（學生看不到）" /> : null}
        {mine ? (
          <span className="small">
            最高 <strong>{scoreText(mine.bestScore, mine.total)}</strong>・作答 {mine.attemptCount} 次
          </span>
        ) : quiz.status === 'published' && !quiz.stats ? (
          <Badge tone="info" label="未作答" />
        ) : null}
      </div>
      <Button size="sm" variant={!mine && quiz.status === 'published' ? 'primary' : 'secondary'} onClick={() => onOpen(quiz.id)}>
        {mine ? '查看' : quiz.status === 'published' ? '開始作答' : '查看'}
      </Button>
    </li>
  );
}

/**
 * A list of quizzes, then one quiz to take or review: the student's "測驗" page (every course) and
 * the teacher's preview in the study page (one course). Which quiz is open lives in ?quiz=.
 */
export function QuizPanel({ state, isStudent, onJump }) {
  const openId = useQueryParam('quiz');
  const open = (id) => setQueryParam('quiz', id);
  const back = () => setQueryParam('quiz', null);
  // The list behind an open quiz already shows the new score (and count) when the student returns.
  const refresh = () => state.reload({ silent: true });

  if (openId) return <QuizTake key={openId} quizId={openId} onBack={back} onSaved={refresh} onJump={onJump} isStudent={isStudent} />;
  if (state.loading && !state.data) return <Spinner />;
  if (state.error) return <ErrorBox error={state.error} onRetry={state.reload} />;
  const list = state.data || [];
  if (!list.length) return <p className="muted pad">{isStudent ? '老師還沒有發布測驗。' : '還沒有測驗。可以在課程管理的「測驗」分頁出題。'}</p>;
  return (
    <ul className="quiz-list">
      {list.map((quiz) => (
        <QuizCard key={quiz.id} quiz={quiz} onOpen={open} />
      ))}
    </ul>
  );
}
