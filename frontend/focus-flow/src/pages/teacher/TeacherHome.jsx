import { useState } from 'react';
import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle } from '../../lib/hooks.js';
import { Link, setQueryParam, useQueryParam } from '../../lib/router.jsx';
import { COURSE_STATUS_LABELS, formatDuration, formatPercent, formatRelative } from '../../lib/format.js';
import { Badge, Button, Card, Empty, ErrorBox, LoadError, Meter, PageHeader, Spinner, StatTile, useToast } from '../../components/ui.jsx';
import { DailyQuestionsChart, RankBars } from '../../components/Charts.jsx';

function QuestionTiles({ questions }) {
  return (
    <>
      <StatTile icon="chat" label="累計提問" value={questions.total} hint={`網站 ${questions.fromWeb}・LINE ${questions.fromLine}`} />
      <StatTile
        icon="check"
        label="回答率"
        value={formatPercent(questions.answerRate)}
        hint={`資料不足 ${questions.noMatch} 題・學生評價 👍 ${questions.ratings?.up ?? 0}／👎 ${questions.ratings?.down ?? 0}`}
      />
      <StatTile icon="clock" label="平均回應" value={questions.avgLatencyMs ? `${(questions.avgLatencyMs / 1000).toFixed(1)} 秒` : '—'} hint={`FAQ 快取命中 ${questions.cacheHits} 次`} />
    </>
  );
}

function HotQuestions({ items }) {
  if (!items.length) return <Empty icon="chat" title="還沒有學生提問" />;
  return (
    <RankBars
      items={items.map((q) => ({ ...q, label: q.question }))}
      suffix=" 次"
      renderMeta={(q) => (
        <span className="muted small">
          {q.uniqueAskers} 位學生{q.noMatchCount ? <span className="text-warning">・{q.noMatchCount} 次資料不足</span> : null}
        </span>
      )}
    />
  );
}

