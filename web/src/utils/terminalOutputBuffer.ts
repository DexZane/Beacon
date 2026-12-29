export const TERMINAL_OUTPUT_MAX_CHARS = 120_000;
export const TERMINAL_OUTPUT_TRIM_CHARS = 100_000;

// Strip ANSI escape sequences for clean zero-dependency terminal rendering.
export function stripAnsi(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

// Append a batch of raw PTY output chunks, stripping ANSI once per flush
// and trimming to trimChars whenever total length exceeds maxChars.
export function appendTerminalOutputChunks(
  prev: string,
  chunks: readonly string[],
  maxChars = TERMINAL_OUTPUT_MAX_CHARS,
  trimChars = TERMINAL_OUTPUT_TRIM_CHARS,
): string {
  if (chunks.length === 0) return prev;
  const joined = chunks.length === 1 ? chunks[0] : chunks.join("");
  if (!joined) return prev;
  const next = prev + stripAnsi(joined);
  return next.length > maxChars ? next.slice(-trimChars) : next;
}

export interface FrameSchedulerOptions {
  requestAnimationFrameFn?: (cb: FrameRequestCallback) => number;
  cancelAnimationFrameFn?: (id: number) => void;
  setTimeoutFn?: typeof setTimeout;
  clearTimeoutFn?: typeof clearTimeout;
  fallbackMs?: number;
}

// Schedule a callback for the next animation frame with a 16ms timer fallback.
// Returns an idempotent cancel handle.
export function scheduleAnimationFrame(
  cb: () => void,
  opts?: FrameSchedulerOptions,
): () => void {
  const raf =
    opts?.requestAnimationFrameFn ??
    (typeof globalThis.requestAnimationFrame === "function"
      ? globalThis.requestAnimationFrame.bind(globalThis)
      : undefined);
  const caf =
    opts?.cancelAnimationFrameFn ??
    (typeof globalThis.cancelAnimationFrame === "function"
      ? globalThis.cancelAnimationFrame.bind(globalThis)
      : undefined);

  let cancelled = false;
  if (raf) {
    const id = raf(() => {
      if (cancelled) return;
      cb();
    });
    return () => {
      if (cancelled) return;
      cancelled = true;
      caf?.(id);
    };
  }

  const setTimer = opts?.setTimeoutFn ?? globalThis.setTimeout;
  const clearTimer = opts?.clearTimeoutFn ?? globalThis.clearTimeout;
  const id = setTimer(() => {
    if (cancelled) return;
    cb();
  }, opts?.fallbackMs ?? 16);

  return () => {
    if (cancelled) return;
    cancelled = true;
    clearTimer(id);
  };
}
