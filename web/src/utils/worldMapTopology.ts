import type { NodeItem } from "../types/contract";

export interface GeoPoint {
  code: string;
  label: string;
  lat: number;
  lon: number;
  precise?: boolean;
}

export type NodeTopologyInput = Pick<
  NodeItem,
  "id" | "name" | "region" | "geo_lat" | "geo_lon" | "geo_city"
>;

export interface TopologyCluster {
  id: string;
  code: string;
  label: string;
  countryCode: string;
  lat: number;
  lon: number;
  x: number;
  y: number;
  precise: boolean;
  nodeIds: string[];
}

export interface HydratedCluster<T extends Pick<NodeItem, "id" | "name" | "status">>
  extends Omit<TopologyCluster, "nodeIds"> {
  nodes: T[];
  onlineCount: number;
  offlineCount: number;
}

// Primary ISO-2 country / region coordinates (fallback when IP geo & city hints are absent)
export const REGION_COORDS: Record<string, { label: string; labelEn: string; lat: number; lon: number }> = {
  CN: { label: "中国大陆", labelEn: "China", lat: 34.5, lon: 108.9 },
  HK: { label: "中国香港", labelEn: "Hong Kong", lat: 22.32, lon: 114.17 },
  TW: { label: "中国台湾", labelEn: "Taiwan", lat: 25.03, lon: 121.56 },
  MO: { label: "中国澳门", labelEn: "Macao", lat: 22.2, lon: 113.54 },
  JP: { label: "日本", labelEn: "Japan", lat: 35.68, lon: 139.69 },
  KR: { label: "韩国", labelEn: "South Korea", lat: 37.57, lon: 126.98 },
  SG: { label: "新加坡", labelEn: "Singapore", lat: 1.35, lon: 103.82 },
  MY: { label: "马来西亚", labelEn: "Malaysia", lat: 3.14, lon: 101.69 },
  TH: { label: "泰国", labelEn: "Thailand", lat: 13.76, lon: 100.5 },
  VN: { label: "越南", labelEn: "Vietnam", lat: 21.03, lon: 105.85 },
  PH: { label: "菲律宾", labelEn: "Philippines", lat: 14.6, lon: 120.98 },
  ID: { label: "印度尼西亚", labelEn: "Indonesia", lat: -6.2, lon: 106.85 },
  IN: { label: "印度", labelEn: "India", lat: 19.08, lon: 72.88 },
  AU: { label: "澳大利亚", labelEn: "Australia", lat: -33.87, lon: 151.21 },
  NZ: { label: "新西兰", labelEn: "New Zealand", lat: -36.85, lon: 174.76 },
  US: { label: "美国", labelEn: "United States", lat: 37.34, lon: -121.89 },
  CA: { label: "加拿大", labelEn: "Canada", lat: 43.65, lon: -79.38 },
  MX: { label: "墨西哥", labelEn: "Mexico", lat: 19.43, lon: -99.13 },
  BR: { label: "巴西", labelEn: "Brazil", lat: -23.55, lon: -46.63 },
  AR: { label: "阿根廷", labelEn: "Argentina", lat: -34.6, lon: -58.38 },
  CL: { label: "智利", labelEn: "Chile", lat: -33.45, lon: -70.67 },
  GB: { label: "英国", labelEn: "United Kingdom", lat: 51.51, lon: -0.13 },
  UK: { label: "英国", labelEn: "United Kingdom", lat: 51.51, lon: -0.13 },
  IE: { label: "爱尔兰", labelEn: "Ireland", lat: 53.35, lon: -6.26 },
  DE: { label: "德国", labelEn: "Germany", lat: 50.11, lon: 8.68 },
  FR: { label: "法国", labelEn: "France", lat: 48.86, lon: 2.35 },
  NL: { label: "荷兰", labelEn: "Netherlands", lat: 52.37, lon: 4.9 },
  CH: { label: "瑞士", labelEn: "Switzerland", lat: 47.37, lon: 8.54 },
  AT: { label: "奥地利", labelEn: "Austria", lat: 48.21, lon: 16.37 },
  IT: { label: "意大利", labelEn: "Italy", lat: 45.46, lon: 9.19 },
  ES: { label: "西班牙", labelEn: "Spain", lat: 40.42, lon: -3.7 },
  SE: { label: "瑞典", labelEn: "Sweden", lat: 59.33, lon: 18.07 },
  NO: { label: "挪威", labelEn: "Norway", lat: 59.91, lon: 10.75 },
  FI: { label: "芬兰", labelEn: "Finland", lat: 60.17, lon: 24.94 },
  PL: { label: "波兰", labelEn: "Poland", lat: 52.23, lon: 21.01 },
  RU: { label: "俄罗斯", labelEn: "Russia", lat: 55.76, lon: 37.62 },
  TR: { label: "土耳其", labelEn: "Turkey", lat: 41.01, lon: 28.98 },
  AE: { label: "阿联酋", labelEn: "UAE", lat: 25.2, lon: 55.27 },
  ZA: { label: "南非", labelEn: "South Africa", lat: -26.2, lon: 28.05 },
};

