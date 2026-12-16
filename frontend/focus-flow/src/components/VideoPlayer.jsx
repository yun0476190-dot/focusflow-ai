import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { api, apiUrl } from '../lib/api.js';
import { createWatchTracker } from '../lib/watchTracker.js';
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
 * Reports what was actually played (see lib/watchTracker.js) every 15 s, when the tab is
 * hidden and when the player goes away, so the backend can store the resume point and mark
 * the video watched once 80 % of it was played. A report lost to a network or server error
 * is carried by the next one.
 */
function useWatchReporter(onReport, startPosition, playerApi, onPlayingChange) {
  const tracker = useRef(null);
  if (!tracker.current) tracker.current = createWatchTracker({ startPosition: startPosition || 0 });
  const reportRef = useRef(onReport);
  reportRef.current = onReport;
  const playingRef = useRef(onPlayingChange);
  playingRef.current = onPlayingChange;
  // Study time only runs while the video plays in a visible tab.
  const hidden = useRef(typeof document !== 'undefined' && document.visibilityState === 'hidden');

  const flush = useCallback(() => {
    const t = tracker.current;
    const report = t.take();
    if (!report || !reportRef.current) return;
    Promise.resolve()
      .then(() => reportRef.current(report))
      .catch((error) => {
        if (!error?.status || error.status >= 500) t.restore(report);
      });
  }, []);

  useEffect(() => {
    const id = setInterval(flush, REPORT_EVERY_MS);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hidden.current = true;
        const state = playerApi.current?.state?.();
        tracker.current.pause(state?.time);
        playingRef.current?.(false);
        flush();
      } else {
        hidden.current = false;
        // Back on the tab with the video still playing: count again from here.
        const state = playerApi.current?.state?.();
        if (state?.playing) {
          tracker.current.play(state.time, state.duration);
          playingRef.current?.(true);
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    // Closing or reloading the tab (Safari only promises pagehide).
    const onLeave = () => {
      tracker.current.pause();
      flush();
    };
    window.addEventListener('pagehide', onLeave);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onLeave);
      // Leaving the video (another lecture, another page): stop and save.
      tracker.current.pause();
      flush();
    };
  }, [flush, playerApi]);

  return useMemo(
    () => ({
      playing: (position, duration) => {
        if (hidden.current) return;
        tracker.current.play(position, duration);
        playingRef.current?.(true);
      },
      paused: (position) => {
        tracker.current.pause(position);
        playingRef.current?.(false);
        flush();
      },
      position: (position, duration) => tracker.current.time(position, duration),
      ended: (duration) => {
        tracker.current.ended(duration);
        playingRef.current?.(false);
        flush();
      },
    }),
    [flush],
  );
}

function YouTubePlayer({ youtubeVideoId, startAt, reporter, apiRef, onTime }) {
  const host = useRef(null);
  const player = useRef(null);
  const ready = useRef(false);
  // Before the first play YouTube may report 0 s even when it will start at `startAt`.
  const started = useRef(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let disposed = false;
    ready.current = false;
    started.current = false;
    let poll = null;
    loadYouTubeApi()
      .then((YT) => {
        if (disposed || !host.current) return;
        const mount = document.createElement('div');
        host.current.replaceChildren(mount);
        player.current = new YT.Player(mount, {
          videoId: youtubeVideoId,
          playerVars: { rel: 0, modestbranding: 1, playsinline: 1, ...(startAt ? { start: Math.floor(startAt) } : {}) },
          events: {
            onReady: () => {
              ready.current = true;
            },
            onStateChange: (event) => {
              const p = event.target;
              const t = p.getCurrentTime?.() || 0;
              const d = p.getDuration?.() || 0;
              if (event.data === YT.PlayerState.PLAYING) {
                started.current = true;
                reporter.playing(t, d);
              } else if (event.data === YT.PlayerState.ENDED) reporter.ended(d);
              else if (started.current) reporter.paused(t);
            },
          },
        });
        poll = setInterval(() => {
          const p = player.current;
          if (!ready.current || !p?.getCurrentTime) return;
          const t = p.getCurrentTime();
          if (started.current) reporter.position(t, p.getDuration?.());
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
    state() {
      const p = player.current;
      if (!ready.current || !p?.getPlayerState) return null;
      return { playing: p.getPlayerState() === window.YT?.PlayerState?.PLAYING, time: p.getCurrentTime?.() || 0, duration: p.getDuration?.() || 0 };
    },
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

function FilePlayer({ videoId, externalUrl, startAt, reporter, apiRef, onTime }) {
  const element = useRef(null);
  const [src, setSrc] = useState(externalUrl || null);
  const [error, setError] = useState(null);
  const pendingSeek = useRef(null);
  // Resume point, used once: a citation jump (pendingSeek) wins over it.
  const resumeAt = useRef(startAt || null);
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
    state() {
      const v = element.current;
      return v ? { playing: !v.paused && !v.ended, time: v.currentTime, duration: v.duration } : null;
    },
    element: () => element.current,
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
        } else if (resumeAt.current) {
          event.currentTarget.currentTime = resumeAt.current;
        }
        resumeAt.current = null;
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
 * ref.seekTo(seconds) jumps to a cited moment; startAt (seconds) is where it opens (resume).
 * Mount it with key={video.id}: the start point and the watch tracker belong to one video.
 */
export function VideoPlayer({ video, startAt = null, onReport, onTime, onPlayingChange, onEnded, ref }) {
  const [initialStart] = useState(startAt);
  const apiRef = useRef(null);
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  const base = useWatchReporter(onReport, initialStart, apiRef, onPlayingChange);
  const reporter = useMemo(() => ({ ...base, ended: (d) => { base.ended(d); endedRef.current?.(); } }), [base]);
  useImperativeHandle(ref, () => ({ seekTo: (sec) => apiRef.current?.seekTo(sec) ?? false }), []);
  const playback = video?.playback || { type: 'none' };

  return (
    <div className="player">
      {playback.type === 'youtube' ? (
        <YouTubePlayer key={video.id} youtubeVideoId={playback.youtubeVideoId} startAt={initialStart} reporter={reporter} apiRef={apiRef} onTime={onTime} />
      ) : playback.type === 'local' ? (
        <FilePlayer key={video.id} videoId={video.id} startAt={initialStart} reporter={reporter} apiRef={apiRef} onTime={onTime} />
      ) : playback.type === 'external' ? (
        <FilePlayer key={video.id} videoId={video.id} externalUrl={playback.url} startAt={initialStart} reporter={reporter} apiRef={apiRef} onTime={onTime} />
      ) : (
        <div className="player-fallback">
          <Icon name="video" size={32} />
          <p>此影片目前沒有可播放的來源，但仍可閱讀逐字稿並向 AI 助教提問。</p>
        </div>
      )}
    </div>
  );
}
