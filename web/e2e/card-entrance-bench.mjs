#!/usr/bin/env node
/**
 * Beacon Card Entrance Animation Benchmark & Regression Verification (Playwright).
 *
 * Measures and verifies MinimalPublicView (/) and ProbesView (/admin/probes) on
 * deterministic 200-node and 500-node mock fixtures:
 *  - Initial mount commit latency
 *  - Probe-switch update latency and DOM node preservation
 *  - Per-card IntersectionObserver and matchMedia listener allocations
 *  - CSS filter: blur(...) animations / layers on cards
 *  - prefers-reduced-motion: reduce behavior
 *
 * Usage:
 *   node e2e/card-entrance-bench.mjs
 *   node e2e/card-entrance-bench.mjs --verify
 *   node e2e/card-entrance-bench.mjs --verify --screenshot-dir /tmp
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, "..", "dist");

const args = process.argv.slice(2);
const VERIFY = args.includes("--verify");
const screenshotDirIdx = args.indexOf("--screenshot-dir");
const SCREENSHOT_DIR =
  screenshotDirIdx !== -1 && args[screenshotDirIdx + 1]
    ? args[screenshotDirIdx + 1]
    : null;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".mp4": "video/mp4",
  ".webmanifest": "application/manifest+json",
};

function resolveChromePath() {
  if (process.env.PLAYWRIGHT_CHROME_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROME_PATH)) {
    return process.env.PLAYWRIGHT_CHROME_PATH;
  }
  for (const candidate of [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      let filePath = path.join(distDir, urlPath === "/" ? "index.html" : urlPath);
      if (!filePath.startsWith(distDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, "index.html");
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function buildFixtures(nodeCount) {
  const nowSec = Math.floor(Date.now() / 1000);
  const regions = ["JP", "US", "DE", "SG", "HK", "GB", "NL", "FR"];
  const groups = ["edge", "core", "compute", "storage"];

  const nodes = Array.from({ length: nodeCount }, (_, i) => {
    const id = `node-${String(i).padStart(4, "0")}`;
    const region = regions[i % regions.length];
    const group = groups[i % groups.length];
    return {
      id,
      name: `${region}-${group}-${String(i + 1).padStart(3, "0")}`,
      group,
      tags: ["prod", group],
      region,
      os: "linux",
      arch: "amd64",
      cpu_cores: 8,
      mem_total: 16 * 1024 * 1024 * 1024,
      disk_total: 256 * 1024 * 1024 * 1024,
      ipv4: `10.${(i >> 8) & 255}.${i & 255}.10`,
      asn: "AS13335",
      isp: "Cloudflare",
      bandwidth_mbps: 1000,
      traffic_limit: 2 * 1024 * 1024 * 1024 * 1024,
      traffic_limit_type: "sum",
      traffic_reset_day: 1,
      quota_used: (100 + (i % 500)) * 1024 * 1024 * 1024,
      quota_pct: 10 + (i % 70),
      status: i % 25 === 0 ? "grace" : "online",
      config_version: 3,
      synced_version: 3,
      muted_until: 0,
      last_seen_at: nowSec - 2,
      live: {
        ts: nowSec - 2,
        cpu: 12 + (i % 75),
        ram_used: (4 + (i % 10)) * 1024 * 1024 * 1024,
        disk_used: (40 + (i % 150)) * 1024 * 1024 * 1024,
        net_in_bps: (5 + (i % 40)) * 1024 * 1024,
        net_out_bps: (3 + (i % 30)) * 1024 * 1024,
        net_total_in: 500 * 1024 * 1024 * 1024,
        net_total_out: 300 * 1024 * 1024 * 1024,
        load1: Number((0.4 + (i % 30) * 0.1).toFixed(2)),
        uptime: 86400 * (10 + (i % 90)),
        tcp_conns: 120 + (i % 400),
        udp_conns: 15 + (i % 40),
      },
    };
  });

  const probes = [
    {
      id: "probe-tokyo",
      name: "Tokyo ICMP",
      kind: "icmp",
      target: "1.1.1.1",
      ip_family: "auto",
      interval_sec: 30,
      timeout_ms: 2000,
      selector: { groups: [], tags: [] },
      enabled: true,
      created_at: nowSec - 86400,
    },
    {
      id: "probe-frankfurt",
      name: "Frankfurt TCP",
      kind: "tcp",
      target: "9.9.9.9:443",
      ip_family: "auto",
      interval_sec: 30,
      timeout_ms: 2000,
      selector: { groups: [], tags: [] },
      enabled: true,
      created_at: nowSec - 86000,
    },
  ];

  const makeMatrix = (baseMs) =>
    nodes.map((n, i) => {
      const avg = baseMs + (i % 40);
      return {
        node_id: n.id,
        node_name: n.name,
        group: n.group,
        status: n.status,
        avg_ms: avg,
        p95_ms: avg + 8,
        p99_ms: avg + 14,
        jitter_ms: 2 + (i % 5),
        loss_pct: i % 30 === 0 ? 1 : 0,
        sample_count: 60,
        points: Array.from({ length: 12 }, (_, p) => ({
          ts: nowSec - (12 - p) * 60,
          latency_ms: avg + ((p + i) % 7) - 3,
        })),
      };
    });

  return {
    nodes,
    probes,
    matrixByProbe: {
      "probe-tokyo": makeMatrix(24),
      "probe-frankfurt": makeMatrix(118),
    },
    site: {
      site_name: "Beacon Fleet",
      description: "Fleet telemetry status",
      public_view_mode: "minimal",
      mask_ip_on_public: false,
      mask_billing_on_public: false,
      mask_conns_on_public: false,
      report_interval_ms: 2000,
    },
  };
}

async function setupInstrumentationAndRoutes(page, fixtures, authenticated) {
  await page.addInitScript(() => {
    const metrics = {
      ioAllocations: 0,
      ioObserveCalls: 0,
      matchMediaCalls: 0,
      matchMediaAddListenerCalls: 0,
      cardAnimationStarts: 0,
    };
    window.__beaconBench = metrics;

    const NativeIO = window.IntersectionObserver;
    if (NativeIO) {
      window.IntersectionObserver = class TrackedIntersectionObserver extends NativeIO {
        constructor(callback, options) {
          super(callback, options);
          metrics.ioAllocations += 1;
        }
        observe(target) {
          metrics.ioObserveCalls += 1;
          return super.observe(target);
        }
      };
    }

    const nativeMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
      metrics.matchMediaCalls += 1;
      const mql = nativeMatchMedia(query);
      const origAddEventListener = mql.addEventListener?.bind(mql);
      if (origAddEventListener) {
        mql.addEventListener = (...a) => {
          metrics.matchMediaAddListenerCalls += 1;
          return origAddEventListener(...a);
        };
      }
      const origAddListener = mql.addListener?.bind(mql);
      if (origAddListener) {
        mql.addListener = (...a) => {
          metrics.matchMediaAddListenerCalls += 1;
          return origAddListener(...a);
        };
      }
      return mql;
    };

    document.addEventListener(
      "animationstart",
      (ev) => {
        if (ev.animationName === "beacon-enter") {
          metrics.cardAnimationStarts += 1;
        }
      },
      true,
    );
  });

  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const jsonOk = (data) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, data, error: null }),
      });

    if (p === "/api/v1/bootstrap") {
      return jsonOk({
        initialized: true,
        authenticated,
        username: authenticated ? "admin" : undefined,
        site: fixtures.site,
        version: "bench",
      });
    }
    if (p === "/api/v1/nodes") return jsonOk(fixtures.nodes);
    if (p === "/api/v1/nodes/uptime") return jsonOk([]);
    if (p === "/api/v1/nodes/backhaul") return jsonOk([]);
    if (p === "/api/v1/events") return jsonOk([]);
    if (p === "/api/v1/incidents") return jsonOk([]);
    if (p === "/api/v1/themes") return jsonOk([]);
    if (p === "/api/v1/probes") return jsonOk(fixtures.probes);
    if (p.startsWith("/api/v1/probes/") && p.endsWith("/matrix")) {
      const probeId = decodeURIComponent(p.split("/")[4] || "");
      return jsonOk(fixtures.matrixByProbe[probeId] || []);
    }
    if (p === "/api/v1/stream") {
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": ok\n\n",
      });
    }
    return jsonOk([]);
  });
}

async function benchPublicView(browser, baseUrl, nodeCount, fixtures) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await setupInstrumentationAndRoutes(page, fixtures, false);

  const t0 = performance.now();
  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    (expected) => document.querySelectorAll('[data-slot="card"].m3-outlined-card').length >= expected,
    nodeCount,
    { timeout: 30000 },
  );
  // Wait for commit + paint frame
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const mountMs = Math.round((performance.now() - t0) * 10) / 10;

  const stats = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('[data-slot="card"].m3-outlined-card'));
    let blurFilterCount = 0;
    let animatedCount = 0;
    let maxDelayMs = 0;
    for (const card of cards) {
      const targets = [card, card.parentElement].filter(Boolean);
      for (const el of targets) {
        const cs = getComputedStyle(el);
        const inlineFilter = el.style?.filter || "";
        if (cs.filter.includes("blur(") || inlineFilter.includes("blur(")) {
          blurFilterCount += 1;
          break;
        }
      }
      if (card.classList.contains("animate-beacon-enter")) {
        animatedCount += 1;
        const delayMs = parseFloat(card.style.animationDelay || "0");
        if (delayMs > maxDelayMs) maxDelayMs = delayMs;
      }
    }
    return {
      renderedCards: cards.length,
      blurFilterCount,
      animatedCount,
      maxDelayMs,
      ...window.__beaconBench,
    };
  });

  if (SCREENSHOT_DIR && nodeCount === 200) {
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "public-view-200-nodes.png"), fullPage: false });
  }

  await context.close();
  return { nodeCount, mountMs, ...stats };
}

async function benchProbesView(browser, baseUrl, nodeCount, fixtures) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await setupInstrumentationAndRoutes(page, fixtures, true);

  const t0 = performance.now();
  await page.goto(`${baseUrl}/admin/probes`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    (expected) => {
      const container = document.querySelector('[data-slot="card-content"].beacon-scroll');
      if (!container) return false;
      return container.querySelectorAll("button").length >= expected;
    },
    nodeCount,
    { timeout: 30000 },
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const mountMs = Math.round((performance.now() - t0) * 10) / 10;

  const initialStats = await page.evaluate(() => {
    const container = document.querySelector('[data-slot="card-content"].beacon-scroll');
    const cards = container ? Array.from(container.children) : [];
    let blurFilterCount = 0;
    let animatedCount = 0;
    for (let i = 0; i < cards.length; i++) {
      const el = cards[i];
      el.__benchTag = `card-${i}`;
      const cs = getComputedStyle(el);
      if (cs.filter.includes("blur(") || (el.style?.filter || "").includes("blur(")) {
        blurFilterCount += 1;
      }
      if (el.classList.contains("animate-beacon-enter")) {
        animatedCount += 1;
      }
    }
    return {
      renderedCards: cards.length,
      blurFilterCount,
      animatedCount,
      ...window.__beaconBench,
    };
  });

  // Reset animation counter and snapshot observer counters before switching probes
  await page.evaluate(() => {
    window.__beaconBench.cardAnimationStarts = 0;
  });

  const probe2Btn = page.getByText("Frankfurt TCP", { exact: false }).first();
  const sw0 = performance.now();
  await probe2Btn.click();
  await page.waitForFunction(
    () => {
      const container = document.querySelector('[data-slot="card-content"].beacon-scroll');
      if (!container) return false;
      const firstCard = container.children[0];
      return firstCard && (firstCard.textContent || "").includes("118");
    },
    { timeout: 30000 },
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const switchMs = Math.round((performance.now() - sw0) * 10) / 10;

  const afterSwitch = await page.evaluate(() => {
    const container = document.querySelector('[data-slot="card-content"].beacon-scroll');
    const cards = container ? Array.from(container.children) : [];
    let preservedDomNodes = 0;
    let blurFilterCount = 0;
    for (const el of cards) {
      if (typeof el.__benchTag === "string") {
        preservedDomNodes += 1;
      }
      const cs = getComputedStyle(el);
      if (cs.filter.includes("blur(") || (el.style?.filter || "").includes("blur(")) {
        blurFilterCount += 1;
      }
    }
    return {
      renderedCards: cards.length,
      preservedDomNodes,
      blurFilterCount,
      ...window.__beaconBench,
    };
  });

  if (SCREENSHOT_DIR && nodeCount === 200) {
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "probes-view-200-nodes.png"), fullPage: false });
  }

  await context.close();
  return {
    nodeCount,
    mountMs,
    switchMs,
    initialIoAllocations: initialStats.ioAllocations,
    switchIoAllocationsDelta: afterSwitch.ioAllocations - initialStats.ioAllocations,
    initialIoObserveCalls: initialStats.ioObserveCalls,
    switchIoObserveCallsDelta: afterSwitch.ioObserveCalls - initialStats.ioObserveCalls,
    initialMatchMediaListeners: initialStats.matchMediaAddListenerCalls,
    switchMatchMediaListenersDelta:
      afterSwitch.matchMediaAddListenerCalls - initialStats.matchMediaAddListenerCalls,
    initialBlurFilterCount: initialStats.blurFilterCount,
    switchBlurFilterCount: afterSwitch.blurFilterCount,
    animatedCount: initialStats.animatedCount,
    preservedDomNodes: afterSwitch.preservedDomNodes,
    replayedCardAnimations: afterSwitch.cardAnimationStarts,
  };
}

async function verifyReducedMotion(browser, baseUrl, fixtures) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await setupInstrumentationAndRoutes(page, fixtures, false);

  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => document.querySelectorAll('[data-slot="card"].m3-outlined-card').length >= 200,
    { timeout: 30000 },
  );

  const res = await page.evaluate(() => {
    const animatedCards = Array.from(document.querySelectorAll(".animate-beacon-enter"));
    const nonDisabled = animatedCards.filter((el) => getComputedStyle(el).animationName !== "none").length;
    return {
      animatedCardCount: animatedCards.length,
      nonDisabledCount: nonDisabled,
      ioAllocations: window.__beaconBench.ioAllocations,
      matchMediaAddListenerCalls: window.__beaconBench.matchMediaAddListenerCalls,
    };
  });
  await context.close();
  return res;
}

async function main() {
  if (!fs.existsSync(path.join(distDir, "index.html"))) {
    console.error("Missing web/dist/index.html. Run `npm run build` first.");
    process.exit(1);
  }

  const { server, baseUrl } = await startStaticServer();
  const browser = await chromium.launch({
    headless: true,
    executablePath: resolveChromePath(),
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });

  try {
    const results = { publicView: [], probesView: [], reducedMotion: null };
    for (const nodeCount of [200, 500]) {
      const fixtures = buildFixtures(nodeCount);
      results.publicView.push(await benchPublicView(browser, baseUrl, nodeCount, fixtures));
      results.probesView.push(await benchProbesView(browser, baseUrl, nodeCount, fixtures));
      if (nodeCount === 200) {
        results.reducedMotion = await verifyReducedMotion(browser, baseUrl, fixtures);
      }
    }

    console.log(JSON.stringify(results, null, 2));

    if (VERIFY) {
      const failures = [];
      for (const r of results.publicView) {
        if (r.ioAllocations !== 0) {
          failures.push(`MinimalPublicView (${r.nodeCount}): expected 0 IntersectionObserver allocations, got ${r.ioAllocations}`);
        }
        if (r.blurFilterCount !== 0) {
          failures.push(`MinimalPublicView (${r.nodeCount}): expected 0 blur filter cards, got ${r.blurFilterCount}`);
        }
        if (r.animatedCount > 12) {
          failures.push(`MinimalPublicView (${r.nodeCount}): expected <= 12 animated cards, got ${r.animatedCount}`);
        }
        if (r.maxDelayMs > 240) {
          failures.push(`MinimalPublicView (${r.nodeCount}): expected max animationDelay <= 240ms, got ${r.maxDelayMs}ms`);
        }
      }
      // Verify matchMedia listener count is O(1) (identical between 200 and 500 nodes)
      if (
        results.publicView[0].matchMediaAddListenerCalls !==
        results.publicView[1].matchMediaAddListenerCalls
      ) {
        failures.push(
          `MinimalPublicView: matchMedia listeners scaled with node count (${results.publicView[0].matchMediaAddListenerCalls} -> ${results.publicView[1].matchMediaAddListenerCalls})`,
        );
      }

      for (const r of results.probesView) {
        if (r.initialIoAllocations !== 0 || r.switchIoAllocationsDelta !== 0) {
          failures.push(`ProbesView (${r.nodeCount}): expected 0 IntersectionObserver allocations, got init=${r.initialIoAllocations}, switchDelta=${r.switchIoAllocationsDelta}`);
        }
        if (r.initialBlurFilterCount !== 0 || r.switchBlurFilterCount !== 0) {
          failures.push(`ProbesView (${r.nodeCount}): expected 0 blur filter cards, got init=${r.initialBlurFilterCount}, switch=${r.switchBlurFilterCount}`);
        }
        if (r.preservedDomNodes !== r.nodeCount) {
          failures.push(`ProbesView (${r.nodeCount}): expected all ${r.nodeCount} card DOM nodes preserved on probe switch, got ${r.preservedDomNodes}`);
        }
        if (r.replayedCardAnimations !== 0) {
          failures.push(`ProbesView (${r.nodeCount}): expected 0 replayed entrance animations on probe switch, got ${r.replayedCardAnimations}`);
        }
        if (r.animatedCount > 12) {
          failures.push(`ProbesView (${r.nodeCount}): expected <= 12 animated cards, got ${r.animatedCount}`);
        }
      }
      if (
        results.probesView[0].initialMatchMediaListeners !==
        results.probesView[1].initialMatchMediaListeners
      ) {
        failures.push(
          `ProbesView: matchMedia listeners scaled with node count (${results.probesView[0].initialMatchMediaListeners} -> ${results.probesView[1].initialMatchMediaListeners})`,
        );
      }

      if (results.reducedMotion.nonDisabledCount !== 0) {
        failures.push(
          `ReducedMotion: expected all .animate-beacon-enter cards to have animationName=none, found ${results.reducedMotion.nonDisabledCount} still animated`,
        );
      }

      if (failures.length > 0) {
        console.error("\n[card-entrance-bench] VERIFICATION FAILED:");
        for (const f of failures) console.error(`  - ${f}`);
        process.exit(1);
      }
      console.log("\n[card-entrance-bench] VERIFICATION PASSED");
    }
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
