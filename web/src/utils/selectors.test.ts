import assert from "node:assert/strict";
import test from "node:test";
import type { NodeItem, ProbeTask } from "../types/contract.ts";
import {
  computeBillingSummary,
  computeCachedTrafficForecast,
  computeStaticBillingKey,
  computeStaticBillingSummary,
  computeTrafficForecast,
  computeTrafficQuotaKey,
  computeTrafficWarnings,
  type TrafficForecastCache,
} from "./forecast.ts";
import {
  computeActiveProbeMatchedNodes,
  computeProbeMatchNodesKey,
  computeProbeMatchStats,
  computeUniqueGroupsKey,
  computeUniqueTagsKey,
  parseUniqueListKey,
  sortFleetNodes,
  summarizeNodeGPUs,
  type FleetSortMode,
} from "./selectors.ts";

function makeNode(overrides: Partial<NodeItem> & { id: string }): NodeItem {
  const { id, live, ...rest } = overrides;
  return {
    id,
    name: `Node-${id}`,
    group: "prod",
    tags: ["edge", "cn"],
    region: "JP",
    os: "linux",
    arch: "amd64",
    cpu_cores: 4,
    mem_total: 8192,
    disk_total: 102400,
    traffic_limit: 1000 * 1024 ** 3,
    traffic_limit_type: "sum",
    traffic_reset_day: 1,
    quota_used: 300 * 1024 ** 3,
    quota_pct: 30,
    period_in: 150 * 1024 ** 3,
    period_out: 150 * 1024 ** 3,
    muted_until: 0,
    config_version: 2,
    synced_version: 2,
    status: "online",
    last_seen_at: 1_778_889_600,
    price: 10,
    currency: "USD",
    billing_cycle: 30,
    expired_at: 1_778_889_600 + 15 * 86400,
    live: {
      cpu: 20,
      ram_used: 2048,
      disk_used: 10240,
      net_in_bps: 1024,
      net_out_bps: 2048,
      load1: 0.5,
      uptime: 86400,
      ...live,
    },
    ...rest,
  };
}

function makeProbe(overrides: Partial<ProbeTask> & { id: string }): ProbeTask {
  return {
    name: `Probe-${overrides.id}`,
    kind: "tcp",
    target: "1.1.1.1:443",
    interval_sec: 60,
    timeout_ms: 3000,
    enabled: true,
    selector: { groups: ["prod"], tags: [] },
    ...overrides,
  };
}

