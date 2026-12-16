import { api } from '../../lib/api.js';
import { useAsync, useDocumentTitle } from '../../lib/hooks.js';
import { formatDateTime, formatSeconds } from '../../lib/format.js';
import { navigate } from '../../lib/router.jsx';
import { Badge, Button, Empty, ErrorBox, PageHeader, Spinner } from '../../components/ui.jsx';
import { Icon } from '../../components/Icons.jsx';

/** Where a history row reopens the video: the course page resumes it from the saved point. */
export function historyLink(item) {
  const t = item.completed || item.resumeSec === null ? 0 : item.resumeSec;
  return `/courses/${item.courseId}?video=${item.videoId}&t=${Math.floor(t || 0)}`;
}

/** "觀看紀錄": every video the student has played, newest first, ready to continue. */
export function WatchHistory() {
  useDocumentTitle('觀看紀錄');
  const history = useAsync(() => api.watchHistory(), []);
  const items = history.data?.items || [];

  return (
    <>
      <PageHeader title="觀看紀錄" subtitle="看過的影片都在這裡，點一下就從上次的位置繼續" />
      {history.loading && !history.data ? <Spinner /> : null}
      <ErrorBox error={history.error} onRetry={history.reload} />
      {history.data && !items.length ? (
        <Empty icon="video" title="還沒有觀看紀錄">
          到「我的課程」播放影片後，紀錄會自動出現在這裡。
        </Empty>
      ) : null}
      <ul className="history-list">
        {items.map((item) => (
          <li key={`${item.courseId}:${item.videoId}`} className="history-row">
            <button
              type="button"
              className="history-thumb"
              disabled={!item.available}
              onClick={() => navigate(historyLink(item))}
              aria-label={`${item.completed ? '重看' : '繼續觀看'}《${item.title}》`}
            >
              {item.thumbnailUrl ? <img src={item.thumbnailUrl} alt="" loading="lazy" /> : <Icon name="video" size={28} />}
              <span className="history-thumb-bar" aria-hidden="true">
                <span style={{ width: `${item.watchedPercent || 0}%` }} />
              </span>
            </button>
            <div className="grow history-body">
              <strong className="history-title">{item.title}</strong>
              <div className="muted small">
                {item.courseTitle}
                {item.week !== null ? `・第 ${item.week} 週` : ''}
              </div>
              <div className="muted small">
                上次觀看 {formatDateTime(item.lastWatchedAt)}
                {item.resumeSec ? `・看到 ${formatSeconds(item.resumeSec)}` : ''}
              </div>
              <div className="history-meta">
                {/* The percentage is unknown until the player has told the video's length. */}
                {item.completed ? (
                  <Badge tone="good" label="已完成" />
                ) : Number.isFinite(item.watchedPercent) ? (
                  <Badge tone="info" label={`已看 ${item.watchedPercent}%`} />
                ) : (
                  <Badge tone="info" label="看過" />
                )}
                {!item.available ? <Badge tone="neutral" label="目前無法觀看" /> : null}
              </div>
            </div>
            {item.available ? (
              <Button size="sm" variant={item.completed ? 'secondary' : 'primary'} icon="play" onClick={() => navigate(historyLink(item))}>
                {item.completed ? '已完成・重看' : '繼續觀看'}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}
