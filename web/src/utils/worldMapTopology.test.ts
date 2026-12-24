import assert from "node:assert/strict";
import test from "node:test";
import type { NodeItem } from "../types/contract.ts";
import {
  buildTopologyClusters,
  computeTopologyKey,
  hydrateClustersWithLiveNodes,
  resolveNodePoint,
  type ProjectGeoFn,
  type TopologyCluster,
} from "./worldMapTopology.ts";

function makeNode(overrides: Partial<NodeItem> & { id: string; name: string }): NodeItem {
  return {
    id: overrides.id,
    name: overrides.name,
    group: overrides.group ?? "prod",
    tags: overrides.tags ?? [],
    region: overrides.region ?? "US",
    os: overrides.os ?? "linux",
    arch: overrides.arch ?? "amd64",
    cpu_cores: overrides.cpu_cores ?? 4,
    mem_total: overrides.mem_total ?? 8 * 1024 ** 3,
    disk_total: overrides.disk_total ?? 80 * 1024 ** 3,
    status: overrides.status ?? "online",
    last_seen_at: overrides.last_seen_at ?? 1_700_000_000,
    muted_until: overrides.muted_until ?? 0,
    config_version: overrides.config_version ?? 1,
    synced_version: overrides.synced_version ?? 1,
    traffic_limit: overrides.traffic_limit ?? 0,
    traffic_limit_type: overrides.traffic_limit_type ?? "sum",
    traffic_reset_day: overrides.traffic_reset_day ?? 1,
    quota_used: overrides.quota_used ?? 0,
    quota_pct: overrides.quota_pct ?? 0,
    geo_lat: overrides.geo_lat,
    geo_lon: overrides.geo_lon,
    geo_city: overrides.geo_city,
    ipv4: overrides.ipv4 ?? "203.0.113.10",
    provider: overrides.provider ?? "BeaconCloud",
    live: overrides.live ?? {
      cpu: 12,
      ram_used: 2 * 1024 ** 3,
      disk_used: 20 * 1024 ** 3,
      net_in_bps: 1000,
      net_out_bps: 2000,
      load1: 0.25,
      uptime_sec: 3600,
    },
  };
}

const linearProject: ProjectGeoFn = ([lon, lat]) => [
  500 + lon * 2,
  250 - lat * 2,
];

test("computeTopologyKey stays identical across 2-second live telemetry mutations", () => {
  const initialNodes = [
    makeNode({
      id: "n1",
      name: "us-lax-01",
      region: "US",
      geo_lat: 34.0522,
      geo_lon: -118.2437,
      geo_city: "Los Angeles",
      status: "online",
    }),
    makeNode({
      id: "n2",
      name: "jp-tokyo-01",
      region: "JP",
      status: "online",
    }),
  ];

  const baseKey = computeTopologyKey(initialNodes);
  assert.ok(baseKey.length > 0);

  // Simulate 15 WebSocket ticks mutating CPU, RAM, status, last_seen_at, IPv4, provider
  for (let tick = 1; tick <= 15; tick++) {
    const mutated = initialNodes.map((n, idx) => ({
      ...n,
      status: tick % 3 === 0 && idx === 0 ? ("offline" as const) : ("online" as const),
      last_seen_at: n.last_seen_at + tick * 2,
      ipv4: `203.0.113.${10 + tick}`,
      provider: `Provider-${tick}`,
      live: {
        ...n.live,
        cpu: (n.live.cpu + tick * 7) % 100,
        ram_used: n.live.ram_used + tick * 1024,
        net_in_bps: n.live.net_in_bps + tick * 500,
      },
    }));

    assert.equal(computeTopologyKey(mutated), baseKey);
  }
});

test("computeTopologyKey invalidates whenever any geo or identity field changes", () => {
  const base = [
    makeNode({
      id: "n1",
      name: "us-lax-01",
      region: "US",
      geo_lat: 34.0522,
      geo_lon: -118.2437,
      geo_city: "Los Angeles",
    }),
  ];
  const baseKey = computeTopologyKey(base);

  assert.notEqual(computeTopologyKey([{ ...base[0], id: "n2" }]), baseKey);
  assert.notEqual(computeTopologyKey([{ ...base[0], name: "us-sjc-01" }]), baseKey);
  assert.notEqual(computeTopologyKey([{ ...base[0], region: "JP" }]), baseKey);
  assert.notEqual(computeTopologyKey([{ ...base[0], geo_lat: 37.3382 }]), baseKey);
  assert.notEqual(computeTopologyKey([{ ...base[0], geo_lon: -121.8863 }]), baseKey);
  assert.notEqual(computeTopologyKey([{ ...base[0], geo_city: "San Jose" }]), baseKey);
  assert.notEqual(computeTopologyKey([]), baseKey);
});

