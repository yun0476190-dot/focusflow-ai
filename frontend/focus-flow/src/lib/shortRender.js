/**
 * Turns an approved 8-beat short script into vertical video frames drawn on a <canvas>.
 * ShortMaker records the canvas (plus AI narration or the teacher's microphone) with
 * MediaRecorder, so a short can be made in the browser without any video editor; nothing here
 * touches the DOM.
 */

export const SHORT_WIDTH = 720;
export const SHORT_HEIGHT = 1280;
export const SHORT_FPS = 30;

/** Reading speeds in Chinese characters per second (a normal speaking pace is about 4–5). */
export const SPEEDS = {
  slow: { label: '慢', charsPerSecond: 3.5 },
  normal: { label: '標準', charsPerSecond: 4.5 },
  fast: { label: '快', charsPerSecond: 5.5 },
};

/** YouTube treats vertical videos up to 3 minutes as Shorts. */
export const SHORTS_MAX_SECONDS = 180;

const BEAT_MIN_SECONDS = 3;
const BEAT_PAD_SECONDS = 0.8;
// With recorded narration: the 字卡 pops in first, the voice follows, then a short breath.
const VOICE_LEAD_SECONDS = 0.35;
const VOICE_TAIL_SECONDS = 0.55;

/**
 * Seconds for each beat, long enough to read its narration aloud at `speed`, plus a short
 * pause before the next beat. With `voiceSeconds` (the length of each beat's AI narration
 * clip) the beats follow the real voice instead: it starts `lead` seconds into the beat.
 */
export function buildTimeline(beats, speed = 'normal', voiceSeconds = null) {
  const { charsPerSecond } = SPEEDS[speed] || SPEEDS.normal;
  let start = 0;
  const segments = (beats || []).map((beat, index) => {
    const voiced = Array.isArray(voiceSeconds) && Number.isFinite(voiceSeconds[index]);
    const reading = voiced ? voiceSeconds[index] : String(beat.narration || '').length / charsPerSecond;
    const lead = voiced && reading > 0 ? VOICE_LEAD_SECONDS : 0;
    const pad = voiced ? VOICE_TAIL_SECONDS : BEAT_PAD_SECONDS;
    const duration = Math.max(BEAT_MIN_SECONDS, Math.round((lead + reading + pad) * 10) / 10);
    const end = Math.round((start + duration) * 10) / 10;
    const segment = { index, beat, start, end, lead, reading: Math.min(reading, duration - lead) };
    start = end;
    return segment;
  });
  return { segments, duration: start };
}

