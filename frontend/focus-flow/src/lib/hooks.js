import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api.js';

/**
 * Loads data with a loader function; reloads when deps change. Stale responses (from an
 * earlier deps value) are dropped, so fast tab switching never shows the wrong course.
 */
export function useAsync(loader, deps = [], { skip = false } = {}) {
  const [state, setState] = useState({ data: undefined, error: null, loading: !skip });
  const seq = useRef(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const run = useCallback(
    async ({ silent = false } = {}) => {
      const id = ++seq.current;
      if (!silent) setState((s) => ({ ...s, loading: true, error: null }));
      try {
        const data = await loaderRef.current();
        if (id === seq.current) setState({ data, error: null, loading: false });
        return data;
      } catch (error) {
        if (id === seq.current) setState((s) => ({ ...s, error, loading: false }));
        return undefined;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    deps,
  );

  useEffect(() => {
    if (skip) return undefined;
    run();
    return () => {
      seq.current += 1;
    };
  }, [run, skip]);

  const setData = useCallback((updater) => {
    setState((s) => ({ ...s, data: typeof updater === 'function' ? updater(s.data) : updater }));
  }, []);

  return { ...state, reload: run, setData };
}

export function useInterval(callback, delayMs) {
  const saved = useRef(callback);
  saved.current = callback;
  useEffect(() => {
    if (delayMs === null || delayMs === undefined) return undefined;
    const id = setInterval(() => saved.current(), delayMs);
    return () => clearInterval(id);
  }, [delayMs]);
}

let configPromise = null;
/** Non-secret server settings (LINE Basic ID, question length, feature flags). Cached. */
export function usePublicConfig() {
  const [config, setConfig] = useState(null);
  useEffect(() => {
    let alive = true;
    if (!configPromise) {
      configPromise = api.system.publicConfig().catch((error) => {
        configPromise = null;
        throw error;
      });
    }
    configPromise.then((value) => alive && setConfig(value)).catch(() => alive && setConfig({}));
    return () => {
      alive = false;
    };
  }, []);
  return config;
}

export function useDocumentTitle(title) {
  useEffect(() => {
    document.title = title ? `${title}｜FocusFlow AI` : 'FocusFlow AI';
  }, [title]);
}
