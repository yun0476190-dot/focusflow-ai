/**
 * The signed-in session (JWT + public user) lives in localStorage so a reload keeps the user
 * signed in. Components subscribe through useSession() in App.jsx; everything else calls these.
 */
const KEY = 'focusflow.session.v1';
const listeners = new Set();

function read() {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.token && parsed.user ? parsed : null;
  } catch {
    return null;
  }
}

let current = typeof window === 'undefined' ? null : read();

export function getSession() {
  return current;
}

export function getToken() {
  return current?.token || null;
}

export function setSession(session) {
  current = session && session.token ? { token: session.token, user: session.user } : null;
  try {
    if (current) window.localStorage.setItem(KEY, JSON.stringify(current));
    else window.localStorage.removeItem(KEY);
  } catch {
    /* storage may be unavailable (private mode); the in-memory session still works */
  }
  listeners.forEach((fn) => fn(current));
}

export function updateSessionUser(user) {
  if (!current) return;
  setSession({ token: current.token, user: { ...current.user, ...user } });
}

export function clearSession() {
  setSession(null);
}

export function subscribeSession(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (typeof window !== 'undefined') {
  // Signing out in one tab signs out the others.
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY) return;
    current = read();
    listeners.forEach((fn) => fn(current));
  });
}
