import { useMemo, useState } from "react";
import { geoMercator, geoPath } from "d3-geo";
import { Globe2 } from "lucide-react";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import worldAtlas from "world-atlas/countries-110m.json";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import type { NodeItem } from "../types/contract";

interface WorldMapCardProps {
  nodes: NodeItem[];
  onSelectNode?: (nodeId: string) => void;
}

interface GeoPoint {
  code: string;
  label: string;
  lat: number;
  lon: number;
}

// Primary ISO-2 country / region coordinates
const REGION_COORDS: Record<string, { label: string; lat: number; lon: number }> = {
  CN: { label: "中国大陆", lat: 34.5, lon: 108.9 },
  HK: { label: "中国香港", lat: 22.32, lon: 114.17 },
  TW: { label: "中国台湾", lat: 25.03, lon: 121.56 },
  MO: { label: "中国澳门", lat: 22.2, lon: 113.54 },
  JP: { label: "日本", lat: 35.68, lon: 139.69 },
  KR: { label: "韩国", lat: 37.57, lon: 126.98 },
  SG: { label: "新加坡", lat: 1.35, lon: 103.82 },
  MY: { label: "马来西亚", lat: 3.14, lon: 101.69 },
  TH: { label: "泰国", lat: 13.76, lon: 100.5 },
  VN: { label: "越南", lat: 21.03, lon: 105.85 },
  PH: { label: "菲律宾", lat: 14.6, lon: 120.98 },
  ID: { label: "印度尼西亚", lat: -6.2, lon: 106.85 },
  IN: { label: "印度", lat: 19.08, lon: 72.88 },
  AU: { label: "澳大利亚", lat: -33.87, lon: 151.21 },
  NZ: { label: "新西兰", lat: -36.85, lon: 174.76 },
  US: { label: "美国", lat: 37.34, lon: -121.89 },
  CA: { label: "加拿大", lat: 43.65, lon: -79.38 },
  MX: { label: "墨西哥", lat: 19.43, lon: -99.13 },
  BR: { label: "巴西", lat: -23.55, lon: -46.63 },
  AR: { label: "阿根廷", lat: -34.6, lon: -58.38 },
  CL: { label: "智利", lat: -33.45, lon: -70.67 },
  GB: { label: "英国", lat: 51.51, lon: -0.13 },
  UK: { label: "英国", lat: 51.51, lon: -0.13 },
  IE: { label: "爱尔兰", lat: 53.35, lon: -6.26 },
  DE: { label: "德国", lat: 50.11, lon: 8.68 },
  FR: { label: "法国", lat: 48.86, lon: 2.35 },
  NL: { label: "荷兰", lat: 52.37, lon: 4.9 },
  CH: { label: "瑞士", lat: 47.37, lon: 8.54 },
  AT: { label: "奥地利", lat: 48.21, lon: 16.37 },
  IT: { label: "意大利", lat: 45.46, lon: 9.19 },
  ES: { label: "西班牙", lat: 40.42, lon: -3.7 },
  SE: { label: "瑞典", lat: 59.33, lon: 18.07 },
  NO: { label: "挪威", lat: 59.91, lon: 10.75 },
  FI: { label: "芬兰", lat: 60.17, lon: 24.94 },
  PL: { label: "波兰", lat: 52.23, lon: 21.01 },
  RU: { label: "俄罗斯", lat: 55.76, lon: 37.62 },
  TR: { label: "土耳其", lat: 41.01, lon: 28.98 },
  AE: { label: "阿联酋", lat: 25.2, lon: 55.27 },
  ZA: { label: "南非", lat: -26.2, lon: 28.05 },
};

