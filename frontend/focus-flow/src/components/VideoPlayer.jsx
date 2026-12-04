import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { api, apiUrl } from '../lib/api.js';
import { Icon } from './Icons.jsx';

const REPORT_EVERY_MS = 15000;

let youtubeApi = null;
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (youtubeApi) return youtubeApi;
  youtubeApi = new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve(window.YT);
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      youtubeApi = null;
      reject(new Error('YouTube 播放器載入失敗'));
    };
    document.head.appendChild(script);
  });
  return youtubeApi;
}

/**
 * Tracks real playing time and reports it (watchedSec since the last report, current
 * position) so the backend can mark the video watched at 80 %.
 */
function useWatchReporter(onReport) {
  const state = useRef({ playingSince: null, accumulated: 0, position: 0, duration: 0, ended: false });
  const reportRef = useRef(onReport);
  reportRef.current = onReport;

  const flush = useCallback(() => {
    const s = state.current;
    const now = Date.now();
    if (s.playingSince) {
      s.accumulated += (now - s.playingSince) / 1000;
      s.playingSince = now;
    }
    const watchedSec = Math.round(s.accumulated);
    if (watchedSec <= 0 && !s.ended) return;
    s.accumulated -= watchedSec;
    const completed = s.ended;
    s.ended = false;
    reportRef.current?.({ watchedSec, positionSec: Math.round(s.position), durationSec: Math.round(s.duration) || undefined, completed });
  }, []);

  useEffect(() => {
    const id = setInterval(flush, REPORT_EVERY_MS);
    const onHide = () => document.visibilityState === 'hidden' && flush();
    document.addEventListener('visibilitychange', onHide);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onHide);
      flush();
    };
  }, [flush]);

  return {
    playing(position, duration) {
      const s = state.current;
      s.position = position;
      if (duration) s.duration = duration;
      if (!s.playingSince) s.playingSince = Date.now();
    },
    paused(position) {
      const s = state.current;
      if (s.playingSince) s.accumulated += (Date.now() - s.playingSince) / 1000;
      s.playingSince = null;
      if (position !== undefined) s.position = position;
    },
    position(position, duration) {
      state.current.position = position;
      if (duration) state.current.duration = duration;
    },
    ended(duration) {
      const s = state.current;
      if (s.playingSince) s.accumulated += (Date.now() - s.playingSince) / 1000;
      s.playingSince = null;
      s.position = duration || s.position;
      s.ended = true;
      flush();
    },
  };
}

