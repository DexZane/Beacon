import type { GPUStat, NodeItem, ProbeTask } from "../types/contract.ts";
import {
  computeCachedTrafficForecast,
  type TrafficForecastCache,
} from "./forecast.ts";
import { matchesSelector } from "./format.ts";

export type FleetSortMode =
  | "default"
  | "cpu"
  | "ram"
  | "traffic"
  | "exhaust"
  | "expiry"
  | "gpu_free"
  | "gpu_temp";

export interface NodeGpuSummary {
  count: number;
  usedMB: number;
  totalMB: number;
  vramPct: number;
  maxTemp: number;
}

export function summarizeNodeGPUs(gpus?: GPUStat[]): NodeGpuSummary | null {
  if (!gpus || gpus.length === 0) return null;
  let usedMB = 0;
  let totalMB = 0;
  let maxTemp = 0;
  for (const g of gpus) {
    usedMB += g.mem_used_mb;
    totalMB += g.mem_total_mb;
    if (g.temp_c > maxTemp) maxTemp = g.temp_c;
  }
  const vramPct = totalMB > 0 ? Math.round((usedMB / totalMB) * 100) : 0;
  return {
    count: gpus.length,
    usedMB,
    totalMB,
    vramPct,
    maxTemp,
  };
}

export function extractNodeGroups(nodes: readonly NodeItem[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const n of nodes) {
    if (!seen.has(n.group)) {
      seen.add(n.group);
      result.push(n.group);
    }
  }
  return result;
}

export function extractNodeTags(nodes: readonly NodeItem[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const n of nodes) {
    for (const tag of n.tags) {
      if (!seen.has(tag)) {
        seen.add(tag);
        result.push(tag);
      }
    }
  }
  return result;
}

export function computeUniqueGroupsKey(nodes: readonly NodeItem[]): string {
  return JSON.stringify(extractNodeGroups(nodes));
}

export function computeUniqueTagsKey(nodes: readonly NodeItem[]): string {
  return JSON.stringify(extractNodeTags(nodes));
}

export function parseUniqueListKey(key: string): string[] {
  return JSON.parse(key) as string[];
}

export function filterNodesByQuery<
  T extends Pick<NodeItem, "name" | "group" | "region" | "ipv4" | "tags">,
>(
  nodes: readonly T[],
  normalizedQuery: string,
): T[] {
  if (!normalizedQuery) return nodes as T[];
  return nodes.filter(
    (n) =>
      n.name.toLowerCase().includes(normalizedQuery) ||
      n.group.toLowerCase().includes(normalizedQuery) ||
      n.region.toLowerCase().includes(normalizedQuery) ||
      (n.ipv4 ?? "").toLowerCase().includes(normalizedQuery) ||
      n.tags.some((t) => t.toLowerCase().includes(normalizedQuery)),
  );
}

export function computeProbeMatchNodesKey(
  nodes: readonly Pick<
    NodeItem,
    "id" | "group" | "tags" | "synced_version" | "config_version"
  >[],
): string {
  let out = "";
  for (const n of nodes) {
    out += `${n.id}\x1f${n.group}\x1f${n.tags.join("\x1d")}\x1f${n.synced_version}\x1f${n.config_version}\x1e`;
  }
  return out;
}

export function computeProbeMatchStats(
  probes: readonly ProbeTask[],
  nodes: readonly Pick<
    NodeItem,
    "group" | "tags" | "synced_version" | "config_version"
  >[],
): Map<string, { matchedCount: number; syncedCount: number }> {
  const map = new Map<string, { matchedCount: number; syncedCount: number }>();
  for (const p of probes) {
    let matchedCount = 0;
    let syncedCount = 0;
    for (const n of nodes) {
      if (matchesSelector(n, p.selector)) {
        matchedCount++;
        if (n.synced_version >= n.config_version) syncedCount++;
      }
    }
    map.set(p.id, { matchedCount, syncedCount });
  }
  return map;
}

export function computeActiveProbeMatchedNodes<
  T extends Pick<NodeItem, "group" | "tags">,
>(activeProbe: ProbeTask | null, nodes: readonly T[]): T[] {
  if (!activeProbe) return [];
  return nodes.filter((n) => matchesSelector(n, activeProbe.selector));
}

export function sortFleetNodes(
  list: readonly NodeItem[],
  fleetSort: FleetSortMode,
  nowMs: number,
  forecastCache?: TrafficForecastCache,
): NodeItem[] {
  if (fleetSort === "default") return list as NodeItem[];

  if (fleetSort === "exhaust") {
    const scores = new Map<string, number>();
    for (const n of list) {
      if (n.traffic_limit <= 0) {
        scores.set(n.id, Number.MAX_SAFE_INTEGER);
      } else {
        const fc = computeCachedTrafficForecast(n, nowMs, forecastCache);
        scores.set(
          n.id,
          fc.daysUntilExhausted >= 0
            ? fc.daysUntilExhausted
            : Number.MAX_SAFE_INTEGER - 1,
        );
      }
    }
    return [...list].sort(
      (a, b) =>
        (scores.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
        (scores.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    );
  }

  if (fleetSort === "gpu_free") {
    const scores = new Map<string, number>();
    for (const n of list) {
      const g = summarizeNodeGPUs(n.live.gpus);
      scores.set(n.id, g ? g.totalMB - g.usedMB : -1);
    }
    return [...list].sort(
      (a, b) => (scores.get(b.id) ?? -1) - (scores.get(a.id) ?? -1),
    );
  }

  if (fleetSort === "gpu_temp") {
    const scores = new Map<string, number>();
    for (const n of list) {
      const g = summarizeNodeGPUs(n.live.gpus);
      scores.set(n.id, g ? g.maxTemp : -1);
    }
    return [...list].sort(
      (a, b) => (scores.get(b.id) ?? -1) - (scores.get(a.id) ?? -1),
    );
  }

  return [...list].sort((a, b) => {
    if (fleetSort === "cpu") return b.live.cpu - a.live.cpu;
    if (fleetSort === "ram") {
      const ra = a.mem_total > 0 ? a.live.ram_used / a.mem_total : 0;
      const rb = b.mem_total > 0 ? b.live.ram_used / b.mem_total : 0;
      return rb - ra;
    }
    if (fleetSort === "traffic") {
      return (
        ((b.period_in ?? 0) + (b.period_out ?? 0)) -
        ((a.period_in ?? 0) + (a.period_out ?? 0))
      );
    }
    if (fleetSort === "expiry") {
      const ea = a.expired_at || Number.MAX_SAFE_INTEGER;
      const eb = b.expired_at || Number.MAX_SAFE_INTEGER;
      return ea - eb;
    }
    return 0;
  });
}