/** Downloads one of the course CSV exports; shows the saved file name or the error. */
function ExportButton({ label, run }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const click = async () => {
    setBusy(true);
    try {
      toast(`已下載 ${await run()}`);
    } catch (e) {
      toast(e.message, 'critical');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button icon="download" loading={busy} onClick={click}>
      {label}
    </Button>
  );
}

function CourseDetail({ courseId }) {
  const stats = useAsync(() => api.stats.teacher(courseId), [courseId]);
  if (stats.loading) return <Spinner />;
  if (stats.error) {
    return (
      <LoadError
        error={stats.error}
        onRetry={stats.reload}
        missingTitle="找不到這門課"
        missingText="這門課可能已被刪除，或不是你授課的課程。"
        action={
          <Button variant="primary" onClick={() => setQueryParam('course', null)}>
            回全部課程
          </Button>
        }
      />
    );
  }
  const d = stats.data;
  return (
    <>
      <PageHeader
        title={d.course.title}
        subtitle={<Badge status={d.course.status} label={COURSE_STATUS_LABELS[d.course.status]} />}
        back={
          <button type="button" className="back-link link-btn" onClick={() => setQueryParam('course', null)}>
            ← 全部課程
          </button>
        }
        actions={
          <>
            <ExportButton label="提問紀錄 CSV" run={() => api.courses.exportQuestions(courseId)} />
            <ExportButton label="學習進度 CSV" run={() => api.courses.exportStudents(courseId)} />
            <Link to={`/courses/${courseId}`} className="btn btn-secondary">
              管理課程
            </Link>
          </>
        }
      />
      <div className="stats-grid">
        <StatTile icon="users" label="修課學生" value={d.studentCount} hint={`平均進度 ${d.averageProgress}%`} />
        <StatTile icon="video" label="已完成影片" value={d.videos.completed} hint={d.videos.failed ? `${d.videos.failed} 支處理失敗` : `${d.videos.queued + d.videos.processing} 支處理中`} />
        <QuestionTiles questions={d.questions} />
        <StatTile icon="play" label="近 30 天觀看" value={formatDuration(d.watch.watchSeconds)} hint={`開啟影片 ${d.watch.videoOpens} 次`} />
      </div>
      <Card>
        <DailyQuestionsChart daily={d.questions.daily} />
      </Card>
      <div className="grid-2 gap-lg">
        <Card title="熱門問題" subtitle="依正規化文字合併；資料不足多的題目代表教材可能需要補充">
          <HotQuestions items={d.hotQuestions} />
        </Card>
        <Card title="最常被引用的影片">
          {d.citedVideos.length ? (
            <RankBars items={d.citedVideos.map((v) => ({ ...v, label: v.title }))} valueKey="questionCount" suffix=" 題" />
          ) : (
            <Empty icon="video" title="尚無引用紀錄" />
          )}
        </Card>
      </div>
      {d.quizzes?.length ? (
        <Card
          title="測驗成績"
          subtitle="以每位學生第一次作答計算平均"
          actions={
            <Link to={`/courses/${courseId}?tab=quizzes`} className="btn btn-ghost btn-sm">
              管理測驗
            </Link>
          }
        >
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>測驗</th>
                  <th className="num">作答人數</th>
                  <th>平均分數</th>
                </tr>
              </thead>
              <tbody>
                {d.quizzes.map((q) => (
                  <tr key={q.id}>
                    <td>
                      <strong>{q.title}</strong>
                      <div className="muted small">
                        {q.questionCount} 題{q.status === 'closed' ? '・已關閉' : ''}
                      </div>
                    </td>
                    <td className="num">
                      {q.studentCount} / {d.studentCount}
                    </td>
                    <td className="cell-meter">{q.studentCount ? <Meter value={q.averagePercent} label={`${q.title} 平均分數`} /> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
      <Card title="學生學習狀況">
        {d.students.length === 0 ? (
          <Empty icon="users" title="尚無修課學生" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>學生</th>
                  <th>進度</th>
                  <th className="num">提問數</th>
                  <th>LINE</th>
                  <th>最後活動</th>
                </tr>
              </thead>
              <tbody>
                {d.students.map((s) => (
                  <tr key={s.studentId}>
                    <td>
                      <strong>{s.name}</strong>
                      <div className="muted small">{s.email}</div>
                    </td>
                    <td className="cell-meter">
                      <Meter value={s.progress} label={`${s.name} 進度`} />
                    </td>
                    <td className="num">{s.questionCount}</td>
                    <td>{s.lineBound ? <Badge tone="good" label="已綁定" /> : <span className="muted">—</span>}</td>
                    <td className="muted">{formatRelative(s.lastActiveAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

export function TeacherHome({ user }) {
  useDocumentTitle('教學儀表板');
  const courseId = useQueryParam('course');
  const stats = useAsync(() => api.stats.teacher(), [], { skip: Boolean(courseId) });
  if (courseId) return <CourseDetail courseId={courseId} />;
  if (stats.loading) return <Spinner />;
  if (stats.error) return <ErrorBox error={stats.error} onRetry={stats.reload} />;
  const d = stats.data;
  return (
    <>
      <PageHeader
        title={`${user.name}，您好`}
        subtitle="所有授課課程的學習與提問概況"
        actions={
          <Link to="/courses" className="btn btn-primary">
            管理課程
          </Link>
        }
      />
      <div className="stats-grid">
        <StatTile icon="book" label="課程" value={d.courseCount} hint={`${d.publishedCount} 門已發布`} />
        <StatTile icon="video" label="影片" value={d.videoCount} />
        <StatTile icon="users" label="修課人次" value={d.studentCount} />
        <QuestionTiles questions={d.questions} />
      </div>
      <Card>
        <DailyQuestionsChart daily={d.questions.daily} />
      </Card>
      <div className="grid-2 gap-lg">
        <Card title="課程一覽" subtitle="點選課程查看詳細分析">
          {d.courses.length === 0 ? (
            <Empty icon="book" title="還沒有課程" action={<Link to="/courses" className="btn btn-primary">建立課程</Link>} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>課程</th>
                    <th className="num">學生</th>
                    <th>平均進度</th>
                    <th className="num">提問</th>
                  </tr>
                </thead>
                <tbody>
                  {d.courses.map((c) => (
                    <tr key={c.id} className="row-link" onClick={() => setQueryParam('course', c.id)}>
                      <td>
                        <button type="button" className="link-btn" onClick={() => setQueryParam('course', c.id)}>
                          {c.title}
                        </button>
                        <div>
                          <Badge status={c.status} label={COURSE_STATUS_LABELS[c.status]} />
                        </div>
                      </td>
                      <td className="num">{c.studentCount}</td>
                      <td className="cell-meter">
                        <Meter value={c.averageProgress} label={`${c.title} 平均進度`} />
                      </td>
                      <td className="num">{c.questionCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="熱門問題">
          <HotQuestions items={d.hotQuestions} />
        </Card>
      </div>
    </>
  );
}
