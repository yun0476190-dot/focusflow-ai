import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { formatSeconds } from '../../lib/format.js';
import { navigate } from '../../lib/router.jsx';
import { Button, Modal } from '../../components/ui.jsx';

const LOCAL_KEY = 'focusflow.focusMode';

/**
 * The video page's focus mode: a calmer screen (no menus, notifications or side panels) that
 * the student turns on and off at will. Off by default; the last choice is remembered on the
 * account (students) or in this browser (staff previewing). It only changes the screen: study
 * time is counted by the same rules either way.
 */
export function useFocusMode({ remote }) {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let alive = true;
    if (remote) {
      api.focus
        .getMode()
        .then((r) => alive && setEnabled(Boolean(r.enabled)))
        .catch(() => {});
    } else {
      try {
        setEnabled(window.localStorage.getItem(LOCAL_KEY) === 'on');
      } catch {
        /* storage blocked: stay off */
      }
    }
    return () => {
      alive = false;
    };
  }, [remote]);

  const set = useCallback(
    (value) => {
      setEnabled(value);
      if (remote) api.focus.setMode(value).catch(() => {});
      else {
        try {
          window.localStorage.setItem(LOCAL_KEY, value ? 'on' : 'off');
        } catch {
          /* not remembered, still works */
        }
      }
    },
    [remote],
  );

  useEffect(() => {
    if (!enabled) return undefined;
    document.body.classList.add('focus-mode');
    return () => document.body.classList.remove('focus-mode');
  }, [enabled]);

  return [enabled, set];
}

/** Seconds of playback in a visible tab since focus mode was turned on. */
export function useFocusTimer(enabled, playing) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!enabled) setSeconds(0);
  }, [enabled]);
  useEffect(() => {
    if (!enabled || !playing) return undefined;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') setSeconds((s) => s + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [enabled, playing]);
  return seconds;
}

export function FocusToggle({ enabled, onChange }) {
  return (
    <label className="focus-toggle" title="隱藏選單、通知與側邊面板，只留下影片；隨時可以關閉">
      <input type="checkbox" role="switch" checked={enabled} onChange={(event) => onChange(event.target.checked)} />
      <span className="focus-toggle-track" aria-hidden="true">
        <span className="focus-toggle-thumb" />
      </span>
      專注模式
    </label>
  );
}

/** Shown above the player while focus mode is on. */
export function FocusBar({ seconds, playing, onExit, fullscreenTarget }) {
  const [isFull, setIsFull] = useState(false);
  useEffect(() => {
    const onChange = () => setIsFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  // Esc leaves focus mode (the browser already uses it to leave full screen first).
  const exitRef = useRef(onExit);
  exitRef.current = onExit;
  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape' && !document.fullscreenElement) exitRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const canFull = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);
  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else fullscreenTarget.current?.requestFullscreen?.().catch(() => {});
  };
  return (
    <div className="focus-bar" role="region" aria-label="專注模式">
      <span className="grow">
        <span className={`focus-dot${playing ? ' on' : ''}`} aria-hidden="true" />
        本次專注 <strong className="focus-time">{formatSeconds(seconds)}</strong>
        <span className="muted small">{playing ? '　播放中' : '　已暫停（暫停時不計時）'}</span>
      </span>
      {canFull ? (
        <Button size="sm" variant="ghost" icon="external" onClick={toggleFull}>
          {isFull ? '離開全螢幕' : '全螢幕'}
        </Button>
      ) : null}
      <Button size="sm" variant="secondary" icon="x" onClick={onExit}>
        離開專注模式
      </Button>
    </div>
  );
}

const CHEERS = ['這一講看完了，做得好！', '又完成一個單元，保持這個節奏！', '看完了！趁記憶還新鮮，馬上檢查看看吧。'];

/**
 * After a lecture ends: offer its quiz right away (the teacher's questions, written from this
 * lecture's transcript), or the next lecture when there is no quiz.
 */
export function LectureDoneModal({ video, quiz, next, courseId, onNext, onClose }) {
  const [cheer] = useState(() => CHEERS[Math.floor(Math.random() * CHEERS.length)]);
  if (!video) return null;
  const back = `/courses/${courseId}?video=${video.id}`;
  const quizLink = quiz ? `/quizzes?quiz=${quiz.id}&back=${encodeURIComponent(back)}` : null;
  return (
    <Modal
      open
      title="單元完成"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>留在這裡</Button>
          {next ? (
            <Button variant={quiz ? 'secondary' : 'primary'} icon="arrowRight" onClick={onNext}>
              下一講
            </Button>
          ) : null}
          {quiz ? (
            <Button variant="primary" icon="quiz" onClick={() => navigate(quizLink)}>
              {quiz.mine ? '重新挑戰測驗' : '開始小測驗'}
            </Button>
          ) : null}
        </>
      }
    >
      <p>
        <strong>{cheer}</strong>
      </p>
      <p className="muted">《{video.title}》</p>
      {quiz ? (
        <p>
          這一講有 <strong>{quiz.questionCount}</strong> 題小測驗「{quiz.title}」，答完立刻看到答案與解析。
          {quiz.mine ? `你之前最高答對 ${quiz.mine.bestScore} / ${quiz.mine.total} 題。` : ''}
        </p>
      ) : (
        <p className="muted">老師還沒有為這一講出測驗。{next ? `可以繼續看下一講《${next.title}》。` : ''}</p>
      )}
    </Modal>
  );
}
