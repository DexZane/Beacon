import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  GB_BYTES,
  MB_BYTES,
  MB_PER_GB,
  convertTrafficValue,
  formatTrafficNumber,
  parseTrafficDraftToBytes,
  selectInitialTrafficUnit,
  trafficValueToBytes,
} from "./trafficUnit.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(webSrcDir, relPath), "utf8");
}

test("formatTrafficNumber eliminates floating-point noise and trailing zeros", () => {
  assert.equal(formatTrafficNumber(0), "0");
  assert.equal(formatTrafficNumber(-5), "0");
  assert.equal(formatTrafficNumber(Number.NaN), "0");
  assert.equal(formatTrafficNumber(Number.POSITIVE_INFINITY), "0");
  assert.equal(formatTrafficNumber(1.00000000001, 4), "1");
  assert.equal(formatTrafficNumber(0.30000000000000004, 4), "0.3");
  assert.equal(formatTrafficNumber(1.5, 4), "1.5");
  assert.equal(formatTrafficNumber(512 / MB_PER_GB, 4), "0.5");
  assert.equal(formatTrafficNumber(256 / MB_PER_GB, 4), "0.25");
  assert.equal(formatTrafficNumber(100 / MB_PER_GB, 4), "0.0977");
});

test("selectInitialTrafficUnit chooses sensible defaults and preserves exact precision", () => {
  // Zero / unlimited uses caller's defaultUnit
  assert.deepEqual(selectInitialTrafficUnit(0, "GB"), { value: "0", unit: "GB" });
  assert.deepEqual(selectInitialTrafficUnit(0, "MB"), { value: "0", unit: "MB" });
  assert.deepEqual(selectInitialTrafficUnit(-100, "GB"), { value: "0", unit: "GB" });

  // Sub-1GB values default to MB for clarity and precision
  assert.deepEqual(selectInitialTrafficUnit(500 * MB_BYTES, "GB"), {
    value: "500",
    unit: "MB",
  });
  assert.deepEqual(selectInitialTrafficUnit(120 * MB_BYTES, "MB"), {
    value: "120",
    unit: "MB",
  });

  // Clean >= 1GB values default to GB
  assert.deepEqual(selectInitialTrafficUnit(1 * GB_BYTES, "MB"), {
    value: "1",
    unit: "GB",
  });
  assert.deepEqual(selectInitialTrafficUnit(1.5 * GB_BYTES, "MB"), {
    value: "1.5",
    unit: "GB",
  });
  assert.deepEqual(selectInitialTrafficUnit(2.25 * GB_BYTES, "GB"), {
    value: "2.25",
    unit: "GB",
  });
  assert.deepEqual(selectInitialTrafficUnit(500 * GB_BYTES, "GB"), {
    value: "500",
    unit: "GB",
  });

  // Exact integer MB count >= 1GB that isn't cleanly 2-decimal GB stays in MB to avoid precision loss
  assert.deepEqual(selectInitialTrafficUnit(1500 * MB_BYTES, "GB"), {
    value: "1500",
    unit: "MB",
  });

  // Arbitrary live telemetry byte count >= 1GB displays cleanly in GB
  assert.deepEqual(selectInitialTrafficUnit(50_341_912_345, "MB"), {
    value: "46.88",
    unit: "GB",
  });
});

test("convertTrafficValue converts cleanly between MB and GB using binary 1024 factor", () => {
  assert.equal(convertTrafficValue("1024", "MB", "GB"), "1");
  assert.equal(convertTrafficValue("512", "MB", "GB"), "0.5");
  assert.equal(convertTrafficValue("1536", "MB", "GB"), "1.5");
  assert.equal(convertTrafficValue("256", "MB", "GB"), "0.25");
  assert.equal(convertTrafficValue("500", "MB", "GB"), "0.4883");

  assert.equal(convertTrafficValue("1", "GB", "MB"), "1024");
  assert.equal(convertTrafficValue("1.5", "GB", "MB"), "1536");
  assert.equal(convertTrafficValue("0.5", "GB", "MB"), "512");
  assert.equal(convertTrafficValue("1.23", "GB", "MB"), "1259.52");
  assert.equal(convertTrafficValue("1259.52", "MB", "GB"), "1.23");

  // No-op when same unit
  assert.equal(convertTrafficValue("123.45", "MB", "MB"), "123.45");
  assert.equal(convertTrafficValue("123.45", "GB", "GB"), "123.45");

  // Empty, zero, invalid, or negative values handled gracefully
  assert.equal(convertTrafficValue("", "MB", "GB"), "");
  assert.equal(convertTrafficValue("   ", "GB", "MB"), "");
  assert.equal(convertTrafficValue("0", "MB", "GB"), "0");
  assert.equal(convertTrafficValue("0", "GB", "MB"), "0");
  assert.equal(convertTrafficValue("-10", "MB", "GB"), "-10");
  assert.equal(convertTrafficValue("abc", "MB", "GB"), "abc");
});

