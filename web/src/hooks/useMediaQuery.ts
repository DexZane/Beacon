import { useCallback, useSyncExternalStore } from "react";

/** Tailwind v4 default `sm` breakpoint (`>= 640px`). */
export const MEDIA_QUERY_SM = "(min-width: 640px)";

/** Tailwind v4 default `md` breakpoint (`>= 768px`). */
export const MEDIA_QUERY_MD = "(min-width: 768px)";

interface MediaQueryEntry {
  mql: MediaQueryList;
  listeners: Set<() => void>;
  detach: () => void;
}

const queryRegistry = new Map<string, MediaQueryEntry>();

function attachMediaQueryListener(mql: MediaQueryList, onChange: () => void): () => void {
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }
  mql.addListener?.(onChange);
  return () => mql.removeListener?.(onChange);
}

/**
 * Subscribes a listener to a `window.matchMedia` query, sharing a single native
 * `MediaQueryList` listener per active query string across all mounted consumers.
 */
export function subscribeMediaQuery(query: string, listener: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }

  let entry = queryRegistry.get(query);
  if (!entry) {
    const mql = window.matchMedia(query);
    const listeners = new Set<() => void>();
    const onChange = () => {
      for (const fn of Array.from(listeners)) {
        fn();
      }
    };
    const detach = attachMediaQueryListener(mql, onChange);
    entry = { mql, listeners, detach };
    queryRegistry.set(query, entry);
  }

  entry.listeners.add(listener);

  return () => {
    const current = queryRegistry.get(query);
    if (!current) return;
    current.listeners.delete(listener);
    if (current.listeners.size === 0) {
      current.detach();
      queryRegistry.delete(query);
    }
  };
}

/**
 * Synchronously reads whether `query` currently matches, falling back to
 * `defaultValue` when `window` or `window.matchMedia` is unavailable.
 */
export function getMediaQuerySnapshot(query: string, defaultValue = false): boolean {
  const entry = queryRegistry.get(query);
  if (entry) {
    return entry.mql.matches;
  }
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return defaultValue;
  }
  return window.matchMedia(query).matches;
}

/**
 * React hook backed by `useSyncExternalStore` and a shared `window.matchMedia`
 * subscriber registry. Reads the initial match synchronously in the browser and
 * falls back safely to `defaultValue` during SSR or when `matchMedia` is absent.
 */
export function useMediaQuery(query: string, defaultValue = false): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeMediaQuery(query, onStoreChange),
    [query],
  );
  const getSnapshot = useCallback(
    () => getMediaQuerySnapshot(query, defaultValue),
    [query, defaultValue],
  );
  const getServerSnapshot = useCallback(() => defaultValue, [defaultValue]);

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