// Common datacenter city display labels (localized for Chinese UI)
export const CITY_ZH_LABELS: Record<string, string> = {
  "los angeles": "洛杉矶",
  "san jose": "圣何塞",
  "santa clara": "圣克拉拉",
  "san francisco": "旧金山",
  "fremont": "弗里蒙特",
  "seattle": "西雅图",
  "dallas": "达拉斯",
  "chicago": "芝加哥",
  "new york": "纽约",
  "newark": "纽瓦克",
  "ashburn": "阿什本",
  "miami": "迈阿密",
  "atlanta": "亚特兰大",
  "phoenix": "凤凰城",
  "las vegas": "拉斯维加斯",
  "tokyo": "东京",
  "osaka": "大阪",
  "hong kong": "香港",
  "singapore": "新加坡",
  "taipei": "台北",
  "seoul": "首尔",
  "frankfurt": "法兰克福",
  "amsterdam": "阿姆斯特丹",
  "london": "伦敦",
  "paris": "巴黎",
  "zurich": "苏黎世",
  "sydney": "悉尼",
  "melbourne": "墨尔本",
  "toronto": "多伦多",
  "vancouver": "温哥华",
  "shanghai": "上海",
  "beijing": "北京",
  "guangzhou": "广州",
  "shenzhen": "深圳",
  "hangzhou": "杭州",
  "chengdu": "成都",
  "nuremberg": "纽伦堡",
  "falkenstein": "法尔肯施泰因",
  "helsinki": "赫尔辛基",
  "stockholm": "斯德哥尔摩",
  "moscow": "莫斯科",
  "dubai": "迪拜",
};

