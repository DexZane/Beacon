import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  fetchAlertEvents,
  fetchIncidents,
  fetchNodes,
  fetchNodesUptime,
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
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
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

test("fetchNodesUptime and fetchIncidents forward optional AbortSignal and stay backwards-compatible", async () => {
  await withMockFetch(
    async (url) => (url.includes("/incidents") ? jsonOkResponse([]) : jsonOkResponse({})),
    async (calls) => {
      const controller = new AbortController();

      await fetchNodesUptime(30, controller.signal);
      await fetchIncidents(10, controller.signal);

      assert.equal(calls.length, 2);
      assert.equal(calls[0].url, "/api/v1/nodes/uptime?days=30");
      assert.equal(calls[0].init?.signal, controller.signal);
      assert.equal(calls[1].url, "/api/v1/incidents?limit=10");
      assert.equal(calls[1].init?.signal, controller.signal);

      // Omitting signal preserves backwards compatibility
      await fetchNodesUptime();
      await fetchIncidents();

      assert.equal(calls.length, 4);
      assert.equal(calls[2].url, "/api/v1/nodes/uptime?days=30");
      assert.equal(calls[2].init?.signal, undefined);
      assert.equal(calls[3].url, "/api/v1/incidents?limit=30");
      assert.equal(calls[3].init?.signal, undefined);
    },
  );
});

test("aborting AbortController cancels in-flight fetchNodesUptime and fetchIncidents requests", async () => {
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
      const controller = new AbortController();
      const uptimePromise = fetchNodesUptime(30, controller.signal);
      const incidentsPromise = fetchIncidents(10, controller.signal);

      assert.equal(calls.length, 2);
      controller.abort();

      await assert.rejects(uptimePromise, { name: "AbortError" });
      await assert.rejects(incidentsPromise, { name: "AbortError" });
    },
  );
});

test("fetchNodes and fetchAlertEvents forward optional AbortSignal and stay backwards-compatible", async () => {
  await withMockFetch(
    async () => jsonOkResponse([]),
    async (calls) => {
      const controller = new AbortController();

      await fetchNodes(controller.signal);
      await fetchAlertEvents(50, controller.signal);

      assert.equal(calls.length, 2);
      assert.equal(calls[0].url, "/api/v1/nodes");
      assert.equal(calls[0].init?.signal, controller.signal);
      assert.equal(calls[1].url, "/api/v1/alerts/events?limit=50");
      assert.equal(calls[1].init?.signal, controller.signal);

      // Omitting signal preserves backwards compatibility
      await fetchNodes();
      await fetchAlertEvents();

      assert.equal(calls.length, 4);
      assert.equal(calls[2].url, "/api/v1/nodes");
      assert.equal(calls[2].init?.signal, undefined);
      assert.equal(calls[3].url, "/api/v1/alerts/events?limit=50");
      assert.equal(calls[3].init?.signal, undefined);
    },
  );
});

test("aborting AbortController cancels in-flight fetchNodes and fetchAlertEvents requests", async () => {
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
      const controller = new AbortController();
      const nodesPromise = fetchNodes(controller.signal);
      const eventsPromise = fetchAlertEvents(50, controller.signal);

      assert.equal(calls.length, 2);
      controller.abort();

      await assert.rejects(nodesPromise, { name: "AbortError" });
      await assert.rejects(eventsPromise, { name: "AbortError" });
    },
  );
});

