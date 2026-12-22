import assert from "node:assert/strict";
import test from "node:test";
import type { MetricPoint } from "../types/contract.ts";
import {
  HISTORICAL_STEP_SECONDS,
  HISTORICAL_SUMMARY_CONCURRENCY,
  HISTORICAL_WINDOW_SECONDS,
  computeNodeIdsKey,
  fetchHistoricalSummaries,
  parseNodeIdsKey,
  startHistoricalSummarySync,
  summarizeMetricPoints,
  type FetchNodeMetricsFn,
  type HistSummary,
} from "./historicalSummary.ts";

function makePoint(
  cpu: number,
  ram_pct: number,
  net_in_bps: number,
  net_out_bps: number,
  ts = 1_700_000_000,
): MetricPoint {
  return {
    ts,
    cpu,
    ram_pct,
    disk_pct: 50,
    net_in_bps,
    net_out_bps,
    load1: 0.5,
  };
}

test("summarizeMetricPoints computes exact averages and handles empty inputs", () => {
  assert.equal(summarizeMetricPoints(null), null);
  assert.equal(summarizeMetricPoints(undefined), null);
  assert.equal(summarizeMetricPoints([]), null);

  const summary = summarizeMetricPoints([
    makePoint(10, 40, 1000, 2000),
    makePoint(20, 60, 3000, 4000),
    makePoint(30, 80, 5000, 6000),
  ]);

  assert.deepEqual(summary, {
    cpuAvg: 20,
    ramAvg: 60,
    inBpsAvg: 3000,
    outBpsAvg: 4000,
  });
});

test("parseNodeIdsKey handles empty strings without returning ['']", () => {
  assert.deepEqual(parseNodeIdsKey(""), []);
  assert.deepEqual(parseNodeIdsKey("n1"), ["n1"]);
  assert.deepEqual(parseNodeIdsKey("n1,n2,n3"), ["n1", "n2", "n3"]);
});

test("fetchHistoricalSummaries preserves exact averages and falls back cleanly on partial node errors", async () => {
  const calls: Array<{ nodeId: string; fromTS: number; toTS: number; stepSec?: number }> = [];
  const fetchMetrics: FetchNodeMetricsFn = async (nodeId, fromTS, toTS, stepSec) => {
    calls.push({ nodeId, fromTS, toTS, stepSec });
    if (nodeId === "n2") {
      throw new Error("500 upstream error");
    }
    if (nodeId === "n3") {
      return [];
    }
    return [makePoint(25, 50, 100, 200), makePoint(75, 70, 300, 600)];
  };

  const nowSec = 1_700_010_000;
  const result = await fetchHistoricalSummaries({
    nodeIds: ["n1", "n2", "n3"],
    timeWindow: "6h",
    fetchMetrics,
    nowSec,
  });

  assert.equal(calls.length, 3);
  for (const c of calls) {
    assert.equal(c.fromTS, nowSec - HISTORICAL_WINDOW_SECONDS["6h"]);
    assert.equal(c.toTS, nowSec);
    assert.equal(c.stepSec, HISTORICAL_STEP_SECONDS["6h"]);
  }

  assert.deepEqual(result, {
    n1: {
      cpuAvg: 50,
      ramAvg: 60,
      inBpsAvg: 200,
      outBpsAvg: 400,
    },
  });
});

