import assert from "node:assert/strict";
import test from "node:test";
import type { MetricPoint, NodeMetricsSummary } from "../types/contract.ts";
import {
  HISTORICAL_STEP_SECONDS,
  HISTORICAL_WINDOW_SECONDS,
  computeNodeIdsKey,
  fetchHistoricalSummaries,
  mapNodesMetricsSummary,
  parseNodeIdsKey,
  startHistoricalSummarySync,
  summarizeMetricPoints,
  type FetchNodesMetricsSummaryFn,
  type HistSummary,
  type VisibilityTarget,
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

class FakeVisibilityTarget implements VisibilityTarget {
  visibilityState: string;
  listeners = new Set<() => void>();

  constructor(initialState: "visible" | "hidden" = "visible") {
    this.visibilityState = initialState;
  }

  addEventListener(_type: "visibilitychange", listener: () => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: "visibilitychange", listener: () => void): void {
    this.listeners.delete(listener);
  }

  setState(next: "visible" | "hidden"): void {
    this.visibilityState = next;
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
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

test("mapNodesMetricsSummary maps backend summary contract to HistSummary", () => {
  assert.deepEqual(mapNodesMetricsSummary(null), {});
  assert.deepEqual(mapNodesMetricsSummary(undefined), {});
  assert.deepEqual(
    mapNodesMetricsSummary({
      n1: { cpu_avg: 25.5, ram_pct_avg: 61.2, net_in_bps_avg: 1200, net_out_bps_avg: 2400 },
    }),
    {
      n1: { cpuAvg: 25.5, ramAvg: 61.2, inBpsAvg: 1200, outBpsAvg: 2400 },
    },
  );
});

test("fetchHistoricalSummaries issues exactly 1 request for any fleet size", async () => {
  const nodeIds = Array.from({ length: 100 }, (_, i) => `node-${i + 1}`);
  const calls: Array<{ fromTS: number; toTS: number }> = [];
  const fetchSummary: FetchNodesMetricsSummaryFn = async (fromTS, toTS) => {
    calls.push({ fromTS, toTS });
    return {
      "node-1": { cpu_avg: 50, ram_pct_avg: 60, net_in_bps_avg: 200, net_out_bps_avg: 400 },
      "node-100": { cpu_avg: 12.5, ram_pct_avg: 30, net_in_bps_avg: 100, net_out_bps_avg: 50 },
    };
  };

  const nowSec = 1_700_010_000;
  const result = await fetchHistoricalSummaries({
    nodeIds,
    timeWindow: "6h",
    fetchSummary,
    nowSec,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].fromTS, nowSec - HISTORICAL_WINDOW_SECONDS["6h"]);
  assert.equal(calls[0].toTS, nowSec);
  assert.deepEqual(result, {
    "node-1": { cpuAvg: 50, ramAvg: 60, inBpsAvg: 200, outBpsAvg: 400 },
    "node-100": { cpuAvg: 12.5, ramAvg: 30, inBpsAvg: 100, outBpsAvg: 50 },
  });
});

test("startHistoricalSummarySync skips fetching on empty nodeIdsKey and clears loading", () => {
  let fetchCount = 0;
  const loadingStates: boolean[] = [];
  let timerScheduled = false;
  const visibility = new FakeVisibilityTarget("visible");

  const stop = startHistoricalSummarySync({
    nodeIdsKey: "",
    timeWindow: "15m",
    fetchSummary: async () => {
      fetchCount++;
      return {};
    },
    onData: () => {},
    onLoadingChange: (loading) => loadingStates.push(loading),
    setTimeoutFn: () => {
      timerScheduled = true;
      return 1 as unknown as ReturnType<typeof setTimeout>;
    },
    visibilityTarget: visibility,
  });

  stop();
  assert.equal(fetchCount, 0);
  assert.equal(timerScheduled, false);
  assert.deepEqual(loadingStates, [false]);
  assert.equal(visibility.listeners.size, 0);
});

test("startHistoricalSummarySync sends 0 requests while hidden and refreshes immediately on visibility restore when stale", async () => {
  let nowMs = 1_700_000_000_000;
  let fetchCount = 0;
  const loadingStates: boolean[] = [];
  const snapshots: Array<Record<string, HistSummary>> = [];
  const scheduledTimers: Array<{ id: number; ms: number; cb: () => void; cleared: boolean }> = [];
  let nextTimerId = 1;
  const visibility = new FakeVisibilityTarget("hidden");

  const fetchSummary: FetchNodesMetricsSummaryFn = async () => {
    fetchCount++;
    return {
      n1: { cpu_avg: 10 * fetchCount, ram_pct_avg: 40, net_in_bps_avg: 100, net_out_bps_avg: 200 },
    };
  };

  const stop = startHistoricalSummarySync({
    nodeIdsKey: "n1,n2,n3",
    timeWindow: "1h",
    fetchSummary,
    onData: (data) => snapshots.push(data),
    onLoadingChange: (loading) => loadingStates.push(loading),
    nowMsFn: () => nowMs,
    visibilityTarget: visibility,
    setTimeoutFn: (cb, ms) => {
      const entry = { id: nextTimerId++, ms, cb, cleared: false };
      scheduledTimers.push(entry);
      return entry.id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (id) => {
      const target = scheduledTimers.find((t) => t.id === (id as unknown as number));
      if (target) target.cleared = true;
    },
  });

  // Started hidden: 0 requests and 0 timers scheduled.
  assert.equal(fetchCount, 0);
  assert.equal(scheduledTimers.length, 0);
  assert.deepEqual(loadingStates, [false]);

  // Becoming visible triggers initial fetch immediately.
  visibility.setState("visible");
  assert.equal(fetchCount, 1);
  assert.deepEqual(loadingStates, [false, true]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(loadingStates, [false, true, false]);
  assert.equal(snapshots.length, 1);
  assert.equal(scheduledTimers.length, 1);
  assert.equal(scheduledTimers[0].ms, HISTORICAL_STEP_SECONDS["1h"] * 1000);
  assert.equal(scheduledTimers[0].cleared, false);

  // Transitioning to hidden pauses pending timer.
  nowMs += 5_000;
  visibility.setState("hidden");
  assert.equal(scheduledTimers[0].cleared, true);
  assert.equal(fetchCount, 1);

  // Returning to visible BEFORE interval elapsed (10s < 30s) schedules remaining delay without immediate fetch.
  nowMs += 5_000; // total 10s since last settle
  visibility.setState("visible");
  assert.equal(fetchCount, 1);
  assert.equal(scheduledTimers.length, 2);
  assert.equal(scheduledTimers[1].ms, 20_000);

  // Hide again and wait past the 30s interval (stale).
  visibility.setState("hidden");
  assert.equal(scheduledTimers[1].cleared, true);
  nowMs += 35_000; // total 45s since last settle (>= 30s)

  // Becoming visible when stale triggers one immediate refresh without loading flicker.
  visibility.setState("visible");
  assert.equal(fetchCount, 2);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots[1], {
    n1: { cpuAvg: 20, ramAvg: 40, inBpsAvg: 100, outBpsAvg: 200 },
  });
  // Loading did NOT flicker back to true on background refresh.
  assert.deepEqual(loadingStates, [false, true, false, false]);

  stop();
  assert.equal(visibility.listeners.size, 0);
  assert.equal(scheduledTimers[scheduledTimers.length - 1].cleared, true);
});

test("startHistoricalSummarySync uses non-overlapping setTimeout without abort loops or stuck loadingHist", async () => {
  const scheduledTimers: Array<{ id: number; ms: number; cb: () => void; cleared: boolean }> = [];
  let nextTimerId = 1;
  const loadingStates: boolean[] = [];
  const snapshots: Array<Record<string, HistSummary>> = [];
  const signals: AbortSignal[] = [];
  const visibility = new FakeVisibilityTarget("visible");

  let callNum = 0;
  let resolveSlowFirst: ((data: Record<string, NodeMetricsSummary>) => void) | null = null;
  let rejectSecond: ((err: Error) => void) | null = null;

  const fetchSummary: FetchNodesMetricsSummaryFn = (_from, _to, signal) => {
    if (signal) signals.push(signal);
    callNum++;
    if (callNum === 1) {
      return new Promise<Record<string, NodeMetricsSummary>>((resolve) => {
        resolveSlowFirst = resolve;
      });
    }
    if (callNum === 2) {
      return new Promise<Record<string, NodeMetricsSummary>>((_resolve, reject) => {
        rejectSecond = reject;
      });
    }
    return Promise.resolve({
      n1: { cpu_avg: 42, ram_pct_avg: 64, net_in_bps_avg: 500, net_out_bps_avg: 800 },
    });
  };

  const stop = startHistoricalSummarySync({
    nodeIdsKey: "n1,n2",
    timeWindow: "24h",
    fetchSummary,
    onData: (data) => snapshots.push(data),
    onLoadingChange: (loading) => loadingStates.push(loading),
    visibilityTarget: visibility,
    setTimeoutFn: (cb, ms) => {
      const entry = { id: nextTimerId++, ms, cb, cleared: false };
      scheduledTimers.push(entry);
      return entry.id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeoutFn: (id) => {
      const target = scheduledTimers.find((t) => t.id === (id as unknown as number));
      if (target) target.cleared = true;
    },
  });

  // While first slow request is in flight, NO timer is scheduled and it is NOT aborted.
  assert.equal(signals.length, 1);
  assert.equal(signals[0].aborted, false);
  assert.equal(scheduledTimers.length, 0);
  assert.deepEqual(loadingStates, [true]);

  // Settle slow first request -> schedules next timeout for 24h step (300s).
  resolveSlowFirst?.({
    n1: { cpu_avg: 11, ram_pct_avg: 22, net_in_bps_avg: 33, net_out_bps_avg: 44 },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(signals[0].aborted, false);
  assert.equal(snapshots.length, 1);
  assert.deepEqual(loadingStates, [true, false]);
  assert.equal(scheduledTimers.length, 1);
  assert.equal(scheduledTimers[0].ms, HISTORICAL_STEP_SECONDS["24h"] * 1000);

  // Fire timer -> starts second request; no timer scheduled until it settles.
  scheduledTimers[0].cb();
  assert.equal(signals.length, 2);
  assert.equal(scheduledTimers.length, 1);

  // Second request fails -> loadingHist stays false (not stuck) and next timeout is still scheduled.
  rejectSecond?.(new Error("503 temporary failure"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(loadingStates, [true, false, false]);
  assert.equal(scheduledTimers.length, 2);
  assert.equal(scheduledTimers[1].ms, HISTORICAL_STEP_SECONDS["24h"] * 1000);

  // Fire timer -> third request succeeds.
  scheduledTimers[1].cb();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(snapshots.length, 2);
  assert.deepEqual(snapshots[1], {
    n1: { cpuAvg: 42, ramAvg: 64, inBpsAvg: 500, outBpsAvg: 800 },
  });
  assert.equal(scheduledTimers.length, 3);

  stop();
  assert.equal(scheduledTimers[2].cleared, true);
});

test("simulated 2-second WebSocket telemetry updates trigger zero redundant historical refetches", async () => {
  let fetchCount = 0;
  let currentKey = "";
  let stopSync: (() => void) | null = null;
  const scheduledDelays: number[] = [];
  const visibility = new FakeVisibilityTarget("visible");

  const fetchSummary: FetchNodesMetricsSummaryFn = async () => {
    fetchCount++;
    return {
      n1: { cpu_avg: 15, ram_pct_avg: 35, net_in_bps_avg: 1000, net_out_bps_avg: 2000 },
    };
  };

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
      stopSync = startHistoricalSummarySync({
        nodeIdsKey: currentKey,
        timeWindow: "15m",
        fetchSummary,
        onData: () => {},
        onLoadingChange: () => {},
        visibilityTarget: visibility,
        setTimeoutFn: (_cb, ms) => {
          scheduledDelays.push(ms);
          return 1 as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimeoutFn: () => {},
      });
    }
  }

  await new Promise((resolve) => setTimeout(resolve, 0));
  stopSync?.();

  assert.equal(fetchCount, 1);
  assert.deepEqual(scheduledDelays, [30_000]);
});
