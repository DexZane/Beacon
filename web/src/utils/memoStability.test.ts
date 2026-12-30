import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ProbeMatrixItem } from "../types/contract.ts";
import {
  buildProbeMatrixSeriesMap,
  EMPTY_ACTIVITY_SERIES,
  formatLatencyValue,
} from "./probeSeries.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(webSrcDir, relPath), "utf8");
}

test("probeSeries formats latency values and builds memoizable series maps", () => {
  assert.equal(formatLatencyValue(12.4), "12");
  assert.equal(formatLatencyValue(12.6), "13");
  assert.equal(EMPTY_ACTIVITY_SERIES.length, 0);

  const rows: ProbeMatrixItem[] = [
    {
      node_id: "n1",
      node_name: "Tokyo",
      avg_ms: 42,
      loss_pct: 0,
      points: [
        { ts: 1_700_000_000, latency_ms: 40 },
        { ts: 1_700_000_060, latency_ms: -1 },
      ],
    },
  ];

  const seriesMap = buildProbeMatrixSeriesMap(rows);
  const series = seriesMap.get("n1");
  assert.ok(series);
  assert.equal(series.length, 2);
  assert.equal(series[0].value, 40);
  assert.equal(series[0].timeout, false);
  assert.equal(series[1].value, -1);
  assert.equal(series[1].timeout, true);
  assert.equal(typeof series[0].label, "string");
  assert.ok(series[0].label.length > 0);
  const expectedLabel0 = new Date(1_700_000_000 * 1000).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const expectedLabel1 = new Date(1_700_000_060 * 1000).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
  assert.equal(series[0].label, expectedLabel0);
  assert.equal(series[1].label, expectedLabel1);
});

test("probeSeries guards non-finite and out-of-range timestamps without throwing", () => {
  const rows: ProbeMatrixItem[] = [
    {
      node_id: "n-invalid",
      node_name: "Invalid",
      avg_ms: 0,
      loss_pct: 0,
      points: [
        { ts: Number.NaN, latency_ms: 10 },
        { ts: Number.POSITIVE_INFINITY, latency_ms: 20 },
        { ts: Number.NEGATIVE_INFINITY, latency_ms: 30 },
        { ts: 1e20, latency_ms: 40 },
        { ts: 0, latency_ms: 50 },
      ],
    },
  ];

  const series = buildProbeMatrixSeriesMap(rows).get("n-invalid");
  assert.ok(series);
  assert.equal(series.length, 5);
  assert.equal(series[0].label, "Invalid Date");
  assert.equal(series[1].label, "Invalid Date");
  assert.equal(series[2].label, "Invalid Date");
  assert.equal(series[3].label, "Invalid Date");
  assert.equal(
    series[4].label,
    new Date(0).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
  );
});

