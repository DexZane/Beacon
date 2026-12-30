import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(webSrcDir, relPath), "utf8");
}

test("Table supports opt-in scrollable focusable container with role=region, aria-label, and focus-visible ring", () => {
  const tableSrc = readSrc("components/ui/table.tsx");
  assert.match(tableSrc, /scrollable\?:\s*boolean/);
  assert.match(tableSrc, /containerAriaLabel\?:\s*string/);
  assert.match(tableSrc, /containerRole\?:\s*React\.AriaRole/);
  assert.match(tableSrc, /tabIndex=\{scrollable\s*\?\s*0\s*:\s*undefined\}/);
  assert.match(tableSrc, /containerRole\s*\?\?\s*\(scrollable\s*&&\s*containerAriaLabel\s*\?\s*"region"\s*:\s*undefined\)/);
  assert.match(tableSrc, /aria-label=\{containerAriaLabel\}/);
  assert.match(tableSrc, /focus-visible:ring-2\s+focus-visible:ring-ring\s+focus-visible:ring-inset/);
});

test("AreaChartDataTable enables scrollable focusable Table container with caption aria-label", () => {
  const chartSrc = readSrc("components/AreaChart.tsx");
  const tableBlock = chartSrc.match(/<Table[\s\S]*?>/)?.[0] ?? "";
  assert.ok(tableBlock.length > 0, "Expected <Table ...> in AreaChart.tsx");
  assert.match(tableBlock, /\bscrollable\b/);
  assert.match(tableBlock, /containerAriaLabel=\{caption\}/);
});

test("ScrollableOutput primitive renders focusable <pre> with role=region, required aria-label, and focus-visible ring", () => {
  const src = readSrc("components/ui/scrollable-output.tsx");
  assert.match(src, /export\s+function\s+ScrollableOutput\b/);
  assert.match(src, /"aria-label":\s*string/);
  assert.match(src, /role\s*=\s*"region"/);
  assert.match(src, /tabIndex\s*=\s*0/);
  assert.match(src, /<pre[\s\S]*?data-slot="scrollable-output"/);
  assert.match(src, /focus-visible:outline-none\s+focus-visible:ring-2\s+focus-visible:ring-ring\s+focus-visible:ring-inset/);
});

test("NodeDiagPanel, NodeOpsPanel, and BatchOpsModal migrate all four read-only <pre> panels to ScrollableOutput with Chinese labels", () => {
  const diagSrc = readSrc("components/NodeDiagPanel.tsx");
  const opsSrc = readSrc("components/NodeOpsPanel.tsx");
  const batchSrc = readSrc("components/BatchOpsModal.tsx");

  // No raw <pre> elements should remain in any of the three components
  assert.doesNotMatch(diagSrc, /<pre\b/, "NodeDiagPanel must not render raw <pre>");
  assert.doesNotMatch(opsSrc, /<pre\b/, "NodeOpsPanel must not render raw <pre>");
  assert.doesNotMatch(batchSrc, /<pre\b/, "BatchOpsModal must not render raw <pre>");

  // NodeDiagPanel: 2 ScrollableOutput panels (backhaul raw hops + diag command output)
  const diagOutputs = diagSrc.match(/<ScrollableOutput[\s\S]*?>/g) ?? [];
  assert.equal(diagOutputs.length, 2, `Expected 2 ScrollableOutput panels in NodeDiagPanel, found ${diagOutputs.length}`);
  assert.match(diagOutputs[0], /aria-label=\{`\$\{entry\.carrier\} \$\{entry\.city\} 原始跳数输出`\}/);
  assert.match(diagOutputs[1], /aria-label="节点诊断命令输出"/);

  // NodeOpsPanel: 1 ScrollableOutput panel
  const opsOutputs = opsSrc.match(/<ScrollableOutput[\s\S]*?>/g) ?? [];
  assert.equal(opsOutputs.length, 1, `Expected 1 ScrollableOutput panel in NodeOpsPanel, found ${opsOutputs.length}`);
  assert.match(opsOutputs[0], /aria-label="远程运维命令输出"/);

  // BatchOpsModal: 1 ScrollableOutput panel
  const batchOutputs = batchSrc.match(/<ScrollableOutput[\s\S]*?>/g) ?? [];
  assert.equal(batchOutputs.length, 1, `Expected 1 ScrollableOutput panel in BatchOpsModal, found ${batchOutputs.length}`);
  assert.match(batchOutputs[0], /aria-label=\{`\$\{item\.node_name\} 批量操作输出`\}/);
});

test("NodeTerminalModal mobile Ctrl+C shortcut includes visible label at start of accessible name (WCAG 2.5.3)", () => {
  const termSrc = readSrc("components/NodeTerminalModal.tsx");
  assert.match(
    termSrc,
    /\{\s*label:\s*"Ctrl\+C",\s*title:\s*"Ctrl\+C 中断当前进程"/,
    'Expected Ctrl+C mobile shortcut title to start with "Ctrl+C"',
  );
});
