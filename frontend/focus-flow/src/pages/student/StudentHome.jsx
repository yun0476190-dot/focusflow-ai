import { useEffect, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle } from '../../lib/hooks.js';
import { Link } from '../../lib/router.jsx';
import { formatDuration, formatRelative, QUESTION_STATUS_LABELS } from '../../lib/format.js';
import { Badge, Button, Card, Empty, ErrorBox, Field, Meter, Modal, PageHeader, Spinner, StatTile, useToast } from '../../components/ui.jsx';
import { Icon } from '../../components/Icons.jsx';

/**
 * The course to offer under 繼續學習: the one asked about most recently (if not finished), else
 * the furthest along that is not finished, else the first.
 */
export function pickContinueCourse(courses, recentQuestions = []) {
  const open = courses.filter((c) => (c.progress || 0) < 100);
  const recent = recentQuestions.map((q) => open.find((c) => c.id === q.courseId)).find(Boolean);
  if (recent) return recent;
  if (open.length) return open.reduce((best, c) => ((c.progress || 0) > (best.progress || 0) ? c : best), open[0]);
  return courses[0] || null;
}

/** A stable cover color per course, so a course looks the same everywhere it appears. */
const COVER_HUES = [16, 345, 205, 35, 275, 170];
export function courseHue(key = '') {
  let hash = 0;
  for (const ch of String(key)) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return COVER_HUES[hash % COVER_HUES.length];
}

function CourseCover({ course, size = 'md' }) {
  const initial = [...(course.title || '課').trim()][0] || '課';
  return (
    <span className={`course-cover course-cover-${size}`} style={{ '--hue': courseHue(course.id || course.title) }} aria-hidden="true">
      <span className="course-cover-initial">{initial}</span>
    </span>
  );
}

function ContinueCard({ course }) {
  const started = (course.progress || 0) > 0;
  return (
    <Link to={`/courses/${course.id}`} className="continue-card">
      <CourseCover course={course} size="lg" />
      <div className="continue-body">
        <span className="continue-kicker">{started ? '繼續學習' : '從這裡開始'}</span>
        <strong className="continue-title">{course.title}</strong>
        <Meter value={course.progress || 0} label={`${course.title} 進度`} />
      </div>
      <span className="btn btn-primary continue-cta">
        {started ? '繼續上課' : '開始上課'}
        <Icon name="arrowRight" size={17} />
      </span>
    </Link>
  );
}

export function quotaText(quota) {
  if (!quota) return '—';
  if (quota.unlimited) return '不限';
  return `${quota.remaining} / ${quota.limit}`;
}