test("updating live metrics on 1 node preserves groups, allTags, billing, and probe match references", () => {
  const nowSec = Math.floor(Date.UTC(2026, 4, 16, 12, 0, 0) / 1000);
  const initialNodes: NodeItem[] = [
    makeNode({ id: "n1", group: "prod", tags: ["edge", "jp"], quota_used: 650 * 1024 ** 3, quota_pct: 65, price: 12, currency: "USD" }),
    makeNode({ id: "n2", group: "staging", tags: ["db"], quota_used: 100 * 1024 ** 3, quota_pct: 10, price: 50, currency: "CNY" }),
    makeNode({ id: "n3", group: "prod", tags: ["edge", "us"], traffic_limit: 0, quota_used: 0, quota_pct: 0, price: 0 }),
  ];
  const probes: ProbeTask[] = [
    makeProbe({ id: "p1", selector: { groups: ["prod"], tags: [] } }),
    makeProbe({ id: "p2", selector: { groups: [], tags: ["db"] } }),
  ];

  // Simulate React useMemo keyed on structural keys
  const groupsKey1 = computeUniqueGroupsKey(initialNodes);
  const groups1 = parseUniqueListKey(groupsKey1);
  const tagsKey1 = computeUniqueTagsKey(initialNodes);
  const tags1 = parseUniqueListKey(tagsKey1);
  const billingKey1 = computeStaticBillingKey(initialNodes);
  const staticBilling1 = computeStaticBillingSummary(initialNodes, nowSec);
  const quotaKey1 = computeTrafficQuotaKey(initialNodes);
  const probeKey1 = computeProbeMatchNodesKey(initialNodes);
  const probeStats1 = computeProbeMatchStats(probes, initialNodes);
  const matched1 = computeActiveProbeMatchedNodes(probes[0], initialNodes);

  // Pure telemetry tick: update CPU, RAM, net, last_seen_at on n1 only
  const tickedNodes: NodeItem[] = initialNodes.map((n) =>
    n.id === "n1"
      ? {
          ...n,
          last_seen_at: n.last_seen_at + 2,
          live: { ...n.live, cpu: 87.5, ram_used: 6000, net_in_bps: 999_999, net_out_bps: 888_888 },
        }
      : n,
  );

  const groupsKey2 = computeUniqueGroupsKey(tickedNodes);
  const groups2 = groupsKey2 === groupsKey1 ? groups1 : parseUniqueListKey(groupsKey2);
  const tagsKey2 = computeUniqueTagsKey(tickedNodes);
  const tags2 = tagsKey2 === tagsKey1 ? tags1 : parseUniqueListKey(tagsKey2);
  const billingKey2 = computeStaticBillingKey(tickedNodes);
  const staticBilling2 = billingKey2 === billingKey1 ? staticBilling1 : computeStaticBillingSummary(tickedNodes, nowSec);
  const quotaKey2 = computeTrafficQuotaKey(tickedNodes);
  const probeKey2 = computeProbeMatchNodesKey(tickedNodes);
  const probeStats2 = probeKey2 === probeKey1 ? probeStats1 : computeProbeMatchStats(probes, tickedNodes);
  const matched2 = probeKey2 === probeKey1 ? matched1 : computeActiveProbeMatchedNodes(probes[0], tickedNodes);

  // Reference identity preserved across telemetry tick
  assert.strictEqual(groups2, groups1);
  assert.strictEqual(tags2, tags1);
  assert.strictEqual(staticBilling2, staticBilling1);
  assert.strictEqual(quotaKey2, quotaKey1);
  assert.strictEqual(probeStats2, probeStats1);
  assert.strictEqual(matched2, matched1);

  // Exact billing totals match computeBillingSummary
  const fullBilling = computeBillingSummary(tickedNodes, nowSec);
  assert.equal(staticBilling2.pricedNodeCount, fullBilling.pricedNodeCount);
  assert.equal(staticBilling2.monthlyCnyTotal, fullBilling.monthlyCnyTotal);
  assert.equal(staticBilling2.yearlyCnyTotal, fullBilling.yearlyCnyTotal);
  assert.deepEqual(staticBilling2.byCurrency, fullBilling.byCurrency);
  assert.deepEqual(
    staticBilling2.expiringSoon.map((x) => [x.node.id, x.daysLeft, x.expired]),
    fullBilling.expiringSoon.map((x) => [x.node.id, x.daysLeft, x.expired]),
  );

  // Structural mutations must invalidate the corresponding keys
  const groupChanged = tickedNodes.map((n) => (n.id === "n2" ? { ...n, group: "canary" } : n));
  assert.notEqual(computeUniqueGroupsKey(groupChanged), groupsKey1);
  assert.notEqual(computeProbeMatchNodesKey(groupChanged), probeKey1);

  const tagChanged = tickedNodes.map((n) => (n.id === "n2" ? { ...n, tags: ["db", "ssd"] } : n));
  assert.notEqual(computeUniqueTagsKey(tagChanged), tagsKey1);
  assert.notEqual(computeProbeMatchNodesKey(tagChanged), probeKey1);

  const syncedChanged = tickedNodes.map((n) => (n.id === "n1" ? { ...n, synced_version: 1 } : n));
  assert.notEqual(computeProbeMatchNodesKey(syncedChanged), probeKey1);
  assert.equal(computeProbeMatchStats(probes, syncedChanged).get("p1")?.syncedCount, 1);

  const priceChanged = tickedNodes.map((n) => (n.id === "n1" ? { ...n, price: 25 } : n));
  assert.notEqual(computeStaticBillingKey(priceChanged), billingKey1);

  const quotaChanged = tickedNodes.map((n) =>
    n.id === "n1" ? { ...n, quota_used: 900 * 1024 ** 3, quota_pct: 90 } : n,
  );
  assert.notEqual(computeTrafficQuotaKey(quotaChanged), quotaKey1);
});

