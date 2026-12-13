import { useEffect, useState } from 'react';
import { api, apiUrl } from '../../lib/api.js';
import { useAsync, useDocumentTitle } from '../../lib/hooks.js';
import { formatRelative } from '../../lib/format.js';
import { Icon } from '../../components/Icons.jsx';
import { Button, Empty, ErrorBox, PageHeader, Spinner } from '../../components/ui.jsx';

const SHORT_UNPLAYABLE = '這支短影片目前無法播放，請稍後再試或告訴老師。';

function ShortPlayer({ item }) {
  const [src, setSrc] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (item.playback.type !== 'local') return undefined;
    let alive = true;
    api.shorts
      .mediaToken(item.id)
      .then((r) => alive && setSrc(apiUrl(r.url)))
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [item.id, item.playback.type]);

  if (item.playback.type === 'youtube') {
    return (
      <iframe
        className="short-frame"
        src={`https://www.youtube.com/embed/${item.playback.youtubeVideoId}?autoplay=1&rel=0&playsinline=1`}
        title={item.title}
        allow="autoplay; encrypted-media; picture-in-picture"
        allowFullScreen
      />
    );
  }
  if (error) return <div className="short-frame short-error">{error}</div>;
  if (!src) return <div className="short-frame short-error"><span className="spinner" /></div>;
  return <video className="short-frame" src={src} controls autoPlay playsInline onError={() => setError(SHORT_UNPLAYABLE)} />;
}

export function ShortsWall() {
  useDocumentTitle('短影片牆');
  const courses = useAsync(() => api.courses.list(), []);
  const [courseId, setCourseId] = useState('');
  const wall = useAsync(() => api.shorts.wall({ courseId: courseId || undefined, limit: 12 }), [courseId]);
  const [playing, setPlaying] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const more = async () => {
    setLoadingMore(true);
    try {
      const next = await api.shorts.wall({ courseId: courseId || undefined, limit: 12, cursor: wall.data.nextCursor });
      wall.setData((d) => ({ items: [...d.items, ...next.items], nextCursor: next.nextCursor }));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <>
      <PageHeader
        title="短影片牆"
        subtitle="由同學常問的問題整理、經老師審核發布的一分鐘重點"
        actions={
          <select className="input" value={courseId} onChange={(e) => setCourseId(e.target.value)} aria-label="篩選課程">
            <option value="">全部課程</option>
            {(courses.data || []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        }
      />
      <ErrorBox error={wall.error} onRetry={wall.reload} />
      {wall.loading ? (
        <Spinner />
      ) : !wall.data?.items.length ? (
        <Empty icon="film" title="還沒有短影片">老師發布短影片後會出現在這裡。</Empty>
      ) : (
        <>
          <div className="shorts-grid">
            {wall.data.items.map((item) => (
              <article key={item.id} className="short-card">
                {playing === item.id ? (
                  <ShortPlayer item={item} />
                ) : (
                  <button type="button" className="short-cover" onClick={() => setPlaying(item.id)} aria-label={`播放 ${item.title}`}>
                    {item.thumbnail ? <img src={item.thumbnail} alt="" loading="lazy" /> : <span className="short-cover-text">{item.title}</span>}
                    <span className="short-play">
                      <Icon name="play" size={26} />
                    </span>
                  </button>
                )}
                <div className="short-info">
                  <h3 className="clamp-2">{item.title}</h3>
                  <span className="muted small">
                    {item.courseTitle} · {formatRelative(item.publishedAt)}
                  </span>
                </div>
              </article>
            ))}
          </div>
          {wall.data.nextCursor ? (
            <div className="center pad">
              <Button loading={loadingMore} onClick={more}>
                載入更多
              </Button>
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
