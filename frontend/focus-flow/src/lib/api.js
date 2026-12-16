import { clearSession, getToken } from './session.js';

export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message || '發生未預期的錯誤');
    this.name = 'ApiError';
    this.status = status;
    this.code = code || 'UNKNOWN_ERROR';
    this.details = details;
  }
}

/** Absolute URL for a backend path (media URLs returned by the API are paths). */
export function apiUrl(path) {
  if (!path) return path;
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE}${path}`;
}

function buildQuery(query) {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

/**
 * Calls the API and unwraps the { success, data } envelope. A 401 on an authenticated call
 * ends the session (expired / revoked token); login failures are left to the caller.
 * keepalive lets a small request finish while the page is being closed (progress reports).
 */
export async function request(method, path, { body, form, query, signal, raw = false, keepalive = false } = {}) {
  const token = getToken();
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(`${API_BASE}${path}${buildQuery(query)}`, { method, headers, body: payload, signal, ...(keepalive ? { keepalive: true } : {}) });
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError(0, 'NETWORK_ERROR', '無法連線到伺服器，請確認網路或稍後再試');
  }
  if (raw) {
    if (!response.ok) {
      const error = (await response.json().catch(() => null))?.error || {};
      throw new ApiError(response.status, error.code || 'HTTP_ERROR', error.message || `請求失敗（${response.status}）`, error.details);
    }
    return response;
  }
  let json = null;
  const text = await response.text();
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (!response.ok || !json || json.success === false) {
    const error = json?.error || {};
    const apiError = new ApiError(response.status, error.code, error.message || `請求失敗（${response.status}）`, error.details);
    if (response.status === 401 && token && ['UNAUTHORIZED', 'INVALID_TOKEN', 'TOKEN_EXPIRED'].includes(apiError.code)) {
      clearSession();
    }
    throw apiError;
  }
  return json.data;
}

/**
 * Multipart upload with progress (fetch cannot report upload progress). Same envelope and
 * session handling as request(). onProgress receives 0–1.
 */
export function uploadWithProgress(method, path, form, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, `${API_BASE}${path}`);
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.loaded / event.total);
    };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', '上傳中斷，請確認網路後重試'));
    xhr.onload = () => {
      let json = null;
      try {
        json = JSON.parse(xhr.responseText);
      } catch {
        json = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && json?.success !== false && json) return resolve(json.data);
      const error = json?.error || {};
      if (xhr.status === 413) return reject(new ApiError(413, error.code || 'FILE_TOO_LARGE', error.message || '檔案太大'));
      const apiError = new ApiError(xhr.status, error.code, error.message || `上傳失敗（${xhr.status}）`, error.details);
      if (xhr.status === 401 && token && ['UNAUTHORIZED', 'INVALID_TOKEN', 'TOKEN_EXPIRED'].includes(apiError.code)) clearSession();
      reject(apiError);
    };
    xhr.send(form);
  });
}

const get = (path, query, options) => request('GET', path, { query, ...options });
const post = (path, body, options) => request('POST', path, { body: body ?? {}, ...options });
const patch = (path, body) => request('PATCH', path, { body: body ?? {} });
const put = (path, body) => request('PUT', path, { body: body ?? {} });
const del = (path) => request('DELETE', path);
const postForm = (path, form) => request('POST', path, { form });
const putForm = (path, form) => request('PUT', path, { form });

/**
 * Downloads an authenticated file (CSV exports) under the name the server suggests in
 * Content-Disposition (filename* carries the Chinese name). Returns that name.
 */
export async function downloadFile(path, query) {
  const response = await request('GET', path, { query, raw: true });
  const disposition = response.headers.get('content-disposition') || '';
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plain = disposition.match(/filename="([^"]+)"/i);
  const name = encoded ? decodeURIComponent(encoded[1]) : plain ? plain[1] : 'download.csv';
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return name;
}

/** Fetches an authenticated binary resource and returns an object URL (caller revokes it). */
export async function fetchObjectUrl(path) {
  const response = await request('GET', path, { raw: true });
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

export const api = {
  system: {
    health: () => get('/api/health'),
    publicConfig: () => get('/api/config/public'),
  },
  auth: {
    register: (body) => post('/api/auth/register', body),
    login: (body) => post('/api/auth/login', body),
    adminLogin: (body) => post('/api/auth/admin/login', body),
    requestReset: (email) => post('/api/auth/password-reset/request', { email }),
    confirmReset: (body) => post('/api/auth/password-reset/confirm', body),
    logout: () => post('/api/auth/logout'),
    logoutAll: () => post('/api/auth/logout-all'),
    me: () => get('/api/auth/me'),
    updateMe: (body) => patch('/api/auth/me', body),
    changePassword: (body) => post('/api/auth/change-password', body),
    uploadAvatar: (file) => {
      const form = new FormData();
      form.append('avatar', file);
      return putForm('/api/auth/me/avatar', form);
    },
    avatarPath: '/api/auth/me/avatar',
  },
  courses: {
    list: (query) => get('/api/courses', query),
    create: (body) => post('/api/courses', body),
    get: (id) => get(`/api/courses/${id}`),
    join: (code) => post('/api/courses/join', { code }),
    regenerateJoinCode: (id) => post(`/api/courses/${id}/join-code`),
    disableJoinCode: (id) => del(`/api/courses/${id}/join-code`),
    update: (id, body) => patch(`/api/courses/${id}`, body),
    sandbox: (id) => get(`/api/courses/${id}/sandbox`),
    checkSandbox: (id, sqlSetup) => post(`/api/courses/${id}/sandbox/check`, { sqlSetup }),
    remove: (id) => del(`/api/courses/${id}`),
    videos: (id) => get(`/api/courses/${id}/videos`),
    uploadVideo: (id, { file, subtitle, title, week, lesson }, onProgress) => {
      const form = new FormData();
      if (title) form.append('title', title);
      if (week !== '' && week != null) form.append('week', String(week));
      if (lesson !== '' && lesson != null) form.append('lesson', String(lesson));
      form.append('video', file);
      if (subtitle) form.append('subtitle', subtitle);
      return uploadWithProgress('POST', `/api/courses/${id}/videos`, form, onProgress);
    },
    linkVideo: (id, body, subtitle) => {
      if (!subtitle) return post(`/api/courses/${id}/videos/link`, body);
      const form = new FormData();
      Object.entries(body).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== '') form.append(key, String(value));
      });
      form.append('subtitle', subtitle);
      return postForm(`/api/courses/${id}/videos/link`, form);
    },
    mountable: (id) => get(`/api/courses/${id}/videos/mountable`),
    attach: (id, videoId) => post(`/api/courses/${id}/videos/${videoId}/attach`),
    detach: (id, videoId) => del(`/api/courses/${id}/videos/${videoId}/attach`),
    videoOpened: (id, videoId) => post(`/api/courses/${id}/videos/${videoId}/open`),
    // keepalive: the report sent while the tab closes must still arrive (it holds the resume point).
    videoProgress: (id, videoId, body) => post(`/api/courses/${id}/videos/${videoId}/progress`, body, { keepalive: true }),
    createBatch: (id, files, titles, onProgress) => {
      const form = new FormData();
      form.append('titles', JSON.stringify(titles));
      files.forEach((file) => form.append('videos', file));
      return uploadWithProgress('POST', `/api/courses/${id}/video-batches`, form, onProgress);
    },
    batches: (id) => get(`/api/courses/${id}/video-batches`),
    enrollments: (id) => get(`/api/courses/${id}/enrollments`),
    enroll: (id, email) => post(`/api/courses/${id}/enrollments`, { email }),
    importStudents: (id, file) => {
      const form = new FormData();
      form.append('file', file);
      return postForm(`/api/courses/${id}/enrollments/import`, form);
    },
    revoke: (id, studentId) => del(`/api/courses/${id}/enrollments/${studentId}`),
    commonQuestions: (id, query) => get(`/api/courses/${id}/common-questions`, query),
    faqs: (id) => get(`/api/courses/${id}/faqs`),
    clearFaqs: (id) => del(`/api/courses/${id}/faqs`),
    deleteFaq: (id, faqId) => del(`/api/courses/${id}/faqs/${faqId}`),
    createFaq: (id, body) => post(`/api/courses/${id}/faqs`, body),
    updateFaq: (id, faqId, body) => patch(`/api/courses/${id}/faqs/${faqId}`, body),
    teacherQuestions: (id, query) => get(`/api/courses/${id}/teacher-questions`, query),
    ratings: (id, query) => get(`/api/courses/${id}/answer-ratings`, query),
    announcements: (id) => get(`/api/courses/${id}/announcements`),
    createAnnouncement: (id, body) => post(`/api/courses/${id}/announcements`, body),
    deleteAnnouncement: (id, announcementId) => del(`/api/courses/${id}/announcements/${announcementId}`),
    exportQuestions: (id) => downloadFile(`/api/courses/${id}/exports/questions`),
    exportStudents: (id) => downloadFile(`/api/courses/${id}/exports/students`),
    conversations: (id) => get(`/api/courses/${id}/conversations`),
    createConversation: (id, body) => post(`/api/courses/${id}/conversations`, body),
    scriptTopics: (id) => get(`/api/courses/${id}/short-scripts/topics`),
    scripts: (id, query) => get(`/api/courses/${id}/short-scripts`, query),
    createScript: (id, body) => post(`/api/courses/${id}/short-scripts`, body),
    shorts: (id) => get(`/api/courses/${id}/shorts`),
    createShort: (id, { file, title, description, scriptId, aiDisclosureConfirmed, consentConfirmed }, onProgress) => {
      const form = new FormData();
      form.append('title', title || '');
      if (description) form.append('description', description);
      if (scriptId) form.append('scriptId', scriptId);
      form.append('aiDisclosureConfirmed', String(Boolean(aiDisclosureConfirmed)));
      form.append('consentConfirmed', String(Boolean(consentConfirmed)));
      form.append('file', file);
      return uploadWithProgress('POST', `/api/courses/${id}/shorts`, form, onProgress);
    },
  },
  batches: {
    get: (batchId) => get(`/api/video-batches/${batchId}`),
    retry: (batchId) => post(`/api/video-batches/${batchId}/retry`),
  },
  videos: {
    get: (id) => get(`/api/videos/${id}`),
    update: (id, body) => patch(`/api/videos/${id}`, body),
    remove: (id) => del(`/api/videos/${id}`),
    transcript: (id) => get(`/api/videos/${id}/transcript`),
    updateSegment: (id, segmentId, text) => patch(`/api/videos/${id}/transcript/${encodeURIComponent(segmentId)}`, { text }),
    replaceInTranscript: (id, find, replace) => post(`/api/videos/${id}/transcript/replace`, { find, replace }),
    processing: (id) => get(`/api/videos/${id}/processing`),
    retry: (id) => post(`/api/videos/${id}/processing/retry`),
    retryYoutube: (id) => post(`/api/videos/${id}/youtube/retry`),
    /** 補上影片檔: a new file for a lesson whose file is gone; everything built on it stays. */
    restoreFile: (id, { file, subtitle }, onProgress) => {
      const form = new FormData();
      form.append('video', file);
      if (subtitle) form.append('subtitle', subtitle);
      return uploadWithProgress('PUT', `/api/videos/${id}/file`, form, onProgress);
    },
    mediaToken: (id) => post(`/api/videos/${id}/media-token`),
    outline: (id) => get(`/api/videos/${id}/outline`),
    updateOutline: (id, body) => put(`/api/videos/${id}/outline`, body),
    regenerateOutline: (id) => post(`/api/videos/${id}/outline/regenerate`),
  },
  quizzes: {
    mine: () => get('/api/quizzes'),
    list: (courseId) => get(`/api/courses/${courseId}/quizzes`),
    create: (courseId, body) => post(`/api/courses/${courseId}/quizzes`, body),
    generate: (courseId, body) => post(`/api/courses/${courseId}/quizzes/generate`, body),
    get: (id) => get(`/api/quizzes/${id}`),
    update: (id, body) => patch(`/api/quizzes/${id}`, body),
    remove: (id) => del(`/api/quizzes/${id}`),
    publish: (id) => post(`/api/quizzes/${id}/publish`),
    close: (id) => post(`/api/quizzes/${id}/close`),
    submit: (id, answers) => post(`/api/quizzes/${id}/attempts`, { answers }),
    results: (id) => get(`/api/quizzes/${id}/results`),
  },
  notes: {
    list: (courseId, query) => get(`/api/courses/${courseId}/notes`, query),
    create: (courseId, body) => post(`/api/courses/${courseId}/notes`, body),
    update: (id, body) => patch(`/api/notes/${id}`, body),
    remove: (id) => del(`/api/notes/${id}`),
  },
  discussions: {
    list: (courseId, query) => get(`/api/courses/${courseId}/discussions`, query),
    create: (courseId, body) => post(`/api/courses/${courseId}/discussions`, body),
    get: (id) => get(`/api/discussions/${id}`),
    remove: (id) => del(`/api/discussions/${id}`),
    pin: (id, pinned) => put(`/api/discussions/${id}/pin`, { pinned }),
    reply: (id, body) => post(`/api/discussions/${id}/replies`, { body }),
    removeReply: (id, replyId) => del(`/api/discussions/${id}/replies/${replyId}`),
  },
  qa: {
    ask: (body) => post('/api/qa/ask', body),
    quota: () => get('/api/qa/quota'),
    history: (query) => get('/api/qa/history', query),
  },
  conversations: {
    messages: (id) => get(`/api/conversations/${id}/messages`),
    send: (id, content) => post(`/api/conversations/${id}/messages`, { content }),
    retry: (id, messageId) => post(`/api/conversations/${id}/messages/${messageId}/retry`),
    rate: (id, messageId, value, comment) => put(`/api/conversations/${id}/messages/${messageId}/rating`, { value, comment }),
    rename: (id, title) => patch(`/api/conversations/${id}`, { title }),
    remove: (id) => del(`/api/conversations/${id}`),
  },
  teacherQuestions: {
    create: (body) => post('/api/teacher-questions', body),
    mine: (query) => get('/api/teacher-questions/mine', query),
    answer: (id, body) => post(`/api/teacher-questions/${id}/answer`, body),
    close: (id) => post(`/api/teacher-questions/${id}/close`),
  },
  focus: {
    overview: () => get('/api/focus'),
    start: (body) => request('POST', '/api/focus/start', { body }),
    finish: (abandon) => request('POST', '/api/focus/finish', { body: { abandon } }),
    setNag: (enabled) => request('PUT', '/api/focus/nag', { body: { enabled } }),
    getMode: () => get('/api/focus/mode'),
    setMode: (enabled) => request('PUT', '/api/focus/mode', { body: { enabled } }),
  },
  notifications: {
    list: (query) => get('/api/notifications', query),
    readAll: () => post('/api/notifications/read-all'),
    read: (id) => post(`/api/notifications/${id}/read`),
  },
  studyGoals: {
    list: (query) => get('/api/study-goals', query),
    create: (body) => post('/api/study-goals', body),
    update: (id, body) => patch(`/api/study-goals/${id}`, body),
    remove: (id) => del(`/api/study-goals/${id}`),
    carryOver: (from, to) => post('/api/study-goals/carry-over', to ? { from, to } : { from }),
  },
  weeklyQuizzes: {
    list: () => get('/api/weekly-quizzes'),
    generate: (body) => post('/api/weekly-quizzes/generate', body),
    get: (id) => get(`/api/weekly-quizzes/${id}`),
    submit: (id, answers) => post(`/api/weekly-quizzes/${id}/attempts`, { answers }),
  },
  friends: {
    code: () => get('/api/friends/code'),
    list: () => get('/api/friends'),
    leaderboard: (period) => get(`/api/friends/leaderboard?period=${encodeURIComponent(period)}`),
    request: (code) => post('/api/friends/requests', { code }),
    accept: (id) => post(`/api/friends/requests/${id}/accept`),
    dropRequest: (id) => del(`/api/friends/requests/${id}`),
    remove: (id) => del(`/api/friends/${id}`),
  },
  watchHistory: () => get('/api/watch-history'),
  stats: {
    student: () => get('/api/stats/student'),
    teacher: (courseId) => get('/api/stats/teacher', { courseId }),
  },
  line: {
    status: () => get('/api/line/status'),
    bindToken: (courseId) => post('/api/line/bind-token', courseId ? { courseId } : {}),
    unbind: () => del('/api/line/binding'),
    setActiveCourse: (courseId) => put('/api/line/active-course', { courseId }),
    simulate: (payload) => post('/api/line/simulator', payload),
  },
  scripts: {
    get: (id) => get(`/api/short-scripts/${id}`),
    generate: (id, body) => post(`/api/short-scripts/${id}/generate`, body),
    review: (id, body) => post(`/api/short-scripts/${id}/review`, body),
    dismiss: (id, reason) => post(`/api/short-scripts/${id}/dismiss`, { reason }),
    restore: (id) => post(`/api/short-scripts/${id}/restore`),
    voiceover: (id, body, { signal } = {}) => request('POST', `/api/short-scripts/${id}/voiceover`, { body, signal }),
  },
  shorts: {
    wall: (query) => get('/api/shorts/wall', query),
    get: (id) => get(`/api/shorts/${id}`),
    replaceFile: (id, file) => {
      const form = new FormData();
      form.append('file', file);
      return putForm(`/api/shorts/${id}/file`, form);
    },
    review: (id, body) => post(`/api/shorts/${id}/review`, body),
    publish: (id, body) => post(`/api/shorts/${id}/publish`, body),
    archive: (id, reason) => post(`/api/shorts/${id}/archive`, { reason }),
    unarchive: (id) => post(`/api/shorts/${id}/unarchive`),
    mediaToken: (id) => post(`/api/shorts/${id}/media-token`),
  },
  feedback: {
    create: ({ category, severity, description, pageContext, courseVideoName, files }) => {
      const form = new FormData();
      form.append('category', category);
      form.append('severity', severity);
      form.append('description', description);
      if (pageContext) form.append('pageContext', pageContext);
      if (courseVideoName) form.append('courseVideoName', courseVideoName);
      (files || []).forEach((file) => form.append('attachments', file));
      return postForm('/api/feedback', form);
    },
    mine: () => get('/api/feedback/mine'),
  },
  admin: {
    stats: () => get('/api/admin/stats'),
    users: (query) => get('/api/admin/users', query),
    createUser: (body) => post('/api/admin/users', body),
    updateUser: (id, body) => patch(`/api/admin/users/${id}`, body),
    videos: (query) => get('/api/admin/videos', query),
    events: (query) => get('/api/admin/events', query),
    questions: (query) => get('/api/admin/questions', query),
    exportQuestions: (query) => downloadFile('/api/admin/questions/export', query),
    systemStatus: () => get('/api/admin/system-status'),
    broadcast: (body) => post('/api/admin/notifications', body),
    feedback: (query) => get('/api/admin/feedback', query),
    updateFeedback: (id, body) => patch(`/api/admin/feedback/${id}`, body),
    syncShorts: () => post('/api/admin/shorts/sync'),
  },
};