export function StudentHome({ user }) {
  useDocumentTitle('學習總覽');
  const stats = useAsync(() => api.stats.student(), []);
  const line = useAsync(() => api.line.status(), []);
  const data = stats.data;
  const next = data ? pickContinueCourse(data.courses, data.recentQuestions) : null;
  // Recent windows as the backend counted them (watch.days; one daily entry per day asked).
  const days = data?.watch?.days || 7;
  const askDays = data?.questions?.daily?.length || days;
  const recentAsked = (data?.questions?.daily || []).reduce((sum, day) => sum + (day.count || 0), 0);

  return (
    <>
      <PageHeader title={`嗨，${user.name}`} subtitle="今天想從哪一門課開始？" />
      <ErrorBox error={stats.error} onRetry={stats.reload} />
      {stats.loading && !data ? (
        <Spinner />
      ) : data ? (
        <>
          {next ? <ContinueCard course={next} /> : null}
          <div className="stats-grid">
            <StatTile icon="clock" label={`近 ${days} 天觀看`} value={formatDuration(data.watch?.watchSeconds || 0)} hint={`開啟影片 ${data.watch?.videoOpens || 0} 次`} />
            <StatTile icon="video" label="已看完影片" value={data.watchedVideos} hint={`${data.courseCount} 門課・平均進度 ${data.averageProgress}%`} />
            <StatTile icon="chat" label={`近 ${askDays} 天提問`} value={recentAsked} hint={`累計 ${data.questions?.total ?? 0} 題`} />
            <StatTile icon="sparkle" label="今日剩餘提問" value={quotaText(data.quota)} hint="網站與 LINE 合併計算，台北時間午夜重置" />
          </div>
          <div className="grid-2 gap-lg">
            <Card title="課程進度" actions={<Link to="/courses" className="link">全部課程</Link>}>
              {data.courses.length === 0 ? (
                <Empty icon="book" title="還沒有課程">
                  到「<Link to="/courses" className="link">我的課程</Link>」輸入老師提供的邀請碼，或請授課教師把你加入課程。
                </Empty>
              ) : (
                <ul className="progress-list">
                  {data.courses.map((course) => (
                    <li key={course.id}>
                      <Link to={`/courses/${course.id}`} className="progress-item">
                        <CourseCover course={course} size="sm" />
                        <span className="progress-main">
                          <span className="progress-title">{course.title}</span>
                          <Meter value={course.progress} label={`${course.title} 進度`} />
                        </span>
                        <Icon name="chevronRight" size={16} className="progress-go" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="最近的提問">
              {data.recentQuestions.length === 0 ? (
                <Empty icon="chat" title="還沒有提問">打開課程影片，在右側 AI 助教輸入問題試試看。</Empty>
              ) : (
                <ul className="question-list">
                  {data.recentQuestions.map((q) => (
                    <li key={q.id}>
                      <Link to={`/courses/${q.courseId}`} className="question-item">
                        <span className="question-text">{q.question}</span>
                        <span className="question-meta">
                          <Badge status={q.status} label={QUESTION_STATUS_LABELS[q.status]} />
                          <span className="muted small">
                            {q.courseTitle} · {formatRelative(q.askedAt)}
                          </span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
          {line.data && !line.data.bound ? (
            <div className="callout">
              <Icon name="line" size={22} />
              <div>
                <strong>綁定 LINE 助教</strong>
                <p className="muted">綁定後可直接在 LINE 詢問課程問題，影片處理完成時也會收到通知。</p>
              </div>
              <Link to="/line" className="btn btn-primary">
                前往綁定
              </Link>
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function JoinCourseModal({ open, onClose, onJoined }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (open) {
      setCode('');
      setError(null);
    }
  }, [open]);
  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onJoined(await api.courses.join(code));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      title="以邀請碼加入課程"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" type="submit" form="join-form" loading={busy} disabled={!code.trim()}>
            加入
          </Button>
        </>
      }
    >
      <form id="join-form" className="stack" onSubmit={submit}>
        <Field label="邀請碼" hint="6 個英數字，由授課教師在上課時或公告中提供">
          {(id) => (
            <input
              id={id}
              className="input join-code-input"
              maxLength={8}
              autoComplete="off"
              spellCheck={false}
              placeholder="例如 K7M2QX"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
            />
          )}
        </Field>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

export function StudentCourses() {
  useDocumentTitle('我的課程');
  const courses = useAsync(() => api.courses.list(), []);
  const [joining, setJoining] = useState(false);
  const toast = useToast();
  const joined = (result) => {
    setJoining(false);
    toast(result.alreadyEnrolled ? `你已經在「${result.title}」裡了` : `已加入「${result.title}」`);
    courses.reload({ silent: true });
  };
  return (
    <>
      <PageHeader
        title="我的課程"
        subtitle="只會顯示你已加入且已發布的課程"
        actions={
          <Button variant="primary" icon="key" onClick={() => setJoining(true)}>
            以邀請碼加入
          </Button>
        }
      />
      <JoinCourseModal open={joining} onClose={() => setJoining(false)} onJoined={joined} />
      <ErrorBox error={courses.error} onRetry={courses.reload} />
      {courses.loading ? (
        <Spinner />
      ) : courses.data?.length === 0 ? (
        <Empty
          icon="book"
          title="目前沒有可學習的課程"
          action={
            <Button variant="primary" icon="key" onClick={() => setJoining(true)}>
              輸入邀請碼
            </Button>
          }
        >
          輸入授課教師提供的邀請碼加入課程，或請教師把你加入課程名單。
        </Empty>
      ) : (
        <div className="course-grid">
          {(courses.data || []).map((course) => (
            <Link key={course.id} to={`/courses/${course.id}`} className="course-card">
              <CourseCover course={course} />
              <div className="course-card-body">
                <div className="course-card-meta muted small">
                  <span>{course.teacher?.name || ''}</span>
                  <span>
                    <Icon name="video" size={13} /> {course.videoCount ?? 0} 支影片
                  </span>
                </div>
                <h3>{course.title}</h3>
                <p className="muted clamp-2">{course.description || '—'}</p>
                <div className="course-card-foot">
                  <Meter value={course.progress ?? 0} label="課程進度" />
                  <span className="course-card-cta">
                    {(course.progress ?? 0) > 0 ? '繼續學習' : '開始學習'}
                    <Icon name="arrowRight" size={15} />
                  </span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
