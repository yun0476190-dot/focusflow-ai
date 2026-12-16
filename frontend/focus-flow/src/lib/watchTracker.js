/**
 * Tracks what a student actually played, in media time, for the progress report:
 *   ranges     – [start, end] stretches played since the last report; a seek closes the
 *                current stretch and starts a new one, so dragging to the end adds nothing
 *   watchedSec – wall-clock playing time in a visible tab (study time; the server checks it)
 *   positionSec – where to resume
 * A hidden tab stops only the study-time clock: what plays there still counts toward 看完.
 * A position step counts as playback when it is no larger than MAX_PLAYBACK_RATE times the
 * wall-clock time since the previous step (players offer up to 2x); larger steps are seeks.
 * The backend applies its own, slightly looser limit (utils/watchRanges.js).
 */
export const MAX_PLAYBACK_RATE = 2.5;
const STEP_TOLERANCE_SEC = 1.5;
const MIN_POSITION_CHANGE_SEC = 2;

/** startPosition: where the player opens (a resume point), already known to the server. */
export function createWatchTracker({ now = () => Date.now(), startPosition = 0, hidden = false } = {}) {
  const s = {
    playing: false,
    hidden,
    rangeStart: null,
    lastPos: startPosition,
    lastWall: 0,
    ranges: [],
    playingSince: null,
    accumulated: 0,
    position: startPosition,
    duration: 0,
    ended: false,
    reportedPosition: startPosition,
    // Whether the last report said study time was running (playing in a visible tab).
    sentCounting: false,
  };

  const counting = () => s.playing && !s.hidden;

  const isPlaybackStep = (pos, wall) => {
    const step = pos - s.lastPos;
    return step >= -0.1 && step <= ((wall - s.lastWall) / 1000) * MAX_PLAYBACK_RATE + STEP_TOLERANCE_SEC;
  };

  const pushRange = (start, end) => {
    if (end - start >= 0.1) s.ranges.push([Math.round(start * 10) / 10, Math.round(end * 10) / 10]);
  };

  /** Ends the open stretch at `pos` if that was reached by playing, else where playing stopped. */
  const closeRange = (pos) => {
    if (s.rangeStart === null) return;
    const end = pos !== undefined && pos >= s.lastPos && isPlaybackStep(pos, now()) ? pos : s.lastPos;
    pushRange(s.rangeStart, end);
    s.rangeStart = null;
  };

  const stopClock = () => {
    if (s.playingSince) s.accumulated += (now() - s.playingSince) / 1000;
    s.playingSince = null;
  };

  const setDuration = (duration) => {
    if (Number.isFinite(duration) && duration > 0) s.duration = duration;
  };

  return {
    /** The player started (or resumed) playing at `pos`. */
    play(pos, duration) {
      setDuration(duration);
      if (!s.playingSince && !s.hidden) s.playingSince = now();
      if (s.rangeStart === null) s.rangeStart = pos;
      s.lastPos = pos;
      s.lastWall = now();
      s.position = pos;
      s.playing = true;
    },
    /** The player paused, buffered or stopped; `pos` may already be the target of a seek. */
    pause(pos) {
      stopClock();
      closeRange(pos);
      s.playing = false;
      if (Number.isFinite(pos)) s.position = pos;
    },
    /** The tab was hidden: playback goes on counting toward 看完, but not as study time. */
    hide() {
      stopClock();
      s.hidden = true;
    },
    /** The tab is visible again: study time resumes if the video is still playing. */
    show() {
      s.hidden = false;
      if (s.playing && !s.playingSince) s.playingSince = now();
    },
    isPlaying: () => s.playing,
    /** Periodic position (timeupdate / polling). */
    time(pos, duration) {
      setDuration(duration);
      s.position = pos;
      if (!s.playing) return;
      const wall = now();
      if (s.rangeStart === null) s.rangeStart = pos;
      else if (!isPlaybackStep(pos, wall)) {
        closeRange();
        s.rangeStart = pos;
      }
      s.lastPos = pos;
      s.lastWall = wall;
    },
    ended(duration) {
      setDuration(duration);
      stopClock();
      closeRange(s.duration || undefined);
      s.playing = false;
      s.position = s.duration || s.position;
      s.ended = true;
    },
    /**
     * Takes everything since the last report (null when there is nothing worth sending). An
     * open stretch is split at the last position so playback continues into the next report.
     */
    take() {
      if (s.playingSince) {
        const t = now();
        s.accumulated += (t - s.playingSince) / 1000;
        s.playingSince = t;
      }
      if (s.rangeStart !== null && s.lastPos > s.rangeStart) {
        pushRange(s.rangeStart, s.lastPos);
        s.rangeStart = s.lastPos;
      }
      const watchedSec = Math.floor(s.accumulated);
      // A seek while paused is still worth sending: it moves the resume point.
      const moved = s.reportedPosition === null || Math.abs(s.position - s.reportedPosition) >= MIN_POSITION_CHANGE_SEC;
      const stoppedNow = !counting() && s.sentCounting;
      if (!s.ranges.length && watchedSec <= 0 && !s.ended && !moved && !stoppedNow) return null;
      s.sentCounting = counting();
      s.accumulated -= watchedSec;
      const report = {
        // Paused, ended, left or in a hidden tab: the server ends this stretch of study time.
        stopped: !counting(),
        watchedSec,
        positionSec: Math.round(s.position),
        durationSec: Math.round(s.duration) || undefined,
        ranges: s.ranges,
      };
      s.ranges = [];
      s.ended = false;
      s.reportedPosition = s.position;
      return report;
    },
    /** Puts a report back after it failed to send, so the next one carries it. */
    restore(report) {
      if (!report) return;
      s.ranges = [...report.ranges, ...s.ranges];
      s.accumulated += report.watchedSec;
      s.reportedPosition = null;
    },
  };
}
