import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { geoMercator, geoPath } from "d3-geo";
import {
  ChevronRight,
  Globe2,
  MapPin,
  Pause,
  Play,
  X,
} from "lucide-react";
import { feature } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import worldAtlas from "world-atlas/countries-110m.json";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { useI18n } from "../i18n";
import type { NodeItem } from "../types/contract";
import {
  clampMapTransform,
  getMapPanAvailability,
  panMapTransform,
  zoomMapTransform,
  type MapViewTransform,
} from "../utils/viewportNavigation";
import { ViewportNavigationControls } from "./ViewportNavigationControls";

interface WorldMapCardProps {
  nodes: NodeItem[];
  onSelectNode?: (nodeId: string) => void;
  highlightedNodeId?: string | null;
  flyToNodeId?: string | null;
  onHoverClusterNodes?: (nodeIds: string[] | null) => void;
  compact?: boolean;
  headerAction?: ReactNode;
}

interface GeoPoint {
  code: string;
  label: string;
  lat: number;
  lon: number;
  precise?: boolean;
}

// Primary ISO-2 country / region coordinates (fallback when IP geo & city hints are absent)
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

// Common datacenter city display labels (localized for Chinese UI)
const CITY_ZH_LABELS: Record<string, string> = {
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
const CITY_HINTS: Array<{ match: RegExp; point: GeoPoint }> = [
  { match: /(\b(lax|la|los\s*angeles)\b|洛杉矶)/i, point: { code: "US-LA", label: "洛杉矶", lat: 34.0522, lon: -118.2437 } },
  { match: /(\b(sjc|san\s*jose|silicon|fremont|sfo|san\s*francisco)\b|圣何塞|硅谷|旧金山)/i, point: { code: "US-SJC", label: "圣何塞", lat: 37.3382, lon: -121.8863 } },
  { match: /(\b(sea|seattle)\b|西雅图)/i, point: { code: "US-SEA", label: "西雅图", lat: 47.6062, lon: -122.3321 } },
  { match: /(\b(dfw|dallas)\b|达拉斯)/i, point: { code: "US-DFW", label: "达拉斯", lat: 32.7767, lon: -96.797 } },
  { match: /(\b(ord|chicago)\b|芝加哥)/i, point: { code: "US-ORD", label: "芝加哥", lat: 41.8781, lon: -87.6298 } },
  { match: /(\b(nyc|new\s*york|ewr|newark)\b|纽约)/i, point: { code: "US-NYC", label: "纽约", lat: 40.7128, lon: -74.006 } },
  { match: /(\b(iad|ashburn|us-e)\b|阿什本|美东)/i, point: { code: "US-IAD", label: "阿什本", lat: 39.0438, lon: -77.4874 } },
  { match: /(\b(mia|miami)\b|迈阿密)/i, point: { code: "US-MIA", label: "迈阿密", lat: 25.7617, lon: -80.1918 } },
  { match: /(\b(us-w)\b|美西)/i, point: { code: "US-W", label: "美国西岸", lat: 34.0522, lon: -118.2437 } },
  { match: /(\b(osa|osaka|kix)\b|大阪)/i, point: { code: "JP-OSA", label: "大阪", lat: 34.6937, lon: 135.5023 } },
  { match: /(\b(tyo|tokyo|nrt|hnd)\b|东京)/i, point: { code: "JP-TYO", label: "东京", lat: 35.6762, lon: 139.6503 } },
  { match: /(\b(hkg|hong\s*kong)\b|香港)/i, point: { code: "HK", label: "香港", lat: 22.3193, lon: 114.1694 } },
  { match: /(\b(sin|sgp|singapore)\b|新加坡)/i, point: { code: "SG", label: "新加坡", lat: 1.3521, lon: 103.8198 } },
  { match: /(\b(tpe|taipei)\b|台北)/i, point: { code: "TW-TPE", label: "台北", lat: 25.033, lon: 121.5654 } },
  { match: /(\b(icn|sel|seoul)\b|首尔)/i, point: { code: "KR-SEL", label: "首尔", lat: 37.5665, lon: 126.978 } },
  { match: /(\b(sha|shanghai)\b|上海)/i, point: { code: "CN-SH", label: "上海", lat: 31.2304, lon: 121.4737 } },
  { match: /(\b(pek|beijing)\b|北京)/i, point: { code: "CN-BJ", label: "北京", lat: 39.9042, lon: 116.4074 } },
  { match: /(\b(can|guangzhou|szx|shenzhen)\b|广州|深圳)/i, point: { code: "CN-GD", label: "广深", lat: 23.1291, lon: 113.2644 } },
  { match: /(\b(fra|frankfurt)\b|法兰克福)/i, point: { code: "DE-FRA", label: "法兰克福", lat: 50.1109, lon: 8.6821 } },
  { match: /(\b(ams|amsterdam)\b|阿姆斯特丹)/i, point: { code: "NL-AMS", label: "阿姆斯特丹", lat: 52.3676, lon: 4.9041 } },
  { match: /(\b(lon|lhr|london)\b|伦敦)/i, point: { code: "GB-LON", label: "伦敦", lat: 51.5074, lon: -0.1278 } },
  { match: /(\b(cdg|paris)\b|巴黎)/i, point: { code: "FR-PAR", label: "巴黎", lat: 48.8566, lon: 2.3522 } },
  { match: /(\b(syd|sydney)\b|悉尼)/i, point: { code: "AU-SYD", label: "悉尼", lat: -33.8688, lon: 151.2093 } },
];

function formatCityLabel(city: string, countryCode: string): string {
  const cleanCity = city.trim();
  if (cleanCity) {
    const zh = CITY_ZH_LABELS[cleanCity.toLowerCase()];
    if (zh) return zh;
    return cleanCity;
  }
  if (countryCode && REGION_COORDS[countryCode]) {
    return REGION_COORDS[countryCode].label;
  }
  return countryCode || "未知区域";
}

function hasValidGeoCoords(node: NodeItem): boolean {
  const lat = node.geo_lat;
  const lon = node.geo_lon;
  if (typeof lat !== "number" || typeof lon !== "number") return false;
  if (lat === 0 && lon === 0) return false;
  return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

function resolveNodePoint(node: NodeItem): GeoPoint | null {
  const countryCode = (node.region || "").trim().toUpperCase().slice(0, 2);

  // 1. Highest priority: exact IP geolocation coordinates reported by agent or enriched by server
  if (hasValidGeoCoords(node)) {
    const city = (node.geo_city || "").trim();
    const label = formatCityLabel(city, countryCode);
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
      return h.point;
    }
  }

  // 3. Fallback: ISO-2 country centroid
  if (countryCode && REGION_COORDS[countryCode]) {
    return { code: countryCode, ...REGION_COORDS[countryCode] };
  }
  return null;
}

const VIEW_W = 1000;
const VIEW_H = 500;
const MIN_SCALE = 1;
const MAX_SCALE = 8;
const MAP_BOUNDS = {
  width: VIEW_W,
  height: VIEW_H,
  minScale: MIN_SCALE,
  maxScale: MAX_SCALE,
};
// Merge markers within ~0.55 deg (~55km) so nearby suburbs in the same metro (e.g. LA / El Segundo / Pasadena) share one cluster
const CLUSTER_DEG_THRESHOLD = 0.55;

type ViewTransform = MapViewTransform;

function clampTransform(scale: number, tx: number, ty: number): ViewTransform {
  return clampMapTransform(scale, tx, ty, MAP_BOUNDS);
}

interface CountryPathItem {
  id: string;
  d: string;
}

interface RegionCluster {
  id: string;
  code: string;
  label: string;
  countryCode: string;
  lat: number;
  lon: number;
  x: number;
  y: number;
  precise: boolean;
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

const WorldMapLandmasses = memo(function WorldMapLandmasses({
  strokeWidth,
}: {
  strokeWidth: number;
}) {
  return (
    <g className="fill-slate-300/90 stroke-slate-100/70 dark:fill-[#434a59] dark:stroke-[#1d2330]/60">
      {MAP_MODEL.paths.map((item) => (
        <path
          key={item.id}
          d={item.d}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
        />
      ))}
    </g>
  );
});

export const WorldMapCard = memo(function WorldMapCard({
  nodes,
  onSelectNode,
  highlightedNodeId = null,
  flyToNodeId = null,
  onHoverClusterNodes,
  compact = false,
  headerAction,
}: WorldMapCardProps) {
  const { t, locale } = useI18n();
  const mapTitleId = useId();
  const mapInstructionsId = useId();
  const prefersReducedMotion = useReducedMotion();
  const [animationsPaused, setAnimationsPaused] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  const [transform, setTransform] = useState<ViewTransform>({ scale: 1, tx: 0, ty: 0 });
  const [liveStatus, setLiveStatus] = useState("");
  const [svgFitScale, setSvgFitScale] = useState(0.5);
  const [dragging, setDragging] = useState(false);
  const shouldAnimatePulses = !prefersReducedMotion && !animationsPaused;

  const transformRef = useRef(transform);
  transformRef.current = transform;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startTx: number;
    startTy: number;
    moved: boolean;
  } | null>(null);
  const pinchStateRef = useRef<{
    pointers: Map<number, { x: number; y: number }>;
    initialDist: number;
    initialScale: number;
    initialTx: number;
    initialTy: number;
    midSvgX: number;
    midSvgY: number;
  }>({
    pointers: new Map(),
    initialDist: 0,
    initialScale: 1,
    initialTx: 0,
    initialTy: 0,
    midSvgX: VIEW_W / 2,
    midSvgY: VIEW_H / 2,
  });
  const suppressNextClickRef = useRef(false);

  // Convert client pointer coordinates to SVG viewBox coordinates
  const clientToSvgPoint = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: VIEW_W / 2, y: VIEW_H / 2 };
    const rect = svg.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return { x: VIEW_W / 2, y: VIEW_H / 2 };
    // Account for preserveAspectRatio="xMidYMid meet"
    const scaleX = rect.width / VIEW_W;
    const scaleY = rect.height / VIEW_H;
    const fitScale = Math.min(scaleX, scaleY);
    const renderedW = VIEW_W * fitScale;
    const renderedH = VIEW_H * fitScale;
    const offsetX = (rect.width - renderedW) / 2;
    const offsetY = (rect.height - renderedH) / 2;
    return {
      x: (clientX - rect.left - offsetX) / fitScale,
      y: (clientY - rect.top - offsetY) / fitScale,
    };
  }, []);

  const zoomAt = useCallback((nextScale: number, anchorX: number, anchorY: number) => {
    setTransform((prev) => {
      const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
      const worldX = (anchorX - prev.tx) / prev.scale;
      const worldY = (anchorY - prev.ty) / prev.scale;
      const nextTx = anchorX - worldX * clampedScale;
      const nextTy = anchorY - worldY * clampedScale;
      return clampTransform(clampedScale, nextTx, nextTy);
    });
  }, []);

  const zoomByFactor = useCallback(
    (factor: number, anchorX = VIEW_W / 2, anchorY = VIEW_H / 2, announce = false) => {
      const prev = transformRef.current;
      const next = zoomMapTransform(prev, factor, anchorX, anchorY, MAP_BOUNDS);
      transformRef.current = next;
      setTransform(next);
      if (announce) {
        const zoom = String(Math.round(next.scale * 100));
        setLiveStatus(t("map.status.zoom").replace("{zoom}", zoom));
      }
    },
    [t],
  );

  const panBy = useCallback(
    (dx: number, dy: number, announce = false) => {
      const prev = transformRef.current;
      const next = panMapTransform(prev, dx, dy, MAP_BOUNDS);
      if (next.tx === prev.tx && next.ty === prev.ty) return;
      transformRef.current = next;
      setTransform(next);
      if (announce) {
        const zoom = String(Math.round(next.scale * 100));
        const key =
          dy > 0
            ? "map.status.panUp"
            : dy < 0
              ? "map.status.panDown"
              : dx > 0
                ? "map.status.panLeft"
                : "map.status.panRight";
        setLiveStatus(t(key).replace("{zoom}", zoom));
      }
    },
    [t],
  );

  const resetView = useCallback(
    (announce = false) => {
      const next = { scale: 1, tx: 0, ty: 0 };
      transformRef.current = next;
      setTransform(next);
      if (announce) {
        setLiveStatus(t("map.status.reset"));
      }
    },
    [t],
  );

  const handleSvgKeyDown = useCallback(
    (e: React.KeyboardEvent<SVGSVGElement>) => {
      if (e.target !== e.currentTarget) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      switch (e.key) {
        case "+":
        case "=":
          e.preventDefault();
          zoomByFactor(1.4, VIEW_W / 2, VIEW_H / 2, true);
          break;
        case "-":
        case "_":
          e.preventDefault();
          zoomByFactor(1 / 1.4, VIEW_W / 2, VIEW_H / 2, true);
          break;
        case "0":
          e.preventDefault();
          resetView(true);
          break;
        case "ArrowUp":
          e.preventDefault();
          panBy(0, 1, true);
          break;
        case "ArrowDown":
          e.preventDefault();
          panBy(0, -1, true);
          break;
        case "ArrowLeft":
          e.preventDefault();
          panBy(1, 0, true);
          break;
        case "ArrowRight":
          e.preventDefault();
          panBy(-1, 0, true);
          break;
        default:
          break;
      }
    },
    [panBy, resetView, zoomByFactor],
  );

  // Track rendered SVG fit scale so hit-target circles stay >= 24x24 CSS px across viewports
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const updateFitScale = () => {
      const rect = svg.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSvgFitScale(Math.min(rect.width / VIEW_W, rect.height / VIEW_H));
      }
    };
    updateFitScale();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateFitScale);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  // Attach non-passive wheel listener for smooth cursor-centered zoom
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const pt = clientToSvgPoint(e.clientX, e.clientY);
      const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
      zoomByFactor(factor, pt.x, pt.y);
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [clientToSvgPoint, zoomByFactor]);

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const pinch = pinchStateRef.current;
    pinch.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pinch.pointers.size === 2) {
      // Begin two-finger pinch zoom
      dragStateRef.current = null;
      setDragging(false);
      const pts = Array.from(pinch.pointers.values());
      const dx = pts[0].x - pts[1].x;
      const dy = pts[0].y - pts[1].y;
      pinch.initialDist = Math.hypot(dx, dy) || 1;
      pinch.initialScale = transform.scale;
      pinch.initialTx = transform.tx;
      pinch.initialTy = transform.ty;
      const mid = clientToSvgPoint((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
      pinch.midSvgX = mid.x;
      pinch.midSvgY = mid.y;
      return;
    }

    if (transform.scale <= 1.001) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startTx: transform.tx,
      startTy: transform.ty,
      moved: false,
    };
    setDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const pinch = pinchStateRef.current;
    if (pinch.pointers.has(e.pointerId)) {
      pinch.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (pinch.pointers.size === 2) {
      const pts = Array.from(pinch.pointers.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const nextScale = Math.max(
        MIN_SCALE,
        Math.min(MAX_SCALE, pinch.initialScale * (dist / pinch.initialDist)),
      );
      const worldX = (pinch.midSvgX - pinch.initialTx) / pinch.initialScale;
      const worldY = (pinch.midSvgY - pinch.initialTy) / pinch.initialScale;
      setTransform(
        clampTransform(
          nextScale,
          pinch.midSvgX - worldX * nextScale,
          pinch.midSvgY - worldY * nextScale,
        ),
      );
      suppressNextClickRef.current = true;
      return;
    }

    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const fitScale = Math.min(rect.width / VIEW_W, rect.height / VIEW_H) || 1;
    const dxClient = e.clientX - drag.startClientX;
    const dyClient = e.clientY - drag.startClientY;
    if (Math.hypot(dxClient, dyClient) > 4) {
      drag.moved = true;
      suppressNextClickRef.current = true;
    }
    const dxSvg = dxClient / fitScale;
    const dySvg = dyClient / fitScale;
    setTransform((prev) => clampTransform(prev.scale, drag.startTx + dxSvg, drag.startTy + dySvg));
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<SVGSVGElement>) => {
    pinchStateRef.current.pointers.delete(e.pointerId);
    const drag = dragStateRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      dragStateRef.current = null;
      setDragging(false);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const pt = clientToSvgPoint(e.clientX, e.clientY);
    if (transform.scale >= MAX_SCALE - 0.1) {
      resetView();
    } else {
      zoomAt(Math.min(MAX_SCALE, transform.scale * 1.8), pt.x, pt.y);
    }
  };

  const { clusters, preciseCount } = useMemo(() => {
    interface Bucket {
      id: string;
      code: string;
      label: string;
      countryCode: string;
      latSum: number;
      lonSum: number;
      precise: boolean;
      nodes: NodeItem[];
    }

    const buckets: Bucket[] = [];
    let preciseNodes = 0;

    for (const n of nodes) {
      const pt = resolveNodePoint(n);
      if (!pt) continue;
      if (pt.precise) preciseNodes++;
      const cc = (n.region || "").trim().toUpperCase().slice(0, 2);

      // Find an existing bucket with the same code/label or within metro proximity
      const match = buckets.find((b) => {
        if (b.code === pt.code || (b.label === pt.label && b.countryCode === cc)) {
          return true;
        }
        const avgLat = b.latSum / b.nodes.length;
        const avgLon = b.lonSum / b.nodes.length;
        return (
          Math.abs(avgLat - pt.lat) <= CLUSTER_DEG_THRESHOLD &&
          Math.abs(avgLon - pt.lon) <= CLUSTER_DEG_THRESHOLD
        );
      });

      if (match) {
        match.nodes.push(n);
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
          nodes: [n],
        });
      }
    }

    const out: RegionCluster[] = [];
    for (const b of buckets) {
      const lat = b.latSum / b.nodes.length;
      const lon = b.lonSum / b.nodes.length;
      const projected = MAP_MODEL.projection([lon, lat]);
      if (!projected) continue;

      // Sort nodes inside a cluster: online first, then by name
      const sortedNodes = [...b.nodes].sort((a, bNode) => {
        const aOn = a.status === "online" || a.status === "grace" || a.status === "muted" ? 0 : 1;
        const bOn = bNode.status === "online" || bNode.status === "grace" || bNode.status === "muted" ? 0 : 1;
        if (aOn !== bOn) return aOn - bOn;
        return a.name.localeCompare(bNode.name);
      });

      const onlineCount = sortedNodes.filter(
        (n) => n.status === "online" || n.status === "grace" || n.status === "muted",
      ).length;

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
        nodes: sortedNodes,
        onlineCount,
        offlineCount: sortedNodes.length - onlineCount,
      });
    }

    return { clusters: out, preciseCount: preciseNodes };
  }, [nodes]);

  // Fly-to a specific node's cluster when triggered from the node list
  useEffect(() => {
    if (!flyToNodeId) return;
    const targetCluster = clusters.find((c) =>
      c.nodes.some((n) => n.id === flyToNodeId),
    );
    if (!targetCluster) return;
    const nextScale = 2.8;
    const nextTx = VIEW_W / 2 - targetCluster.x * nextScale;
    const nextTy = VIEW_H / 2 - targetCluster.y * nextScale;
    setTransform(clampTransform(nextScale, nextTx, nextTy));
    if (targetCluster.nodes.length > 1) {
      setSelectedClusterId(targetCluster.id);
    } else {
      setSelectedClusterId(null);
      setHoveredId(targetCluster.id);
    }
  }, [flyToNodeId, clusters]);

  const activateCluster = useCallback(
    (c: RegionCluster) => {
      if (c.nodes.length === 1) {
        setSelectedClusterId(null);
        if (onSelectNode) onSelectNode(c.nodes[0].id);
        return;
      }
      setSelectedClusterId((prev) => (prev === c.id ? null : c.id));
    },
    [onSelectNode],
  );

  const selectedCluster = clusters.find((c) => c.id === selectedClusterId) ?? null;
  const hoveredCluster = !selectedCluster
    ? clusters.find((c) => c.id === hoveredId) ?? null
    : null;

  if (clusters.length === 0) return null;

  const navState = getMapPanAvailability(transform, MAP_BOUNDS);
  const { isZoomed } = navState;
  // Counter-scale markers so dots, halos, and badges stay crisp while nearby cities spread apart
  const invMarkerScale = 1 / Math.pow(transform.scale, 0.88);
  // Guarantee >= 24x24 CSS px hit target (26px nominal for subpixel safety) at any viewport/zoom
  const hitTargetRadius = Math.max(
    12,
    13 / Math.max(0.1, invMarkerScale * transform.scale * svgFitScale),
  );
  const animationControlLabel = prefersReducedMotion
    ? t("map.reducedMotionActive")
    : animationsPaused
      ? t("map.resumeAnimation")
      : t("map.pauseAnimation");

  return (
    <Card className="m3-outlined-card overflow-hidden py-0">
      <CardContent className="p-0">
        {/* Compact Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Globe2 className="size-4 shrink-0 text-primary" />
            <h2 className="truncate text-sm font-semibold text-foreground">全球节点地理分布</h2>
            <Badge
              variant="outline"
              className="shrink-0 rounded-full font-mono-num text-[11px] text-muted-foreground"
            >
              {clusters.length} 区域 · {nodes.length} 节点
            </Badge>
            {!compact && preciseCount > 0 && (
              <Badge
                variant="secondary"
                className="hidden rounded-full bg-primary/10 px-2 py-0 text-[10px] font-medium text-primary sm:inline-flex"
                title="已根据节点公网 IP 自动解析城市级经纬度坐标"
              >
                <MapPin className="mr-0.5 size-2.5" />
                IP 精准定位 ({preciseCount}/{nodes.length})
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2.5 text-[11px] text-muted-foreground">
            {!compact && (
              <>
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
              </>
            )}
            {headerAction}
          </div>
        </div>

        {/* Cartographic SVG Viewport (Natural Earth 110m Mercator with Zoom & Pan) */}
        <div
          className="relative overflow-hidden bg-[#f1f5f9] has-[>svg:focus-visible]:ring-[3px] has-[>svg:focus-visible]:ring-ring/50 has-[>svg:focus-visible]:ring-inset dark:bg-[#0c1018]"
          onClick={() => {
            if (suppressNextClickRef.current) {
              suppressNextClickRef.current = false;
              return;
            }
            if (selectedClusterId) setSelectedClusterId(null);
          }}
        >
          <p id={mapInstructionsId} className="sr-only">
            {t("map.instructions")}
          </p>
          <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
            {liveStatus}
          </div>

          {/* Subtle atmospheric radial glow matching dark cartography aesthetic */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-70 dark:opacity-100"
            style={{
              background:
                "radial-gradient(ellipse 42% 52% at 24% 68%, rgba(59,130,246,0.14), transparent 72%), radial-gradient(ellipse 40% 48% at 68% 64%, rgba(139,92,246,0.10), transparent 72%)",
            }}
          />

          {/* Top-right Zoom, Pan, Motion & Reset Controls */}
          <ViewportNavigationControls
            mode="2d"
            className="absolute right-3 top-3 z-20 shadow-md"
            labels={{
              toolbar: t("map.toolbar.label"),
              zoomIn: t("map.zoomIn"),
              zoomOut: t("map.zoomOut"),
              panUp: t("map.panUp"),
              panDown: t("map.panDown"),
              panLeft: t("map.panLeft"),
              panRight: t("map.panRight"),
              reset: t("map.resetView"),
            }}
            zoomLabel={`${Math.round(transform.scale * 100)}%`}
            onZoomIn={() => zoomByFactor(1.4, VIEW_W / 2, VIEW_H / 2, true)}
            onZoomOut={() => zoomByFactor(1 / 1.4, VIEW_W / 2, VIEW_H / 2, true)}
            onPanUp={() => panBy(0, 1, true)}
            onPanDown={() => panBy(0, -1, true)}
            onPanLeft={() => panBy(1, 0, true)}
            onPanRight={() => panBy(-1, 0, true)}
            onReset={() => resetView(true)}
            canZoomIn={navState.canZoomIn}
            canZoomOut={navState.canZoomOut}
            canPanUp={navState.canPanUp}
            canPanDown={navState.canPanDown}
            canPanLeft={navState.canPanLeft}
            canPanRight={navState.canPanRight}
            canReset={navState.canReset}
            leadingControls={
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    onClick={() => setAnimationsPaused((p) => !p)}
                    disabled={prefersReducedMotion}
                    aria-pressed={animationsPaused || prefersReducedMotion}
                    aria-label={animationControlLabel}
                    className="text-foreground hover:bg-surface disabled:opacity-40"
                  >
                    {animationsPaused || prefersReducedMotion ? (
                      <Play className="size-3" aria-hidden="true" />
                    ) : (
                      <Pause className="size-3" aria-hidden="true" />
                    )}
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">{animationControlLabel}</TooltipContent>
              </Tooltip>
            }
          />

          <svg
            ref={svgRef}
            viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
            tabIndex={0}
            className={`relative z-10 block w-full select-none outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset ${
              compact
                ? "h-[210px] sm:h-[235px] lg:h-[250px]"
                : "h-[240px] sm:h-[300px] lg:h-[340px]"
            } ${
              isZoomed ? "touch-none" : "touch-pan-y"
            } ${
              dragging
                ? "cursor-grabbing"
                : isZoomed
                  ? "cursor-grab"
                  : "cursor-default"
            }`}
            role="group"
            aria-roledescription={t("map.roleDescription")}
            aria-labelledby={mapTitleId}
            aria-describedby={mapInstructionsId}
            onKeyDown={handleSvgKeyDown}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUpOrCancel}
            onPointerCancel={handlePointerUpOrCancel}
            onDoubleClick={handleDoubleClick}
          >
            <title id={mapTitleId}>{t("map.title")}</title>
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

            {/* Static viewport grid overlay */}
            <rect width={VIEW_W} height={VIEW_H} fill="url(#beacon-map-grid)" />

            {/* Zoomable & Pannable World Layer */}
            <g
              transform={`translate(${transform.tx}, ${transform.ty}) scale(${transform.scale})`}
            >
              {/* Natural Earth 110m landmasses */}
              <WorldMapLandmasses strokeWidth={0.6 / transform.scale} />

              {/* Glowing Beacon Node Markers (counter-scaled for razor-sharp rendering at any zoom) */}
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
                const isSelected = selectedClusterId === c.id;
                const isFocused = focusedId === c.id;
                const isExternallyHighlighted =
                  Boolean(highlightedNodeId) &&
                  c.nodes.some((n) => n.id === highlightedNodeId);
                const isActive =
                  isSelected || hoveredId === c.id || isFocused || isExternallyHighlighted;
                const haloRadius = isActive ? 30 : Math.min(26, 17 + c.nodes.length * 2);
                const clusterAriaLabel =
                  c.nodes.length === 1
                    ? locale === "en-US"
                      ? `${c.label}${c.countryCode ? ` (${c.countryCode})` : ""} · ${c.nodes[0].name}: ${c.onlineCount} of ${c.nodes.length} nodes online`
                      : `${c.label}${c.countryCode ? ` (${c.countryCode})` : ""} · ${c.nodes[0].name}，${c.onlineCount}/${c.nodes.length} 节点在线`
                    : locale === "en-US"
                      ? `${c.label}${c.countryCode ? ` (${c.countryCode})` : ""}: ${c.onlineCount} of ${c.nodes.length} nodes online`
                      : `${c.label}${c.countryCode ? ` (${c.countryCode})` : ""}，${c.onlineCount}/${c.nodes.length} 节点在线`;

                return (
                  <g
                    key={c.id}
                    role="button"
                    tabIndex={0}
                    aria-label={clusterAriaLabel}
                    aria-expanded={c.nodes.length > 1 ? isSelected : undefined}
                    transform={`translate(${c.x}, ${c.y}) scale(${invMarkerScale})`}
                    className="group/pin cursor-pointer outline-none"
                    onMouseEnter={() => {
                      setHoveredId(c.id);
                      onHoverClusterNodes?.(c.nodes.map((n) => n.id));
                    }}
                    onMouseLeave={() => {
                      setHoveredId((prev) => (prev === c.id ? null : prev));
                      onHoverClusterNodes?.(null);
                    }}
                    onFocus={() => {
                      setFocusedId(c.id);
                      onHoverClusterNodes?.(c.nodes.map((n) => n.id));
                    }}
                    onBlur={() => {
                      setFocusedId((prev) => (prev === c.id ? null : prev));
                      onHoverClusterNodes?.(null);
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (suppressNextClickRef.current) {
                        suppressNextClickRef.current = false;
                        return;
                      }
                      activateCluster(c);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        activateCluster(c);
                      } else if (e.key === "Escape" && selectedClusterId === c.id) {
                        e.preventDefault();
                        e.stopPropagation();
                        setSelectedClusterId(null);
                      }
                    }}
                  >
                    {/* Invisible >= 24x24 CSS px pointer hit target (WCAG 2.2 SC 2.5.8) */}
                    <circle r={hitTargetRadius} fill="transparent" />

                    {/* Soft translucent outer glow halo */}
                    <circle r={haloRadius} fill={`url(#${haloId})`} />

                    {/* High-contrast keyboard focus ring (cross-browser SVG focus indicator) */}
                    <circle
                      r={11.5}
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth="3.8"
                      className="pointer-events-none opacity-0 transition-opacity group-focus-visible/pin:opacity-95"
                    />
                    <circle
                      r={11.5}
                      fill="none"
                      stroke="var(--ring, #2563eb)"
                      strokeWidth="2.2"
                      className="pointer-events-none opacity-0 transition-opacity group-focus-visible/pin:opacity-100"
                    />

                    {/* Active selection ring */}
                    {isSelected && (
                      <circle
                        r={13}
                        fill="none"
                        stroke="#60a5fa"
                        strokeWidth="1.5"
                        strokeDasharray="3 2"
                      />
                    )}

                    {/* Subtle breathing pulse ring for online clusters (gated by reduced-motion & pause control) */}
                    {allOnline && (
                      <circle
                        r={isActive ? 12 : 9}
                        fill="none"
                        stroke="#60a5fa"
                        strokeOpacity={isActive ? 0.55 : 0.3}
                        strokeWidth="1"
                      >
                        {shouldAnimatePulses && (
                          <>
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
                          </>
                        )}
                      </circle>
                    )}

                    {/* Bright white ring + vivid core beacon dot */}
                    <circle
                      r={isActive ? 6.2 : 4.8}
                      fill="#ffffff"
                      filter="url(#beacon-dot-glow)"
                    />
                    <circle r={isActive ? 3.9 : 3.0} fill={coreColor} />

                    {/* Compact multi-node count badge so users immediately see multi-VPS clusters */}
                    {c.nodes.length > 1 && !isActive && (
                      <g transform="translate(8, -7)">
                        <circle
                          r={6.5}
                          className="fill-slate-900/90 dark:fill-slate-950/95"
                          stroke="rgba(255,255,255,0.35)"
                          strokeWidth="0.9"
                        />
                        <text
                          y={2.8}
                          textAnchor="middle"
                          fill="#f8fafc"
                          style={{ fontSize: "8.5px", fontWeight: 700 }}
                        >
                          {c.nodes.length}
                        </text>
                      </g>
                    )}

                    {/* Region label badge on hover / select */}
                    {isActive && (
                      <g transform="translate(0, -15)">
                        <rect
                          x={-36}
                          y={-12}
                          width={72}
                          height={18}
                          rx={9}
                          className="fill-slate-900/90 dark:fill-slate-950/95"
                          stroke="rgba(255,255,255,0.18)"
                          strokeWidth="0.8"
                        />
                        <text
                          y={0.5}
                          textAnchor="middle"
                          fill="#f8fafc"
                          style={{ fontSize: "10px", fontWeight: 600 }}
                        >
                          {c.label} · {c.nodes.length}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </g>
          </svg>

          {/* Mobile backdrop for bottom cluster drawer */}
          {selectedCluster && (
            <div
              className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px] sm:hidden"
              onClick={(e) => {
                e.stopPropagation();
                setSelectedClusterId(null);
              }}
            />
          )}

          {/* Interactive Multi-VPS Selector Panel (mobile bottom sheet / desktop floating card) */}
          {selectedCluster && (
            <div
              className="pb-safe-lg fixed inset-x-0 bottom-0 z-50 rounded-t-2xl border-t border-primary/35 bg-card/98 p-4 text-xs shadow-2xl backdrop-blur-md sm:absolute sm:inset-x-auto sm:bottom-3 sm:left-3 sm:z-30 sm:w-80 sm:rounded-xl sm:border sm:p-3"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-border sm:hidden" />
              <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <MapPin className="size-3.5 shrink-0 text-primary" />
                  <span className="truncate font-semibold text-foreground">
                    {selectedCluster.label}
                    {selectedCluster.countryCode ? ` (${selectedCluster.countryCode})` : ""}
                  </span>
                  <Badge
                    variant="secondary"
                    className="rounded-full px-1.5 py-0 font-mono-num text-[10px] text-primary"
                  >
                    {selectedCluster.onlineCount}/{selectedCluster.nodes.length} 在线
                  </Badge>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => setSelectedClusterId(null)}
                  className="text-muted-foreground hover:bg-surface hover:text-foreground"
                  aria-label="关闭节点选择列表"
                >
                  <X className="size-3.5" />
                </Button>
              </div>
              <div className="mt-2 max-h-48 space-y-1 overflow-y-auto pr-0.5">
                {selectedCluster.nodes.map((n) => {
                  const subInfo = [n.ipv4, n.provider || n.isp].filter(Boolean).join(" · ");
                  return (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => {
                        setSelectedClusterId(null);
                        if (onSelectNode) onSelectNode(n.id);
                      }}
                      className="group flex w-full items-center justify-between gap-2 rounded-lg border border-transparent bg-surface/55 px-2.5 py-2 text-left transition-colors hover:border-primary/30 hover:bg-primary/10"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`size-2 shrink-0 rounded-full ${
                              n.status === "online"
                                ? "bg-blue-500"
                                : n.status === "offline"
                                  ? "bg-rose-500"
                                  : "bg-amber-400"
                            }`}
                          />
                          <span className="truncate font-medium text-foreground">
                            {n.name}
                          </span>
                        </div>
                        {subInfo && (
                          <div className="mt-0.5 truncate pl-3.5 font-mono-num text-[10px] text-muted-foreground">
                            {subInfo}
                          </div>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="font-mono-num text-[11px] text-muted-foreground">
                          CPU {Math.round(n.live?.cpu ?? 0)}%
                        </span>
                        <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Lightweight Hover Preview Card (when no cluster selector is pinned) */}
          {hoveredCluster && (
            <div className="pointer-events-none absolute bottom-3 left-3 z-20 max-w-xs rounded-xl border border-border/80 bg-card/90 px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md">
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold text-foreground">
                  {hoveredCluster.label}
                  {hoveredCluster.countryCode ? ` (${hoveredCluster.countryCode})` : ""}
                </span>
                <span className="font-mono-num text-[11px] text-primary">
                  {hoveredCluster.onlineCount}/{hoveredCluster.nodes.length} 在线
                </span>
              </div>
              <div className="mt-1.5 space-y-1 text-[11px] text-muted-foreground">
                {hoveredCluster.nodes.slice(0, 5).map((n) => (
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
                {hoveredCluster.nodes.length > 5 && (
                  <div className="pt-0.5 text-[10px] text-muted-foreground">
                    +{hoveredCluster.nodes.length - 5} 台更多节点
                  </div>
                )}
              </div>
              <div className="mt-1.5 border-t border-border/60 pt-1 text-[10px] text-primary/90">
                {hoveredCluster.nodes.length > 1
                  ? `点击标记展开全部 ${hoveredCluster.nodes.length} 台 VPS 选择列表`
                  : "点击标记查看节点详情"}
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
});
