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
import { getInlineLang } from "@/components/ui/lang-region";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import StatusMark, {
  type MonitoringStatusMarkStatus,
} from "@/components/ui/react-bits/StaticStatusMark";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { MEDIA_QUERY_SM, useMediaQuery } from "../hooks/useMediaQuery";
import { useReducedMotion } from "../hooks/useReducedMotion";
import { useI18n } from "../i18n";
import { useNodeById, useNodesMeta, type NodeMetaItem } from "../stores/telemetryStore";
import {
  clampMapTransform,
  getMapPanAvailability,
  panMapTransform,
  zoomMapTransform,
  type MapViewTransform,
} from "../utils/viewportNavigation";
import {
  buildTopologyClusters,
  computeTopologyKey,
  hydrateClustersWithLiveNodes,
  mergeScreenSpaceClusters,
  type HydratedCluster,
} from "../utils/worldMapTopology";
import { ViewportNavigationControls } from "./ViewportNavigationControls";

type WorldMapNodeInput = NodeMetaItem & { live?: { cpu: number } };

interface WorldMapCardProps {
  nodes?: readonly WorldMapNodeInput[];
  onSelectNode?: (nodeId: string) => void;
  highlightedNodeId?: string | null;
  flyToNodeId?: string | null;
  onHoverClusterNodes?: (nodeIds: string[] | null) => void;
  compact?: boolean;
  headerAction?: ReactNode;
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

type ViewTransform = MapViewTransform;

function clampTransform(scale: number, tx: number, ty: number): ViewTransform {
  return clampMapTransform(scale, tx, ty, MAP_BOUNDS);
}

interface CountryPathItem {
  id: string;
  d: string;
}

type RegionCluster = HydratedCluster<WorldMapNodeInput>;

const WorldMapNodeCpuReadout = memo(function WorldMapNodeCpuReadout({
  nodeId,
  liveCpu,
  className,
}: {
  nodeId: string;
  liveCpu?: number;
  className?: string;
}) {
  const liveNode = useNodeById(liveCpu === undefined ? nodeId : null);
  const cpu = liveCpu ?? liveNode?.live.cpu ?? 0;
  return <span className={className}>CPU {Math.round(cpu)}%</span>;
});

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

const WorldMapLandmasses = memo(function WorldMapLandmasses() {
  return (
    <g className="fill-slate-300/90 stroke-slate-100/70 dark:fill-[#434a59] dark:stroke-[#1d2330]/60">
      {MAP_MODEL.paths.map((item) => (
        <path
          key={item.id}
          d={item.d}
          strokeWidth={0.6}
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
        />
      ))}
    </g>
  );
});

interface WorldMapClusterMarkerProps {
  cluster: RegionCluster;
  invMarkerScale: number;
  hitTargetRadius: number;
  isSelected: boolean;
  isHovered: boolean;
  isFocused: boolean;
  isExternallyHighlighted: boolean;
  shouldAnimatePulses: boolean;
  locale: string;
  onMouseEnter: (cluster: RegionCluster) => void;
  onMouseLeave: (clusterId: string) => void;
  onFocus: (cluster: RegionCluster) => void;
  onBlur: (clusterId: string) => void;
  onClick: (e: React.MouseEvent<SVGGElement>, cluster: RegionCluster) => void;
  onKeyDown: (e: React.KeyboardEvent<SVGGElement>, cluster: RegionCluster) => void;
}

const WorldMapClusterMarker = memo(function WorldMapClusterMarker({
  cluster: c,
  invMarkerScale,
  hitTargetRadius,
  isSelected,
  isHovered,
  isFocused,
  isExternallyHighlighted,
  shouldAnimatePulses,
  locale,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  onClick,
  onKeyDown,
}: WorldMapClusterMarkerProps) {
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
  const isActive = isSelected || isHovered || isFocused || isExternallyHighlighted;
  const haloRadius = isActive ? 30 : Math.min(26, 17 + c.nodes.length * 2);
  const visibleBadgeLabel = `${c.label} · ${c.nodes.length}`;
  const countrySuffix = c.countryCode ? ` (${c.countryCode})` : "";
  const clusterAriaLabel =
    c.nodes.length === 1
      ? locale === "en-US"
        ? `${visibleBadgeLabel}${countrySuffix} · ${c.nodes[0].name}: ${c.onlineCount} of ${c.nodes.length} nodes online`
        : `${visibleBadgeLabel}${countrySuffix} · ${c.nodes[0].name}，${c.onlineCount}/${c.nodes.length} 节点在线`
      : locale === "en-US"
        ? `${visibleBadgeLabel}${countrySuffix}: ${c.onlineCount} of ${c.nodes.length} nodes online`
        : `${visibleBadgeLabel}${countrySuffix}，${c.onlineCount}/${c.nodes.length} 节点在线`;

  return (
    <g
      role="button"
      tabIndex={0}
      aria-label={clusterAriaLabel}
      aria-haspopup={c.nodes.length > 1 ? "dialog" : undefined}
      aria-expanded={c.nodes.length > 1 ? isSelected : undefined}
      transform={`translate(${c.x}, ${c.y}) scale(${invMarkerScale})`}
      className="group/pin cursor-pointer outline-none"
      onMouseEnter={() => onMouseEnter(c)}
      onMouseLeave={() => onMouseLeave(c.id)}
      onFocus={() => onFocus(c)}
      onBlur={() => onBlur(c.id)}
      onClick={(e) => onClick(e, c)}
      onKeyDown={(e) => onKeyDown(e, c)}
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
          strokeOpacity={shouldAnimatePulses ? 0.45 : isActive ? 0.55 : 0.3}
          strokeWidth="1"
          className={
            shouldAnimatePulses
              ? "pointer-events-none beacon-map-pulse"
              : "pointer-events-none"
          }
        />
      )}

      {/* Soft white sheen backing (replaces offscreen feGaussianBlur filter) */}
      <circle
        r={isActive ? 11 : 8.5}
        fill="url(#beacon-dot-sheen)"
        className="pointer-events-none"
      />

      {/* Distinct geometric beacon pin per cluster state (WCAG 2.2 SC 1.4.1 G111) */}
      {allOnline ? (
        <g data-cluster-shape="circle" aria-hidden="true">
          <circle r={isActive ? 6.2 : 4.8} fill="#ffffff" />
          <circle r={isActive ? 3.9 : 3.0} fill={coreColor} />
        </g>
      ) : allOffline ? (
        <g data-cluster-shape="square-cross" aria-hidden="true">
          <rect
            x={isActive ? -6.2 : -5.0}
            y={isActive ? -6.2 : -5.0}
            width={isActive ? 12.4 : 10.0}
            height={isActive ? 12.4 : 10.0}
            rx={1.5}
            fill="#ffffff"
          />
          <rect
            x={isActive ? -4.5 : -3.6}
            y={isActive ? -4.5 : -3.6}
            width={isActive ? 9.0 : 7.2}
            height={isActive ? 9.0 : 7.2}
            rx={0.9}
            fill={coreColor}
          />
          <path
            d={
              isActive
                ? "M -2.2 -2.2 L 2.2 2.2 M 2.2 -2.2 L -2.2 2.2"
                : "M -1.7 -1.7 L 1.7 1.7 M 1.7 -1.7 L -1.7 1.7"
            }
            stroke="#ffffff"
            strokeWidth={isActive ? 1.5 : 1.25}
            strokeLinecap="round"
            fill="none"
          />
        </g>
      ) : (
        <g data-cluster-shape="diamond" aria-hidden="true">
          <polygon
            points={
              isActive
                ? "0,-8.2 8.2,0 0,8.2 -8.2,0"
                : "0,-6.6 6.6,0 0,6.6 -6.6,0"
            }
            fill="#ffffff"
          />
          <polygon
            points={
              isActive
                ? "0,-5.5 5.5,0 0,5.5 -5.5,0"
                : "0,-4.4 4.4,0 0,4.4 -4.4,0"
            }
            fill={coreColor}
          />
        </g>
      )}

      {/* Compact multi-node count badge so users immediately see multi-VPS clusters */}
      {c.nodes.length > 1 && !isActive && (
        <g transform="translate(8, -7)" aria-hidden="true">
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
      {isActive && (() => {
        const badgeWidth = Math.max(72, Math.min(220, visibleBadgeLabel.length * 6.5 + 20));
        return (
          <g transform="translate(0, -15)">
            <rect
              x={-badgeWidth / 2}
              y={-12}
              width={badgeWidth}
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
              {visibleBadgeLabel}
            </text>
          </g>
        );
      })()}
    </g>
  );
});

export const WorldMapCard = memo(function WorldMapCard({
  nodes: nodesProp,
  onSelectNode,
  highlightedNodeId = null,
  flyToNodeId = null,
  onHoverClusterNodes,
  compact = false,
  headerAction,
}: WorldMapCardProps) {
  const storeNodesMeta = useNodesMeta();
  const nodes: readonly WorldMapNodeInput[] = nodesProp ?? storeNodesMeta;
  const { t, locale, documentLang } = useI18n();
  const isEn = locale === "en-US";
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
  const svgFitScaleRef = useRef(0.5);
  const panZoomRafRef = useRef<number | null>(null);
  const pendingTransformRef = useRef<ViewTransform | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startScale: number;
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

  const cancelScheduledTransform = useCallback(() => {
    if (panZoomRafRef.current !== null) {
      cancelAnimationFrame(panZoomRafRef.current);
      panZoomRafRef.current = null;
    }
    pendingTransformRef.current = null;
  }, []);

  const scheduleTransform = useCallback((next: ViewTransform) => {
    pendingTransformRef.current = next;
    if (panZoomRafRef.current !== null) return;
    panZoomRafRef.current = requestAnimationFrame(() => {
      panZoomRafRef.current = null;
      const latest = pendingTransformRef.current;
      pendingTransformRef.current = null;
      if (!latest) return;
      transformRef.current = latest;
      setTransform(latest);
    });
  }, []);

  const cancelHoverClose = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  const scheduleHoverClose = useCallback(
    (clusterId?: string) => {
      cancelHoverClose();
      hoverCloseTimerRef.current = window.setTimeout(() => {
        hoverCloseTimerRef.current = null;
        setHoveredId((prev) => (!clusterId || prev === clusterId ? null : prev));
        onHoverClusterNodes?.(null);
      }, 150);
    },
    [cancelHoverClose, onHoverClusterNodes],
  );

  const dismissHoverPreview = useCallback(() => {
    cancelHoverClose();
    setHoveredId(null);
    setFocusedId(null);
    onHoverClusterNodes?.(null);
  }, [cancelHoverClose, onHoverClusterNodes]);

  useEffect(() => {
    return () => {
      cancelScheduledTransform();
      cancelHoverClose();
    };
  }, [cancelHoverClose, cancelScheduledTransform]);

  useEffect(() => {
    if ((hoveredId === null && focusedId === null) || selectedClusterId !== null) return;
    const onDocumentKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      dismissHoverPreview();
    };
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => document.removeEventListener("keydown", onDocumentKeyDown);
  }, [dismissHoverPreview, focusedId, hoveredId, selectedClusterId]);

  const zoomAt = useCallback((nextScale: number, anchorX: number, anchorY: number) => {
    setTransform((prev) => {
      const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextScale));
      const worldX = (anchorX - prev.tx) / prev.scale;
      const worldY = (anchorY - prev.ty) / prev.scale;
      const nextTx = anchorX - worldX * clampedScale;
      const nextTy = anchorY - worldY * clampedScale;
      const next = clampTransform(clampedScale, nextTx, nextTy);
      transformRef.current = next;
      return next;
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
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (
        e.key === "Escape" &&
        (hoveredId !== null || focusedId !== null) &&
        selectedClusterId === null
      ) {
        dismissHoverPreview();
        return;
      }

      if (e.target !== e.currentTarget) return;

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
    [dismissHoverPreview, focusedId, hoveredId, panBy, resetView, selectedClusterId, zoomByFactor],
  );

  // Track rendered SVG fit scale so hit-target circles stay >= 24x24 CSS px across viewports
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const updateFitScale = () => {
      const rect = svg.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const nextScale = Math.min(rect.width / VIEW_W, rect.height / VIEW_H);
        svgFitScaleRef.current = nextScale;
        setSvgFitScale(nextScale);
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
    const currentTransform = transformRef.current;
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
      pinch.initialScale = currentTransform.scale;
      pinch.initialTx = currentTransform.tx;
      pinch.initialTy = currentTransform.ty;
      const mid = clientToSvgPoint((pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
      pinch.midSvgX = mid.x;
      pinch.midSvgY = mid.y;
      return;
    }

    if (currentTransform.scale <= 1.001) return;
    const svg = svgRef.current;
    if (svg) {
      const rect = svg.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        svgFitScaleRef.current = Math.min(rect.width / VIEW_W, rect.height / VIEW_H);
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startScale: currentTransform.scale,
      startTx: currentTransform.tx,
      startTy: currentTransform.ty,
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
      scheduleTransform(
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
    const fitScale = svgFitScaleRef.current || 1;
    const dxClient = e.clientX - drag.startClientX;
    const dyClient = e.clientY - drag.startClientY;
    if (Math.hypot(dxClient, dyClient) > 4) {
      drag.moved = true;
      suppressNextClickRef.current = true;
    }
    const dxSvg = dxClient / fitScale;
    const dySvg = dyClient / fitScale;
    scheduleTransform(
      clampTransform(drag.startScale, drag.startTx + dxSvg, drag.startTy + dySvg),
    );
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<SVGSVGElement>) => {
    const pending = pendingTransformRef.current;
    cancelScheduledTransform();
    if (pending) {
      transformRef.current = pending;
      setTransform(pending);
    }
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

  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const localeRef = useRef(locale);
  localeRef.current = locale;

  const topologyKey = useMemo(
    () => `${computeTopologyKey(nodes)}|${locale}`,
    [nodes, locale],
  );

  const { topologyClusters, preciseCount } = useMemo(() => {
    const { clusters: nextClusters, preciseCount: nextPreciseCount } =
      buildTopologyClusters(nodesRef.current, (coords) => MAP_MODEL.projection(coords), locale);
    return { topologyClusters: nextClusters, preciseCount: nextPreciseCount };
  }, [topologyKey]);

  // Counter-scale markers so dots, halos, and badges stay crisp while nearby cities spread apart
  const invMarkerScale = 1 / Math.pow(transform.scale, 0.88);
  // Guarantee >= 24x24 CSS px hit target (26px nominal for subpixel safety) at any viewport/zoom
  const hitTargetRadius = Math.max(
    12,
    13 / Math.max(0.1, invMarkerScale * transform.scale * svgFitScale),
  );
  // Screen-space minimum center separation (depends only on scale & svgFitScale, never tx/ty)
  const minSeparationSvg = Math.max(
    26 / Math.max(0.1, transform.scale * svgFitScale),
    2 * hitTargetRadius * invMarkerScale,
  );

  const displayTopologyClusters = useMemo(
    () => mergeScreenSpaceClusters(topologyClusters, minSeparationSvg, locale),
    [topologyClusters, minSeparationSvg, locale],
  );

  const nodesById = useMemo(() => {
    const map = new Map<string, WorldMapNodeInput>();
    for (const n of nodes) {
      map.set(n.id, n);
    }
    return map;
  }, [nodes]);

  const clusters = useMemo(
    () => hydrateClustersWithLiveNodes(displayTopologyClusters, nodesById),
    [displayTopologyClusters, nodesById],
  );

  const topologyClustersRef = useRef(topologyClusters);
  topologyClustersRef.current = topologyClusters;

  // Reconcile open/hovered/focused cluster IDs cleanly when zooming splits or merges clusters
  useEffect(() => {
    if (selectedClusterId !== null && !clusters.some((c) => c.id === selectedClusterId)) {
      setSelectedClusterId(null);
    }
    if (hoveredId !== null && !clusters.some((c) => c.id === hoveredId)) {
      setHoveredId(null);
    }
    if (focusedId !== null && !clusters.some((c) => c.id === focusedId)) {
      setFocusedId(null);
    }
  }, [clusters, focusedId, hoveredId, selectedClusterId]);

  // Fly-to a specific node's cluster when triggered from the node list
  useEffect(() => {
    if (!flyToNodeId) return;
    const nextScale = 2.8;
    const targetInvMarkerScale = 1 / Math.pow(nextScale, 0.88);
    const fitScale = svgFitScaleRef.current || 0.5;
    const targetHitTargetRadius = Math.max(
      12,
      13 / Math.max(0.1, targetInvMarkerScale * nextScale * fitScale),
    );
    const targetMinSep = Math.max(
      26 / Math.max(0.1, nextScale * fitScale),
      2 * targetHitTargetRadius * targetInvMarkerScale,
    );
    const targetDisplayClusters = mergeScreenSpaceClusters(
      topologyClustersRef.current,
      targetMinSep,
      localeRef.current,
    );
    const targetCluster = targetDisplayClusters.find((c) =>
      c.nodeIds.includes(flyToNodeId),
    );
    if (!targetCluster) return;
    const nextTx = VIEW_W / 2 - targetCluster.x * nextScale;
    const nextTy = VIEW_H / 2 - targetCluster.y * nextScale;
    const next = clampTransform(nextScale, nextTx, nextTy);
    transformRef.current = next;
    setTransform(next);
    if (targetCluster.nodeIds.length > 1) {
      setSelectedClusterId(targetCluster.id);
    } else {
      setSelectedClusterId(null);
      setHoveredId(targetCluster.id);
    }
  }, [flyToNodeId]);

  const isDesktop = useMediaQuery(MEDIA_QUERY_SM, true);
  const clusterDialogTitleId = useId();
  const lastClusterTriggerRef = useRef<SVGGElement | null>(null);
  const selectingNodeRef = useRef(false);

  const activateCluster = useCallback(
    (c: RegionCluster, triggerEl?: SVGGElement | null) => {
      cancelHoverClose();
      if (c.nodes.length === 1) {
        setSelectedClusterId(null);
        if (onSelectNode) onSelectNode(c.nodes[0].id);
        return;
      }
      selectingNodeRef.current = false;
      if (triggerEl) {
        lastClusterTriggerRef.current = triggerEl;
      }
      setSelectedClusterId((prev) => (prev === c.id ? null : c.id));
    },
    [cancelHoverClose, onSelectNode],
  );

  const handleMarkerMouseEnter = useCallback(
    (c: RegionCluster) => {
      cancelHoverClose();
      setHoveredId(c.id);
      onHoverClusterNodes?.(c.nodes.map((n) => n.id));
    },
    [cancelHoverClose, onHoverClusterNodes],
  );

  const handleMarkerMouseLeave = useCallback(
    (clusterId: string) => {
      scheduleHoverClose(clusterId);
    },
    [scheduleHoverClose],
  );

  const handleMarkerFocus = useCallback(
    (c: RegionCluster) => {
      setFocusedId(c.id);
      onHoverClusterNodes?.(c.nodes.map((n) => n.id));
    },
    [onHoverClusterNodes],
  );

  const handleMarkerBlur = useCallback(
    (clusterId: string) => {
      setFocusedId((prev) => (prev === clusterId ? null : prev));
      onHoverClusterNodes?.(null);
    },
    [onHoverClusterNodes],
  );

  const handleMarkerClick = useCallback(
    (e: React.MouseEvent<SVGGElement>, c: RegionCluster) => {
      e.stopPropagation();
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      activateCluster(c, e.currentTarget);
    },
    [activateCluster],
  );

  const handleMarkerKeyDown = useCallback(
    (e: React.KeyboardEvent<SVGGElement>, c: RegionCluster) => {
      if (e.key === "Escape") {
        if ((hoveredId !== null || focusedId !== null) && selectedClusterId === null) {
          e.stopPropagation();
          dismissHoverPreview();
        }
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        activateCluster(c, e.currentTarget);
      }
    },
    [activateCluster, dismissHoverPreview, focusedId, hoveredId, selectedClusterId],
  );

  const handleNavZoomIn = useCallback(
    () => zoomByFactor(1.4, VIEW_W / 2, VIEW_H / 2, true),
    [zoomByFactor],
  );
  const handleNavZoomOut = useCallback(
    () => zoomByFactor(1 / 1.4, VIEW_W / 2, VIEW_H / 2, true),
    [zoomByFactor],
  );
  const handleNavPanUp = useCallback(() => panBy(0, 1, true), [panBy]);
  const handleNavPanDown = useCallback(() => panBy(0, -1, true), [panBy]);
  const handleNavPanLeft = useCallback(() => panBy(1, 0, true), [panBy]);
  const handleNavPanRight = useCallback(() => panBy(-1, 0, true), [panBy]);
  const handleNavReset = useCallback(() => resetView(true), [resetView]);
  const toggleAnimationsPaused = useCallback(() => setAnimationsPaused((p) => !p), []);

  const navLabels = useMemo(
    () => ({
      toolbar: t("map.toolbar.label"),
      zoomIn: t("map.zoomIn"),
      zoomOut: t("map.zoomOut"),
      panUp: t("map.panUp"),
      panDown: t("map.panDown"),
      panLeft: t("map.panLeft"),
      panRight: t("map.panRight"),
      reset: t("map.resetView"),
    }),
    [t],
  );

  const animationControlLabel = prefersReducedMotion
    ? t("map.reducedMotionActive")
    : animationsPaused
      ? t("map.resumeAnimation")
      : t("map.pauseAnimation");

  const leadingNavControls = useMemo(
    () => (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={toggleAnimationsPaused}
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
    ),
    [animationControlLabel, animationsPaused, prefersReducedMotion, toggleAnimationsPaused],
  );

  const handleClusterCloseAutoFocus = useCallback((e: Event) => {
    if (selectingNodeRef.current) {
      e.preventDefault();
      selectingNodeRef.current = false;
      return;
    }
    const trigger = lastClusterTriggerRef.current;
    if (trigger && trigger.isConnected) {
      e.preventDefault();
      trigger.focus();
    }
  }, []);

  const selectedCluster = clusters.find((c) => c.id === selectedClusterId) ?? null;
  const hoveredCluster = !selectedCluster
    ? clusters.find((c) => c.id === hoveredId) ?? null
    : null;

  if (clusters.length === 0) return null;

  const navState = getMapPanAvailability(transform, MAP_BOUNDS);
  const { isZoomed } = navState;

  return (
    <Card className="m3-outlined-card overflow-hidden py-0">
      <CardContent className="p-0">
        {/* Compact Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <Globe2 className="size-4 shrink-0 text-primary" />
            <h2 className="whitespace-normal break-words text-sm font-semibold text-foreground">
              {t("map.cardTitle")}
            </h2>
            <Badge
              variant="outline"
              className="shrink-0 rounded-full font-mono-num text-[11px] text-muted-foreground"
            >
              {isEn
                ? `${topologyClusters.length} regions · ${nodes.length} nodes`
                : `${topologyClusters.length} 区域 · ${nodes.length} 节点`}
            </Badge>
            {!compact && preciseCount > 0 && (
              <Badge
                variant="secondary"
                className="hidden rounded-full bg-primary/10 px-2 py-0 text-[10px] font-medium text-primary sm:inline-flex"
                title={
                  isEn
                    ? "City-level coordinates resolved from node public IP"
                    : "已根据节点公网 IP 自动解析城市级经纬度坐标"
                }
              >
                <MapPin className="mr-0.5 size-2.5" />
                {isEn
                  ? `IP Geo (${preciseCount}/${nodes.length})`
                  : `IP 精准定位 (${preciseCount}/${nodes.length})`}
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2.5 text-[11px] text-muted-foreground">
            {!compact && (
              <>
                <span className="inline-flex items-center gap-1.5" data-map-legend="online">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    className="size-3 shrink-0"
                  >
                    <circle cx="8" cy="8" r="6.2" fill="#ffffff" />
                    <circle cx="8" cy="8" r="4.2" fill="#2563eb" />
                  </svg>
                  {isEn ? "All Online" : "全在线"}
                </span>
                <span className="inline-flex items-center gap-1.5" data-map-legend="partial">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    className="size-3 shrink-0"
                  >
                    <polygon points="8,1 15,8 8,15 1,8" fill="#ffffff" />
                    <polygon points="8,3.2 12.8,8 8,12.8 3.2,8" fill="#d97706" />
                  </svg>
                  {isEn ? "Partial" : "部分离线"}
                </span>
                <span className="inline-flex items-center gap-1.5" data-map-legend="offline">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 16 16"
                    className="size-3 shrink-0"
                  >
                    <rect x="1.8" y="1.8" width="12.4" height="12.4" rx="2.2" fill="#ffffff" />
                    <rect x="3.2" y="3.2" width="9.6" height="9.6" rx="1.4" fill="#e11d48" />
                    <path
                      d="M5.6 5.6 L10.4 10.4 M10.4 5.6 L5.6 10.4"
                      stroke="#ffffff"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      fill="none"
                    />
                  </svg>
                  {isEn ? "All Offline" : "全离线"}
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
            labels={navLabels}
            zoomLabel={`${Math.round(transform.scale * 100)}%`}
            onZoomIn={handleNavZoomIn}
            onZoomOut={handleNavZoomOut}
            onPanUp={handleNavPanUp}
            onPanDown={handleNavPanDown}
            onPanLeft={handleNavPanLeft}
            onPanRight={handleNavPanRight}
            onReset={handleNavReset}
            canZoomIn={navState.canZoomIn}
            canZoomOut={navState.canZoomOut}
            canPanUp={navState.canPanUp}
            canPanDown={navState.canPanDown}
            canPanLeft={navState.canPanLeft}
            canPanRight={navState.canPanRight}
            canReset={navState.canReset}
            leadingControls={leadingNavControls}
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

              <radialGradient id="beacon-dot-sheen">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.85" />
                <stop offset="55%" stopColor="#ffffff" stopOpacity="0.45" />
                <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* Static viewport grid overlay */}
            <rect width={VIEW_W} height={VIEW_H} fill="url(#beacon-map-grid)" />

            {/* Zoomable & Pannable World Layer */}
            <g
              transform={`translate(${transform.tx}, ${transform.ty}) scale(${transform.scale})`}
            >
              {/* Natural Earth 110m landmasses */}
              <WorldMapLandmasses />

              {/* Glowing Beacon Node Markers (counter-scaled for razor-sharp rendering at any zoom) */}
              {clusters.map((c) => {
                const isExternallyHighlighted =
                  Boolean(highlightedNodeId) &&
                  c.nodes.some((n) => n.id === highlightedNodeId);
                return (
                  <WorldMapClusterMarker
                    key={c.id}
                    cluster={c}
                    invMarkerScale={invMarkerScale}
                    hitTargetRadius={hitTargetRadius}
                    isSelected={selectedClusterId === c.id}
                    isHovered={hoveredId === c.id}
                    isFocused={focusedId === c.id}
                    isExternallyHighlighted={isExternallyHighlighted}
                    shouldAnimatePulses={shouldAnimatePulses}
                    locale={locale}
                    onMouseEnter={handleMarkerMouseEnter}
                    onMouseLeave={handleMarkerMouseLeave}
                    onFocus={handleMarkerFocus}
                    onBlur={handleMarkerBlur}
                    onClick={handleMarkerClick}
                    onKeyDown={handleMarkerKeyDown}
                  />
                );
              })}
            </g>
          </svg>

          {/* Interactive Multi-VPS Selector Panel (Radix Popover on >= 640px, Sheet on < 640px) */}
          {isDesktop ? (
            <Popover
              open={Boolean(selectedCluster)}
              onOpenChange={(open) => {
                if (!open) setSelectedClusterId(null);
              }}
            >
              <PopoverAnchor asChild>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute bottom-3 left-3 size-0"
                />
              </PopoverAnchor>
              {selectedCluster && (
                <PopoverContent
                  side="top"
                  align="start"
                  sideOffset={0}
                  collisionPadding={12}
                  aria-labelledby={clusterDialogTitleId}
                  onCloseAutoFocus={handleClusterCloseAutoFocus}
                  onClick={(e) => e.stopPropagation()}
                  className="w-80 rounded-xl border-primary/35 bg-card/98 p-3 text-xs shadow-2xl backdrop-blur-md"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <MapPin className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                      <h3
                        id={clusterDialogTitleId}
                        className="truncate font-semibold text-foreground"
                      >
                        {selectedCluster.label}
                        {selectedCluster.countryCode ? ` (${selectedCluster.countryCode})` : ""}
                      </h3>
                      <Badge
                        variant="secondary"
                        className="rounded-full px-1.5 py-0 font-mono-num text-[10px] text-primary"
                      >
                        {isEn
                          ? `${selectedCluster.onlineCount}/${selectedCluster.nodes.length} online`
                          : `${selectedCluster.onlineCount}/${selectedCluster.nodes.length} 在线`}
                      </Badge>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => setSelectedClusterId(null)}
                      className="text-muted-foreground hover:bg-surface hover:text-foreground"
                      aria-label={isEn ? "Close node selector" : "关闭节点选择列表"}
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                  <div className="mt-2 max-h-48 space-y-1 overflow-y-auto pr-0.5">
                    {selectedCluster.nodes.map((n) => {
                      const subInfo = [n.ipv4, n.provider || n.isp].filter(Boolean).join(" · ");
                      const nodeStatus: Extract<
                        MonitoringStatusMarkStatus,
                        "online" | "grace" | "muted" | "offline"
                      > =
                        n.status === "online" || n.status === "grace" || n.status === "muted"
                          ? n.status
                          : "offline";
                      return (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => {
                            selectingNodeRef.current = true;
                            setSelectedClusterId(null);
                            if (onSelectNode) onSelectNode(n.id);
                          }}
                          className="group flex w-full items-center justify-between gap-2 rounded-lg border border-transparent bg-surface/55 px-2.5 py-2 text-left transition-colors hover:border-primary/30 hover:bg-primary/10"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <StatusMark
                                status={nodeStatus}
                                size={12}
                                strokeWidth={2.2}
                                decorative={true}
                              />
                              <span className="sr-only">
                                {t(`public.status.${nodeStatus}`)}
                              </span>
                              <span
                                className="truncate font-medium text-foreground"
                                lang={getInlineLang(n.name, documentLang)}
                              >
                                {n.name}
                              </span>
                            </div>
                            {subInfo && (
                              <div
                                className="mt-0.5 truncate pl-3.5 font-mono-num text-[10px] text-muted-foreground"
                                lang={getInlineLang(subInfo, documentLang)}
                              >
                                {subInfo}
                              </div>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <WorldMapNodeCpuReadout
                              nodeId={n.id}
                              liveCpu={n.live?.cpu}
                              className="font-mono-num text-[11px] text-muted-foreground"
                            />
                            <ChevronRight
                              className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                              aria-hidden="true"
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </PopoverContent>
              )}
            </Popover>
          ) : (
            <Sheet
              open={Boolean(selectedCluster)}
              onOpenChange={(open) => {
                if (!open) setSelectedClusterId(null);
              }}
            >
              <SheetContent
                side="bottom"
                showCloseButton={false}
                onCloseAutoFocus={handleClusterCloseAutoFocus}
                onClick={(e) => e.stopPropagation()}
                className="pb-safe-lg gap-0 rounded-t-2xl border-t border-primary/35 bg-card/98 p-4 text-xs shadow-2xl backdrop-blur-md"
              >
                {selectedCluster && (
                  <>
                    <div
                      aria-hidden="true"
                      className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-border"
                    />
                    <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <MapPin className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <SheetTitle className="truncate text-xs font-semibold text-foreground">
                          {selectedCluster.label}
                          {selectedCluster.countryCode ? ` (${selectedCluster.countryCode})` : ""}
                        </SheetTitle>
                        <SheetDescription className="sr-only">
                          {isEn
                            ? `${selectedCluster.onlineCount}/${selectedCluster.nodes.length} online`
                            : `${selectedCluster.onlineCount}/${selectedCluster.nodes.length} 在线`}
                        </SheetDescription>
                        <Badge
                          variant="secondary"
                          className="rounded-full px-1.5 py-0 font-mono-num text-[10px] text-primary"
                        >
                          {isEn
                            ? `${selectedCluster.onlineCount}/${selectedCluster.nodes.length} online`
                            : `${selectedCluster.onlineCount}/${selectedCluster.nodes.length} 在线`}
                        </Badge>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => setSelectedClusterId(null)}
                        className="text-muted-foreground hover:bg-surface hover:text-foreground"
                        aria-label={isEn ? "Close node selector" : "关闭节点选择列表"}
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                    <div className="mt-2 max-h-48 space-y-1 overflow-y-auto pr-0.5">
                      {selectedCluster.nodes.map((n) => {
                        const subInfo = [n.ipv4, n.provider || n.isp].filter(Boolean).join(" · ");
                        const nodeStatus: Extract<
                          MonitoringStatusMarkStatus,
                          "online" | "grace" | "muted" | "offline"
                        > =
                          n.status === "online" || n.status === "grace" || n.status === "muted"
                            ? n.status
                            : "offline";
                        return (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => {
                              selectingNodeRef.current = true;
                              setSelectedClusterId(null);
                              if (onSelectNode) onSelectNode(n.id);
                            }}
                            className="group flex w-full items-center justify-between gap-2 rounded-lg border border-transparent bg-surface/55 px-2.5 py-2 text-left transition-colors hover:border-primary/30 hover:bg-primary/10"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <StatusMark
                                  status={nodeStatus}
                                  size={12}
                                  strokeWidth={2.2}
                                  decorative={true}
                                />
                                <span className="sr-only">
                                  {t(`public.status.${nodeStatus}`)}
                                </span>
                                <span
                                  className="truncate font-medium text-foreground"
                                  lang={getInlineLang(n.name, documentLang)}
                                >
                                  {n.name}
                                </span>
                              </div>
                              {subInfo && (
                                <div
                                  className="mt-0.5 truncate pl-3.5 font-mono-num text-[10px] text-muted-foreground"
                                  lang={getInlineLang(subInfo, documentLang)}
                                >
                                  {subInfo}
                                </div>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <WorldMapNodeCpuReadout
                                nodeId={n.id}
                                liveCpu={n.live?.cpu}
                                className="font-mono-num text-[11px] text-muted-foreground"
                              />
                              <ChevronRight
                                className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                                aria-hidden="true"
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </SheetContent>
            </Sheet>
          )}

          {/* Lightweight Hover Preview Card (when no cluster selector is pinned) */}
          {hoveredCluster && (
            <div
              role="tooltip"
              data-map-hover-preview="true"
              onMouseEnter={cancelHoverClose}
              onMouseLeave={() => scheduleHoverClose(hoveredCluster.id)}
              className="absolute bottom-3 left-3 z-20 max-w-xs rounded-xl border border-border/80 bg-card/90 px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold text-foreground">
                  {hoveredCluster.label}
                  {hoveredCluster.countryCode ? ` (${hoveredCluster.countryCode})` : ""}
                </span>
                <span className="font-mono-num text-[11px] text-primary">
                  {isEn
                    ? `${hoveredCluster.onlineCount}/${hoveredCluster.nodes.length} online`
                    : `${hoveredCluster.onlineCount}/${hoveredCluster.nodes.length} 在线`}
                </span>
              </div>
              <div className="mt-1.5 space-y-1 text-[11px] text-muted-foreground">
                {hoveredCluster.nodes.slice(0, 5).map((n) => {
                  const nodeStatus: Extract<
                    MonitoringStatusMarkStatus,
                    "online" | "grace" | "muted" | "offline"
                  > =
                    n.status === "online" || n.status === "grace" || n.status === "muted"
                      ? n.status
                      : "offline";
                  return (
                    <div key={n.id} className="flex items-center justify-between gap-4">
                      <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-foreground/90">
                        <StatusMark
                          status={nodeStatus}
                          size={11}
                          strokeWidth={2.2}
                          decorative={true}
                        />
                        <span className="sr-only">
                          {t(`public.status.${nodeStatus}`)}
                        </span>
                        <span className="truncate" lang={getInlineLang(n.name, documentLang)}>
                          {n.name}
                        </span>
                      </span>
                      <WorldMapNodeCpuReadout
                        nodeId={n.id}
                        liveCpu={n.live?.cpu}
                        className="shrink-0 font-mono-num text-muted-foreground"
                      />
                    </div>
                  );
                })}
                {hoveredCluster.nodes.length > 5 && (
                  <div className="pt-0.5 text-[10px] text-muted-foreground">
                    {isEn
                      ? `+${hoveredCluster.nodes.length - 5} more nodes`
                      : `+${hoveredCluster.nodes.length - 5} 台更多节点`}
                  </div>
                )}
              </div>
              <div className="mt-1.5 border-t border-border/60 pt-1 text-[10px] text-primary/90">
                {hoveredCluster.nodes.length > 1
                  ? isEn
                    ? `Click marker to view all ${hoveredCluster.nodes.length} nodes`
                    : `点击标记展开全部 ${hoveredCluster.nodes.length} 台 VPS 选择列表`
                  : isEn
                    ? "Click marker to inspect node"
                    : "点击标记查看节点详情"}
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
});