test("probeSeries reuses module-level Intl.DateTimeFormat and handles 12000 samples quickly", () => {
  const probeSeriesSrc = readSrc("utils/probeSeries.ts");
  assert.match(
    probeSeriesSrc,
    /new\s+Intl\.DateTimeFormat\(\s*["']zh-CN["']/,
    "probeSeries.ts must hoist a module-level Intl.DateTimeFormat('zh-CN', ...)",
  );
  assert.doesNotMatch(
    probeSeriesSrc,
    /\.toLocaleTimeString\(/,
    "probeSeries.ts must not call toLocaleTimeString inside buildProbeMatrixSeriesMap",
  );

  // Verify zero new Intl.DateTimeFormat allocations during buildProbeMatrixSeriesMap
  const OriginalDateTimeFormat = Intl.DateTimeFormat;
  let allocations = 0;
  const SpyDateTimeFormat = function (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
    allocations += 1;
    return new OriginalDateTimeFormat(...args);
  } as unknown as typeof Intl.DateTimeFormat;
  Object.setPrototypeOf(SpyDateTimeFormat, OriginalDateTimeFormat);
  SpyDateTimeFormat.prototype = OriginalDateTimeFormat.prototype;

  const rowCount = 200;
  const pointsPerRow = 60; // 12,000 samples total
  const baseTs = 1_700_000_000;
  const rows: ProbeMatrixItem[] = Array.from({ length: rowCount }, (_, r) => ({
    node_id: `node-${r}`,
    node_name: `Node ${r}`,
    avg_ms: 35,
    loss_pct: 0,
    points: Array.from({ length: pointsPerRow }, (_, p) => ({
      ts: baseTs + p * 60,
      latency_ms: p % 25 === 0 ? -1 : 20 + (p % 30),
    })),
  }));

  (Intl as { DateTimeFormat: typeof Intl.DateTimeFormat }).DateTimeFormat = SpyDateTimeFormat;
  let elapsedMs = 0;
  let seriesMap: Map<string, { label: string; value: number; timeout?: boolean }[]>;
  try {
    const start = performance.now();
    seriesMap = buildProbeMatrixSeriesMap(rows);
    elapsedMs = performance.now() - start;
  } finally {
    (Intl as { DateTimeFormat: typeof Intl.DateTimeFormat }).DateTimeFormat = OriginalDateTimeFormat;
  }

  assert.equal(allocations, 0, "buildProbeMatrixSeriesMap must not allocate Intl.DateTimeFormat per call");
  assert.equal(seriesMap.size, rowCount);
  let totalPoints = 0;
  for (const pts of seriesMap.values()) {
    totalPoints += pts.length;
  }
  assert.equal(totalPoints, 12_000);
  assert.ok(
    elapsedMs < 500,
    `Expected 12000-sample buildProbeMatrixSeriesMap to finish in <500ms, took ${elapsedMs.toFixed(2)}ms`,
  );
});

test("regression: FleetNodeRow memoization boundary receives only stable props", () => {
  const appSrc = readSrc("App.tsx");
  const fleetViewSrc = readSrc("views/FleetView.tsx");
  const fleetRowSrc = readSrc("components/FleetNodeRow.tsx");

  // App.tsx must wrap handleOpenCompare in useCallback
  assert.match(
    appSrc,
    /const\s+handleOpenCompare\s*=\s*useCallback\s*\(/,
    "App.tsx handleOpenCompare must be wrapped in useCallback",
  );

  // FleetNodeRow must accept boolean isMuted, not numeric nowUnix
  assert.match(fleetRowSrc, /\bisMuted:\s*boolean\b/);
  assert.doesNotMatch(
    fleetRowSrc,
    /\bnowUnix\b/,
    "FleetNodeRow must not accept nowUnix (defeats React.memo on every 2s tick)",
  );

  // FleetView must pass isMuted and must not pass nowUnix to FleetNodeRow
  const fleetRowJsx = fleetViewSrc.match(/<FleetNodeRow[\s\S]*?\/>/)?.[0] ?? "";
  assert.ok(fleetRowJsx.length > 0, "Expected <FleetNodeRow ... /> in FleetView.tsx");
  assert.match(fleetRowJsx, /\bisMuted=\{/);
  assert.doesNotMatch(fleetRowJsx, /\bnowUnix=/);

  // FleetView handleRowUpgrade must not depend on nodes or upgradingBatch
  const rowUpgradeBlock =
    fleetViewSrc.match(/const\s+handleRowUpgrade\s*=\s*useCallback\([\s\S]*?\);/)?.[0] ?? "";
  assert.ok(rowUpgradeBlock.length > 0);
  assert.doesNotMatch(
    rowUpgradeBlock,
    /\[[^\]]*\b(nodes|upgradingBatch)\b[^\]]*\]/,
    "handleRowUpgrade must stay stable across nodes/upgradingBatch updates via refs",
  );
});

test("regression: WorldMapCard headerAction is memoized and flyToNodeId effect is decoupled from clusters", () => {
  const overviewSrc = readSrc("views/OverviewView.tsx");
  const worldMapSrc = readSrc("components/WorldMapCard.tsx");

  // OverviewView must not pass inline JSX <Button to WorldMapCard headerAction
  // and must not pass the live `nodes` array to WorldMapCard
  const worldMapJsxMatches = overviewSrc.match(/<WorldMapCard[\s\S]*?\/>/g) ?? [];
  assert.equal(worldMapJsxMatches.length, 2, "Expected 2 WorldMapCard call sites in OverviewView.tsx");
  for (const jsx of worldMapJsxMatches) {
    assert.doesNotMatch(
      jsx,
      /headerAction=\{\s*<Button/,
      "OverviewView must memoize headerAction instead of passing inline JSX to WorldMapCard",
    );
    assert.doesNotMatch(
      jsx,
      /\bnodes=\{nodes\}/,
      "OverviewView must not pass live nodes array to WorldMapCard",
    );
  }

  // WorldMapCard must compute topologyClusters keyed only on [topologyKey]
  assert.match(
    worldMapSrc,
    /buildTopologyClusters\([\s\S]*?\}\s*,\s*\[topologyKey\]\s*\)/,
    "WorldMapCard topology clustering must depend only on [topologyKey]",
  );

  // WorldMapCard flyToNodeId effect must depend only on [flyToNodeId], not [flyToNodeId, clusters]
  assert.doesNotMatch(
    worldMapSrc,
    /\[\s*flyToNodeId\s*,\s*clusters\s*\]/,
    "WorldMapCard flyToNodeId useEffect must not depend on clusters",
  );
  assert.match(
    worldMapSrc,
    /useEffect\(\(\)\s*=>\s*\{\s*if\s*\(!flyToNodeId\)\s*return;[\s\S]*?\}\s*,\s*\[flyToNodeId\]\s*\)/,
    "WorldMapCard flyToNodeId useEffect must depend only on [flyToNodeId]",
  );
});

test("regression: WorldMapLandmasses stays memoized across zoom and avoids SVG blur filters and SMIL animate tags", () => {
  const worldMapSrc = readSrc("components/WorldMapCard.tsx");
  const cssSrc = readSrc("index.css");

  // WorldMapLandmasses must take no props so React.memo holds across zoom updates
  assert.match(
    worldMapSrc,
    /const\s+WorldMapLandmasses\s*=\s*memo\s*\(\s*function\s+WorldMapLandmasses\s*\(\s*\)\s*\{/,
    "WorldMapLandmasses must be wrapped in React.memo with no props",
  );
  assert.match(
    worldMapSrc,
    /<WorldMapLandmasses\s*\/>/,
    "WorldMapCard must render <WorldMapLandmasses /> without scale-dependent props",
  );
  assert.doesNotMatch(
    worldMapSrc,
    /<WorldMapLandmasses\s+[^>]*strokeWidth=/,
    "WorldMapCard must not pass dynamic strokeWidth to WorldMapLandmasses",
  );

  // Landmass paths must use constant strokeWidth={0.6} and vectorEffect="non-scaling-stroke"
  const landmassBlock =
    worldMapSrc.match(/const\s+WorldMapLandmasses\s*=\s*memo\([\s\S]*?\n\}\);/)?.[0] ?? "";
  assert.ok(landmassBlock.length > 0, "Expected WorldMapLandmasses definition");
  assert.match(
    landmassBlock,
    /strokeWidth=\{0\.6\}/,
    "WorldMapLandmasses paths must use constant strokeWidth={0.6}",
  );
  assert.match(
    landmassBlock,
    /vectorEffect="non-scaling-stroke"/,
    'WorldMapLandmasses paths must use vectorEffect="non-scaling-stroke"',
  );

  // Must omit offscreen feGaussianBlur filter and use lightweight radialGradient sheen instead
  assert.doesNotMatch(
    worldMapSrc,
    /<feGaussianBlur\b/,
    "WorldMapCard must not use feGaussianBlur SVG filters",
  );
  assert.doesNotMatch(
    worldMapSrc,
    /beacon-dot-glow/,
    "WorldMapCard must not reference removed #beacon-dot-glow filter",
  );
  assert.match(
    worldMapSrc,
    /<radialGradient\s+id="beacon-dot-sheen">/,
    "WorldMapCard must define lightweight #beacon-dot-sheen radialGradient",
  );

  // Must omit SMIL <animate> tags and gate CSS pulse class on shouldAnimatePulses
  assert.doesNotMatch(
    worldMapSrc,
    /<animate\b/,
    "WorldMapCard must not mount SMIL <animate> elements",
  );
  assert.match(
    worldMapSrc,
    /shouldAnimatePulses[\s\S]*?beacon-map-pulse/,
    "WorldMapCard must gate .beacon-map-pulse on shouldAnimatePulses",
  );

  // index.css must define .beacon-map-pulse with fill-box/center and reduced-motion override
  assert.match(
    cssSrc,
    /\.beacon-map-pulse\s*\{[\s\S]*?transform-box:\s*fill-box;[\s\S]*?transform-origin:\s*center;/,
    "index.css must define .beacon-map-pulse with transform-box: fill-box and transform-origin: center",
  );
  assert.match(
    cssSrc,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.beacon-map-pulse/,
    "index.css must disable .beacon-map-pulse under prefers-reduced-motion: reduce",
  );
});

test("regression: ProbesView memoizes sparkline inputs and ActivityRibbon is wrapped in React.memo", () => {
  const probesSrc = readSrc("views/ProbesView.tsx");
  const ribbonSrc = readSrc("components/ui/react-bits/ActivityRibbon.tsx");

  // ProbesView must memoize series on [matrixRows] and avoid inline formatValue arrow
  assert.match(
    probesSrc,
    /useMemo\(\s*\(\)\s*=>\s*buildProbeMatrixSeriesMap\(matrixRows\)\s*,\s*\[matrixRows\]\s*,?\s*\)/,
    "ProbesView must memoize probe matrix series with [matrixRows]",
  );

  const ribbonJsx = probesSrc.match(/<ActivityRibbon[\s\S]*?\/>/)?.[0] ?? "";
  assert.ok(ribbonJsx.length > 0, "Expected <ActivityRibbon ... /> in ProbesView.tsx");
  assert.doesNotMatch(
    ribbonJsx,
    /formatValue=\{\s*\(/,
    "ProbesView must pass a hoisted formatValue constant to ActivityRibbon",
  );

  // ActivityRibbon must be wrapped in React.memo
  assert.match(
    ribbonSrc,
    /\bmemo\s*\(\s*function\s+ActivityRibbon\b/,
    "ActivityRibbon must be wrapped in React.memo",
  );

  // [data-tick] spans must render visible at rest (no inline opacity: 0)
  const tickSpan = ribbonSrc.match(/<span[\s\S]*?data-tick=\{at\}[\s\S]*?>/)?.[0] ?? "";
  assert.ok(tickSpan.length > 0, "Expected [data-tick] span in ActivityRibbon.tsx");
  assert.doesNotMatch(
    tickSpan,
    /\bopacity\s*:\s*0\b/,
    "ActivityRibbon [data-tick] spans must render visible at rest without opacity: 0",
  );

  // ResizeObserver measurement effect must be gated on showRange && engaged,
  // schedule resize via requestAnimationFrame, batch layout reads before writes,
  // and clean up rAF, observer, and tick opacity on exit.
  const resizeEffect =
    ribbonSrc.match(
      /useEffect\(\(\)\s*=>\s*\{\s*const el = plot\.current;[\s\S]*?\},\s*\[n,\s*showRange,\s*engaged\]\);/,
    )?.[0] ?? "";
  assert.ok(
    resizeEffect.length > 0,
    "ActivityRibbon measurement useEffect must depend on [n, showRange, engaged]",
  );
  assert.match(
    resizeEffect,
    /if\s*\(!el\s*\|\|\s*!stamp\s*\|\|\s*!showRange\s*\|\|\s*!engaged\)\s*return;/,
    "ActivityRibbon measurement useEffect must return early when !showRange || !engaged",
  );
  assert.match(
    resizeEffect,
    /requestAnimationFrame\(/,
    "ActivityRibbon must schedule resize() via requestAnimationFrame",
  );
  assert.match(
    resizeEffect,
    /cancelAnimationFrame\(/,
    "ActivityRibbon must cancel pending animation frames on cleanup",
  );
  assert.match(
    resizeEffect,
    /observer\.disconnect\(\)/,
    "ActivityRibbon must disconnect ResizeObserver on cleanup",
  );
  assert.match(
    resizeEffect,
    /for\s*\(const tick of ticks\)\s*tick\.style\.opacity\s*=\s*['"]1['"]/,
    "ActivityRibbon cleanup must reset tick opacity to 1",
  );

  // All layout reads (clientWidth, stamp.offsetWidth, tick.offsetWidth) must happen before writing --ac-stamp-half
  const clientWidthPos = resizeEffect.indexOf("el.clientWidth");
  const stampWidthPos = resizeEffect.indexOf("stamp.offsetWidth");
  const tickWidthPos = resizeEffect.indexOf("tick.offsetWidth");
  const setPropPos = resizeEffect.indexOf("--ac-stamp-half");
  assert.ok(
    clientWidthPos >= 0 && stampWidthPos >= 0 && tickWidthPos >= 0 && setPropPos >= 0,
    "Expected layout reads and --ac-stamp-half write in resizeEffect",
  );
  assert.ok(
    clientWidthPos < setPropPos && stampWidthPos < setPropPos && tickWidthPos < setPropPos,
    "ActivityRibbon must batch all layout reads before writing --ac-stamp-half",
  );
});

test("regression: App groups/allTags, ProbesView match stats, and OverviewView billing are structurally gated", () => {
  const appSrc = readSrc("App.tsx");
  const storeSrc = readSrc("stores/telemetryStore.ts");
  const probesSrc = readSrc("views/ProbesView.tsx");
  const overviewSrc = readSrc("views/OverviewView.tsx");

  assert.match(appSrc, /useNodeGroupsAndTags\(\)/);
  assert.match(storeSrc, /computeUniqueGroupsKey\(/);
  assert.match(storeSrc, /computeUniqueTagsKey\(/);
  assert.doesNotMatch(appSrc, /Array\.from\(new Set\(cp\.nodes\.map/);
  assert.doesNotMatch(appSrc, /Array\.from\(new Set\(cp\.nodes\.flatMap/);

  assert.match(probesSrc, /computeProbeMatchNodesKey\(nodes\)/);
  assert.match(probesSrc, /computeProbeMatchStats\(probes,\s*nodesRef\.current\)/);
  assert.match(probesSrc, /computeActiveProbeMatchedNodes\(activeProbe,\s*nodesRef\.current\)/);

  assert.match(overviewSrc, /computeStaticBillingKey\(nodes\)/);
  assert.match(overviewSrc, /computeStaticBillingSummary\(nodesRef\.current\)/);
  assert.match(overviewSrc, /computeTrafficQuotaKey\(nodes\)/);
  assert.match(overviewSrc, /computeTrafficWarnings\(/);
});

test("regression: mobile cards and MinimalPublicCompactList rows are wrapped in React.memo with stable props", () => {
  const fleetViewSrc = readSrc("views/FleetView.tsx");
  const fleetMobileCardSrc = readSrc("components/FleetMobileNodeCard.tsx");
  const overviewSrc = readSrc("views/OverviewView.tsx");
  const overviewMobileCardSrc = readSrc("components/OverviewMobileNodeCard.tsx");
  const minimalPublicSrc = readSrc("components/MinimalPublicView.tsx");

  assert.match(fleetMobileCardSrc, /\bmemo\s*\(\s*function\s+FleetMobileNodeCard\b/);
  assert.match(fleetMobileCardSrc, /\bisMuted:\s*boolean\b/);
  assert.doesNotMatch(fleetMobileCardSrc, /\bnowUnix\b/);
  const fleetMobileJsx = fleetViewSrc.match(/<FleetMobileNodeCard[\s\S]*?\/>/)?.[0] ?? "";
  assert.ok(fleetMobileJsx.length > 0, "Expected <FleetMobileNodeCard ... /> in FleetView.tsx");
  assert.match(fleetMobileJsx, /\bisMuted=\{/);
  assert.doesNotMatch(fleetMobileJsx, /\bnowUnix=/);

  assert.match(overviewMobileCardSrc, /\bmemo\s*\(\s*function\s+OverviewMobileNodeCard\b/);
  const overviewMobileJsx = overviewSrc.match(/<OverviewMobileNodeCard[\s\S]*?\/>/)?.[0] ?? "";
  assert.ok(overviewMobileJsx.length > 0, "Expected <OverviewMobileNodeCard ... /> in OverviewView.tsx");
  assert.doesNotMatch(overviewMobileJsx, /onHoverLeave=\{\s*\(/);

  assert.match(minimalPublicSrc, /\bmemo\s*\(\s*function\s+MinimalPublicCompactMobileRow\b/);
  assert.match(minimalPublicSrc, /\bmemo\s*\(\s*function\s+MinimalPublicCompactDesktopRow\b/);
  assert.match(minimalPublicSrc, /<MinimalPublicCompactMobileRow[\s\S]*?uptime=\{uptimeMap\[n\.id\]\}/);
  assert.match(minimalPublicSrc, /<MinimalPublicCompactDesktopRow[\s\S]*?uptime=\{uptimeMap\[n\.id\]\}/);
});

test("regression: MinimalPublicView isolates useNodes() to live subcomponents and stabilizes PublicFilterBar and BecaMascot", () => {
  const minimalSrc = readSrc("components/MinimalPublicView.tsx");
  const mascotSrc = readSrc("components/BecaMascot.tsx");

  const shellStart = minimalSrc.indexOf("export function MinimalPublicView(");
  assert.ok(shellStart > 0, "Expected export function MinimalPublicView in MinimalPublicView.tsx");
  const shellBody = minimalSrc.slice(shellStart);

  // Shell must subscribe to metadata selectors, never live useNodes()
  assert.doesNotMatch(
    shellBody,
    /\buseNodes\s*\(/,
    "MinimalPublicView shell must not call useNodes()",
  );
  assert.match(
    shellBody,
    /\buseNodeGroupsAndTags\s*\(/,
    "MinimalPublicView shell must subscribe to useNodeGroupsAndTags()",
  );
  assert.match(
    shellBody,
    /\buseNodesMeta\s*\(/,
    "MinimalPublicView shell must subscribe to useNodesMeta()",
  );

  // handleDensityChange must be wrapped in useCallback so React.memo(PublicFilterBar) holds
  assert.match(
    shellBody,
    /const\s+handleDensityChange\s*=\s*useCallback\s*\(/,
    "MinimalPublicView handleDensityChange must be wrapped in useCallback",
  );

  // Live subcomponents must be wrapped in memo and subscribe to useNodes()
  assert.match(
    minimalSrc,
    /const\s+MinimalPublicStatusSummaryBar\s*=\s*memo\s*\(\s*function\s+MinimalPublicStatusSummaryBar\b/,
  );
  assert.match(
    minimalSrc,
    /const\s+MinimalPublicNodeListSection\s*=\s*memo\s*\(\s*function\s+MinimalPublicNodeListSection\b/,
  );

  // BecaMascot must be wrapped in React.memo, accept minimal node shape, and avoid duplicate events.filter passes
  assert.match(
    mascotSrc,
    /export\s+const\s+BecaMascot\s*=\s*memo\s*\(\s*function\s+BecaMascot\b/,
    "BecaMascot must be wrapped in React.memo",
  );
  assert.match(
    mascotSrc,
    /Pick<NodeItem,\s*"id"\s*\|\s*"name"\s*\|\s*"status">/,
    "BecaMascot must accept Pick<NodeItem, 'id' | 'name' | 'status'>",
  );
  const filterMatches = mascotSrc.match(/events\.filter\s*\(/g) ?? [];
  assert.ok(
    filterMatches.length <= 1,
    `BecaMascot must not filter events twice (found ${filterMatches.length})`,
  );
});

test("regression: OverviewView isolates hover/map state, memoizes KPI and alerts subtrees, gates Billing DialogContent, and optimizes SlidingNumber/AnimatedListItem", () => {
  const overviewSrc = readSrc("views/OverviewView.tsx");
  const slidingSrc = readSrc("components/ui/sliding-number.tsx");
  const animatedListSrc = readSrc("components/ui/animated-list.tsx");

  const shellStart = overviewSrc.indexOf("export function OverviewView(");
  assert.ok(shellStart > 0, "Expected export function OverviewView in OverviewView.tsx");
  const shellBody = overviewSrc.slice(shellStart);

  // Hover and map state must live in OverviewTopologyBento, not in OverviewView shell
  for (const stateName of [
    "hoveredNodeId",
    "mapHoveredNodeIds",
    "mapHoveredSet",
    "flyToNodeId",
    "mapExpanded",
    "mapSectionRef",
  ]) {
    assert.doesNotMatch(
      shellBody,
      new RegExp(`\\b${stateName}\\b`),
      `OverviewView shell must not contain hover/map state ${stateName}`,
    );
  }

  // Memoized subcomponents must exist
  for (const compName of [
    "OverviewOnlineKpiCard",
    "OverviewLoadKpiCard",
    "OverviewThroughputKpiCard",
    "OverviewBillingKpiCard",
    "OverviewRecentAlertsCard",
    "OverviewTopologyBento",
    "OverviewBillingDialog",
  ]) {
    assert.match(
      overviewSrc,
      new RegExp(`const\\s+${compName}\\s*=\\s*memo\\s*\\(\\s*function\\s+${compName}\\b`),
      `${compName} must be wrapped in React.memo`,
    );
  }

  // Billing dialog must keep <Dialog open={open} ...> mounted and gate <DialogContent on open
  const billingStart = overviewSrc.indexOf("const OverviewBillingDialog =");
  assert.ok(billingStart > 0 && billingStart < shellStart);
  const billingBody = overviewSrc.slice(billingStart, shellStart);
  assert.match(
    billingBody,
    /<Dialog\s+open=\{open\}\s+onOpenChange=\{onOpenChange\}>[\s\S]*?\{open\s*\?\s*\(\s*<DialogContent\b/,
    "OverviewBillingDialog must keep <Dialog> mounted and gate <DialogContent> on open",
  );

  // SlidingNumber must be wrapped in React.memo
  assert.match(
    slidingSrc,
    /export\s+const\s+SlidingNumber\s*=\s*memo\s*\(\s*function\s+SlidingNumber\b/,
    "SlidingNumber must be wrapped in React.memo",
  );

  // AnimatedListItem must hoist static animations object to module scope
  assert.match(
    animatedListSrc,
    /^const\s+ANIMATED_LIST_ITEM_ANIMATIONS:\s*MotionProps\s*=/m,
    "AnimatedListItem animations object must be hoisted to module scope",
  );
  const itemBodyStart = animatedListSrc.indexOf("export function AnimatedListItem");
  const listStart = animatedListSrc.indexOf("export interface AnimatedListProps");
  assert.ok(itemBodyStart > 0 && listStart > itemBodyStart);
  const itemBody = animatedListSrc.slice(itemBodyStart, listStart);
  assert.doesNotMatch(
    itemBody,
    /\bconst\s+animations\b/,
    "AnimatedListItem must not allocate a fresh animations object on each render",
  );
});

test("regression: FleetView shell uses metadata selectors (useNodesMeta + useMutedNodeCount) and isolates live rows", () => {
  const fleetViewSrc = readSrc("views/FleetView.tsx");
  const shellStart = fleetViewSrc.indexOf("export function FleetView(");
  assert.ok(shellStart > 0, "Expected export function FleetView in FleetView.tsx");
  const shellBody = fleetViewSrc.slice(shellStart);

  // Shell must subscribe to metadata selectors, never live useNodes()
  assert.doesNotMatch(
    shellBody,
    /\buseNodes\s*\(/,
    "FleetView shell must not call useNodes()",
  );
  assert.match(
    shellBody,
    /\buseNodesMeta\s*\(/,
    "FleetView shell must subscribe to useNodesMeta()",
  );
  assert.match(
    shellBody,
    /\buseMutedNodeCount\s*\(/,
    "FleetView shell must subscribe to useMutedNodeCount()",
  );

  // Batch upgrade and BatchOpsModal must read live nodes on demand
  assert.match(
    shellBody,
    /\bgetTelemetryNodes\s*\(\)/,
    "FleetView must read getTelemetryNodes() on demand for batch actions",
  );

  // Isolated live list and per-row components must be memoized
  assert.match(
    fleetViewSrc,
    /const\s+FleetLiveRowItem\s*=\s*memo\s*\(\s*function\s+FleetLiveRowItem\b/,
    "FleetLiveRowItem must be wrapped in React.memo",
  );
  assert.match(
    fleetViewSrc,
    /const\s+FleetLiveSortedList\s*=\s*memo\s*\(\s*function\s+FleetLiveSortedList\b/,
    "FleetLiveSortedList must be wrapped in React.memo",
  );
  assert.match(
    fleetViewSrc,
    /const\s+FleetLiveNodeList\s*=\s*memo\s*\(\s*function\s+FleetLiveNodeList\b/,
    "FleetLiveNodeList must be wrapped in React.memo",
  );
});