test("topology-gated clustering runs 0 rebuilds across simulated 2-second telemetry ticks while hydration reflects live status and CPU", () => {
  let buildCount = 0;
  let projectionCalls = 0;
  const countingProject: ProjectGeoFn = (coords) => {
    projectionCalls++;
    return linearProject(coords);
  };

  let cachedKey = "";
  let cachedTopology: TopologyCluster[] = [];

  const runTick = (nodes: NodeItem[]) => {
    const nextKey = computeTopologyKey(nodes);
    if (nextKey !== cachedKey) {
      cachedKey = nextKey;
      buildCount++;
      cachedTopology = buildTopologyClusters(nodes, countingProject).clusters;
    }
    const byId = new Map(nodes.map((n) => [n.id, n]));
    return hydrateClustersWithLiveNodes(cachedTopology, byId);
  };

  const baseNodes = [
    makeNode({
      id: "la-b",
      name: "Beta LA",
      region: "US",
      geo_lat: 34.0522,
      geo_lon: -118.2437,
      geo_city: "Los Angeles",
      status: "online",
      live: { cpu: 15, ram_used: 1, disk_used: 1, net_in_bps: 0, net_out_bps: 0, load1: 0, uptime_sec: 10 },
    }),
    makeNode({
      id: "la-a",
      name: "Alpha LA",
      region: "US",
      geo_lat: 34.0928,
      geo_lon: -118.3287,
      geo_city: "Los Angeles",
      status: "offline",
      live: { cpu: 0, ram_used: 1, disk_used: 1, net_in_bps: 0, net_out_bps: 0, load1: 0, uptime_sec: 10 },
    }),
    makeNode({
      id: "tyo-1",
      name: "Tokyo Edge",
      region: "JP",
      status: "online",
      live: { cpu: 42, ram_used: 1, disk_used: 1, net_in_bps: 0, net_out_bps: 0, load1: 0, uptime_sec: 10 },
    }),
  ];

  // Initial tick builds topology once
  const firstClusters = runTick(baseNodes);
  assert.equal(buildCount, 1);
  assert.equal(projectionCalls, 2); // LA cluster + Tokyo cluster
  assert.equal(firstClusters.length, 2);

  const laCluster1 = firstClusters.find((c) => c.label === "洛杉矶")!;
  assert.ok(laCluster1);
  assert.equal(laCluster1.onlineCount, 1);
  assert.equal(laCluster1.offlineCount, 1);
  // Online-first ordering: Beta LA (online) before Alpha LA (offline)
  assert.deepEqual(
    laCluster1.nodes.map((n) => n.id),
    ["la-b", "la-a"],
  );
  assert.equal(laCluster1.nodes[0].live.cpu, 15);

  // Subsequent 10 telemetry-only ticks: Alpha LA comes online and CPU changes on every tick
  let latestClusters = firstClusters;
  for (let tick = 1; tick <= 10; tick++) {
    const nextNodes = baseNodes.map((n) => {
      if (n.id === "la-a") {
        return {
          ...n,
          status: "online" as const,
          live: { ...n.live, cpu: 30 + tick },
        };
      }
      if (n.id === "la-b") {
        return {
          ...n,
          live: { ...n.live, cpu: 50 + tick },
        };
      }
      return n;
    });
    latestClusters = runTick(nextNodes);
  }

  // Zero topology rebuilds and zero additional Mercator projections across all 10 telemetry ticks
  assert.equal(buildCount, 1);
  assert.equal(projectionCalls, 2);

  // Live hydrated cluster reflects new online counts, alphabetical online-first ordering, and live CPU
  const laClusterAfter = latestClusters.find((c) => c.label === "洛杉矶")!;
  assert.equal(laClusterAfter.onlineCount, 2);
  assert.equal(laClusterAfter.offlineCount, 0);
  // Now both are online, so Alpha LA sorts before Beta LA
  assert.deepEqual(
    laClusterAfter.nodes.map((n) => n.id),
    ["la-a", "la-b"],
  );
  assert.equal(laClusterAfter.nodes[0].live.cpu, 40);
  assert.equal(laClusterAfter.nodes[1].live.cpu, 60);
});

test("resolveNodePoint and buildTopologyClusters handle IP coords, CITY_HINTS, REGION_COORDS, and metro merging", () => {
  const ipNode = makeNode({
    id: "n-ip",
    name: "west-1",
    region: "US",
    geo_lat: 34.0522,
    geo_lon: -118.2437,
    geo_city: "Los Angeles",
  });
  const nearbySuburb = makeNode({
    id: "n-suburb",
    name: "west-2",
    region: "US",
    geo_lat: 33.9192,
    geo_lon: -118.4165,
    geo_city: "El Segundo",
  });
  const hintNode = makeNode({
    id: "n-hint",
    name: "fra-core-01",
    region: "DE",
  });
  const countryNode = makeNode({
    id: "n-country",
    name: "nordic-01",
    region: "SE",
  });

  assert.equal(resolveNodePoint(ipNode)?.precise, true);
  assert.equal(resolveNodePoint(ipNode)?.label, "洛杉矶");
  assert.equal(resolveNodePoint(hintNode)?.label, "法兰克福");
  assert.equal(resolveNodePoint(countryNode)?.label, "瑞典");

  const { clusters, preciseCount } = buildTopologyClusters(
    [ipNode, nearbySuburb, hintNode, countryNode],
    linearProject,
  );
  assert.equal(preciseCount, 2);
  // LA + El Segundo merge into one metro cluster; Frankfurt and Sweden are separate
  assert.equal(clusters.length, 3);
  const metro = clusters.find((c) => c.nodeIds.includes("n-ip"))!;
  assert.deepEqual(metro.nodeIds, ["n-ip", "n-suburb"]);
});
