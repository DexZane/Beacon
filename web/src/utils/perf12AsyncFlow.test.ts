import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fetchAuditLogs, fetchNodesBackhaul } from "../api/client.ts";
import {
  DEFAULT_BATCH_CONCURRENCY,
  groupByKey,
  runWithConcurrency,
  startVisibilityGatedInterval,
} from "./batchAsync.ts";
import type { VisibilityTarget } from "./historicalSummary.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(webSrcDir, relPath), "utf8");
}

interface CapturedFetchCall {
  url: string;
  init?: RequestInit;
}

async function withMockFetch(
  impl: (url: string, init?: RequestInit) => Promise<Response>,
  fn: (calls: CapturedFetchCall[]) => Promise<void>,
): Promise<void> {
  const prevFetch = globalThis.fetch;
  const calls: CapturedFetchCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    calls.push({ url, init });
    return impl(url, init);
  }) as typeof fetch;
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = prevFetch;
  }
}

function jsonOkResponse(data: unknown): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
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

test("fetchNodesBackhaul and fetchAuditLogs forward optional AbortSignal and remain backwards-compatible", async () => {
  await withMockFetch(
    async (url) => {
      if (url.startsWith("/api/v1/nodes/backhaul")) {
        return jsonOkResponse({ running: false, last_checked_at: 0, items: [] });
      }
      return jsonOkResponse({ items: [], next_cursor: 0, has_more: false });
    },
    async (calls) => {
      const controller = new AbortController();

      await fetchNodesBackhaul(controller.signal);
      await fetchAuditLogs({ limit: 25, actor: "admin" }, controller.signal);

      assert.equal(calls.length, 2);
      assert.equal(calls[0].url, "/api/v1/nodes/backhaul");
      assert.equal(calls[0].init?.signal, controller.signal);

      assert.equal(calls[1].url, "/api/v1/audit-logs?limit=25&actor=admin");
      assert.equal(calls[1].init?.signal, controller.signal);

      // Omitting signal preserves backwards compatibility for existing callers
      await fetchNodesBackhaul();
      await fetchAuditLogs(50);

      assert.equal(calls.length, 4);
      assert.equal(calls[2].url, "/api/v1/nodes/backhaul");
      assert.equal(calls[2].init?.signal, undefined);

      assert.equal(calls[3].url, "/api/v1/audit-logs?limit=50");
      assert.equal(calls[3].init?.signal, undefined);
    },
  );
});

test("aborting AbortController cancels in-flight fetchNodesBackhaul and fetchAuditLogs requests", async () => {
  await withMockFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal;
        if (!sig) {
          reject(new Error("expected AbortSignal to be forwarded"));
          return;
        }
        const onAbort = () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        };
        if (sig.aborted) {
          onAbort();
        } else {
          sig.addEventListener("abort", onAbort, { once: true });
        }
      }),
    async (calls) => {
      const backhaulCtrl = new AbortController();
      const auditCtrl = new AbortController();

      const p1 = fetchNodesBackhaul(backhaulCtrl.signal);
      const p2 = fetchAuditLogs({ limit: 50 }, auditCtrl.signal);

      assert.equal(calls.length, 2);
      backhaulCtrl.abort();
      auditCtrl.abort();

      await assert.rejects(p1, { name: "AbortError" });
      await assert.rejects(p2, { name: "AbortError" });
    },
  );
});