// Fallback city-level hints extracted from node name/region when IP coordinates are not yet available
export const CITY_HINTS: Array<{ match: RegExp; point: GeoPoint & { labelEn: string } }> = [
  { match: /(\b(lax|la|los\s*angeles)\b|洛杉矶)/i, point: { code: "US-LA", label: "洛杉矶", labelEn: "Los Angeles", lat: 34.0522, lon: -118.2437 } },
  { match: /(\b(sjc|san\s*jose|silicon|fremont|sfo|san\s*francisco)\b|圣何塞|硅谷|旧金山)/i, point: { code: "US-SJC", label: "圣何塞", labelEn: "San Jose", lat: 37.3382, lon: -121.8863 } },
  { match: /(\b(sea|seattle)\b|西雅图)/i, point: { code: "US-SEA", label: "西雅图", labelEn: "Seattle", lat: 47.6062, lon: -122.3321 } },
  { match: /(\b(dfw|dallas)\b|达拉斯)/i, point: { code: "US-DFW", label: "达拉斯", labelEn: "Dallas", lat: 32.7767, lon: -96.797 } },
  { match: /(\b(ord|chicago)\b|芝加哥)/i, point: { code: "US-ORD", label: "芝加哥", labelEn: "Chicago", lat: 41.8781, lon: -87.6298 } },
  { match: /(\b(nyc|new\s*york|ewr|newark)\b|纽约)/i, point: { code: "US-NYC", label: "纽约", labelEn: "New York", lat: 40.7128, lon: -74.006 } },
  { match: /(\b(iad|ashburn|us-e)\b|阿什本|美东)/i, point: { code: "US-IAD", label: "阿什本", labelEn: "Ashburn", lat: 39.0438, lon: -77.4874 } },
  { match: /(\b(mia|miami)\b|迈阿密)/i, point: { code: "US-MIA", label: "迈阿密", labelEn: "Miami", lat: 25.7617, lon: -80.1918 } },
  { match: /(\b(us-w)\b|美西)/i, point: { code: "US-W", label: "美国西岸", labelEn: "US West", lat: 34.0522, lon: -118.2437 } },
  { match: /(\b(osa|osaka|kix)\b|大阪)/i, point: { code: "JP-OSA", label: "大阪", labelEn: "Osaka", lat: 34.6937, lon: 135.5023 } },
  { match: /(\b(tyo|tokyo|nrt|hnd)\b|东京)/i, point: { code: "JP-TYO", label: "东京", labelEn: "Tokyo", lat: 35.6762, lon: 139.6503 } },
  { match: /(\b(hkg|hong\s*kong)\b|香港)/i, point: { code: "HK", label: "香港", labelEn: "Hong Kong", lat: 22.3193, lon: 114.1694 } },
  { match: /(\b(sin|sgp|singapore)\b|新加坡)/i, point: { code: "SG", label: "新加坡", labelEn: "Singapore", lat: 1.3521, lon: 103.8198 } },
  { match: /(\b(tpe|taipei)\b|台北)/i, point: { code: "TW-TPE", label: "台北", labelEn: "Taipei", lat: 25.033, lon: 121.5654 } },
  { match: /(\b(icn|sel|seoul)\b|首尔)/i, point: { code: "KR-SEL", label: "首尔", labelEn: "Seoul", lat: 37.5665, lon: 126.978 } },
  { match: /(\b(sha|shanghai)\b|上海)/i, point: { code: "CN-SH", label: "上海", labelEn: "Shanghai", lat: 31.2304, lon: 121.4737 } },
  { match: /(\b(pek|beijing)\b|北京)/i, point: { code: "CN-BJ", label: "北京", labelEn: "Beijing", lat: 39.9042, lon: 116.4074 } },
  { match: /(\b(can|guangzhou|szx|shenzhen)\b|广州|深圳)/i, point: { code: "CN-GD", label: "广深", labelEn: "Guangzhou", lat: 23.1291, lon: 113.2644 } },
  { match: /(\b(fra|frankfurt)\b|法兰克福)/i, point: { code: "DE-FRA", label: "法兰克福", labelEn: "Frankfurt", lat: 50.1109, lon: 8.6821 } },
  { match: /(\b(ams|amsterdam)\b|阿姆斯特丹)/i, point: { code: "NL-AMS", label: "阿姆斯特丹", labelEn: "Amsterdam", lat: 52.3676, lon: 4.9041 } },
  { match: /(\b(lon|lhr|london)\b|伦敦)/i, point: { code: "GB-LON", label: "伦敦", labelEn: "London", lat: 51.5074, lon: -0.1278 } },
  { match: /(\b(cdg|paris)\b|巴黎)/i, point: { code: "FR-PAR", label: "巴黎", labelEn: "Paris", lat: 48.8566, lon: 2.3522 } },
  { match: /(\b(syd|sydney)\b|悉尼)/i, point: { code: "AU-SYD", label: "悉尼", labelEn: "Sydney", lat: -33.8688, lon: 151.2093 } },
];

// Merge markers within ~0.55 deg (~55km) so nearby suburbs in the same metro (e.g. LA / El Segundo / Pasadena) share one cluster
export const CLUSTER_DEG_THRESHOLD = 0.55;