test("sortFleetNodes produces identical order and tie-breaks to inline comparators for all sort modes", () => {
  const nowMs = Date.UTC(2026, 4, 16, 12, 0, 0);
  const nodes: NodeItem[] = [
    makeNode({
      id: "a",
      quota_used: 900 * 1024 ** 3,
      traffic_limit: 1000 * 1024 ** 3,
      expired_at: 2_000_000_000,
      live: { cpu: 50, ram_used: 4096, disk_used: 1, net_in_bps: 0, net_out_bps: 0, load1: 0, uptime: 10, gpus: [{ index: 0, name: "A100", util_pct: 50, mem_used_mb: 10000, mem_total_mb: 40000, temp_c: 72 }] },
    }),
    makeNode({
      id: "b",
      quota_used: 900 * 1024 ** 3,
      traffic_limit: 1000 * 1024 ** 3,
      expired_at: 2_000_000_000,
      live: { cpu: 50, ram_used: 4096, disk_used: 1, net_in_bps: 0, net_out_bps: 0, load1: 0, uptime: 10, gpus: [{ index: 0, name: "H100", util_pct: 20, mem_used_mb: 10000, mem_total_mb: 80000, temp_c: 65 }] },
    }),
    makeNode({
      id: "c",
      quota_used: 0,
      traffic_limit: 1000 * 1024 ** 3,
      expired_at: 0,
      live: { cpu: 90, ram_used: 1024, disk_used: 1, net_in_bps: 0, net_out_bps: 0, load1: 0, uptime: 10 },
    }),
    makeNode({
      id: "d",
      quota_used: 1000 * 1024 ** 3,
      traffic_limit: 1000 * 1024 ** 3,
      expired_at: 1_900_000_000,
      period_in: 500,
      period_out: 600,
      live: { cpu: 10, ram_used: 7000, disk_used: 1, net_in_bps: 0, net_out_bps: 0, load1: 0, uptime: 10, gpus: [{ index: 0, name: "RTX", util_pct: 90, mem_used_mb: 20000, mem_total_mb: 24000, temp_c: 84 }] },
    }),
    makeNode({
      id: "e",
      quota_used: 200 * 1024 ** 3,
      traffic_limit: 0,
      expired_at: 1_950_000_000,
      period_in: 5000,
      period_out: 5000,
      live: { cpu: 30, ram_used: 2048, disk_used: 1, net_in_bps: 0, net_out_bps: 0, load1: 0, uptime: 10 },
    }),
  ];

  const legacySort = (list: NodeItem[], mode: FleetSortMode): NodeItem[] => {
    if (mode === "default") return list;
    return [...list].sort((a, b) => {
      if (mode === "cpu") return b.live.cpu - a.live.cpu;
      if (mode === "ram") {
        const ra = a.mem_total > 0 ? a.live.ram_used / a.mem_total : 0;
        const rb = b.mem_total > 0 ? b.live.ram_used / b.mem_total : 0;
        return rb - ra;
      }
      if (mode === "traffic") {
        return ((b.period_in ?? 0) + (b.period_out ?? 0)) - ((a.period_in ?? 0) + (a.period_out ?? 0));
      }
      if (mode === "exhaust") {
        const score = (n: NodeItem) => {
          if (n.traffic_limit <= 0) return Number.MAX_SAFE_INTEGER;
          const fc = computeTrafficForecast(n.quota_used, n.traffic_limit, n.traffic_reset_day || 1, nowMs);
          return fc.daysUntilExhausted >= 0 ? fc.daysUntilExhausted : Number.MAX_SAFE_INTEGER - 1;
        };
        return score(a) - score(b);
      }
      if (mode === "expiry") {
        const ea = a.expired_at || Number.MAX_SAFE_INTEGER;
        const eb = b.expired_at || Number.MAX_SAFE_INTEGER;
        return ea - eb;
      }
      if (mode === "gpu_free") {
        const ga = summarizeNodeGPUs(a.live.gpus);
        const gb = summarizeNodeGPUs(b.live.gpus);
        return (gb ? gb.totalMB - gb.usedMB : -1) - (ga ? ga.totalMB - ga.usedMB : -1);
      }
      if (mode === "gpu_temp") {
        const ga = summarizeNodeGPUs(a.live.gpus);
        const gb = summarizeNodeGPUs(b.live.gpus);
        return (gb ? gb.maxTemp : -1) - (ga ? ga.maxTemp : -1);
      }
      return 0;
    });
  };

  const modes: FleetSortMode[] = [
    "default",
    "cpu",
    "ram",
    "traffic",
    "exhaust",
    "expiry",
    "gpu_free",
    "gpu_temp",
  ];
  const cache: TrafficForecastCache = new Map();

  for (const mode of modes) {
    const actual = sortFleetNodes(nodes, mode, nowMs, cache).map((n) => n.id);
    const expected = legacySort(nodes, mode).map((n) => n.id);
    assert.deepEqual(actual, expected, `Sort mismatch for mode=${mode}`);
  }
});

test("computeCachedTrafficForecast and computeTrafficWarnings reuse cached forecasts for unchanged quotas", () => {
  const nowSec = Math.floor(Date.UTC(2026, 4, 16, 12, 0, 0) / 1000);
  const cache: TrafficForecastCache = new Map();
  const n1 = makeNode({ id: "n1", quota_used: 850 * 1024 ** 3, quota_pct: 85 });
  const n2 = makeNode({ id: "n2", quota_used: 950 * 1024 ** 3, quota_pct: 95 });

  const first = computeTrafficWarnings([n1, n2], nowSec, cache);
  assert.equal(first.length, 2);
  const fc1Before = first.find((w) => w.node.id === "n1")?.forecast;
  const fc2Before = first.find((w) => w.node.id === "n2")?.forecast;
  assert.ok(fc1Before && fc2Before);

  // 2 seconds later, only n2 quota changes; n1 must return the exact cached forecast reference
  const n2Updated = { ...n2, quota_used: 960 * 1024 ** 3, quota_pct: 96 };
  const second = computeTrafficWarnings([n1, n2Updated], nowSec + 2, cache);
  const fc1After = second.find((w) => w.node.id === "n1")?.forecast;
  const fc2After = second.find((w) => w.node.id === "n2")?.forecast;

  assert.strictEqual(fc1After, fc1Before, "Unchanged node should reuse cached TrafficForecast");
  assert.notStrictEqual(fc2After, fc2Before, "Changed node should recompute TrafficForecast");

  // Direct cache call after TTL (> 60s) should recompute
  const fc1Expired = computeCachedTrafficForecast(n1, (nowSec + 65) * 1000, cache);
  assert.notStrictEqual(fc1Expired, fc1Before);
});
