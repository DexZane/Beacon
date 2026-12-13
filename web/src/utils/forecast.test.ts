import assert from "node:assert/strict";
import test from "node:test";
import type { NodeItem } from "../types/contract.ts";
import { computeBillingSummary, computeTrafficForecast } from "./forecast.ts";

test("computeTrafficForecast projects quota exhaustion accurately", () => {
  const nowMs = Date.UTC(2026, 4, 16, 0, 0, 0); // May 16 (15 days elapsed since May 1)
  const gib = 1024 ** 3;
  const fc = computeTrafficForecast(600 * gib, 1000 * gib, 1, nowMs);

  assert.equal(fc.daysElapsed, 15);
  assert.equal(fc.daysRemaining, 16);
  assert.equal(fc.willExceed, true);
  assert.ok(fc.projectedPct > 120);
  assert.equal(fc.daysUntilExhausted, 10);
});

test("computeTrafficForecast handles unlimited and exhausted quotas", () => {
  const nowMs = Date.UTC(2026, 4, 10, 0, 0, 0);
  const unlimited = computeTrafficForecast(500, 0, 1, nowMs);
  assert.equal(unlimited.daysUntilExhausted, -1);
  assert.equal(unlimited.willExceed, false);

  const exhausted = computeTrafficForecast(1000, 1000, 1, nowMs);
  assert.equal(exhausted.daysUntilExhausted, 0);
  assert.equal(exhausted.willExceed, true);
});

test("computeBillingSummary aggregates multi-currency costs and warnings", () => {
  const nowSec = Math.floor(Date.UTC(2026, 4, 16, 0, 0, 0) / 1000);
  const baseNode: NodeItem = {
    id: "n1",
    name: "Tokyo-1",
    group: "prod",
    tags: [],
    region: "JP",
    os: "linux",
    arch: "amd64",
    cpu_cores: 2,
    mem_total: 2048,
    disk_total: 40960,
    traffic_limit: 1000,
    traffic_limit_type: "sum",
    traffic_reset_day: 1,
    quota_used: 900,
    quota_pct: 90,
    muted_until: 0,
    config_version: 1,
    synced_version: 1,
    status: "online",
    last_seen_at: nowSec,
    price: 10,
    currency: "USD",
    billing_cycle: 30,
    expired_at: nowSec + 5 * 86400,
    live: {
      cpu: 10,
      ram_used: 512,
      disk_used: 1024,
      net_in_bps: 0,
      net_out_bps: 0,
      load1: 0.1,
      uptime: 3600,
    },
  };

  const summary = computeBillingSummary([baseNode], nowSec);
  assert.equal(summary.pricedNodeCount, 1);
  assert.equal(summary.monthlyCnyTotal, 72.5);
  assert.equal(summary.byCurrency.length, 1);
  assert.equal(summary.byCurrency[0].currency, "USD");
  assert.equal(summary.expiringSoon.length, 1);
  assert.equal(summary.expiringSoon[0].expired, false);
  assert.equal(summary.trafficWarnings.length, 1);
});