test("fetchHistoricalSummaries caps concurrent requests at 6", async () => {
  const nodeIds = Array.from({ length: 15 }, (_, i) => `node-${i + 1}`);
  let activeCount = 0;
  let maxConcurrent = 0;
  let completed = 0;

  const fetchMetrics: FetchNodeMetricsFn = async () => {
    activeCount++;
    if (activeCount > maxConcurrent) {
      maxConcurrent = activeCount;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    activeCount--;
    completed++;
    return [makePoint(10, 20, 30, 40)];
  };

  const result = await fetchHistoricalSummaries({
    nodeIds,
    timeWindow: "1h",
    fetchMetrics,
  });

  assert.equal(completed, 15);
  assert.equal(Object.keys(result).length, 15);
  assert.equal(maxConcurrent, HISTORICAL_SUMMARY_CONCURRENCY);
});

test("fetchHistoricalSummaries aborts in-flight requests and prevents remaining nodes from starting", async () => {
  const nodeIds = Array.from({ length: 12 }, (_, i) => `node-${i + 1}`);
  const controller = new AbortController();
  const started: string[] = [];
  let abortedSignals = 0;

  const fetchMetrics: FetchNodeMetricsFn = (nodeId, _from, _to, _step, signal) => {
    started.push(nodeId);
    return new Promise<MetricPoint[]>((resolve, reject) => {
      const onAbort = () => {
        abortedSignals++;
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      if (started.length === HISTORICAL_SUMMARY_CONCURRENCY) {
        queueMicrotask(() => controller.abort());
      }
      setTimeout(() => resolve([makePoint(1, 2, 3, 4)]), 50);
    });
  };

  await assert.rejects(
    () =>
      fetchHistoricalSummaries({
        nodeIds,
        timeWindow: "15m",
        fetchMetrics,
        signal: controller.signal,
      }),
    (err: unknown) => (err as { name?: string })?.name === "AbortError",
  );

  assert.equal(started.length, HISTORICAL_SUMMARY_CONCURRENCY);
  assert.equal(abortedSignals, HISTORICAL_SUMMARY_CONCURRENCY);
});

test("startHistoricalSummarySync skips fetching on empty nodeIdsKey and clears loading", () => {
  let fetchCount = 0;
  const loadingStates: boolean[] = [];
  let intervalScheduled = false;

  const stop = startHistoricalSummarySync({
    nodeIdsKey: "",
    timeWindow: "15m",
    fetchMetrics: async () => {
      fetchCount++;
      return [];
    },
    onData: () => {},
    onLoadingChange: (loading) => loadingStates.push(loading),
    setIntervalFn: () => {
      intervalScheduled = true;
      return 1 as unknown as ReturnType<typeof setInterval>;
    },
  });

  stop();
  assert.equal(fetchCount, 0);
  assert.equal(intervalScheduled, false);
  assert.deepEqual(loadingStates, [false]);
});

test("startHistoricalSummarySync schedules window-matched intervals, avoids loading flicker on timer refresh, and aborts overlapping batches", async () => {
  const scheduledMs: number[] = [];
  let intervalCb: (() => void) | null = null;
  let clearedTimerId: ReturnType<typeof setInterval> | null = null;
  const loadingStates: boolean[] = [];
  const snapshots: Array<Record<string, HistSummary>> = [];
  const signals: AbortSignal[] = [];

  let batchCall = 0;
  let resolveSlowFirstBatch: ((pts: MetricPoint[]) => void) | null = null;

  const fetchMetrics: FetchNodeMetricsFn = (_nodeId, _from, _to, _step, signal) => {
    if (signal) signals.push(signal);
    batchCall++;
    if (batchCall === 1) {
      return new Promise<MetricPoint[]>((resolve, reject) => {
        resolveSlowFirstBatch = resolve;
        signal?.addEventListener(
          "abort",
          () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          },
          { once: true },
        );
      });
    }
    return Promise.resolve([makePoint(42, 64, 500, 800)]);
  };

  const fakeTimerId = 99 as unknown as ReturnType<typeof setInterval>;
  const stop = startHistoricalSummarySync({
    nodeIdsKey: "n1",
    timeWindow: "24h",
    fetchMetrics,
    onData: (data) => snapshots.push(data),
    onLoadingChange: (loading) => loadingStates.push(loading),
    setIntervalFn: (cb, ms) => {
      scheduledMs.push(ms);
      intervalCb = cb;
      return fakeTimerId;
    },
    clearIntervalFn: (id) => {
      clearedTimerId = id;
    },
  });

  assert.deepEqual(scheduledMs, [HISTORICAL_STEP_SECONDS["24h"] * 1000]);
  assert.deepEqual(loadingStates, [true]);
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);

  // Trigger a timer refresh while initial batch is still in flight
  assert.ok(intervalCb);
  intervalCb!();

  // Prior batch must be aborted, and timer refresh must NOT set loading back to true
  assert.equal(signals[0].aborted, true);
  assert.equal(signals.length, 2);
  assert.deepEqual(loadingStates, [true]);

  // Allow microtasks for the second batch to settle
  await new Promise((resolve) => setTimeout(resolve, 0));

  // Resolving the aborted first batch callback (if ever called) must not overwrite state
  resolveSlowFirstBatch?.([makePoint(99, 99, 99, 99)]);

  assert.equal(snapshots.length, 1);
  assert.deepEqual(snapshots[0], {
    n1: { cpuAvg: 42, ramAvg: 64, inBpsAvg: 500, outBpsAvg: 800 },
  });
  // Loading cleared once the non-aborted batch completed, without ever flickering back to true
  assert.deepEqual(loadingStates, [true, false]);

  stop();
  assert.equal(clearedTimerId, fakeTimerId);
  assert.equal(signals[1].aborted, true);
});

test("simulated 2-second WebSocket telemetry updates trigger zero redundant historical refetches", async () => {
  // Simulate 15 WebSocket snapshot ticks (30 seconds at 2s cadence) where live telemetry mutates every tick
  // while the set of node IDs stays constant.
  let fetchBatchCount = 0;
  let currentKey = "";
  let stopSync: (() => void) | null = null;
  const scheduledIntervals: number[] = [];

  const fetchMetrics: FetchNodeMetricsFn = async () => [makePoint(15, 35, 1000, 2000)];

  for (let tick = 0; tick < 15; tick++) {
    const wsNodes = [
      { id: "n1", cpu: 10 + tick, ram: 40 + tick },
      { id: "n2", cpu: 20 + tick, ram: 50 + tick },
      { id: "n3", cpu: 30 + tick, ram: 60 + tick },
    ];
    const nextKey = computeNodeIdsKey(wsNodes);
    if (nextKey !== currentKey) {
      stopSync?.();
      currentKey = nextKey;
      fetchBatchCount++;
      stopSync = startHistoricalSummarySync({
        nodeIdsKey: currentKey,
        timeWindow: "15m",
        fetchMetrics,
        onData: () => {},
        onLoadingChange: () => {},
        setIntervalFn: (_cb, ms) => {
          scheduledIntervals.push(ms);
          return 1 as unknown as ReturnType<typeof setInterval>;
        },
        clearIntervalFn: () => {},
      });
    }
  }

  await new Promise((resolve) => setTimeout(resolve, 0));
  stopSync?.();

  // Only the single initial batch ran across all 15 WebSocket ticks (0 redundant refetches).
  assert.equal(fetchBatchCount, 1);
  assert.deepEqual(scheduledIntervals, [30_000]);
});