/** base64 (as the voiceover API returns audio) to an ArrayBuffer for decodeAudioData. */
export function base64ToArrayBuffer(base64) {
  const binary = atob(String(base64 || ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export function segmentAt(timeline, t) {
  const { segments } = timeline;
  if (!segments.length) return null;
  return segments.find((s) => t < s.end) || segments[segments.length - 1];
}

/**
 * Recording formats, best first. Chrome and Edge record MP4 (H.264/AAC, plays everywhere and
 * keeps its duration); Firefox only records WebM.
 */
const RECORDER_TYPES = [
  { mimeType: 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', extension: 'mp4' },
  { mimeType: 'video/mp4', extension: 'mp4' },
  { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
  { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
  { mimeType: 'video/webm', extension: 'webm' },
];

export function pickRecorderType(isTypeSupported) {
  if (typeof isTypeSupported !== 'function') return null;
  return RECORDER_TYPES.find((type) => isTypeSupported(type.mimeType)) || null;
}

export function canRecordShorts(win = globalThis) {
  return Boolean(win.MediaRecorder && win.HTMLCanvasElement?.prototype?.captureStream && pickRecorderType(win.MediaRecorder.isTypeSupported?.bind(win.MediaRecorder)));
}

// A line never starts with closing punctuation, so 「好。」 does not leave a lone 。 on a line.
const NO_LINE_START = new Set('，。、！？；：」』）》〉,.!?;:)]}…%');

/**
 * Breaks text into lines no wider than `maxWidth`, using `measure(text) -> width`. Chinese breaks
 * between any two characters; a run of Latin letters or digits (SQL, B+, 3NF) stays whole.
 */
export function wrapText(text, maxWidth, measure) {
  const tokens = String(text || '').match(/[A-Za-z0-9_+#.'-]+|\s+|./gsu) || [];
  const lines = [];
  let line = '';
  for (const token of tokens) {
    if (/^\s+$/.test(token)) {
      if (line) line += ' ';
      continue;
    }
    const next = line + token;
    if (!line || measure(next) <= maxWidth || NO_LINE_START.has(token)) {
      line = next;
      continue;
    }
    lines.push(line.trimEnd());
    line = token;
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

export function formatClock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Where a beat's facts come from, e.g. 出處：《主鍵與外來鍵》 3:12. */
export function citationFor(beat, evidenceByCode) {
  const seen = new Set();
  const parts = [];
  for (const code of beat.evidence || []) {
    const e = evidenceByCode.get(code);
    if (!e) continue;
    const label = `《${e.videoTitle || '課程影片'}》 ${formatClock(e.startSec || 0)}`;
    if (seen.has(label)) continue;
    seen.add(label);
    parts.push(label);
  }
  return parts.length ? `出處：${parts.slice(0, 2).join('、')}` : '';
}

/** Video description listing the lecture passages the script stands on. */
export function shortDescription({ topic, evidence, aiVoice = false }) {
  const sources = [...new Map((evidence || []).map((e) => [`${e.videoTitle}|${e.startSec}`, e])).values()]
    .sort((a, b) => String(a.videoTitle).localeCompare(String(b.videoTitle), 'zh-Hant') || (a.startSec || 0) - (b.startSec || 0))
    .slice(0, 6)
    .map((e) => `・《${e.videoTitle || '課程影片'}》 ${formatClock(e.startSec || 0)}`);
  return [topic ? `主題：${topic}` : null, sources.length ? `內容出自課程影片：\n${sources.join('\n')}` : null, aiVoice ? '腳本由 AI 依課程逐字稿產生，旁白為 AI 合成語音，經老師審核後製作。' : '腳本由 AI 依課程逐字稿產生，經老師審核後製作。']
    .filter(Boolean)
    .join('\n\n');
}

/* ------------------------------------------------------------------ drawing */

const FONT = '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", "Heiti TC", sans-serif';
const BG_TOP = '#7a1f2b';
const BG_BOTTOM = '#141012';
const TEXT = '#f3ece9';
// Each beat gets its own accent: red for the misconception, amber for the turn, green for the recap.
const BEAT_ACCENTS = {
  hook: '#ff7a2f',
  context: '#ff9152',
  misconception: '#dc3c3d',
  turn: '#fbb315',
  concept: '#ff7a2f',
  example: '#4cc9b0',
  recap: '#3ccf55',
  cta: '#ff7a2f',
};
const MARGIN = 56;

const easeOut = (x) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Largest font size (down to `min`) at which `text` fits in `maxLines` lines and `maxHeight` pixels. */
function fitLines(ctx, text, { weight, max, min, maxWidth, maxLines, lineHeight, maxHeight = Infinity }) {
  for (let size = max; size >= min; size -= 2) {
    ctx.font = `${weight} ${size}px ${FONT}`;
    const lines = wrapText(text, maxWidth, (s) => ctx.measureText(s).width);
    const fits = lines.length <= maxLines && lines.length * size * lineHeight <= maxHeight;
    if (fits || size <= min) return { size, lines: lines.slice(0, Math.min(maxLines, Math.max(1, Math.floor(maxHeight / (size * lineHeight))))) };
  }
  return { size: min, lines: [] };
}

/**
 * Draws the frame at `t` seconds: story-style progress bars, the beat's label and 字卡, the
 * narration as subtitles (the part already read is highlighted, so it doubles as a teleprompter)
 * and where the facts come from. `countdown` (3, 2, 1) overlays the get-ready count.
 */
export function drawShortFrame(ctx, { timeline, t, title, courseTitle, evidenceByCode = new Map(), countdown = 0, aiVoice = false }) {
  const W = SHORT_WIDTH;
  const H = SHORT_HEIGHT;
  const segment = segmentAt(timeline, t);
  const beat = segment?.beat || { key: 'hook', label: '', narration: '', onScreenText: title };
  const accent = BEAT_ACCENTS[beat.key] || BEAT_ACCENTS.hook;
  const local = segment ? t - segment.start : 0;

  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, BG_TOP);
  bg.addColorStop(0.55, BG_BOTTOM);
  bg.addColorStop(1, BG_BOTTOM);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  // Progress: one bar per beat.
  const gap = 8;
  const count = Math.max(1, timeline.segments.length);
  const barW = (W - MARGIN * 2 - gap * (count - 1)) / count;
  timeline.segments.forEach((s, i) => {
    const x = MARGIN + i * (barW + gap);
    const filled = t >= s.end ? 1 : t <= s.start ? 0 : (t - s.start) / (s.end - s.start);
    ctx.fillStyle = 'rgba(243, 236, 233, 0.25)';
    roundRect(ctx, x, 40, barW, 6, 3);
    ctx.fill();
    if (filled > 0) {
      ctx.fillStyle = TEXT;
      roundRect(ctx, x, 40, Math.max(6, barW * filled), 6, 3);
      ctx.fill();
    }
  });

  ctx.fillStyle = 'rgba(243, 236, 233, 0.75)';
  ctx.font = `500 26px ${FONT}`;
  ctx.fillText(courseTitle || 'FocusFlow', MARGIN, 100, W - MARGIN * 2 - 90);
  if (segment) {
    ctx.textAlign = 'right';
    ctx.fillText(`${segment.index + 1} / ${count}`, W - MARGIN, 100);
    ctx.textAlign = 'left';
  }

  const card = String(beat.onScreenText || (segment?.index === 0 ? title : '') || '').trim();

  // Beat label pill (left out when the 字卡 says the same thing).
  if (beat.label && beat.label !== card) {
    ctx.font = `700 28px ${FONT}`;
    const pillW = ctx.measureText(beat.label).width + 40;
    ctx.fillStyle = accent;
    roundRect(ctx, MARGIN, 140, pillW, 52, 26);
    ctx.fill();
    ctx.fillStyle = '#1a1012';
    ctx.fillText(beat.label, MARGIN + 20, 176);
  }

  // 字卡: pops in at the start of each beat, with the beat number faint behind it.
  const pop = easeOut(local / 0.45);
  ctx.save();
  ctx.globalAlpha = 0.08;
  ctx.fillStyle = TEXT;
  ctx.font = `900 260px ${FONT}`;
  ctx.textAlign = 'right';
  ctx.fillText(String((segment?.index ?? 0) + 1).padStart(2, '0'), W - MARGIN + 10, 520);
  ctx.restore();

  if (card) {
    const { size, lines } = fitLines(ctx, card, { weight: 900, max: 84, min: 52, maxWidth: W - MARGIN * 2, maxLines: 3, lineHeight: 1.2 });
    ctx.save();
    ctx.globalAlpha = pop;
    ctx.translate(0, (1 - pop) * 30);
    ctx.font = `900 ${size}px ${FONT}`;
    ctx.fillStyle = TEXT;
    const lineH = size * 1.2;
    const top = 330 + (3 - lines.length) * lineH * 0.5;
    lines.forEach((line, i) => ctx.fillText(line, MARGIN, top + i * lineH));
    ctx.fillStyle = accent;
    roundRect(ctx, MARGIN, top + (lines.length - 1) * lineH + 34, 120, 10, 5);
    ctx.fill();
    ctx.restore();
  }

  // Subtitles, highlighted up to where the narration should be by now.
  const narration = String(beat.narration || '');
  if (narration) {
    const { size, lines } = fitLines(ctx, narration, { weight: 700, max: 44, min: 30, maxWidth: W - MARGIN * 2, maxLines: 10, lineHeight: 1.5, maxHeight: 430 });
    const lineH = Math.round(size * 1.5);
    const boxTop = 720;
    const boxH = lines.length * lineH + 48;
    ctx.fillStyle = 'rgba(20, 16, 18, 0.55)';
    roundRect(ctx, MARGIN - 20, boxTop - 20, W - (MARGIN - 20) * 2, boxH, 24);
    ctx.fill();
    const into = local - (segment?.lead || 0);
    const spoken = segment && segment.reading > 0 && into > 0 ? Math.floor(narration.length * Math.min(1, into / segment.reading)) : 0;
    ctx.font = `700 ${size}px ${FONT}`;
    let shown = 0;
    lines.forEach((line, i) => {
      const y = boxTop + 24 + size + i * lineH;
      const read = Math.max(0, Math.min(line.length, spoken - shown));
      ctx.fillStyle = TEXT;
      ctx.fillText(line.slice(0, read), MARGIN, y);
      ctx.fillStyle = 'rgba(243, 236, 233, 0.45)';
      ctx.fillText(line.slice(read), MARGIN + ctx.measureText(line.slice(0, read)).width, y);
      shown += line.length;
    });
  }

  // Footer: the source, and the AI disclosure in the opening beat.
  ctx.font = `500 26px ${FONT}`;
  ctx.fillStyle = 'rgba(243, 236, 233, 0.8)';
  const disclosure = aiVoice ? 'AI 協助製作腳本與配音・內容出自課程影片' : 'AI 協助製作腳本・內容出自課程影片';
  const footer = segment?.index === 0 ? disclosure : citationFor(beat, evidenceByCode) || 'FocusFlow 課程短影片';
  ctx.fillText(footer, MARGIN, H - 72, W - MARGIN * 2);

  if (countdown > 0) {
    ctx.fillStyle = 'rgba(20, 16, 18, 0.72)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = TEXT;
    ctx.textAlign = 'center';
    ctx.font = `900 260px ${FONT}`;
    ctx.fillText(String(countdown), W / 2, H / 2 + 90);
    ctx.font = `600 34px ${FONT}`;
    ctx.fillText('準備開始', W / 2, H / 2 + 200);
    ctx.textAlign = 'left';
  }
}
