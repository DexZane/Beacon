import type { MetricPoint } from "../types/contract";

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

export const HISTORICAL_SUMMARY_CONCURRENCY = 6;

export type FetchNodeMetricsFn = (
  nodeId: string,
  fromTS: number,
  toTS: number,
  stepSec?: number,
  signal?: AbortSignal,
) => Promise<MetricPoint[]>;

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

export interface FetchHistoricalSummariesOptions {
  nodeIds: readonly string[];
  timeWindow: HistoricalTimeWindow;
  fetchMetrics: FetchNodeMetricsFn;
  signal?: AbortSignal;
  concurrency?: number;
  nowSec?: number;
}

export async function fetchHistoricalSummaries({
  nodeIds,
  timeWindow,
  fetchMetrics,
  signal,
  concurrency = HISTORICAL_SUMMARY_CONCURRENCY,
  nowSec = Math.floor(Date.now() / 1000),
}: FetchHistoricalSummariesOptions): Promise<Record<string, HistSummary>> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (nodeIds.length === 0) {
    return {};
  }

  const fromSec = nowSec - HISTORICAL_WINDOW_SECONDS[timeWindow];
  const stepSec = HISTORICAL_STEP_SECONDS[timeWindow];
  const workerCount = Math.min(Math.max(1, Math.floor(concurrency)), nodeIds.length);
  const result: Record<string, HistSummary> = {};
  let nextIndex = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      if (signal?.aborted) return;
      const idx = nextIndex++;
      if (idx >= nodeIds.length) return;
      const id = nodeIds[idx];
      try {
        const pts = await fetchMetrics(id, fromSec, nowSec, stepSec, signal);
        if (signal?.aborted) return;
        const summary = summarizeMetricPoints(pts);
        if (summary) {
          result[id] = summary;
        }
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) {
          return;
        }
        // Per-node error fallback: omit failed node so downstream falls back to live metrics.
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  if (signal?.aborted) {
    throw createAbortError();
  }

  return result;
}

export interface StartHistoricalSummarySyncOptions {
  nodeIdsKey: string;
  timeWindow: HistoricalTimeWindow;
  fetchMetrics: FetchNodeMetricsFn;
  onData: (summaries: Record<string, HistSummary>) => void;
  onLoadingChange: (loading: boolean) => void;
  concurrency?: number;
  setIntervalFn?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  nowSecFn?: () => number;
}

export function startHistoricalSummarySync({
  nodeIdsKey,
  timeWindow,
  fetchMetrics,
  onData,
  onLoadingChange,
  concurrency = HISTORICAL_SUMMARY_CONCURRENCY,
  setIntervalFn = (cb, ms) => globalThis.setInterval(cb, ms),
  clearIntervalFn = (id) => globalThis.clearInterval(id),
  nowSecFn = () => Math.floor(Date.now() / 1000),
}: StartHistoricalSummarySyncOptions): () => void {
  const nodeIds = parseNodeIdsKey(nodeIdsKey);
  if (nodeIds.length === 0) {
    onLoadingChange(false);
    return () => {};
  }

  let disposed = false;
  let activeController: AbortController | null = null;
  const intervalMs = HISTORICAL_STEP_SECONDS[timeWindow] * 1000;

  const runBatch = (isInitial: boolean) => {
    if (disposed) return;
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;

    if (isInitial) {
      onLoadingChange(true);
    }

    fetchHistoricalSummaries({
      nodeIds,
      timeWindow,
      fetchMetrics,
      signal: controller.signal,
      concurrency,
      nowSec: nowSecFn(),
    })
      .then((next) => {
        if (disposed || controller.signal.aborted) return;
        onData(next);
        onLoadingChange(false);
      })
      .catch((err) => {
        if (disposed || controller.signal.aborted || isAbortError(err)) return;
        onLoadingChange(false);
      });
  };

  runBatch(true);
  const timerId = setIntervalFn(() => {
    runBatch(false);
  }, intervalMs);

  return () => {
    disposed = true;
    clearIntervalFn(timerId);
    activeController?.abort();
    activeController = null;
  };
}