// Optional finer city-level hints extracted from node name/region for multi-city countries
const CITY_HINTS: Array<{ match: RegExp; point: GeoPoint }> = [
  { match: /\b(lax|los\s*angeles|sjc|san\s*jose|silicon|us-w)\b/i, point: { code: "US-W", label: "美国西岸", lat: 34.05, lon: -118.24 } },
  { match: /\b(nyc|new\s*york|ewr|iad|ashburn|us-e|miami|mia)\b/i, point: { code: "US-E", label: "美国东岸", lat: 40.71, lon: -74.01 } },
  { match: /\b(sea|seattle|ord|chicago|dfw|dallas)\b/i, point: { code: "US-C", label: "美国中部", lat: 41.88, lon: -87.63 } },
  { match: /\b(osa|osaka|kix)\b/i, point: { code: "JP-OSA", label: "日本大阪", lat: 34.69, lon: 135.5 } },
  { match: /\b(tyo|tokyo|nrt|hnd)\b/i, point: { code: "JP-TYO", label: "日本东京", lat: 35.68, lon: 139.69 } },
  { match: /\b(sha|shanghai|sh)\b/i, point: { code: "CN-SH", label: "中国上海", lat: 31.23, lon: 121.47 } },
  { match: /\b(pek|beijing|bj)\b/i, point: { code: "CN-BJ", label: "中国北京", lat: 39.9, lon: 116.41 } },
  { match: /\b(can|guangzhou|szx|shenzhen|gz)\b/i, point: { code: "CN-GD", label: "中国华南", lat: 23.13, lon: 113.26 } },
  { match: /\b(fra|frankfurt)\b/i, point: { code: "DE-FRA", label: "德国法兰克福", lat: 50.11, lon: 8.68 } },
  { match: /\b(lon|london)\b/i, point: { code: "GB-LON", label: "英国伦敦", lat: 51.51, lon: -0.13 } },
];

function resolveNodePoint(node: NodeItem): GeoPoint | null {
  const hintSource = `${node.name || ""} ${node.region || ""}`;
  for (const h of CITY_HINTS) {
    if (h.match.test(hintSource)) {
      return h.point;
    }
  }
  const raw = (node.region || "").trim().toUpperCase().slice(0, 2);
  if (raw && REGION_COORDS[raw]) {
    return { code: raw, ...REGION_COORDS[raw] };
  }
  return null;
}

const VIEW_W = 1000;
const VIEW_H = 500;

interface CountryPathItem {
  id: string;
  d: string;
}

interface RegionCluster {
  code: string;
  label: string;
  x: number;
  y: number;
  nodes: NodeItem[];
  onlineCount: number;
  offlineCount: number;
}

// Precompute Natural Earth 110m Mercator paths once at module load (excluding Antarctica id "010")
const MAP_MODEL = (() => {
  const topology = worldAtlas as unknown as Topology<{
    countries: GeometryCollection;
  }>;
  const countriesFC = feature(topology, topology.objects.countries);
  const filteredFeatures = countriesFC.features.filter(
    (f) => String(f.id) !== "010",
  );
  const collection = {
    type: "FeatureCollection" as const,
    features: filteredFeatures,
  };

  const projection = geoMercator().fitExtent(
    [
      [20, 14],
      [VIEW_W - 20, VIEW_H - 12],
    ],
    collection,
  );
  const pathGen = geoPath(projection);

  const paths: CountryPathItem[] = [];
  for (let i = 0; i < filteredFeatures.length; i++) {
    const f = filteredFeatures[i];
    const d = pathGen(f);
    if (d) {
      paths.push({ id: String(f.id ?? i), d });
    }
  }
  return { projection, paths };
})();

