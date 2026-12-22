import assert from "node:assert/strict";
import test from "node:test";
import {
  getAreaChartStructureKey,
  getSeriesSchemaKey,
  getThresholdKey,
} from "./areaChart.ts";

test("getSeriesSchemaKey stays stable across data-only updates", () => {
  const seriesA = [
    {
      id: "cpu",
      label: "CPU",
      color: "var(--metric-cpu)",
      points: [{ ts: 1700000000, value: 12 }],
    },
    {
      id: "ram",
      label: "内存",
      color: "var(--metric-ram)",
      dashed: true,
      points: [{ ts: 1700000000, value: 45 }],
    },
  ];
  const seriesB = [
    {
      id: "cpu",
      label: "CPU",
      color: "var(--metric-cpu)",
      points: [
        { ts: 1700000000, value: 12 },
        { ts: 1700000002, value: 28 },
      ],
    },
    {
      id: "ram",
      label: "内存",
      color: "var(--metric-ram)",
      dashed: true,
      points: [
        { ts: 1700000000, value: 45 },
        { ts: 1700000002, value: 47 },
      ],
    },
  ];

  assert.equal(getSeriesSchemaKey(seriesA), getSeriesSchemaKey(seriesB));
});

test("getSeriesSchemaKey changes when series metadata changes", () => {
  const base = [{ id: "cpu", label: "CPU", color: "var(--metric-cpu)" }];

  assert.notEqual(
    getSeriesSchemaKey(base),
    getSeriesSchemaKey([{ id: "ram", label: "CPU", color: "var(--metric-cpu)" }]),
  );
  assert.notEqual(
    getSeriesSchemaKey(base),
    getSeriesSchemaKey([{ id: "cpu", label: "内存", color: "var(--metric-cpu)" }]),
  );
  assert.notEqual(
    getSeriesSchemaKey(base),
    getSeriesSchemaKey([{ id: "cpu", label: "CPU", color: "var(--metric-ram)" }]),
  );
  assert.notEqual(
    getSeriesSchemaKey(base),
    getSeriesSchemaKey([{ id: "cpu", label: "CPU", color: "var(--metric-cpu)", dashed: true }]),
  );
  assert.notEqual(
    getSeriesSchemaKey(base),
    getSeriesSchemaKey([
      { id: "cpu", label: "CPU", color: "var(--metric-cpu)" },
      { id: "ram", label: "内存", color: "var(--metric-ram)" },
    ]),
  );
});

test("getThresholdKey compares threshold values structurally", () => {
  assert.equal(getThresholdKey(undefined), "");
  assert.equal(
    getThresholdKey({ value: 80, label: "告警", color: "var(--error)" }),
    getThresholdKey({ value: 80, label: "告警", color: "var(--error)" }),
  );
  assert.notEqual(
    getThresholdKey({ value: 80, label: "告警" }),
    getThresholdKey({ value: 90, label: "告警" }),
  );
  assert.notEqual(
    getThresholdKey({ value: 80, label: "告警" }),
    getThresholdKey({ value: 80, label: "阈值" }),
  );
  assert.notEqual(
    getThresholdKey({ value: 80, color: "#ef4444" }),
    getThresholdKey({ value: 80, color: "#f59e0b" }),
  );
  assert.notEqual(getThresholdKey({ value: 80 }), getThresholdKey(undefined));
});

test("getAreaChartStructureKey distinguishes data-only updates from structural changes", () => {
  const baseParams = {
    series: [{ id: "cpu", label: "CPU", color: "var(--metric-cpu)" }],
    hasData: true,
    height: 260,
    maxY: 100,
    syncKey: "node-detail-1",
    themeTick: 0,
    threshold: { value: 85, label: "高负载" },
  };

  const baseKey = getAreaChartStructureKey(baseParams);

  // New object/array references with identical structural values keep the same key.
  assert.equal(
    baseKey,
    getAreaChartStructureKey({
      ...baseParams,
      series: [{ id: "cpu", label: "CPU", color: "var(--metric-cpu)" }],
      threshold: { value: 85, label: "高负载" },
    }),
  );

  // Structural changes produce distinct keys.
  assert.notEqual(baseKey, getAreaChartStructureKey({ ...baseParams, hasData: false }));
  assert.notEqual(baseKey, getAreaChartStructureKey({ ...baseParams, height: 190 }));
  assert.notEqual(baseKey, getAreaChartStructureKey({ ...baseParams, maxY: undefined }));
  assert.notEqual(baseKey, getAreaChartStructureKey({ ...baseParams, syncKey: "node-detail-2" }));
  assert.notEqual(baseKey, getAreaChartStructureKey({ ...baseParams, themeTick: 1 }));
  assert.notEqual(
    baseKey,
    getAreaChartStructureKey({ ...baseParams, threshold: { value: 90, label: "高负载" } }),
  );
});
