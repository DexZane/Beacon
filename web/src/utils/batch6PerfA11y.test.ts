import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fetchInstallScript } from "../api/client.ts";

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

test("fetchInstallScript forwards optional AbortSignal and cancels in-flight requests cleanly", async () => {
  await withMockFetch(
    async (url, init) => {
      if (url === "/api/v1/auth/csrf") {
        return jsonOkResponse({ csrf_token: "test-csrf-token" });
      }
      if (init?.signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      return jsonOkResponse({ command: "sh install.sh", enroll_token: "tok-1" });
    },
    async (calls) => {
      const controller = new AbortController();
      const res = await fetchInstallScript(
        { server_url: "https://beacon.test", group: "prod", tags: ["edge"] },
        controller.signal,
      );
      assert.equal(res.command, "sh install.sh");

      const installCall = calls.find((c) => c.url === "/api/v1/nodes/install-script");
      assert.ok(installCall, "expected POST /api/v1/nodes/install-script call");
      assert.equal(installCall.init?.signal, controller.signal);

      // Omitting signal remains backwards-compatible
      await fetchInstallScript({
        server_url: "https://beacon.test",
        group: "prod",
        tags: [],
      });
      const installCalls = calls.filter((c) => c.url === "/api/v1/nodes/install-script");
      assert.equal(installCalls.length, 2);
      assert.equal(installCalls[1].init?.signal, undefined);
    },
  );

  // Aborting an in-flight install-script request rejects with AbortError
  await withMockFetch(
    (url, init) => {
      if (url === "/api/v1/auth/csrf") {
        return Promise.resolve(jsonOkResponse({ csrf_token: "test-csrf-token" }));
      }
      return new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal;
        if (!sig) {
          reject(new Error("expected AbortSignal"));
          return;
        }
        const onAbort = () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        };
        if (sig.aborted) onAbort();
        else sig.addEventListener("abort", onAbort, { once: true });
      });
    },
    async () => {
      const controller = new AbortController();
      const pending = fetchInstallScript(
        { server_url: "https://beacon.test", group: "prod", tags: [] },
        controller.signal,
      );
      await new Promise((r) => setTimeout(r, 10));
      controller.abort();
      await assert.rejects(pending, { name: "AbortError" });
    },
  );
});

test("regression: NodeCompareModal caches metric series per (hours, nodeId) and fetches only missing nodes", () => {
  const src = readSrc("components/NodeCompareModal.tsx");

  assert.match(
    src,
    /const\s+metricsCacheRef\s*=\s*useRef<Map<string,\s*MetricPoint\[\]>>\(new Map\(\)\);/,
    "NodeCompareModal must maintain a metricsCacheRef Map",
  );
  assert.match(
    src,
    /if\s*\(!open\)\s*\{\s*metricsCacheRef\.current\.clear\(\);\s*\}/,
    "NodeCompareModal must clear cached metric series when modal closes",
  );
  assert.match(
    src,
    /cache\.get\(`\$\{hours\}:\$\{id\}`\)/,
    "NodeCompareModal must key cached series by (hours, nodeId)",
  );
  assert.match(
    src,
    /if\s*\(missingIds\.length\s*===\s*0\)\s*\{\s*setRawData\(nextData\);\s*setLoading\(false\);\s*return;\s*\}/,
    "Removing or reordering already-fetched nodes must trigger 0 fetchNodeMetrics requests",
  );
  assert.match(
    src,
    /missingIds\.map\(async\s*\(id\)\s*=>/,
    "Adding a node must only fetch metrics for missingIds",
  );
  assert.match(
    src,
    /cache\.set\(`\$\{hours\}:\$\{id\}`,\s*pts\)/,
    "Fetched series must be stored into metricsCacheRef",
  );
});

test("regression: EnrollView debounces fetchInstallScript and aborts superseded requests", () => {
  const src = readSrc("views/EnrollView.tsx");

  assert.match(src, /const\s+controller\s*=\s*new\s+AbortController\(\);/);
  assert.match(src, /const\s+timer\s*=\s*window\.setTimeout\(/);
  assert.match(src, /fetchInstallScript\([\s\S]*?controller\.signal,/);
  assert.match(src, /window\.clearTimeout\(timer\);/);
  assert.match(src, /controller\.abort\(\);/);
  assert.match(src, /err\.name\s*===\s*"AbortError"/);
});

test("regression: FleetView and ProbesView expose polite live status regions and accessible filter controls", () => {
  const fleetSrc = readSrc("views/FleetView.tsx");
  assert.match(
    fleetSrc,
    /<span[\s\S]*?role="status"[\s\S]*?aria-live="polite"[\s\S]*?aria-atomic="true"[\s\S]*?>\s*共 \{filteredFleetNodes\.length\} 个节点\s*<\/span>/,
    "FleetView filtered node count must have role=status aria-live=polite aria-atomic=true",
  );

  const probesSrc = readSrc("views/ProbesView.tsx");
  assert.match(
    probesSrc,
    /<ToggleGroup[\s\S]*?aria-label="按协议筛选"/,
    "ProbesView protocol ToggleGroup must have an accessible aria-label",
  );
  assert.match(
    probesSrc,
    /<SearchInput[\s\S]*?aria-label="搜索探测任务"[\s\S]*?value=\{taskSearch\}[\s\S]*?onValueChange=\{setTaskSearch\}/,
    "ProbesView must use shared SearchInput with accessible clear button",
  );
  assert.match(
    probesSrc,
    /<Badge[\s\S]*?role="status"[\s\S]*?aria-live="polite"[\s\S]*?aria-atomic="true"[\s\S]*?>\s*\{filteredProbes\.length\} 个任务\s*<\/Badge>/,
    "ProbesView primary task count badge must have role=status aria-live=polite aria-atomic=true",
  );

  // Ensure ProbesView only emits one polite status live region (avoid duplicate announcements)
  const liveStatusMatches = probesSrc.match(/role="status"/g) ?? [];
  assert.equal(
    liveStatusMatches.length,
    1,
    "ProbesView should have exactly one role=status live region for filtered task count",
  );
});
