import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fetchNodesBackhaul } from "../api/client.ts";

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

test("fetchNodesBackhaul encodes optional nodeId query filter and forwards AbortSignal", async () => {
  await withMockFetch(
    async () => jsonOkResponse({ running: false, last_checked_at: 0, items: [] }),
    async (calls) => {
      const controller = new AbortController();

      await fetchNodesBackhaul(controller.signal, "node/us east#1");
      await fetchNodesBackhaul(undefined, "  node-42  ");
      await fetchNodesBackhaul(controller.signal, "   ");
      await fetchNodesBackhaul(controller.signal);

      assert.equal(calls.length, 4);
      assert.equal(
        calls[0].url,
        "/api/v1/nodes/backhaul?node_id=node%2Fus%20east%231",
      );
      assert.equal(calls[0].init?.signal, controller.signal);

      assert.equal(calls[1].url, "/api/v1/nodes/backhaul?node_id=node-42");
      assert.equal(calls[1].init?.signal, undefined);

      assert.equal(calls[2].url, "/api/v1/nodes/backhaul");
      assert.equal(calls[2].init?.signal, controller.signal);

      assert.equal(calls[3].url, "/api/v1/nodes/backhaul");
      assert.equal(calls[3].init?.signal, controller.signal);
    },
  );
});

test("aborting AbortController cancels in-flight single-node fetchNodesBackhaul request", async () => {
  await withMockFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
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
      }),
    async (calls) => {
      const controller = new AbortController();
      const pending = fetchNodesBackhaul(controller.signal, "node-1");

      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "/api/v1/nodes/backhaul?node_id=node-1");
      controller.abort();

      await assert.rejects(pending, { name: "AbortError" });
    },
  );
});

test("regression: NodeDiagPanel uses AbortController + nodeId for backhaul fetch and exposes hop disclosure ARIA", () => {
  const src = readSrc("components/NodeDiagPanel.tsx");

  // AbortController + nodeId filtering in useEffect([nodeId])
  assert.match(src, /const\s+controller\s*=\s*new\s+AbortController\(\);/);
  assert.match(src, /fetchNodesBackhaul\(controller\.signal,\s*nodeId\)/);
  assert.match(src, /controller\.signal\.aborted\s*\|\|\s*isAbortError\(err\)/);
  assert.match(src, /return\s*\(\)\s*=>\s*\{\s*controller\.abort\(\);\s*\};\s*\},\s*\[nodeId\]\);/);

  // Backhaul route toggle disclosure ARIA and 24px (min-h-6) target height
  assert.match(src, /aria-expanded=\{isExpanded\}/);
  assert.match(src, /aria-controls=\{panelId\}/);
  assert.match(src, /className="inline-flex min-h-6\b/);
  assert.match(src, /<div\s+id=\{panelId\}\s+hidden=\{!isExpanded\}>/);
});

test("regression: LiveStatusRegion primitive exposes persistent role=status polite atomic attributes", () => {
  const src = readSrc("components/ui/live-status-region.tsx");

  assert.match(src, /export\s+function\s+LiveStatusRegion\b/);
  assert.match(src, /role="status"/);
  assert.match(src, /aria-live="polite"/);
  assert.match(src, /aria-atomic="true"/);
  assert.match(src, /visuallyHidden\s*&&\s*"sr-only"/);
  assert.match(src, /<span\s+key=\{announcementKey\}>\{message\}<\/span>/);
});

test("regression: NodeDiagPanel, NodeOpsPanel, and BatchOpsModal mount persistent LiveStatusRegion outside <pre> and preserve role=alert", () => {
  for (const relPath of [
    "components/NodeDiagPanel.tsx",
    "components/NodeOpsPanel.tsx",
    "components/BatchOpsModal.tsx",
  ]) {
    const src = readSrc(relPath);
    assert.match(
      src,
      /import\s*\{\s*LiveStatusRegion\s*\}\s*from\s*"@\/components\/ui\/live-status-region";/,
      `${relPath} must import LiveStatusRegion`,
    );
    assert.match(
      src,
      /<LiveStatusRegion[\s\S]*?message=\{liveStatus\.text\}[\s\S]*?announcementKey=\{liveStatus\.key\}[\s\S]*?\/>/,
      `${relPath} must render persistently mounted LiveStatusRegion with announcementKey`,
    );
    // LiveStatusRegion must be self-closing (never wrapping raw <pre> output)
    assert.doesNotMatch(
      src,
      /<\/LiveStatusRegion>/,
      `${relPath} must keep <pre> output outside LiveStatusRegion`,
    );
  }

  // BatchOpsModal preserves role="alert" error handling
  const batchSrc = readSrc("components/BatchOpsModal.tsx");
  const alertMatches = batchSrc.match(/role="alert"/g) ?? [];
  assert.ok(
    alertMatches.length >= 2,
    `BatchOpsModal must preserve both role="alert" error containers, found ${alertMatches.length}`,
  );
});