test("useControlPlane splits loadCoreData and deduplicated loadPublicStatusData by route and defers probes/themes", () => {
  const src = readSrc("hooks/useControlPlane.ts");

  assert.match(
    src,
    /export function useControlPlane\(pauseSnapshot:\s*boolean,\s*surface:\s*SurfaceMode\)/,
    "useControlPlane must accept surface parameter",
  );
  assert.doesNotMatch(
    src,
    /\bloadPublicData\b/,
    "loadPublicData should be split into loadCoreData and loadPublicStatusData",
  );

  const loadCoreBlock = src.slice(
    src.indexOf("const loadCoreData = useCallback"),
    src.indexOf("const loadPublicStatusData = useCallback"),
  );
  assert.ok(loadCoreBlock.length > 0, "expected loadCoreData block in useControlPlane.ts");
  assert.match(loadCoreBlock, /fetchNodes\(signal\)/);
  assert.match(loadCoreBlock, /fetchAlertEvents\(50,\s*signal\)/);
  assert.doesNotMatch(loadCoreBlock, /\bfetchNodesUptime\s*\(/);
  assert.doesNotMatch(loadCoreBlock, /\bfetchIncidents\s*\(/);
  assert.doesNotMatch(loadCoreBlock, /\bfetchProbes\s*\(/);
  assert.doesNotMatch(loadCoreBlock, /\bfetchThemes\s*\(/);

  const loadPublicStatusBlock = src.slice(
    src.indexOf("const loadPublicStatusData = useCallback"),
    src.indexOf("const loadProbes = useCallback"),
  );
  assert.ok(
    loadPublicStatusBlock.length > 0,
    "expected loadPublicStatusData block in useControlPlane.ts",
  );
  assert.match(loadPublicStatusBlock, /publicStatusLoadedRef\.current/);
  assert.match(loadPublicStatusBlock, /publicStatusPromiseRef\.current/);
  assert.match(loadPublicStatusBlock, /fetchNodesUptime\(30,\s*signal\)\.catch\(/);
  assert.match(loadPublicStatusBlock, /fetchIncidents\(10,\s*signal\)\.catch\(/);

  // Must expose on-demand loaders for probes and themes
  assert.match(src, /const loadProbes = useCallback/);
  assert.match(src, /const loadThemes = useCallback/);

  // Bootstrap effect must skip /setup speculative calls, gate public status by surface, and abort on unmount/uninitialized
  const bootstrapEffect = src.slice(
    src.indexOf("const controller = new AbortController();"),
    src.indexOf("}, [loadCoreData, loadPublicStatusData, loadAdminData]);"),
  );
  assert.match(bootstrapEffect, /window\.location\.pathname === "\/setup"/);
  assert.match(bootstrapEffect, /isSetupPath[\s\S]*loadCoreData\(controller\.signal\)/);
  assert.match(bootstrapEffect, /isPublicMount[\s\S]*loadPublicStatusData\(controller\.signal\)/);
  assert.match(bootstrapEffect, /if \(!boot\.initialized\)[\s\S]*controller\.abort\(\)/);
  assert.match(bootstrapEffect, /return \(\) => \{[\s\S]*controller\.abort\(\)/);

  // Route-transition effect must load public status on demand when switching to public surface
  assert.match(
    src,
    /if \(!initialized \|\| bootstrapping \|\| surface !== "public"\) return;[\s\S]*if \(publicStatusLoadedRef\.current\) return;[\s\S]*loadPublicStatusData\(controller\.signal\)/,
    "useControlPlane must load public status data on demand when transitioning to public surface",
  );

  // Stream effect must gate on shouldEnableTelemetryStream and use createVisibilityManagedStream
  assert.match(src, /shouldEnableTelemetryStream\(/);
  assert.match(src, /createVisibilityManagedStream\(/);
});

test("App.tsx excludes static MotionConfig, StepUpAuthModal, and webauthn from root entry and loads them lazily", () => {
  const src = readSrc("App.tsx");

  assert.doesNotMatch(
    src,
    /import\s+\{[^}]*\bMotionConfig\b[^}]*\}\s+from\s+["']motion\/react["']/,
    "App.tsx must not statically import MotionConfig from motion/react",
  );
  assert.doesNotMatch(
    src,
    /import\s+\{[^}]*\bStepUpAuthModal\b[^}]*\}\s+from\s+["']\.\/components\/StepUpAuthModal["']/,
    "App.tsx must not statically import StepUpAuthModal",
  );
  assert.doesNotMatch(
    src,
    /import\s+\{[^}]*\bloginWithPasskey\b[^}]*\}\s+from\s+["']\.\/utils\/webauthn["']/,
    "App.tsx must not statically import webauthn helpers into root entry",
  );

  assert.match(
    src,
    /const StepUpAuthModal = lazy\(\(\) =>\s*import\(["']\.\/components\/StepUpAuthModal["']\)/,
    "App.tsx must lazy-load StepUpAuthModal",
  );
  assert.match(
    src,
    /\{stepUpPrompt && \(\s*<Suspense fallback=\{null\}>\s*<StepUpAuthModal/,
    "App.tsx must mount StepUpAuthModal inside Suspense only when stepUpPrompt is active",
  );
  assert.match(src, /uptimeMap=\{cp\.uptimeMap\}/);
  assert.match(src, /incidents=\{cp\.incidents\}/);
  assert.match(src, /cp\.loadProbes\(\)/);
  assert.match(src, /cp\.loadThemes\(\)/);
  assert.match(src, /useControlPlane\(pauseSnapshot,\s*surface\)/);
  assert.doesNotMatch(src, /cp\.loadPublicData/, "App.tsx must not call cp.loadPublicData");
  const coreRefreshMatches = src.match(/cp\.loadCoreData/g) ?? [];
  assert.equal(
    coreRefreshMatches.length,
    5,
    "App.tsx should call cp.loadCoreData at all 5 admin/setup refresh call sites",
  );
});

test("MinimalPublicView and SpatialPublicView skip duplicate mount fetches when preloaded and use AbortSignal fallbacks", () => {
  const minimalSrc = readSrc("components/MinimalPublicView.tsx");
  assert.match(minimalSrc, /uptimeMap\?:\s*Record<string,\s*NodeUptimeSummary>/);
  assert.match(minimalSrc, /incidents\?:\s*IncidentItem\[\]/);
  assert.match(minimalSrc, /if \(hasPreloadedUptime && hasPreloadedIncidents\) return;/);
  assert.match(minimalSrc, /fetchNodesUptime\(30,\s*controller\.signal\)/);
  assert.match(minimalSrc, /fetchIncidents\(10,\s*controller\.signal\)/);
  assert.match(minimalSrc, /return \(\) => \{\s*controller\.abort\(\);\s*\};/);

  const spatialSrc = readSrc("components/SpatialPublicView.tsx");
  assert.match(spatialSrc, /uptimeMap\?:\s*Record<string,\s*NodeUptimeSummary>/);
  assert.match(spatialSrc, /if \(hasPreloadedUptime\) return;/);
  assert.match(spatialSrc, /fetchNodesUptime\(30,\s*controller\.signal\)/);
  assert.match(spatialSrc, /return \(\) => \{\s*controller\.abort\(\);\s*\};/);
});

test("lazy motion surfaces wrap trees with MotionConfig reducedMotion='user'", () => {
  for (const relPath of ["components/ConsoleLayout.tsx", "components/NodeDetailDrawer.tsx"]) {
    const src = readSrc(relPath);
    assert.match(
      src,
      /import\s+\{[^}]*\bMotionConfig\b[^}]*\}\s+from\s+["']motion\/react["']/,
      `${relPath} should import MotionConfig from motion/react`,
    );
    assert.match(
      src,
      /<MotionConfig[\s\S]*reducedMotion="user"/,
      `${relPath} should configure MotionConfig with reducedMotion="user"`,
    );
  }
});

test("MinimalPublicView and StaticStatusMark do not statically import motion/react and uPlot CSS is off index.css", () => {
  const minimalSrc = readSrc("components/MinimalPublicView.tsx");
  assert.doesNotMatch(
    minimalSrc,
    /from\s+["']motion\/react["']/,
    "MinimalPublicView.tsx must not statically import motion/react",
  );
  assert.doesNotMatch(
    minimalSrc,
    /from\s+["']@\/components\/ui\/react-bits\/StatusMark["']/,
    "MinimalPublicView.tsx must import StaticStatusMark instead of StatusMark",
  );
  assert.match(
    minimalSrc,
    /from\s+["']@\/components\/ui\/react-bits\/StaticStatusMark["']/,
    "MinimalPublicView.tsx should import from StaticStatusMark",
  );

  const staticMarkSrc = readSrc("components/ui/react-bits/StaticStatusMark.tsx");
  assert.doesNotMatch(
    staticMarkSrc,
    /from\s+["']motion\/react["']/,
    "StaticStatusMark.tsx must not import motion/react",
  );

  const statusMarkSrc = readSrc("components/ui/react-bits/StatusMark.tsx");
  assert.doesNotMatch(
    statusMarkSrc,
    /from\s+["']motion\/react["']/,
    "StatusMark.tsx must not statically import motion/react",
  );
  assert.match(
    statusMarkSrc,
    /lazy\(\(\) => import\(['"]\.\/AnimatedStatusMark['"]\)\)/,
    "StatusMark.tsx should lazy-load AnimatedStatusMark",
  );

  const indexCss = readSrc("index.css");
  assert.doesNotMatch(
    indexCss,
    /uPlot\.min\.css/,
    "web/src/index.css must not globally import uPlot.min.css",
  );

  const areaChartSrc = readSrc("components/AreaChart.tsx");
  assert.match(
    areaChartSrc,
    /import\s+["']uplot\/dist\/uPlot\.min\.css["']/,
    "AreaChart.tsx should import uplot/dist/uPlot.min.css",
  );
});

test("dense list components use static StatusMark to avoid concurrent motion hooks", () => {
  for (const relPath of [
    "components/AlertEventsTable.tsx",
    "components/NodeServicesCard.tsx",
    "components/BatchOpsModal.tsx",
  ]) {
    const src = readSrc(relPath);
    const matches = [...src.matchAll(/<StatusMark\b([\s\S]*?)\/>/g)];
    assert.ok(matches.length > 0, `expected <StatusMark> usage in ${relPath}`);
    for (const m of matches) {
      assert.match(
        m[1],
        /\bstatic\b/,
        `all <StatusMark> instances in ${relPath} should pass static`,
      );
    }
  }
});
