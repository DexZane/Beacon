import { useMemo, useState } from "react";
import { Globe2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import type { NodeItem } from "../types/contract";

interface WorldMapCardProps {
  nodes: NodeItem[];
  onSelectNode?: (nodeId: string) => void;
}

// Equirectangular projection into a 1000 x 440 SVG viewBox (lon [-180..180], lat [80..-60])
function project(lat: number, lon: number): [number, number] {
  const x = ((lon + 180) / 360) * 1000;
  const y = ((80 - lat) / 140) * 440;
  return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
}

const REGION_COORDS: Record<string, { label: string; lat: number; lon: number }> = {
  CN: { label: "中国大陆", lat: 35.8, lon: 104.2 },
  HK: { label: "中国香港", lat: 22.3, lon: 114.2 },
  TW: { label: "中国台湾", lat: 25.0, lon: 121.5 },
  MO: { label: "中国澳门", lat: 22.2, lon: 113.5 },
  JP: { label: "日本", lat: 35.7, lon: 139.7 },
  KR: { label: "韩国", lat: 37.5, lon: 127.0 },
  SG: { label: "新加坡", lat: 1.35, lon: 103.8 },
  MY: { label: "马来西亚", lat: 3.1, lon: 101.7 },
  TH: { label: "泰国", lat: 13.7, lon: 100.5 },
  VN: { label: "越南", lat: 21.0, lon: 105.8 },
  IN: { label: "印度", lat: 20.6, lon: 78.9 },
  AU: { label: "澳大利亚", lat: -33.9, lon: 151.2 },
  US: { label: "美国", lat: 37.5, lon: -118.2 },
  CA: { label: "加拿大", lat: 43.7, lon: -79.4 },
  BR: { label: "巴西", lat: -23.5, lon: -46.6 },
  GB: { label: "英国", lat: 51.5, lon: -0.1 },
  UK: { label: "英国", lat: 51.5, lon: -0.1 },
  DE: { label: "德国", lat: 50.1, lon: 8.7 },
  FR: { label: "法国", lat: 48.9, lon: 2.3 },
  NL: { label: "荷兰", lat: 52.4, lon: 4.9 },
  CH: { label: "瑞士", lat: 47.4, lon: 8.5 },
  SE: { label: "瑞典", lat: 59.3, lon: 18.1 },
  FI: { label: "芬兰", lat: 60.2, lon: 24.9 },
  PL: { label: "波兰", lat: 52.2, lon: 21.0 },
  RU: { label: "俄罗斯", lat: 55.8, lon: 37.6 },
  TR: { label: "土耳其", lat: 41.0, lon: 29.0 },
  AE: { label: "阿联酋", lat: 25.2, lon: 55.3 },
  ZA: { label: "南非", lat: -26.2, lon: 28.0 },
};

// Lightweight stylized continent silhouettes (zero external geojson dependency)
const CONTINENT_PATHS = [
  // North America
  "M 55,68 L 120,45 L 210,55 L 295,88 L 285,135 L 245,162 L 212,195 L 185,205 L 145,180 L 118,145 L 82,115 Z",
  // Greenland
  "M 318,32 L 385,28 L 408,58 L 368,85 L 325,70 Z",
  // South America
  "M 232,222 L 288,236 L 335,282 L 322,340 L 285,392 L 258,388 L 248,322 L 222,265 Z",
  // Europe
  "M 455,68 L 535,52 L 598,64 L 610,108 L 575,132 L 520,136 L 478,125 L 452,102 Z",
  // Africa
  "M 458,152 L 542,148 L 595,188 L 605,248 L 568,328 L 525,358 L 495,315 L 475,248 L 442,202 Z",
  // Asia
  "M 595,62 L 735,48 L 870,66 L 910,115 L 865,165 L 825,212 L 772,226 L 718,218 L 672,188 L 618,152 L 595,115 Z",
  // Japan / Taiwan / SEA islands
  "M 868,142 L 892,135 L 896,162 L 872,168 Z",
  "M 792,238 L 842,244 L 854,262 L 798,260 Z",
  // Australia
  "M 798,298 L 892,292 L 920,336 L 895,375 L 822,368 L 792,336 Z",
];

interface RegionCluster {
  code: string;
  label: string;
  x: number;
  y: number;
  nodes: NodeItem[];
  onlineCount: number;
  offlineCount: number;
}

export function WorldMapCard({ nodes, onSelectNode }: WorldMapCardProps) {
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);

  const clusters = useMemo<RegionCluster[]>(() => {
    const map = new Map<string, NodeItem[]>();
    for (const n of nodes) {
      const raw = (n.region || "").trim().toUpperCase().slice(0, 2);
      if (!raw || !REGION_COORDS[raw]) continue;
      const list = map.get(raw) ?? [];
      list.push(n);
      map.set(raw, list);
    }
    const out: RegionCluster[] = [];
    for (const [code, list] of map.entries()) {
      const coord = REGION_COORDS[code];
      const [x, y] = project(coord.lat, coord.lon);
      const onlineCount = list.filter((n) => n.status === "online" || n.status === "grace").length;
      out.push({
        code,
        label: coord.label,
        x,
        y,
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
    <Card className="apple-card border-0 py-4">
      <CardContent className="space-y-3 px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Globe2 className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">全球节点地理拓扑</h2>
            <Badge variant="outline" className="font-mono-num text-[11px] text-muted-foreground">
              {clusters.length} 个区域 · {nodes.length} 台节点
            </Badge>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-full bg-emerald-400" />
              全在线
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-full bg-amber-400" />
              部分离线
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-full bg-rose-400" />
              全离线
            </span>
          </div>
        </div>

        <div className="relative overflow-hidden rounded-xl border border-border-subtle bg-surface/40">
          <svg
            viewBox="0 0 1000 440"
            className="h-[220px] w-full select-none sm:h-[260px]"
            role="img"
            aria-label="全球节点地理分布图"
          >
            {/* Subtle latitude/longitude grid */}
            <g stroke="currentColor" strokeOpacity="0.06" strokeWidth="1">
              {[110, 220, 330].map((gy) => (
                <line key={gy} x1="0" y1={gy} x2="1000" y2={gy} strokeDasharray="3 5" />
              ))}
              {[200, 400, 600, 800].map((gx) => (
                <line key={gx} x1={gx} y1="0" x2={gx} y2="440" strokeDasharray="3 5" />
              ))}
            </g>

            {/* Continents */}
            <g fill="currentColor" fillOpacity="0.09" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1">
              {CONTINENT_PATHS.map((d, i) => (
                <path key={i} d={d} />
              ))}
            </g>

            {/* Subtle mesh links between active clusters */}
            {clusters.length > 1 && (
              <g stroke="currentColor" strokeOpacity="0.14" strokeWidth="1" strokeDasharray="2 4">
                {clusters.slice(1).map((c) => (
                  <line
                    key={`link-${c.code}`}
                    x1={clusters[0].x}
                    y1={clusters[0].y}
                    x2={c.x}
                    y2={c.y}
                  />
                ))}
              </g>
            )}

            {/* Node cluster markers */}
            {clusters.map((c) => {
              const allOnline = c.offlineCount === 0;
              const allOffline = c.onlineCount === 0;
              const color = allOnline ? "#34d399" : allOffline ? "#fb7185" : "#fbbf24";
              const isHovered = hoveredCode === c.code;
              return (
                <g
                  key={c.code}
                  transform={`translate(${c.x}, ${c.y})`}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredCode(c.code)}
                  onMouseLeave={() => setHoveredCode((prev) => (prev === c.code ? null : prev))}
                  onClick={() => {
                    if (c.nodes[0] && onSelectNode) {
                      onSelectNode(c.nodes[0].id);
                    }
                  }}
                >
                  <circle r={isHovered ? 16 : 12} fill={color} fillOpacity={isHovered ? 0.28 : 0.16} />
                  <circle r={isHovered ? 7 : 5.5} fill={color} stroke="#0f172a" strokeWidth="1.5" />
                  <text
                    y={-12}
                    textAnchor="middle"
                    className="fill-foreground text-[11px] font-semibold"
                    style={{ fontSize: "11px" }}
                  >
                    {c.code} ({c.nodes.length})
                  </text>
                </g>
              );
            })}
          </svg>

          {activeCluster && (
            <div className="pointer-events-none absolute bottom-2.5 left-2.5 max-w-xs rounded-lg border border-border bg-card/95 px-3 py-2 text-xs shadow-lg backdrop-blur">
              <div className="font-semibold text-foreground">
                {activeCluster.label} ({activeCluster.code}) · {activeCluster.onlineCount}/
                {activeCluster.nodes.length} 在线
              </div>
              <div className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
                {activeCluster.nodes.slice(0, 4).map((n) => (
                  <div key={n.id} className="flex items-center justify-between gap-3">
                    <span className="truncate">{n.name}</span>
                    <span className="font-mono-num">
                      CPU {Math.round(n.live?.cpu ?? 0)}%
                    </span>
                  </div>
                ))}
                {activeCluster.nodes.length > 4 && (
                  <div>+{activeCluster.nodes.length - 4} 台节点（点击查看详情）</div>
                )}
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
