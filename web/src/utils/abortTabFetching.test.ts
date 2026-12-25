import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  fetchNodeMetrics,
  fetchNodeProbes,
  fetchNodeTimeline,
  fetchProbeMatrix,
} from "../api/client.ts";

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
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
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

test("client helpers forward optional AbortSignal to fetch and remain backwards-compatible", async () => {
  await withMockFetch(
    async () => jsonOkResponse([]),
    async (calls) => {
      const controller = new AbortController();

      await fetchNodeMetrics("node/1", 100, 200, 60, controller.signal);
      await fetchNodeProbes("node/1", 100, 200, controller.signal);
      await fetchNodeTimeline("node/1", 25, controller.signal);
      await fetchProbeMatrix("probe/1", 100, 200, controller.signal);

      assert.equal(calls.length, 4);
      assert.equal(calls[0].url, "/api/v1/nodes/node%2F1/metrics?from=100&to=200&step=60");
      assert.equal(calls[0].init?.signal, controller.signal);

      assert.equal(calls[1].url, "/api/v1/nodes/node%2F1/probes?from=100&to=200");
      assert.equal(calls[1].init?.signal, controller.signal);

      assert.equal(calls[2].url, "/api/v1/nodes/node%2F1/timeline?limit=25");
      assert.equal(calls[2].init?.signal, controller.signal);

      assert.equal(calls[3].url, "/api/v1/probes/probe%2F1/matrix?from=100&to=200");
      assert.equal(calls[3].init?.signal, controller.signal);

      // Omitting signal keeps backwards compatibility and does not pass an explicit signal
      await fetchNodeProbes("node-2", 300, 400);
      await fetchNodeTimeline("node-2");
      await fetchProbeMatrix("probe-2", 300, 400);

      assert.equal(calls.length, 7);
      assert.equal(calls[4].url, "/api/v1/nodes/node-2/probes?from=300&to=400");
      assert.equal(calls[4].init?.signal, undefined);

      assert.equal(calls[5].url, "/api/v1/nodes/node-2/timeline?limit=50");
      assert.equal(calls[5].init?.signal, undefined);

      assert.equal(calls[6].url, "/api/v1/probes/probe-2/matrix?from=300&to=400");
      assert.equal(calls[6].init?.signal, undefined);
    },
  );
});

test("aborting AbortController cancels in-flight node and probe requests", async () => {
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
      const probesCtrl = new AbortController();
      const timelineCtrl = new AbortController();
      const matrixCtrl = new AbortController();

      const p1 = fetchNodeProbes("n1", 10, 20, probesCtrl.signal);
      const p2 = fetchNodeTimeline("n1", 50, timelineCtrl.signal);
      const p3 = fetchProbeMatrix("p1", 10, 20, matrixCtrl.signal);

      assert.equal(calls.length, 3);
      assert.equal(probesCtrl.signal.aborted, false);
      assert.equal(timelineCtrl.signal.aborted, false);
      assert.equal(matrixCtrl.signal.aborted, false);

      probesCtrl.abort();
      timelineCtrl.abort();
      matrixCtrl.abort();

      await assert.rejects(p1, { name: "AbortError" });
      await assert.rejects(p2, { name: "AbortError" });
      await assert.rejects(p3, { name: "AbortError" });
    },
  );
});