export function formatCityLabel(
  city: string,
  countryCode: string,
  locale: "zh-CN" | "en-US" = "zh-CN",
): string {
  const cleanCity = city.trim();
  if (cleanCity) {
    if (locale === "en-US") {
      return cleanCity;
    }
    const zh = CITY_ZH_LABELS[cleanCity.toLowerCase()];
    if (zh) return zh;
    return cleanCity;
  }
  if (countryCode && REGION_COORDS[countryCode]) {
    return locale === "en-US"
      ? REGION_COORDS[countryCode].labelEn
      : REGION_COORDS[countryCode].label;
  }
  return countryCode || (locale === "en-US" ? "Unknown region" : "未知区域");
}

export function hasValidGeoCoords(node: Pick<NodeTopologyInput, "geo_lat" | "geo_lon">): boolean {
  const lat = node.geo_lat;
  const lon = node.geo_lon;
  if (typeof lat !== "number" || typeof lon !== "number") return false;
  if (lat === 0 && lon === 0) return false;
  return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

export function resolveNodePoint(
  node: NodeTopologyInput,
  locale: "zh-CN" | "en-US" = "zh-CN",
): GeoPoint | null {
  const countryCode = (node.region || "").trim().toUpperCase().slice(0, 2);

  // 1. Highest priority: exact IP geolocation coordinates reported by agent or enriched by server
  if (hasValidGeoCoords(node)) {
    const city = (node.geo_city || "").trim();
    const label = formatCityLabel(city, countryCode, locale);
    const shortCode = city
      ? `${countryCode || "IP"}-${city.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6)}`
      : countryCode || "GEO";
    return {
      code: shortCode,
      label,
      lat: node.geo_lat!,
      lon: node.geo_lon!,
      precise: true,
    };
  }

  // 2. Fallback: city hint from node name or region string
  const hintSource = `${node.name || ""} ${node.region || ""}`;
  for (const h of CITY_HINTS) {
    if (h.match.test(hintSource)) {
      return {
        code: h.point.code,
        label: locale === "en-US" ? h.point.labelEn : h.point.label,
        lat: h.point.lat,
        lon: h.point.lon,
      };
    }
  }

  // 3. Fallback: ISO-2 country centroid
  if (countryCode && REGION_COORDS[countryCode]) {
    const entry = REGION_COORDS[countryCode];
    return {
      code: countryCode,
      label: locale === "en-US" ? entry.labelEn : entry.label,
      lat: entry.lat,
      lon: entry.lon,
    };
  }
  return null;
}

/**
 * Computes a deterministic key covering only node identity and geolocation fields.
 * Live telemetry changes (CPU, RAM, status, bandwidth, last_seen_at) produce the
 * exact same key so topology clustering and Mercator projection can be skipped.
 */
export function computeTopologyKey(nodes: readonly NodeTopologyInput[]): string {
  if (nodes.length === 0) return "";
  let out = "";
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (i > 0) out += "\u001e";
    out += `${n.id}\u001f${n.name}\u001f${n.region}\u001f${n.geo_lat ?? ""}\u001f${n.geo_lon ?? ""}\u001f${n.geo_city ?? ""}`;
  }
  return out;
}

export type ProjectGeoFn = (coords: [number, number]) => [number, number] | null;

