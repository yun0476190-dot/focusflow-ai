import { useSyncExternalStore } from 'react';

/** A small history-API router: the app has ~25 screens and no nested data loaders. */
const listeners = new Set();
let cached = null;

/** Stable snapshot object per URL, as useSyncExternalStore requires. */
function getSnapshot() {
  const path = window.location.pathname;
  const search = window.location.search;
  if (!cached || cached.path !== path || cached.search !== search) cached = { path, search };
  return cached;
}

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify() {
  listeners.forEach((fn) => fn());
}

export function navigate(to, { replace = false } = {}) {
  const current = window.location.pathname + window.location.search;
  if (to === current) return;
  if (replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  notify();
  try {
    window.scrollTo(0, 0);
  } catch {
    /* not available in some test environments */
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', notify);
}

/**
 * Current { path, search }. useSyncExternalStore re-reads the URL after subscribing, so a
 * navigate() fired from a child's effect before the parent subscribed is not lost.
 */
export function useLocation() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function useQueryParam(name) {
  const { search } = useLocation();
  return new URLSearchParams(search).get(name);
}

export function setQueryParam(name, value) {
  const params = new URLSearchParams(window.location.search);
  if (value === null || value === undefined || value === '') params.delete(name);
  else params.set(name, value);
  const text = params.toString();
  navigate(`${window.location.pathname}${text ? `?${text}` : ''}`, { replace: true });
}

/** Matches '/courses/:courseId' against a path; returns params or null. */
export function matchPath(pattern, path) {
  const a = pattern.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

export function Link({ to, children, className, onClick, ...rest }) {
  return (
    <a
      href={to}
      className={className}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        navigate(to);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}