test("startVisibilityGatedInterval pauses in hidden tabs, resumes on visibilitychange, and cleans up", () => {
  const visibility = new FakeVisibilityTarget("hidden");
  let nextId = 1;
  const scheduled = new Map<number, () => void>();
  let ticks = 0;

  const stop = startVisibilityGatedInterval({
    intervalMs: 3000,
    visibilityTarget: visibility,
    onTick: () => {
      ticks++;
    },
    setIntervalFn: (cb) => {
      const id = nextId++;
      scheduled.set(id, cb);
      return id as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: (id) => {
      scheduled.delete(id as unknown as number);
    },
  });

  // Hidden initially: no interval scheduled and no ticks
  assert.equal(scheduled.size, 0);
  assert.equal(ticks, 0);
  assert.equal(visibility.listeners.size, 1);

  // Transition to visible: triggers immediate tick and starts interval
  visibility.setState("visible");
  assert.equal(ticks, 1);
  assert.equal(scheduled.size, 1);

  // Interval fires while visible
  for (const cb of [...scheduled.values()]) cb();
  assert.equal(ticks, 2);

  // Transition to hidden: clears interval
  visibility.setState("hidden");
  assert.equal(scheduled.size, 0);
  assert.equal(ticks, 2);

  // Transition back to visible: resumes
  visibility.setState("visible");
  assert.equal(ticks, 3);
  assert.equal(scheduled.size, 1);

  // Cleanup stops timer and removes visibilitychange listener
  stop();
  assert.equal(scheduled.size, 0);
  assert.equal(visibility.listeners.size, 0);

  // Further visibility changes after cleanup do nothing
  visibility.setState("hidden");
  visibility.setState("visible");
  assert.equal(ticks, 3);
});

test("runWithConcurrency enforces concurrency bound, preserves order, and handles empty input", async () => {
  assert.deepEqual(
    await runWithConcurrency([], DEFAULT_BATCH_CONCURRENCY, async (x: number) => x),
    [],
  );

  let active = 0;
  let maxActive = 0;
  const items = Array.from({ length: 12 }, (_, i) => i + 1);

  const results = await runWithConcurrency(items, 4, async (item) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 10));
    active--;
    return item * 2;
  });

  assert.equal(maxActive, 4);
  assert.deepEqual(
    results,
    items.map((n) => n * 2),
  );
});

test("groupByKey serializes duplicate node updates while parallelizing distinct nodes", async () => {
  const tasks = [
    { nodeId: "n1", seq: 1 },
    { nodeId: "n2", seq: 1 },
    { nodeId: "n1", seq: 2 },
    { nodeId: "n3", seq: 1 },
    { nodeId: "n1", seq: 3 },
  ];

  const groups = groupByKey(tasks, (t) => t.nodeId);
  assert.equal(groups.length, 3);

  const inFlightByNode = new Set<string>();
  const n1Order: number[] = [];

  await runWithConcurrency(groups, DEFAULT_BATCH_CONCURRENCY, async (group) => {
    for (const task of group) {
      assert.equal(
        inFlightByNode.has(task.nodeId),
        false,
        `concurrent mutation detected for ${task.nodeId}`,
      );
      inFlightByNode.add(task.nodeId);
      await new Promise((r) => setTimeout(r, 10));
      if (task.nodeId === "n1") {
        n1Order.push(task.seq);
      }
      inFlightByNode.delete(task.nodeId);
    }
  });

  assert.deepEqual(n1Order, [1, 2, 3]);
});