export function buildTopologyClusters(
  nodes: readonly NodeTopologyInput[],
  project: ProjectGeoFn,
  locale: "zh-CN" | "en-US" = "zh-CN",
): { clusters: TopologyCluster[]; preciseCount: number } {
  interface Bucket {
    id: string;
    code: string;
    label: string;
    countryCode: string;
    latSum: number;
    lonSum: number;
    precise: boolean;
    nodeIds: string[];
  }

  const buckets: Bucket[] = [];
  let preciseNodes = 0;

  for (const n of nodes) {
    const pt = resolveNodePoint(n, locale);
    if (!pt) continue;
    if (pt.precise) preciseNodes++;
    const cc = (n.region || "").trim().toUpperCase().slice(0, 2);

    // Find an existing bucket with the same code/label or within metro proximity
    const match = buckets.find((b) => {
      if (b.code === pt.code || (b.label === pt.label && b.countryCode === cc)) {
        return true;
      }
      const avgLat = b.latSum / b.nodeIds.length;
      const avgLon = b.lonSum / b.nodeIds.length;
      return (
        Math.abs(avgLat - pt.lat) <= CLUSTER_DEG_THRESHOLD &&
        Math.abs(avgLon - pt.lon) <= CLUSTER_DEG_THRESHOLD
      );
    });

    if (match) {
      match.nodeIds.push(n.id);
      match.latSum += pt.lat;
      match.lonSum += pt.lon;
      if (pt.precise) match.precise = true;
    } else {
      buckets.push({
        id: `${pt.code}-${buckets.length}`,
        code: pt.code,
        label: pt.label,
        countryCode: cc,
        latSum: pt.lat,
        lonSum: pt.lon,
        precise: !!pt.precise,
        nodeIds: [n.id],
      });
    }
  }

  const out: TopologyCluster[] = [];
  for (const b of buckets) {
    const lat = b.latSum / b.nodeIds.length;
    const lon = b.lonSum / b.nodeIds.length;
    const projected = project([lon, lat]);
    if (!projected) continue;

    out.push({
      id: b.id,
      code: b.code,
      label: b.label,
      countryCode: b.countryCode,
      lat,
      lon,
      x: Math.round(projected[0] * 10) / 10,
      y: Math.round(projected[1] * 10) / 10,
      precise: b.precise,
      nodeIds: b.nodeIds,
    });
  }

  return { clusters: out, preciseCount: preciseNodes };
}

function buildMergedClusterLabel(
  members: readonly TopologyCluster[],
  locale: "zh-CN" | "en-US",
): string {
  const ordered = [...members].sort((a, b) => {
    if (b.nodeIds.length !== a.nodeIds.length) {
      return b.nodeIds.length - a.nodeIds.length;
    }
    const labelCmp = a.label.localeCompare(b.label);
    if (labelCmp !== 0) return labelCmp;
    return a.id.localeCompare(b.id);
  });

  const uniqueLabels: string[] = [];
  for (const m of ordered) {
    const clean = m.label.trim();
    if (clean && !uniqueLabels.includes(clean)) {
      uniqueLabels.push(clean);
    }
  }

  if (uniqueLabels.length === 0) {
    return locale === "en-US" ? "Merged region" : "合并区域";
  }
  if (uniqueLabels.length === 1) {
    return uniqueLabels[0];
  }
  if (uniqueLabels.length === 2) {
    return `${uniqueLabels[0]} + ${uniqueLabels[1]}`;
  }
  const restCount = uniqueLabels.length - 1;
  return locale === "en-US"
    ? `${uniqueLabels[0]} + ${restCount} regions`
    : `${uniqueLabels[0]} + ${restCount} 区域`;
}

/**
 * Deterministically merges TopologyClusters whose projected SVG centers sit closer
 * than `minSeparationSvg`, ensuring non-overlapping interactive hit targets
 * (WCAG 2.2 SC 2.5.8 Target Size Minimum) at any zoom level.
 */