test("trafficValueToBytes and parseTrafficDraftToBytes round-trip to backend integer bytes", () => {
  assert.equal(trafficValueToBytes("", "GB"), 0);
  assert.equal(trafficValueToBytes("0", "GB"), 0);
  assert.equal(trafficValueToBytes("-5", "MB"), 0);
  assert.equal(trafficValueToBytes("abc", "GB"), 0);
  assert.equal(trafficValueToBytes("1", "GB"), GB_BYTES);
  assert.equal(trafficValueToBytes("1024", "MB"), GB_BYTES);
  assert.equal(trafficValueToBytes("1.5", "GB"), Math.round(1.5 * GB_BYTES));
  assert.equal(trafficValueToBytes("500", "MB"), 500 * MB_BYTES);

  // Batch draft parser distinguishes empty (null) from explicit 0 (unlimited)
  assert.equal(parseTrafficDraftToBytes("", "GB"), null);
  assert.equal(parseTrafficDraftToBytes("   ", "MB"), null);
  assert.equal(parseTrafficDraftToBytes("-1", "GB"), null);
  assert.equal(parseTrafficDraftToBytes("abc", "MB"), null);
  assert.equal(parseTrafficDraftToBytes("0", "GB"), 0);
  assert.equal(parseTrafficDraftToBytes("0", "MB"), 0);
  assert.equal(parseTrafficDraftToBytes("2", "GB"), 2 * GB_BYTES);
  assert.equal(parseTrafficDraftToBytes("2048", "MB"), 2 * GB_BYTES);
});

test("NodeEditModal, NodeTrafficSection, FleetBatchToolbar, and i18n wire MB/GB toggles with accessible labels", () => {
  const modalSrc = readSrc("components/NodeEditModal.tsx");
  const sectionSrc = readSrc("components/node-edit/NodeTrafficSection.tsx");
  const batchSrc = readSrc("components/FleetBatchToolbar.tsx");
  const fleetViewSrc = readSrc("views/FleetView.tsx");
  const i18nSrc = readSrc("i18n/index.tsx");

  // NodeEditModal initializes via selectInitialTrafficUnit and saves via trafficValueToBytes
  assert.match(modalSrc, /\bselectInitialTrafficUnit\(/);
  assert.match(modalSrc, /\bconvertTrafficValue\(/);
  assert.match(modalSrc, /\btrafficValueToBytes\(/);

  // Switching unit must not mark inUsedDirty / outUsedDirty
  const inUnitHandler = modalSrc.match(/onInUsedUnitChange=\{\(nextUnit\)\s*=>\s*\{[\s\S]*?\}\}/);
  assert.ok(inUnitHandler, "NodeEditModal must define onInUsedUnitChange");
  assert.doesNotMatch(inUnitHandler[0], /setInUsedDirty/);

  const outUnitHandler = modalSrc.match(/onOutUsedUnitChange=\{\(nextUnit\)\s*=>\s*\{[\s\S]*?\}\}/);
  assert.ok(outUnitHandler, "NodeEditModal must define onOutUsedUnitChange");
  assert.doesNotMatch(outUnitHandler[0], /setOutUsedDirty/);

  // NodeTrafficSection pairs all 3 traffic inputs with TrafficUnitToggle and accessible labels
  const toggleMatches = sectionSrc.match(/<TrafficUnitToggle\b/g) ?? [];
  assert.equal(toggleMatches.length, 3, "NodeTrafficSection must render TrafficUnitToggle for quota, inbound, and outbound");
  assert.match(sectionSrc, /htmlFor="node-traffic-quota"/);
  assert.match(sectionSrc, /htmlFor="node-traffic-in-used"/);
  assert.match(sectionSrc, /htmlFor="node-traffic-out-used"/);
  assert.match(sectionSrc, /formatBytes\(totalBytes\)/);
  assert.match(sectionSrc, /formatBytes\(effBytes\)/);

  // FleetBatchToolbar renders TrafficUnitToggle and FleetView uses i18n key for empty batch error
  assert.match(batchSrc, /<TrafficUnitToggle\b/);
  assert.match(fleetViewSrc, /t\("fleet\.batch\.emptyError"\)/);

  // Both zh-CN and en-US locales define the new keys
  for (const key of [
    "nodeEdit.traffic.monthlyQuota",
    "nodeEdit.traffic.quotaUnitAria",
    "nodeEdit.traffic.inUsed",
    "nodeEdit.traffic.inUsedUnitAria",
    "nodeEdit.traffic.outUsed",
    "nodeEdit.traffic.outUsedUnitAria",
    "fleet.batch.quotaAria",
    "fleet.batch.quotaPlaceholder",
    "fleet.batch.quotaUnitAria",
    "fleet.batch.emptyError",
  ]) {
    const count = (i18nSrc.match(new RegExp(`"${key.replace(/\./g, "\\.")}"`, "g")) ?? []).length;
    assert.equal(count, 2, `i18n key "${key}" must exist in both zh-CN and en-US dictionaries`);
  }
});
