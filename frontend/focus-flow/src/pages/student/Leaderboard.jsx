import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle, useInterval } from '../../lib/hooks.js';
import { formatDuration } from '../../lib/format.js';
import { navigate, useQueryParam } from '../../lib/router.jsx';
import { Avatar, Empty, ErrorBox, PageHeader, Spinner, Tabs } from '../../components/ui.jsx';
import { Icon } from '../../components/Icons.jsx';

const PERIODS = [
  { value: 'day', label: '今日', icon: 'clock' },
  { value: 'week', label: '本週', icon: 'calendar' },
  { value: 'all', label: '累積', icon: 'flame' },
];

/** Hours and minutes, never rounded up to a minute the student did not study. */
export function formatStudyTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  if (s < 60) return `${s} 秒`;
  return formatDuration(Math.floor(s / 60) * 60);
}

/** "排行榜": the student and their friends, ranked by time actually spent playing course videos. */
export function Leaderboard() {
  useDocumentTitle('排行榜');
  const param = useQueryParam('period');
  const period = PERIODS.some((p) => p.value === param) ? param : 'week';
  const board = useAsync(() => api.friends.leaderboard(period), [period]);
  // Friends keep studying while the page is open: refresh quietly.
  useInterval(() => board.reload({ silent: true }), 60000);
  const data = board.data;
  const top = data?.rows?.[0]?.seconds || 0;

  return (
    <>
      <PageHeader
        title="排行榜"
        subtitle="只計算實際播放教學影片的時間：暫停、切到其他分頁或離開影片都不會計時"
      />
      <Tabs label="排行榜期間" tabs={PERIODS} value={period} onChange={(value) => navigate(`/leaderboard?period=${value}`, { replace: true })} />
      {board.loading && !data ? <Spinner /> : null}
      <ErrorBox error={board.error} onRetry={board.reload} />
      {data ? (
        <>
          {data.me ? (
            <div className="rank-me card">
              <div className="rank-me-badge" aria-hidden="true">
                #{data.me.rank}
              </div>
              <div className="grow">
                <strong>
                  你目前第 {data.me.rank} 名（共 {data.rows.length} 人）
                </strong>
                <div className="muted small">
                  {PERIODS.find((p) => p.value === period).label}有效學習 {formatStudyTime(data.me.seconds)}
                </div>
              </div>
            </div>
          ) : null}
          {data.friendCount === 0 ? (
            <Empty
              icon="userPlus"
              title="還沒有學習好友"
              action={
                <button type="button" className="btn btn-primary" onClick={() => navigate('/friends')}>
                  去加好友
                </button>
              }
            >
              用好友代碼加入同學後，就能在這裡比較彼此的有效學習時間。
            </Empty>
          ) : null}
          <ol className="rank-list" aria-label="排名">
            {data.rows.map((row) => (
              <li key={row.userId} className={`rank-row${row.isMe ? ' rank-row-me' : ''}`}>
                <span className={`rank-no rank-no-${row.rank <= 3 ? row.rank : 'n'}`}>{row.rank}</span>
                <Avatar name={row.name} size={34} />
                <div className="grow rank-body">
                  <div className="rank-name">
                    <strong>{row.name}</strong>
                    {row.isMe ? <span className="muted small">（你）</span> : null}
                  </div>
                  <span className="meter-track" aria-hidden="true">
                    <span className="meter-fill" style={{ width: `${top ? Math.round((row.seconds / top) * 100) : 0}%` }} />
                  </span>
                </div>
                <span className="rank-time">
                  <Icon name="clock" size={14} /> {formatStudyTime(row.seconds)}
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </>
  );
}
