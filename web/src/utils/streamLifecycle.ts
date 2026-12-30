import type { VisibilityTarget } from "./historicalSummary.ts";

export const STREAM_HIDDEN_GRACE_MS = 15_000;

export interface StreamGateState {
  bootstrapping: boolean;
  initialized: boolean;
  surface: "public" | "console";
  authenticated: boolean;
}

/**
 * Determine whether the active view consumes live telemetry frames.
 * Blocks stream connections during bootstrap, on /setup (!initialized),
 * and on unauthenticated /admin login views.
 */
export function shouldEnableTelemetryStream({
  bootstrapping,
  initialized,
  surface,
  authenticated,
}: StreamGateState): boolean {
  return !bootstrapping && initialized && (surface === "public" || authenticated);
}

export interface VisibilityManagedStreamOptions {
  connect: () => () => void;
  onResync?: () => Promise<unknown> | void;
  onVisibleWhileWarm?: () => void;
  onSuspend?: () => void;
  onStatusChange?: (connected: boolean) => void;
  graceMs?: number;
  visibilityTarget?: VisibilityTarget | null;
  setTimeoutFn?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
}

/**
 * Manages a telemetry stream across document visibility transitions:
 * - Starts a grace timer (default 15s) when hidden and disconnects if still hidden.
 * - Cancels the grace timer and keeps the stream warm if visible again within graceMs.
 * - Reconnects immediately and runs a deduplicated resync when returning after suspension.
 */
export function createVisibilityManagedStream({
  connect,
  onResync,
  onVisibleWhileWarm,
  onSuspend,
  onStatusChange,
  graceMs = STREAM_HIDDEN_GRACE_MS,
  visibilityTarget = typeof document !== "undefined" ? document : null,
  setTimeoutFn = (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeoutFn = (id) => globalThis.clearTimeout(id),
}: VisibilityManagedStreamOptions): () => void {
  let disposed = false;
  let disconnect: (() => void) | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let suspended = false;
  let resyncInFlight: Promise<unknown> | null = null;

  const isHidden = () => Boolean(visibilityTarget && visibilityTarget.visibilityState === "hidden");

  const clearHideTimer = () => {
    if (hideTimer !== null) {
      clearTimeoutFn(hideTimer);
      hideTimer = null;
    }
  };

  const closeActive = () => {
    if (disconnect) {
      const fn = disconnect;
      disconnect = null;
      fn();
    }
    onStatusChange?.(false);
  };

  const openActive = () => {
    if (disposed || disconnect) return;
    disconnect = connect();
  };

  const triggerResync = () => {
    if (!onResync || resyncInFlight) return;
    const result = onResync();
    if (result && typeof (result as Promise<unknown>).finally === "function") {
      const p = Promise.resolve(result).finally(() => {
        if (resyncInFlight === p) {
          resyncInFlight = null;
        }
      });
      resyncInFlight = p;
    }
  };

  const onVisibilityChange = () => {
    if (disposed) return;
    if (isHidden()) {
      if (!suspended && hideTimer === null) {
        hideTimer = setTimeoutFn(() => {
          hideTimer = null;
          if (disposed || !isHidden()) return;
          suspended = true;
          onSuspend?.();
          closeActive();
        }, graceMs);
      }
      return;
    }

    clearHideTimer();
    if (suspended) {
      suspended = false;
      openActive();
      triggerResync();
    } else {
      onVisibleWhileWarm?.();
    }
  };

  visibilityTarget?.addEventListener("visibilitychange", onVisibilityChange);
  if (isHidden()) {
    suspended = true;
    onStatusChange?.(false);
  } else {
    openActive();
  }

  return () => {
    disposed = true;
    clearHideTimer();
    visibilityTarget?.removeEventListener("visibilitychange", onVisibilityChange);
    closeActive();
  };
}
