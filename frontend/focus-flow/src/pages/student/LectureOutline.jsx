import { api } from '../../lib/api.js';
import { useAsync } from '../../lib/hooks.js';
import { formatSeconds } from '../../lib/format.js';
import { ErrorBox, Spinner } from '../../components/ui.jsx';

const SOURCE_NOTES = {
  ai: '由 AI 依逐字稿整理，可能有疏漏，請以影片內容為準。',
  extractive: '從逐字稿中擷取的句子。',
  teacher: '老師整理的版本。',
};

/** Index of the chapter playing at `time` (-1 before the first one). */
export function activeChapterIndex(chapters, time) {
  let index = -1;
  for (let i = 0; i < chapters.length; i += 1) {
    if (chapters[i].startSec <= time + 0.5) index = i;
    else break;
  }
  return index;
}

/** "章節與重點" of one lecture: key points, then chapters that jump the player. */
export function LectureOutline({ videoId, currentTime, onSeek }) {
  const outline = useAsync(() => api.videos.outline(videoId), [videoId]);
  if (outline.loading) return <Spinner label="正在整理章節與重點…" />;
  if (outline.error) return <ErrorBox error={outline.error} onRetry={outline.reload} />;
  const data = outline.data;
  if (!data || (!data.summary.length && !data.chapters.length)) {
    return <p className="muted pad">這支影片還沒有章節與重點；影片處理完成、有逐字稿之後會自動整理。</p>;
  }
  const active = activeChapterIndex(data.chapters, currentTime);
  return (
    <div className="outline">
      {data.summary.length ? (
        <section className="outline-summary">
          <h3>這一講的重點</h3>
          <ul>
            {data.summary.map((point, index) => (
              <li key={index}>{point}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {data.chapters.length ? (
        <section>
          <h3>章節</h3>
          <ol className="chapter-list">
            {data.chapters.map((chapter, index) => (
              <li key={`${chapter.startSec}-${index}`}>
                <button
                  type="button"
                  className={`chapter${index === active ? ' active' : ''}`}
                  aria-current={index === active ? 'true' : undefined}
                  onClick={() => onSeek(chapter.startSec)}
                >
                  <span className="timestamp">{formatSeconds(chapter.startSec)}</span>
                  <span>{chapter.title}</span>
                </button>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {SOURCE_NOTES[data.source] ? <p className="muted small">{SOURCE_NOTES[data.source]}</p> : null}
    </div>
  );
}
