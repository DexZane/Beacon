import type { MetricPoint, NodeMetricsSummary } from "../types/contract";

export type HistoricalTimeWindow = "15m" | "1h" | "6h" | "24h";

export interface HistSummary {
  cpuAvg: number;
  ramAvg: number;
  inBpsAvg: number;
  outBpsAvg: number;
}

export const HISTORICAL_WINDOW_SECONDS: Record<HistoricalTimeWindow, number> = {
  "15m": 900,
  "1h": 3600,
  "6h": 21600,
  "24h": 86400,
};

export const HISTORICAL_STEP_SECONDS: Record<HistoricalTimeWindow, number> = {
  "15m": 30,
  "1h": 30,
  "6h": 120,
  "24h": 300,
};

export type FetchNodesMetricsSummaryFn = (
  fromTS: number,
  toTS: number,
  signal?: AbortSignal,
) => Promise<Record<string, NodeMetricsSummary>>;

export interface VisibilityTarget {
  readonly visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export function computeNodeIdsKey(nodes: readonly { id: string }[]): string {
  return nodes.map((n) => n.id).join(",");
}

export function parseNodeIdsKey(nodeIdsKey: string): string[] {
  if (!nodeIdsKey) return [];
  return nodeIdsKey.split(",").filter((id) => id.length > 0);
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  return (err as { name?: unknown }).name === "AbortError";
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

export function summarizeMetricPoints(
  pts: readonly MetricPoint[] | null | undefined,
): HistSummary | null {
  if (!pts || pts.length === 0) return null;
  let cpuSum = 0;
  let ramSum = 0;
  let inSum = 0;
  let outSum = 0;
  for (const p of pts) {
    cpuSum += p.cpu;
    ramSum += p.ram_pct;
    inSum += p.net_in_bps;
    outSum += p.net_out_bps;
  }
  const len = pts.length;
  return {
    cpuAvg: cpuSum / len,
    ramAvg: ramSum / len,
    inBpsAvg: inSum / len,
    outBpsAvg: outSum / len,
  };
}

export function mapNodesMetricsSummary(
  raw: Record<string, NodeMetricsSummary> | null | undefined,
): Record<string, HistSummary> {
  if (!raw) return {};
  const result: Record<string, HistSummary> = {};
  for (const [nodeId, item] of Object.entries(raw)) {
    if (!item) continue;
    result[nodeId] = {
      cpuAvg: item.cpu_avg,
      ramAvg: item.ram_pct_avg,
      inBpsAvg: item.net_in_bps_avg,
      outBpsAvg: item.net_out_bps_avg,
    };
  }
  return result;
}

export interface FetchHistoricalSummariesOptions {
  nodeIds: readonly string[];
  timeWindow: HistoricalTimeWindow;
  fetchSummary: FetchNodesMetricsSummaryFn;
  signal?: AbortSignal;
  nowSec?: number;
}

export async function fetchHistoricalSummaries({
  nodeIds,
  timeWindow,
  fetchSummary,
  signal,
  nowSec = Math.floor(Date.now() / 1000),
}: FetchHistoricalSummariesOptions): Promise<Record<string, HistSummary>> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (nodeIds.length === 0) {
    return {};
  }

  const fromSec = nowSec - HISTORICAL_WINDOW_SECONDS[timeWindow];
  const raw = await fetchSummary(fromSec, nowSec, signal);
  if (signal?.aborted) {
    throw createAbortError();
  }

  return mapNodesMetricsSummary(raw);
}

export interface StartHistoricalSummarySyncOptions {
  nodeIdsKey: string;
  timeWindow: HistoricalTimeWindow;
  fetchSummary: FetchNodesMetricsSummaryFn;
  onData: (summaries: Record<string, HistSummary>) => void;
  onLoadingChange: (loading: boolean) => void;
  setTimeoutFn?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  nowSecFn?: () => number;
  nowMsFn?: () => number;
  visibilityTarget?: VisibilityTarget | null;
}

export function startHistoricalSummarySync({
  nodeIdsKey,
  timeWindow,
  fetchSummary,
  onData,
  onLoadingChange,
  setTimeoutFn = (cb, ms) => globalThis.setTimeout(cb, ms),
  clearTimeoutFn = (id) => globalThis.clearTimeout(id),
  nowSecFn,
  nowMsFn = () => Date.now(),
  visibilityTarget = typeof document !== "undefined" ? document : null,
}: StartHistoricalSummarySyncOptions): () => void {
  const nodeIds = parseNodeIdsKey(nodeIdsKey);
  if (nodeIds.length === 0) {
    onLoadingChange(false);
    return () => {};
  }

  const getNowSec = nowSecFn ?? (() => Math.floor(nowMsFn() / 1000));
  const intervalMs = HISTORICAL_STEP_SECONDS[timeWindow] * 1000;

  let disposed = false;
  let inFlight = false;
  let hasCompletedOnce = false;
  let lastSettledMs: number | null = null;
  let activeController: AbortController | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const isVisible = () => !visibilityTarget || visibilityTarget.visibilityState === "visible";

  const clearTimer = () => {
    if (timerId !== null) {
      clearTimeoutFn(timerId);
      timerId = null;
    }
  };

  const scheduleNext = (delayMs: number) => {
    clearTimer();
    if (disposed || inFlight || !isVisible()) return;
    const clampedDelay = Math.max(0, delayMs);
    timerId = setTimeoutFn(() => {
      timerId = null;
      if (disposed || !isVisible()) return;
      runBatch(false);
    }, clampedDelay);
  };

  const runBatch = (isInitial: boolean) => {
    if (disposed || inFlight || !isVisible()) return;
    clearTimer();
    inFlight = true;

    const controller = new AbortController();
    activeController = controller;

    if (isInitial) {
      onLoadingChange(true);
    }

    fetchHistoricalSummaries({
      nodeIds,
      timeWindow,
      fetchSummary,
      signal: controller.signal,
      nowSec: getNowSec(),
    })
      .then((next) => {
        if (activeController === controller) {
          activeController = null;
        }
        inFlight = false;
        if (disposed || controller.signal.aborted) return;
        hasCompletedOnce = true;
        lastSettledMs = nowMsFn();
        onData(next);
        onLoadingChange(false);
        if (isVisible()) {
          scheduleNext(intervalMs);
        }
      })
      .catch((err) => {
        if (activeController === controller) {
          activeController = null;
        }
        inFlight = false;
        if (disposed || controller.signal.aborted || isAbortError(err)) return;
        lastSettledMs = nowMsFn();
        onLoadingChange(false);
        if (isVisible()) {
          scheduleNext(intervalMs);
        }
      });
  };

  const onVisibilityChange = () => {
    if (disposed) return;
    if (!isVisible()) {
      clearTimer();
      return;
    }
    if (inFlight) return;
    if (lastSettledMs === null) {
      runBatch(!hasCompletedOnce);
      return;
    }
    const elapsedMs = nowMsFn() - lastSettledMs;
    if (elapsedMs >= intervalMs) {
      runBatch(false);
    } else {
      scheduleNext(intervalMs - elapsedMs);
    }
  };

  visibilityTarget?.addEventListener("visibilitychange", onVisibilityChange);

  if (isVisible()) {
    runBatch(true);
  } else {
    onLoadingChange(false);
  }

  return () => {
    disposed = true;
    clearTimer();
    visibilityTarget?.removeEventListener("visibilitychange", onVisibilityChange);
    activeController?.abort();
    activeController = null;
    inFlight = false;
  };
}