export function mergeScreenSpaceClusters(
  clusters: readonly TopologyCluster[],
  minSeparationSvg: number,
  locale: "zh-CN" | "en-US" = "zh-CN",
): TopologyCluster[] {
  if (clusters.length <= 1 || !Number.isFinite(minSeparationSvg) || minSeparationSvg <= 0) {
    return clusters.slice();
  }

  interface WorkingCluster {
    members: TopologyCluster[];
    sortedIdsKey: string;
    x: number;
    y: number;
    lat: number;
    lon: number;
    weight: number;
  }

  const working: WorkingCluster[] = clusters.map((c) => ({
    members: [c],
    sortedIdsKey: c.id,
    x: c.x,
    y: c.y,
    lat: c.lat,
    lon: c.lon,
    weight: Math.max(1, c.nodeIds.length),
  }));

  while (working.length > 1) {
    let bestI = -1;
    let bestJ = -1;
    let bestDist = minSeparationSvg;

    for (let i = 0; i < working.length; i++) {
      const a = working[i];
      for (let j = i + 1; j < working.length; j++) {
        const b = working[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < minSeparationSvg) {
          const isCloser = dist < bestDist - 1e-9;
          const isTie = Math.abs(dist - bestDist) <= 1e-9;
          if (
            bestI === -1 ||
            isCloser ||
            (isTie &&
              `${a.sortedIdsKey}+${b.sortedIdsKey}` <
                `${working[bestI].sortedIdsKey}+${working[bestJ].sortedIdsKey}`)
          ) {
            bestDist = dist;
            bestI = i;
            bestJ = j;
          }
        }
      }
    }

    if (bestI === -1 || bestJ === -1) break;

    const a = working[bestI];
    const b = working[bestJ];
    const totalWeight = a.weight + b.weight;
    const members = [...a.members, ...b.members];
    const sortedIds = members.map((m) => m.id).sort();

    working[bestI] = {
      members,
      sortedIdsKey: sortedIds.join("+"),
      x: Math.round(((a.x * a.weight + b.x * b.weight) / totalWeight) * 10) / 10,
      y: Math.round(((a.y * a.weight + b.y * b.weight) / totalWeight) * 10) / 10,
      lat: (a.lat * a.weight + b.lat * b.weight) / totalWeight,
      lon: (a.lon * a.weight + b.lon * b.weight) / totalWeight,
      weight: totalWeight,
    };
    working.splice(bestJ, 1);
  }

  return working.map((w) => {
    if (w.members.length === 1) {
      return w.members[0];
    }

    const sortedMembers = [...w.members].sort((a, b) => a.id.localeCompare(b.id));
    const sortedIds = sortedMembers.map((m) => m.id);
    const countryCodes = new Set<string>();
    const nodeIds: string[] = [];
    let precise = false;
    for (const m of sortedMembers) {
      if (m.countryCode) countryCodes.add(m.countryCode);
      for (const nid of m.nodeIds) nodeIds.push(nid);
      if (m.precise) precise = true;
    }

    return {
      id: `merged:${sortedIds.join("+")}`,
      code: sortedMembers.map((m) => m.code).join("+"),
      label: buildMergedClusterLabel(sortedMembers, locale),
      countryCode: countryCodes.size === 1 ? Array.from(countryCodes)[0] : "",
      lat: w.lat,
      lon: w.lon,
      x: w.x,
      y: w.y,
      precise,
      nodeIds,
    };
  });
}

function isNodeOnlineStatus(status: NodeItem["status"]): boolean {
  return status === "online" || status === "grace" || status === "muted";
}

export function hydrateClustersWithLiveNodes<T extends Pick<NodeItem, "id" | "name" | "status">>(
  topologyClusters: readonly TopologyCluster[],
  nodesById: ReadonlyMap<string, T>,
): HydratedCluster<T>[] {
  const out: HydratedCluster<T>[] = [];
  for (const c of topologyClusters) {
    const liveNodes: T[] = [];
    for (const id of c.nodeIds) {
      const node = nodesById.get(id);
      if (node) liveNodes.push(node);
    }
    if (liveNodes.length === 0) continue;

    // Sort nodes inside a cluster: online first, then by name
    liveNodes.sort((a, b) => {
      const aOn = isNodeOnlineStatus(a.status) ? 0 : 1;
      const bOn = isNodeOnlineStatus(b.status) ? 0 : 1;
      if (aOn !== bOn) return aOn - bOn;
      return a.name.localeCompare(b.name);
    });

    let onlineCount = 0;
    for (const n of liveNodes) {
      if (isNodeOnlineStatus(n.status)) onlineCount++;
    }

    out.push({
      id: c.id,
      code: c.code,
      label: c.label,
      countryCode: c.countryCode,
      lat: c.lat,
      lon: c.lon,
      x: c.x,
      y: c.y,
      precise: c.precise,
      nodes: liveNodes,
      onlineCount,
      offlineCount: liveNodes.length - onlineCount,
    });
  }
  return out;
}
