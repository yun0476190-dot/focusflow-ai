import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle } from '../../lib/hooks.js';
import { Link } from '../../lib/router.jsx';
import { formatDuration, formatRelative, QUESTION_STATUS_LABELS } from '../../lib/format.js';
import { Badge, Card, Empty, ErrorBox, Meter, PageHeader, Spinner, StatTile } from '../../components/ui.jsx';
import { Icon } from '../../components/Icons.jsx';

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

  return (
    <>
      <PageHeader title={`嗨，${user.name}`} subtitle="今天想從哪一門課開始？" />
      <ErrorBox error={stats.error} onRetry={stats.reload} />
      {stats.loading && !data ? (
        <Spinner />
      ) : data ? (
        <>
          <div className="stats-grid">
            <StatTile icon="book" label="修課數" value={data.courseCount} />
            <StatTile icon="chart" label="平均進度" value={`${data.averageProgress}%`} />
            <StatTile icon="video" label="已看完影片" value={data.watchedVideos} hint={`近 30 天觀看 ${formatDuration(data.watch?.watchSeconds || 0)}`} />
            <StatTile icon="chat" label="今日剩餘提問" value={quotaText(data.quota)} hint="網站與 LINE 合併計算，台北時間午夜重置" />
          </div>
          <div className="grid-2 gap-lg">
            <Card title="課程進度" actions={<Link to="/courses" className="link">全部課程</Link>}>
              {data.courses.length === 0 ? (
                <Empty icon="book" title="還沒有課程">請向授課教師確認是否已將你加入課程。</Empty>
              ) : (
                <ul className="progress-list">
                  {data.courses.map((course) => (
                    <li key={course.id}>
                      <Link to={`/courses/${course.id}`} className="progress-item">
                        <span className="progress-title">{course.title}</span>
                        <Meter value={course.progress} label={`${course.title} 進度`} />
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

export function StudentCourses() {
  useDocumentTitle('我的課程');
  const courses = useAsync(() => api.courses.list(), []);
  return (
    <>
      <PageHeader title="我的課程" subtitle="只會顯示你已加入且已發布的課程" />
      <ErrorBox error={courses.error} onRetry={courses.reload} />
      {courses.loading ? (
        <Spinner />
      ) : courses.data?.length === 0 ? (
        <Empty icon="book" title="目前沒有可學習的課程">註冊後需要由授課教師把你加入課程名單。</Empty>
      ) : (
        <div className="course-grid">
          {(courses.data || []).map((course) => (
            <Link key={course.id} to={`/courses/${course.id}`} className="course-card">
              <div className="course-card-top">
                <span className="course-card-icon">
                  <Icon name="book" size={22} />
                </span>
                <span className="muted small">{course.videoCount ?? 0} 支影片</span>
              </div>
              <h3>{course.title}</h3>
              <p className="muted clamp-2">{course.description || '—'}</p>
              <div className="course-card-foot">
                <span className="muted small">{course.teacher?.name || ''}</span>
                <Meter value={course.progress ?? 0} label="課程進度" />
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