export function WorldMapCard({ nodes, onSelectNode }: WorldMapCardProps) {
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);

  const clusters = useMemo<RegionCluster[]>(() => {
    const map = new Map<string, { point: GeoPoint; nodes: NodeItem[] }>();
    for (const n of nodes) {
      const pt = resolveNodePoint(n);
      if (!pt) continue;
      const existing = map.get(pt.code);
      if (existing) {
        existing.nodes.push(n);
      } else {
        map.set(pt.code, { point: pt, nodes: [n] });
      }
    }

    const out: RegionCluster[] = [];
    for (const { point, nodes: list } of map.values()) {
      const projected = MAP_MODEL.projection([point.lon, point.lat]);
      if (!projected) continue;
      const onlineCount = list.filter(
        (n) => n.status === "online" || n.status === "grace" || n.status === "muted",
      ).length;
      out.push({
        code: point.code,
        label: point.label,
        x: Math.round(projected[0] * 10) / 10,
        y: Math.round(projected[1] * 10) / 10,
        nodes: list,
        onlineCount,
        offlineCount: list.length - onlineCount,
      });
    }
    return out;
  }, [nodes]);

  const activeCluster = clusters.find((c) => c.code === hoveredCode) ?? null;

  if (clusters.length === 0) return null;

  return (
    <Card className="m3-outlined-card overflow-hidden py-0">
      <CardContent className="p-0">
        {/* Compact Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Globe2 className="size-4 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">全球节点地理分布</h2>
            <Badge
              variant="outline"
              className="rounded-full font-mono-num text-[11px] text-muted-foreground"
            >
              {clusters.length} 区域 · {nodes.length} 节点
            </Badge>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-blue-500 shadow-[0_0_8px_rgba(59,130,246,0.8)]" />
              全在线
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.75)]" />
              部分离线
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.75)]" />
              全离线
            </span>
          </div>
        </div>

        {/* Cartographic SVG Viewport (Natural Earth 110m Mercator) */}
        <div className="relative overflow-hidden bg-[#f1f5f9] dark:bg-[#0c1018]">
          {/* Subtle atmospheric radial glow matching dark cartography aesthetic */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-70 dark:opacity-100"
            style={{
              background:
                "radial-gradient(ellipse 42% 52% at 24% 68%, rgba(59,130,246,0.14), transparent 72%), radial-gradient(ellipse 40% 48% at 68% 64%, rgba(139,92,246,0.10), transparent 72%)",
            }}
          />

          <svg
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            className="relative z-10 block h-[240px] w-full select-none sm:h-[300px] lg:h-[340px]"
            role="img"
            aria-label="全球节点地理分布图"
          >
            <defs>
              {/* Subtle square cartographic grid */}
              <pattern
                id="beacon-map-grid"
                width="48"
                height="48"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M 48 0 L 0 0 0 48"
                  fill="none"
                  className="stroke-slate-400/20 dark:stroke-slate-500/10"
                  strokeWidth="1"
                />
              </pattern>

              {/* Glowing halo gradients for each status */}
              <radialGradient id="beacon-halo-online">
                <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.65" />
                <stop offset="45%" stopColor="#3b82f6" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#3b82f6" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="beacon-halo-partial">
                <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.65" />
                <stop offset="45%" stopColor="#f59e0b" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
              </radialGradient>
              <radialGradient id="beacon-halo-offline">
                <stop offset="0%" stopColor="#f43f5e" stopOpacity="0.65" />
                <stop offset="45%" stopColor="#f43f5e" stopOpacity="0.22" />
                <stop offset="100%" stopColor="#f43f5e" stopOpacity="0" />
              </radialGradient>

              <filter id="beacon-dot-glow" x="-60%" y="-60%" width="220%" height="220%">
                <feGaussianBlur stdDeviation="2.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Grid overlay */}
            <rect width={VIEW_W} height={VIEW_H} fill="url(#beacon-map-grid)" />

            {/* Natural Earth 110m landmasses */}
            <g className="fill-slate-300/90 stroke-slate-100/70 dark:fill-[#434a59] dark:stroke-[#1d2330]/60">
              {MAP_MODEL.paths.map((item) => (
                <path
                  key={item.id}
                  d={item.d}
                  strokeWidth="0.6"
                  strokeLinejoin="round"
                />
              ))}
            </g>

            {/* Glowing Beacon Node Markers */}
            {clusters.map((c) => {
              const allOnline = c.offlineCount === 0;
              const allOffline = c.onlineCount === 0;
              const haloId = allOnline
                ? "beacon-halo-online"
                : allOffline
                  ? "beacon-halo-offline"
                  : "beacon-halo-partial";
              const coreColor = allOnline
                ? "#2563eb"
                : allOffline
                  ? "#e11d48"
                  : "#d97706";
              const isHovered = hoveredCode === c.code;
              const haloRadius = isHovered ? 30 : Math.min(26, 17 + c.nodes.length * 2);

              return (
                <g
                  key={c.code}
                  transform={`translate(${c.x}, ${c.y})`}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredCode(c.code)}
                  onMouseLeave={() =>
                    setHoveredCode((prev) => (prev === c.code ? null : prev))
                  }
                  onClick={() => {
                    if (c.nodes[0] && onSelectNode) {
                      onSelectNode(c.nodes[0].id);
                    }
                  }}
                >
                  {/* Soft translucent outer glow halo */}
                  <circle r={haloRadius} fill={`url(#${haloId})`} />

                  {/* Subtle breathing pulse ring for online clusters */}
                  {allOnline && (
                    <circle
                      r={isHovered ? 12 : 9}
                      fill="none"
                      stroke="#60a5fa"
                      strokeOpacity={isHovered ? 0.55 : 0.3}
                      strokeWidth="1"
                    >
                      <animate
                        attributeName="r"
                        values="6;18;6"
                        dur="3.6s"
                        repeatCount="indefinite"
                      />
                      <animate
                        attributeName="stroke-opacity"
                        values="0.45;0;0.45"
                        dur="3.6s"
                        repeatCount="indefinite"
                      />
                    </circle>
                  )}

                  {/* Bright white ring + vivid core beacon dot */}
                  <circle
                    r={isHovered ? 6 : 4.6}
                    fill="#ffffff"
                    filter="url(#beacon-dot-glow)"
                  />
                  <circle r={isHovered ? 3.8 : 2.9} fill={coreColor} />

                  {/* Region count badge on hover */}
                  {isHovered && (
                    <g transform="translate(0, -14)">
                      <rect
                        x={-28}
                        y={-12}
                        width={56}
                        height={18}
                        rx={9}
                        className="fill-slate-900/90 dark:fill-slate-950/95"
                        stroke="rgba(255,255,255,0.16)"
                        strokeWidth="0.8"
                      />
                      <text
                        y={0.5}
                        textAnchor="middle"
                        fill="#f8fafc"
                        style={{ fontSize: "10px", fontWeight: 600 }}
                      >
                        {c.code} · {c.nodes.length}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Floating Glassmorphic Hover Detail Card */}
          {activeCluster && (
            <div className="pointer-events-none absolute bottom-3 left-3 z-20 max-w-xs rounded-xl border border-border/80 bg-card/90 px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md">
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold text-foreground">
                  {activeCluster.label} ({activeCluster.code})
                </span>
                <span className="font-mono-num text-[11px] text-primary">
                  {activeCluster.onlineCount}/{activeCluster.nodes.length} 在线
                </span>
              </div>
              <div className="mt-1.5 space-y-1 text-[11px] text-muted-foreground">
                {activeCluster.nodes.slice(0, 5).map((n) => (
                  <div key={n.id} className="flex items-center justify-between gap-4">
                    <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-foreground/90">
                      <span
                        className={`size-1.5 shrink-0 rounded-full ${
                          n.status === "online"
                            ? "bg-blue-500"
                            : n.status === "offline"
                              ? "bg-rose-500"
                              : "bg-amber-400"
                        }`}
                      />
                      <span className="truncate">{n.name}</span>
                    </span>
                    <span className="shrink-0 font-mono-num text-muted-foreground">
                      CPU {Math.round(n.live?.cpu ?? 0)}%
                    </span>
                  </div>
                ))}
                {activeCluster.nodes.length > 5 && (
                  <div className="pt-0.5 text-[10px] text-muted-foreground">
                    +{activeCluster.nodes.length - 5} 台节点（点击圆点打开详情）
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