test("bounded parallel batch fetch completes faster than serial awaits while preserving counts", async () => {
  const LATENCY_MS = 25;
  const TOTAL_ITEMS = 10;
  const FAIL_INDEX = 4;

  await withMockFetch(
    async (url) => {
      await new Promise((r) => setTimeout(r, LATENCY_MS));
      if (url.endsWith(`/node-${FAIL_INDEX}`)) {
        return new Response(JSON.stringify({ ok: false, error: { message: "boom" } }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      return jsonOkResponse({ id: url.split("/").pop() });
    },
    async () => {
      const nodeIds = Array.from({ length: TOTAL_ITEMS }, (_, i) => `node-${i}`);

      const serialStart = performance.now();
      let serialOk = 0;
      let serialSkip = 0;
      for (const id of nodeIds) {
        const res = await fetch(`/api/v1/nodes/${id}`);
        if (res.ok) serialOk++;
        else serialSkip++;
      }
      const serialElapsed = performance.now() - serialStart;

      const parallelStart = performance.now();
      const outcomes = await runWithConcurrency(
        nodeIds,
        DEFAULT_BATCH_CONCURRENCY,
        async (id) => {
          const res = await fetch(`/api/v1/nodes/${id}`);
          return res.ok;
        },
      );
      const parallelElapsed = performance.now() - parallelStart;

      const parallelOk = outcomes.filter(Boolean).length;
      const parallelSkip = outcomes.length - parallelOk;

      assert.equal(parallelOk, serialOk);
      assert.equal(parallelSkip, serialSkip);
      assert.equal(parallelOk, TOTAL_ITEMS - 1);
      assert.equal(parallelSkip, 1);
      assert.ok(
        parallelElapsed < serialElapsed * 0.6,
        `expected bounded parallel (${parallelElapsed.toFixed(1)}ms) to be much faster than serial (${serialElapsed.toFixed(1)}ms)`,
      );
    },
  );
});

test("regression: BackhaulMatrixCard gates polling on visibility, suppresses overlap, aborts requests, and cleans up 1800ms timer", () => {
  const src = readSrc("components/BackhaulMatrixCard.tsx");

  assert.match(src, /const\s+abortControllerRef\s*=\s*useRef<AbortController\s*\|\s*null>\(null\);/);
  assert.match(src, /const\s+inFlightRef\s*=\s*useRef\(false\);/);
  assert.match(src, /const\s+refreshTimerRef\s*=\s*useRef<number\s*\|\s*null>\(null\);/);
  assert.match(src, /if\s*\(silent\s*&&\s*inFlightRef\.current\)\s*return;/);
  assert.match(src, /fetchNodesBackhaul\(controller\.signal\)/);
  assert.match(src, /isAbortError\(err\)/);
  assert.match(src, /startVisibilityGatedInterval\(\{\s*intervalMs:\s*3000,/);
  assert.match(src, /clearRefreshTimer\(\);/);
  assert.match(src, /refreshTimerRef\.current\s*=\s*window\.setTimeout\(/);
  assert.match(src, /document\.visibilityState\s*===\s*"visible"/);
});

test("regression: AuditLogPanel cancels superseded and unmounted queries with AbortController", () => {
  const src = readSrc("components/AuditLogPanel.tsx");

  assert.match(src, /const\s+abortControllerRef\s*=\s*useRef<AbortController\s*\|\s*null>\(null\);/);
  assert.match(
    src,
    /useEffect\(\(\)\s*=>\s*\{\s*return\s*\(\)\s*=>\s*\{\s*abortControllerRef\.current\?\.abort\(\);\s*abortControllerRef\.current\s*=\s*null;\s*\};\s*\},\s*\[\]\);/,
  );
  assert.match(src, /fetchAuditLogs\(override\s*\?\?\s*currentAuditQuery,\s*controller\.signal\)/);
  assert.match(src, /cursor:\s*auditNextCursor[\s\S]*?controller\.signal/);
  assert.match(src, /if\s*\(controller\.signal\.aborted\s*\|\|\s*isAbortError\(err\)\)\s*return;/);
  assert.match(
    src,
    /if\s*\(abortControllerRef\.current\s*===\s*controller\)\s*\{\s*abortControllerRef\.current\s*=\s*null;\s*setAuditLoading\(false\);\s*\}/,
  );
});

test("regression: FleetView handleBatchUpgrade and App handleImportAssets use indexed lookups and bounded concurrency", () => {
  const fleetSrc = readSrc("views/FleetView.tsx");
  assert.match(fleetSrc, /new Set\(targetIds\)/);
  assert.doesNotMatch(fleetSrc, /targetIds\.includes\(/);
  assert.match(fleetSrc, /runWithConcurrency\(\s*candidates,\s*DEFAULT_BATCH_CONCURRENCY,/);

  const appSrc = readSrc("App.tsx");
  assert.match(appSrc, /const\s+nodeById\s*=\s*new Map<string,\s*NodeItem>\(\);/);
  assert.match(appSrc, /const\s+nodeByName\s*=\s*new Map<string,\s*NodeItem>\(\);/);
  assert.match(appSrc, /groupByKey\(matched,\s*\(entry\)\s*=>\s*entry\.target\.id\)/);
  assert.match(appSrc, /runWithConcurrency\(groups,\s*DEFAULT_BATCH_CONCURRENCY,/);
});