function YouTubePlayer({ youtubeVideoId, reporter, apiRef, onTime }) {
  const host = useRef(null);
  const player = useRef(null);
  const ready = useRef(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let disposed = false;
    ready.current = false;
    let poll = null;
    loadYouTubeApi()
      .then((YT) => {
        if (disposed || !host.current) return;
        const mount = document.createElement('div');
        host.current.replaceChildren(mount);
        player.current = new YT.Player(mount, {
          videoId: youtubeVideoId,
          playerVars: { rel: 0, modestbranding: 1, playsinline: 1 },
          events: {
            onReady: () => {
              ready.current = true;
            },
            onStateChange: (event) => {
              const p = event.target;
              const t = p.getCurrentTime?.() || 0;
              const d = p.getDuration?.() || 0;
              if (event.data === YT.PlayerState.PLAYING) reporter.playing(t, d);
              else if (event.data === YT.PlayerState.ENDED) reporter.ended(d);
              else reporter.paused(t);
            },
          },
        });
        poll = setInterval(() => {
          const p = player.current;
          if (!ready.current || !p?.getCurrentTime) return;
          const t = p.getCurrentTime();
          reporter.position(t, p.getDuration?.());
          onTime?.(t);
        }, 1000);
      })
      .catch((e) => !disposed && setError(e.message));
    return () => {
      disposed = true;
      clearInterval(poll);
      try {
        player.current?.destroy?.();
      } catch {
        /* iframe already gone */
      }
      player.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [youtubeVideoId]);

  apiRef.current = {
    seekTo(sec) {
      const p = player.current;
      if (!ready.current || !p?.seekTo) return false;
      p.seekTo(sec, true);
      p.playVideo?.();
      return true;
    },
  };

  if (error) {
    return (
      <div className="player-fallback">
        <p>{error}</p>
        <a className="btn btn-secondary" href={`https://www.youtube.com/watch?v=${youtubeVideoId}`} target="_blank" rel="noreferrer">
          <Icon name="external" /> 在 YouTube 開啟
        </a>
      </div>
    );
  }
  return <div className="player-frame" ref={host} />;
}

function FilePlayer({ videoId, externalUrl, reporter, apiRef, onTime }) {
  const element = useRef(null);
  const [src, setSrc] = useState(externalUrl || null);
  const [error, setError] = useState(null);
  const pendingSeek = useRef(null);
  const refreshing = useRef(false);

  const loadToken = useCallback(async () => {
    const result = await api.videos.mediaToken(videoId);
    return apiUrl(result.url);
  }, [videoId]);

  useEffect(() => {
    if (externalUrl) return undefined;
    let alive = true;
    loadToken()
      .then((url) => alive && setSrc(url))
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [externalUrl, loadToken]);

  apiRef.current = {
    seekTo(sec) {
      const v = element.current;
      if (!v) return false;
      if (v.readyState >= 1) {
        v.currentTime = sec;
        v.play?.().catch(() => {});
      } else pendingSeek.current = sec;
      return true;
    },
  };

  if (error) return <div className="player-fallback">{error}</div>;
  if (!src) return <div className="player-fallback"><span className="spinner" /></div>;
  return (
    <video
      ref={element}
      className="player-video"
      src={src}
      controls
      preload="metadata"
      playsInline
      onLoadedMetadata={(event) => {
        if (pendingSeek.current !== null) {
          event.currentTarget.currentTime = pendingSeek.current;
          pendingSeek.current = null;
        }
      }}
      onPlay={(event) => reporter.playing(event.currentTarget.currentTime, event.currentTarget.duration)}
      onPause={(event) => reporter.paused(event.currentTarget.currentTime)}
      onEnded={(event) => reporter.ended(event.currentTarget.duration)}
      onTimeUpdate={(event) => {
        reporter.position(event.currentTarget.currentTime, event.currentTarget.duration);
        onTime?.(event.currentTarget.currentTime);
      }}
      onError={async (event) => {
        // The media token is short-lived: on a failed range request fetch a new one and resume.
        if (externalUrl || refreshing.current) {
          if (externalUrl) setError('無法播放此網址，請改用下方連結開啟');
          return;
        }
        refreshing.current = true;
        const at = event.currentTarget.currentTime || 0;
        try {
          pendingSeek.current = at;
          setSrc(await loadToken());
        } catch (e) {
          setError(e.message);
        } finally {
          setTimeout(() => {
            refreshing.current = false;
          }, 5000);
        }
      }}
    />
  );
}

/**
 * Plays a course video from YouTube, the backend (token-protected stream) or an external URL.
 * ref.seekTo(seconds) jumps to a cited moment.
 */
export function VideoPlayer({ video, onReport, onTime, ref }) {
  const reporter = useWatchReporter(onReport);
  const apiRef = useRef(null);
  useImperativeHandle(ref, () => ({ seekTo: (sec) => apiRef.current?.seekTo(sec) ?? false }), []);
  const playback = video?.playback || { type: 'none' };

  return (
    <div className="player">
      {playback.type === 'youtube' ? (
        <YouTubePlayer key={video.id} youtubeVideoId={playback.youtubeVideoId} reporter={reporter} apiRef={apiRef} onTime={onTime} />
      ) : playback.type === 'local' ? (
        <FilePlayer key={video.id} videoId={video.id} reporter={reporter} apiRef={apiRef} onTime={onTime} />
      ) : playback.type === 'external' ? (
        <FilePlayer key={video.id} videoId={video.id} externalUrl={playback.url} reporter={reporter} apiRef={apiRef} onTime={onTime} />
      ) : (
        <div className="player-fallback">
          <Icon name="video" size={32} />
          <p>此影片目前沒有可播放的來源，但仍可閱讀逐字稿並向 AI 助教提問。</p>
        </div>
      )}
    </div>
  );
}