test("regression: NodeDetailDrawer splits fetch effects with AbortController and tab-scoped loading", () => {
  const src = readSrc("components/NodeDetailDrawer.tsx");

  // Must maintain independent loading state for probes and loaded-key refs for lazy tabs
  assert.match(src, /const\s+\[loadingProbes,\s*setLoadingProbes\]\s*=\s*useState\(false\);/);
  assert.match(src, /const\s+loadedProbesKeyRef\s*=\s*useRef<string\s*\|\s*null>\(null\);/);
  assert.match(src, /const\s+loadedTimelineKeyRef\s*=\s*useRef<string\s*\|\s*null>\(null\);/);

  // Probes tab spinner must use loadingProbes rather than loadingCharts
  const probesTabMatch = src.match(/<TabsContent value="probes"[\s\S]*?<\/TabsContent>/);
  assert.ok(probesTabMatch, "Expected probes TabsContent in NodeDetailDrawer.tsx");
  assert.match(probesTabMatch[0], /\{loadingProbes\s*&&\s*\(/);
  assert.doesNotMatch(probesTabMatch[0], /\{loadingCharts\s*&&\s*\(/);

  // Metrics effect: depends only on [node?.id, hours], uses AbortController, does not call probes/timeline
  const metricsEffectMatch = src.match(
    /useEffect\(\(\)\s*=>\s*\{\s*setPinnedHistoryIdx\(null\);[\s\S]*?return\s*\(\)\s*=>\s*\{\s*controller\.abort\(\);\s*\};\s*\},\s*\[node\?\.id,\s*hours\]\);/,
  );
  assert.ok(metricsEffectMatch, "Expected AbortController-managed metrics useEffect on [node?.id, hours]");
  assert.match(
    metricsEffectMatch[0],
    /fetchNodeMetrics\(node\.id,\s*fromTS,\s*toTS,\s*undefined,\s*controller\.signal\)/,
  );
  assert.doesNotMatch(metricsEffectMatch[0], /fetchNodeProbes\(/);
  assert.doesNotMatch(metricsEffectMatch[0], /fetchNodeTimeline\(/);

  // Probes reset effect clears probeSeries when node?.id or hours changes
  assert.match(
    src,
    /useEffect\(\(\)\s*=>\s*\{\s*loadedProbesKeyRef\.current\s*=\s*null;\s*setProbeSeries\(\[\]\);\s*setLoadingProbes\(false\);\s*\},\s*\[node\?\.id,\s*hours\]\);/,
  );

  // Probes fetch effect: gated on tab === "probes", depends on [node?.id, hours, tab], uses AbortController
  const probesEffectMatch = src.match(
    /useEffect\(\(\)\s*=>\s*\{\s*if\s*\(!node\s*\|\|\s*tab\s*!==\s*"probes"\)[\s\S]*?return\s*\(\)\s*=>\s*\{\s*controller\.abort\(\);\s*\};\s*\},\s*\[node\?\.id,\s*hours,\s*tab\]\);/,
  );
  assert.ok(probesEffectMatch, "Expected tab-scoped probes useEffect on [node?.id, hours, tab]");
  assert.match(
    probesEffectMatch[0],
    /fetchNodeProbes\(node\.id,\s*fromTS,\s*toTS,\s*controller\.signal\)/,
  );
  assert.match(probesEffectMatch[0], /loadedProbesKeyRef\.current\s*===\s*probesKey/);
  assert.match(probesEffectMatch[0], /if\s*\(!controller\.signal\.aborted\)/);

  // Timeline reset effect clears remoteTimeline when node?.id or readOnly changes
  assert.match(
    src,
    /useEffect\(\(\)\s*=>\s*\{\s*loadedTimelineKeyRef\.current\s*=\s*null;\s*setRemoteTimeline\(null\);\s*\},\s*\[node\?\.id,\s*readOnly\]\);/,
  );

  // Timeline fetch effect: gated on !readOnly && tab === "timeline", depends on [node?.id, readOnly, tab] (no hours)
  const timelineEffectMatch = src.match(
    /useEffect\(\(\)\s*=>\s*\{\s*if\s*\(!node\s*\|\|\s*readOnly\s*\|\|\s*tab\s*!==\s*"timeline"\)[\s\S]*?return\s*\(\)\s*=>\s*\{\s*controller\.abort\(\);\s*\};\s*\},\s*\[node\?\.id,\s*readOnly,\s*tab\]\);/,
  );
  assert.ok(
    timelineEffectMatch,
    "Expected tab-scoped timeline useEffect on [node?.id, readOnly, tab] excluding hours",
  );
  assert.match(
    timelineEffectMatch[0],
    /fetchNodeTimeline\(node\.id,\s*50,\s*controller\.signal\)/,
  );
  assert.match(timelineEffectMatch[0], /loadedTimelineKeyRef\.current\s*===\s*timelineKey/);
  assert.match(timelineEffectMatch[0], /if\s*\(!controller\.signal\.aborted\)/);
});

test("regression: NodeCompareModal and ProbesView cancel superseded requests with AbortController", () => {
  const compareSrc = readSrc("components/NodeCompareModal.tsx");
  const compareEffectMatch = compareSrc.match(
    /useEffect\(\(\)\s*=>\s*\{\s*if\s*\(!open\s*\|\|\s*selectedIds\.length\s*<\s*2\)[\s\S]*?return\s*\(\)\s*=>\s*\{\s*controller\.abort\(\);\s*\};\s*\},\s*\[open,\s*selectedIds\.join\(","\),\s*hours\]\);/,
  );
  assert.ok(compareEffectMatch, "Expected AbortController-managed effect in NodeCompareModal.tsx");
  assert.match(
    compareEffectMatch[0],
    /fetchNodeMetrics\(id,\s*fromTS,\s*toTS,\s*stepSec,\s*controller\.signal\)/,
  );
  assert.match(compareEffectMatch[0], /controller\.signal\.aborted/);

  const probesSrc = readSrc("views/ProbesView.tsx");
  const matrixEffectMatch = probesSrc.match(
    /useEffect\(\(\)\s*=>\s*\{\s*if\s*\(!active\s*\|\|\s*!activeProbe\)[\s\S]*?return\s*\(\)\s*=>\s*\{\s*controller\.abort\(\);\s*\};\s*\},\s*\[active,\s*activeProbe\?\.id\]\);/,
  );
  assert.ok(matrixEffectMatch, "Expected AbortController-managed effect in ProbesView.tsx");
  assert.match(
    matrixEffectMatch[0],
    /fetchProbeMatrix\(activeProbe\.id,\s*fromTS,\s*toTS,\s*controller\.signal\)/,
  );
  assert.match(matrixEffectMatch[0], /controller\.signal\.aborted/);
});
