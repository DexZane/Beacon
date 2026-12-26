import type { VisibilityTarget } from "./historicalSummary.ts";

export const DEFAULT_BATCH_CONCURRENCY = 5;

/**
 * Run independent async tasks with a bounded concurrency limit while preserving
 * input order in the returned results array.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx], idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

/**
 * Group items by a string key while preserving insertion order for both keys
 * and items within each group. Useful for serializing mutations that target
 * the same entity while parallelizing across distinct entities.
 */
export function groupByKey<T>(
  items: readonly T[],
  getKey: (item: T) => string,
): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = getKey(item);
    const list = groups.get(key);
    if (list) {
      list.push(item);
    } else {
      groups.set(key, [item]);
    }
  }
  return Array.from(groups.values());
}

export interface StartVisibilityGatedIntervalOptions {
  intervalMs: number;
  onTick: () => void;
  visibilityTarget?: VisibilityTarget | null;
  setIntervalFn?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
}

/**
 * Poll on a fixed interval only while the page is visible, pausing when hidden
 * and immediately ticking + resuming when visibility transitions back to visible.
 */
export function startVisibilityGatedInterval({
  intervalMs,
  onTick,
  visibilityTarget = typeof document !== "undefined" ? document : null,
  setIntervalFn = (cb, ms) => globalThis.setInterval(cb, ms),
  clearIntervalFn = (id) => globalThis.clearInterval(id),
}: StartVisibilityGatedIntervalOptions): () => void {
  let disposed = false;
  let timerId: ReturnType<typeof setInterval> | null = null;

  const isVisible = () => !visibilityTarget || visibilityTarget.visibilityState === "visible";

  const stop = () => {
    if (timerId !== null) {
      clearIntervalFn(timerId);
      timerId = null;
    }
  };

  const start = () => {
    if (disposed || timerId !== null || !isVisible()) return;
    timerId = setIntervalFn(() => {
      if (disposed || !isVisible()) {
        stop();
        return;
      }
      onTick();
    }, intervalMs);
  };

  const onVisibilityChange = () => {
    if (disposed) return;
    if (isVisible()) {
      onTick();
      start();
    } else {
      stop();
    }
  };

  visibilityTarget?.addEventListener("visibilitychange", onVisibilityChange);
  if (isVisible()) {
    start();
  }

  return () => {
    disposed = true;
    stop();
    visibilityTarget?.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
