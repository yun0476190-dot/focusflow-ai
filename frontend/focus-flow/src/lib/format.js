export function formatSeconds(value) {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** "mm:ss", "h:mm:ss" or plain seconds -> seconds; null when unreadable (same rules as the server). */
export function parseClock(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  const text = String(value ?? '').trim().replace(/：/g, ':');
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  const parts = text.split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
  return parts.map(Number).reduce((sum, part) => sum * 60 + part, 0);
}

export function formatDuration(seconds) {
  const total = Math.round(Number(seconds) || 0);
  if (total < 60) return `${total} 秒`;
  const minutes = Math.round(total / 60);
  if (minutes < 60) return `${minutes} 分鐘`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小時 ${rest} 分` : `${hours} 小時`;
}

const dateTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const dateOnly = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' });

export function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateTime.format(date);
}

export function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateOnly.format(date);
}

export function formatRelative(value, now = Date.now()) {
  if (!value) return '—';
  const diff = Math.round((now - new Date(value).getTime()) / 1000);
  if (diff < 45) return '剛剛';
  if (diff < 3600) return `${Math.round(diff / 60)} 分鐘前`;
  if (diff < 86400) return `${Math.round(diff / 3600)} 小時前`;
  if (diff < 86400 * 7) return `${Math.round(diff / 86400)} 天前`;
  return formatDate(value);
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatPercent(ratio) {
  if (ratio === null || ratio === undefined) return '—';
  return `${Math.round(ratio * 100)}%`;
}

export const ROLE_LABELS = { student: '學生', teacher: '教師', admin: '管理員' };
export const COURSE_STATUS_LABELS = { draft: '草稿', published: '已發布', archived: '已封存' };
export const PROCESSING_LABELS = { queued: '排隊中', processing: '處理中', completed: '已完成', failed: '失敗' };
export const QUESTION_STATUS_LABELS = { answered: '已回答', no_match: '資料不足', failed: '失敗' };
export const SOURCE_LABELS = { api: '網站', line: 'LINE', debug: '測試' };
export const BATCH_STATUS_LABELS = { creating: '建立中', processing: '處理中', completed: '完成', partial: '部分失敗', failed: '失敗' };
export const SCRIPT_STATUS_LABELS = {
  evidence_ready: '證據已凍結',
  generated: '待審核',
  changes_requested: '需修改',
  approved: '已核准',
  dismissed: '已捨棄',
};
export const ASSET_STATUS_LABELS = { draft: '草稿', ready: '可發布', published: '已發布', archived: '已封存' };
export const REVIEW_STATUS_LABELS = { pending: '待審核', approved: '已核准', rejected: '已退回' };
export const REVIEW_REASON_LABELS = {
  contentIncorrect: '內容錯誤',
  audioIssue: '聲音問題',
  visualQuality: '畫面品質',
  subtitleIssue: '字幕問題',
  incomplete: '內容不完整',
  other: '其他',
};
export const BEAT_LABELS = {
  hook: '開場鉤子',
  context: '情境',
  misconception: '常見誤解',
  turn: '轉折',
  concept: '核心觀念',
  example: '例子',
  recap: '重點回顧',
  cta: '行動呼籲',
};
export const FEEDBACK_CATEGORY_LABELS = {
  login_account: '登入／帳號',
  course_video: '課程影片',
  ai_qa: 'AI 問答',
  line_bot: 'LINE 助教',
  shorts: '短影片',
  ui_operation: '介面操作',
  other: '其他',
};
export const FEEDBACK_SEVERITY_LABELS = { blocking: '完全無法使用', partial: '部分功能異常', minor: '小問題／建議' };
export const FEEDBACK_STATUS_LABELS = { open: '待處理', in_progress: '處理中', resolved: '已解決', closed: '已關閉' };
export const EVENT_LABELS = {
  login: '登入',
  watch: '觀看',
  video_open: '開啟影片',
  ask: '提問',
  clip_view: '片段觀看',
  short_script_generate: '產生腳本',
  short_voice_generate: '產生 AI 配音',
  weekly_quiz_generate: '產生自我複習題',
};

/** Tone for <Badge>: maps a status to a semantic color + the label shown beside it. */
export function statusTone(status) {
  switch (status) {
    case 'completed':
    case 'answered':
    case 'published':
    case 'approved':
    case 'resolved':
    case 'active':
    case 'playable':
    case 'ready':
      return 'good';
    case 'processing':
    case 'queued':
    case 'pending':
    case 'in_progress':
    case 'generated':
    case 'evidence_ready':
    case 'creating':
      return 'info';
    case 'no_match':
    case 'partial':
    case 'changes_requested':
    case 'draft':
    case 'open':
      return 'warning';
    case 'failed':
    case 'rejected':
    case 'unavailable':
      return 'critical';
    default:
      return 'neutral';
  }
}

export function truncate(text, max) {
  const value = String(text || '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
