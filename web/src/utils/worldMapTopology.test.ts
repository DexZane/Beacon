import assert from "node:assert/strict";
import test from "node:test";
import type { NodeItem } from "../types/contract.ts";
import {
  buildTopologyClusters,
  computeTopologyKey,
  hydrateClustersWithLiveNodes,
  mergeScreenSpaceClusters,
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

test("mergeScreenSpaceClusters prevents overlapping pins at 100% zoom, builds stable composite IDs/labels, omits multi-country codes, and splits on zoom-in", () => {
  // Approximate Natural Earth 110m Mercator projection onto 1000x500 viewBox
  const mercatorProject: ProjectGeoFn = ([lon, lat]) => {
    const x = ((lon + 180) / 360) * 960 + 20;
    const rad = (lat * Math.PI) / 180;
    const mercY = Math.log(Math.tan(Math.PI / 4 + rad / 2));
    const y = 250 - (mercY / Math.PI) * 240;
    return [x, y];
  };

  const fleet = [
    makeNode({ id: "fra-1", name: "fra-01", region: "DE", geo_lat: 50.1109, geo_lon: 8.6821, geo_city: "Frankfurt", status: "online" }),
    makeNode({ id: "lon-1", name: "lon-01", region: "GB", geo_lat: 51.5074, geo_lon: -0.1278, geo_city: "London", status: "offline" }),
    makeNode({ id: "hk-1", name: "hk-01", region: "HK", geo_lat: 22.3193, geo_lon: 114.1694, geo_city: "Hong Kong", status: "online" }),
    makeNode({ id: "sg-1", name: "sg-01", region: "SG", geo_lat: 1.3521, geo_lon: 103.8198, geo_city: "Singapore", status: "online" }),
    makeNode({ id: "tyo-1", name: "tyo-01", region: "JP", geo_lat: 35.6762, geo_lon: 139.6503, geo_city: "Tokyo", status: "online" }),
    makeNode({ id: "lax-1", name: "lax-01", region: "US", geo_lat: 34.0522, geo_lon: -118.2437, geo_city: "Los Angeles", status: "online" }),
  ];

  const { clusters: baseClustersEn } = buildTopologyClusters(fleet, mercatorProject, "en-US");
  assert.equal(baseClustersEn.length, 6, "All 6 cities should be separate geographic topology clusters");

  // At 100% zoom on a ~600px wide map (svgFitScale = 0.6), 26 CSS px -> ~43.33 SVG units
  const minSep100 = 26 / 0.6;
  const mergedEn = mergeScreenSpaceClusters(baseClustersEn, minSep100, "en-US");
  assert.ok(mergedEn.length < baseClustersEn.length, "Nearby cities must merge at 100% zoom");

  // Every pair of rendered clusters must be >= minSep100 apart (zero overlapping hit targets)
  for (let i = 0; i < mergedEn.length; i++) {
    for (let j = i + 1; j < mergedEn.length; j++) {
      const dist = Math.hypot(mergedEn[i].x - mergedEn[j].x, mergedEn[i].y - mergedEn[j].y);
      assert.ok(
        dist >= minSep100,
        `Clusters ${mergedEn[i].id} and ${mergedEn[j].id} are too close (${dist.toFixed(2)} < ${minSep100.toFixed(2)})`,
      );
    }
  }

  // Frankfurt + London merged cluster checks
  const euCluster = mergedEn.find(
    (c) => c.nodeIds.includes("fra-1") && c.nodeIds.includes("lon-1"),
  );
  assert.ok(euCluster, "Frankfurt and London should merge at 100% zoom");
  assert.ok(euCluster.id.startsWith("merged:"), "Merged cluster must use stable merged: composite ID");
  assert.equal(euCluster.label, "Frankfurt + London");
  assert.equal(euCluster.countryCode, "", "Multi-country merge must omit countryCode");

  // Determinism: reversing input order yields identical composite IDs and coordinates
  const mergedReversed = mergeScreenSpaceClusters([...baseClustersEn].reverse(), minSep100, "en-US");
  const euReversed = mergedReversed.find((c) => c.nodeIds.includes("fra-1"));
  assert.ok(euReversed);
  assert.equal(euReversed.id, euCluster.id);
  assert.equal(euReversed.x, euCluster.x);
  assert.equal(euReversed.y, euCluster.y);

  // Hydrating merged cluster reflects live status updates (partial -> all online)
  const hydratedBefore = hydrateClustersWithLiveNodes(
    mergedEn,
    new Map(fleet.map((n) => [n.id, n])),
  );
  const euHydratedBefore = hydratedBefore.find((c) => c.id === euCluster.id)!;
  assert.equal(euHydratedBefore.onlineCount, 1);
  assert.equal(euHydratedBefore.offlineCount, 1);

  const fleetAllOnline = fleet.map((n) => ({ ...n, status: "online" as const }));
  const hydratedAfter = hydrateClustersWithLiveNodes(
    mergedEn,
    new Map(fleetAllOnline.map((n) => [n.id, n])),
  );
  const euHydratedAfter = hydratedAfter.find((c) => c.id === euCluster.id)!;
  assert.equal(euHydratedAfter.onlineCount, 2);
  assert.equal(euHydratedAfter.offlineCount, 0);

  // Large merge (>=3 regions) formats as "<First> + N regions" (en-US) / "<First> + N 区域" (zh-CN)
  const merged3En = mergeScreenSpaceClusters(baseClustersEn, 140, "en-US");
  const multi3En = merged3En.find((c) => c.nodeIds.length >= 3);
  assert.ok(multi3En);
  assert.match(multi3En.label, /\+\s+\d+\s+regions$/);

  const { clusters: baseClustersZh } = buildTopologyClusters(fleet, mercatorProject, "zh-CN");
  const merged3Zh = mergeScreenSpaceClusters(baseClustersZh, 140, "zh-CN");
  const multi3Zh = merged3Zh.find((c) => c.nodeIds.length >= 3);
  assert.ok(multi3Zh);
  assert.match(multi3Zh.label, /\+\s+\d+\s+区域$/);

  // Same-country merge preserves countryCode
  const usClusters: TopologyCluster[] = [
    { id: "US-LA-0", code: "US-LA", label: "Los Angeles", countryCode: "US", lat: 34.05, lon: -118.24, x: 200, y: 200, precise: true, nodeIds: ["u1"] },
    { id: "US-SJC-1", code: "US-SJC", label: "San Jose", countryCode: "US", lat: 37.33, lon: -121.88, x: 210, y: 205, precise: true, nodeIds: ["u2"] },
  ];
  const mergedUs = mergeScreenSpaceClusters(usClusters, 30, "en-US");
  assert.equal(mergedUs.length, 1);
  assert.equal(mergedUs[0].countryCode, "US");
  assert.equal(mergedUs[0].label, "Los Angeles + San Jose");

  // Zooming in (scale = 5 -> minSep ~ 8.67 SVG units) splits Frankfurt & London apart again
  const minSepZoomed = 26 / (5 * 0.6);
  const splitClusters = mergeScreenSpaceClusters(baseClustersEn, minSepZoomed, "en-US");
  assert.equal(splitClusters.length, 6, "All 6 cities should split apart when zoomed in");
});
