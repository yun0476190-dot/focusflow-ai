import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync } from '../../lib/hooks.js';
import { formatDateTime, formatSeconds } from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Badge, Button, Empty, ErrorBox, Spinner, useToast } from '../../components/ui.jsx';
import { Markdown } from '../../components/Markdown.jsx';

/** Same limit as the server (characters, so an emoji counts once). */
export const MAX_TEACHER_QUESTION = 1000;

const STATUS = {
  open: { tone: 'warning', label: '等待回覆' },
  answered: { tone: 'good', label: '老師已回覆' },
  closed: { tone: 'info', label: '老師已看過' },
};

function QuestionItem({ item, onJump }) {
  const status = STATUS[item.status] || STATUS.open;
  const where = item.video ? `${item.video.title}${item.video.atSec !== null ? ` ${formatSeconds(item.video.atSec)}` : ''}` : null;
  return (
    <li className="tq-item">
      <div className="tq-head">
        <Badge tone={status.tone} label={status.label} />
        <span className="muted small">
          {formatDateTime(item.createdAt)}
          {item.origin === 'assistant' ? '・從 AI 助教轉來' : ''}
          {item.anonymous ? '・對老師匿名' : ''}
        </span>
      </div>
      <p className="tq-question prewrap">{item.question}</p>
      {where ? (
        <p className="small">
          關於：
          <button type="button" className="link-btn" onClick={() => onJump({ videoId: item.video.id, startSec: item.video.atSec || 0 })}>
            {where}
          </button>
        </p>
      ) : null}
      {item.note ? <p className="tq-note prewrap">補充：{item.note}</p> : null}
      {item.status === 'answered' ? (
        <div className="teacher-reply">
          <span className="teacher-reply-head">
            <Icon name="user" size={13} /> 老師的回覆・{formatDateTime(item.answeredAt)}
          </span>
          <Markdown className="msg-text" text={item.answer} />
        </div>
      ) : null}
    </li>
  );
}

/**
 * The course page's 問老師 tab: ask the teacher directly, without the AI assistant (so it works
 * when the day's AI questions are used up), and see every question sent to the teacher (also
 * those forwarded from AI answers) with the replies.
 *   prefill: { text, nonce } handed over from the assistant (e.g. a question it could not take).
 */
export function AskTeacher({ courseId, video, currentTime, prefill, onJump }) {
  const mine = useAsync(() => api.teacherQuestions.mine({ courseId }), [courseId]);
  const [question, setQuestion] = useState('');
  const [withVideo, setWithVideo] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const field = useRef(null);
  const toast = useToast();

  useEffect(() => {
    if (!prefill) return;
    if (prefill.text) setQuestion(prefill.text);
    field.current?.focus();
  }, [prefill]);

  const length = [...question.trim()].length;
  const tooLong = length > MAX_TEACHER_QUESTION;
  const at = Math.max(0, Math.floor(currentTime || 0));

  const submit = async (event) => {
    event.preventDefault();
    if (!question.trim() || tooLong || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.teacherQuestions.create({
        courseId,
        question: question.trim(),
        anonymous,
        ...(withVideo && video ? { videoId: video.id, atSec: at } : {}),
      });
      mine.setData((list) => [created, ...(list || [])]);
      setQuestion('');
      setWithVideo(false);
      toast('已送給老師，老師回覆後會通知你', 'success');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const items = mine.data || [];
  return (
    <div className="ask-teacher">
      <form className="stack" onSubmit={submit}>
        <p className="muted small">直接把問題送給老師，不會用到 AI 提問次數。老師回覆後會通知你，回覆也會列在下面。每天最多 10 題（含從 AI 助教轉來的）。</p>
        <textarea
          ref={field}
          className="input"
          rows={4}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="例如：第 2 講 3NF 的例子，為什麼還要再拆一張表？"
          aria-label="想問老師的問題"
        />
        <div className="ask-teacher-options">
          {video ? (
            <label className="check small">
              <input type="checkbox" checked={withVideo} onChange={(e) => setWithVideo(e.target.checked)} />
              <span>
                附上目前看到的位置：{video.title} {formatSeconds(at)}
              </span>
            </label>
          ) : null}
          <label className="check small">
            <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
            <span>不讓老師看到我的名字</span>
          </label>
        </div>
        <div className="composer-foot">
          <span className={`small ${tooLong ? 'text-critical' : 'muted'}`}>
            {length}/{MAX_TEACHER_QUESTION}
          </span>
          <Button variant="primary" type="submit" icon="send" loading={busy} disabled={!question.trim() || tooLong}>
            送給老師
          </Button>
        </div>
        <ErrorBox error={error} />
      </form>

      <h3 className="ask-teacher-title">我問過老師的問題</h3>
      <ErrorBox error={mine.error} onRetry={mine.reload} />
      {mine.loading ? (
        <Spinner />
      ) : !items.length ? (
        <Empty icon="chat" title="還沒有問過老師" />
      ) : (
        <ul className="tq-list">
          {items.map((item) => (
            <QuestionItem key={item.id} item={item} onJump={onJump} />
          ))}
        </ul>
      )}
    </div>
  );
}
