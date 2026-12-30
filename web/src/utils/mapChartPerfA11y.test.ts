import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const utilsDir = path.dirname(fileURLToPath(import.meta.url));
const componentsDir = path.resolve(utilsDir, "../components");

function readComponent(name: string): string {
  return fs.readFileSync(path.join(componentsDir, name), "utf8");
}

test("ViewportNavigationControls is wrapped in React.memo", () => {
  const src = readComponent("ViewportNavigationControls.tsx");
  assert.match(
    src,
    /export const ViewportNavigationControls = memo\(function ViewportNavigationControls/,
  );
});

test("WorldMapCard coalesces pointermove with rAF, avoids getBoundingClientRect in pointermove, memoizes markers and nav props, and provides hoverable/Escape-dismissible preview", () => {
  const src = readComponent("WorldMapCard.tsx");

  // Cluster markers extracted and wrapped in memo
  assert.match(src, /const WorldMapClusterMarker = memo\(function WorldMapClusterMarker/);

  // rAF coalescing and cleanup
  assert.match(src, /requestAnimationFrame\(/);
  assert.match(src, /cancelAnimationFrame\(/);

  // Extract handlePointerMove body and assert no getBoundingClientRect inside it
  const moveMatch = src.match(/const handlePointerMove =[\s\S]*?const handlePointerUpOrCancel =/);
  assert.ok(moveMatch, "handlePointerMove handler should exist");
  assert.doesNotMatch(
    moveMatch[0],
    /getBoundingClientRect\(/,
    "handlePointerMove must not call getBoundingClientRect synchronously",
  );
  assert.match(moveMatch[0], /scheduleTransform\(/);

  // Memoized ViewportNavigationControls props
  assert.match(src, /const navLabels = useMemo\(/);
  assert.match(src, /const leadingNavControls = useMemo\(/);

  // Hoverable preview card without pointer-events-none and with grace timer + Escape dismissal
  const previewMatch = src.match(/data-map-hover-preview="true"[\s\S]*?className="([^"]+)"/);
  assert.ok(previewMatch, "hover preview card should exist");
  assert.doesNotMatch(
    previewMatch[1],
    /pointer-events-none/,
    "hover preview card must be hoverable (no pointer-events-none)",
  );
  assert.match(src, /onMouseEnter=\{cancelHoverClose\}/);
  assert.match(src, /onMouseLeave=\{\(\) => scheduleHoverClose\(hoveredCluster\.id\)\}/);
  assert.match(src, /document\.addEventListener\("keydown", onDocumentKeyDown\)/);

  // Decoupled from live 2s telemetry via useNodesMeta + leaf useNodeById CPU readout
  assert.match(src, /\buseNodesMeta\s*\(/);
  assert.match(src, /\buseNodeById\s*\(/);
  assert.doesNotMatch(src, /\buseNodes\s*\(/);

  // Screen-space clustering for WCAG 2.2 SC 2.5.8 Target Size Minimum
  assert.match(
    src,
    /const\s+minSeparationSvg\s*=\s*Math\.max\(\s*26\s*\/\s*Math\.max\(0\.1,\s*transform\.scale\s*\*\s*svgFitScale\),\s*2\s*\*\s*hitTargetRadius\s*\*\s*invMarkerScale,?\s*\)/,
    "WorldMapCard must compute minSeparationSvg from transform.scale and svgFitScale (never tx/ty)",
  );
  assert.match(
    src,
    /const\s+displayTopologyClusters\s*=\s*useMemo\(\s*\(\)\s*=>\s*mergeScreenSpaceClusters\(topologyClusters,\s*minSeparationSvg,\s*locale\),\s*\[topologyClusters,\s*minSeparationSvg,\s*locale\],?\s*\)/,
    "WorldMapCard must memoize displayTopologyClusters on [topologyClusters, minSeparationSvg, locale]",
  );
  assert.match(
    src,
    /\$\{topologyClusters\.length\}\s+regions/,
    "WorldMapCard header region badge must stay bound to topologyClusters.length",
  );
});

test("AreaChart deduplicates & rAF-coalesces cursor updates, pre-resolves threshold color, lazily memoizes data table, and provides accessible tooltip/close button", () => {
  const src = readComponent("AreaChart.tsx");

  // Pre-resolved threshold color outside draw hook
  assert.match(src, /const resolvedThresholdColor =/);
  const drawHookMatch = src.match(/draw:\s*\[[\s\S]*?setScale:/);
  assert.ok(drawHookMatch, "draw hook should exist");
  assert.doesNotMatch(
    drawHookMatch[0],
    /resolveColor\(/,
    "uPlot draw hook must not call resolveColor (getComputedStyle) on every redraw",
  );

  // Lazy memoized data table
  assert.match(src, /const AreaChartDataTable = memo\(function AreaChartDataTable/);
  assert.match(src, /\{tableOpen \? \(\s*<AreaChartDataTable/);

  // Cursor rAF coalescing and deduplication
  assert.match(src, /lastCommittedHoverRef/);
  assert.match(src, /cursorRafRef\.current = requestAnimationFrame\(/);

  // Hoverable desktop tooltip without pointer-events-none
  const tooltipMatch = src.match(/data-chart-hover-tooltip="true"[\s\S]*?className="([^"]+)"/);
  assert.ok(tooltipMatch, "desktop hover tooltip should exist");
  assert.doesNotMatch(
    tooltipMatch[1],
    /pointer-events-none/,
    "desktop hover tooltip must be hoverable (no pointer-events-none)",
  );

  // Escape & blur dismissal
  assert.match(src, /if \(e\.key === "Escape"\)/);
  assert.match(src, /onBlur=\{\(e\) => \{[\s\S]*?!e\.currentTarget\.contains\(e\.relatedTarget/);

  // Touch close button >= 24x24 CSS px (min-h-6 min-w-6)
  const closeBtnMatch = src.match(/aria-label=\{locale === "en-US" \? "Close readout" : "关闭读数"\}[\s\S]*?className="([^"]+)"/);
  assert.ok(closeBtnMatch, "touch close button should exist");
  assert.match(closeBtnMatch[1], /\bmin-h-6\b/);
  assert.match(closeBtnMatch[1], /\bmin-w-6\b/);
});

test("NodeDetailDrawer isolates hoverHistoryIdx into memoized NodeHistoryChartPanel and memoizes metricHistory summary stats", () => {
  const src = readComponent("NodeDetailDrawer.tsx");

  assert.match(src, /const NodeHistoryChartPanel = memo\(function NodeHistoryChartPanel/);

  // Ensure hoverHistoryIdx state lives inside NodeHistoryChartPanel, not inside NodeDetailDrawer
  const drawerStart = src.indexOf("export function NodeDetailDrawer(");
  assert.ok(drawerStart > 0, "NodeDetailDrawer export should exist");
  const drawerBody = src.slice(drawerStart);
  assert.doesNotMatch(
    drawerBody,
    /hoverHistoryIdx/,
    "NodeDetailDrawer must not hold hoverHistoryIdx state at the top level",
  );
  assert.match(drawerBody, /const historySummaryStats = useMemo\(/);
});
