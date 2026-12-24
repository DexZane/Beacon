export interface MapViewTransform {
  scale: number;
  tx: number;
  ty: number;
}

export interface MapViewportBounds {
  width: number;
  height: number;
  minScale: number;
  maxScale: number;
}

export interface MapPanAvailability {
  isZoomed: boolean;
  canZoomIn: boolean;
  canZoomOut: boolean;
  canPanUp: boolean;
  canPanDown: boolean;
  canPanLeft: boolean;
  canPanRight: boolean;
  canReset: boolean;
}

const EDGE_EPSILON = 0.5;
const SCALE_EPSILON = 0.01;
const MAP_PAN_STEP_RATIO = 0.2;

export function clampMapTransform(
  scale: number,
  tx: number,
  ty: number,
  bounds: MapViewportBounds,
): MapViewTransform {
  const s = Math.max(bounds.minScale, Math.min(bounds.maxScale, scale));
  if (s <= bounds.minScale + 0.001) {
    return { scale: bounds.minScale, tx: 0, ty: 0 };
  }
  const minTx = bounds.width * (1 - s);
  const minTy = bounds.height * (1 - s);
  return {
    scale: s,
    tx: Math.max(minTx, Math.min(0, tx)),
    ty: Math.max(minTy, Math.min(0, ty)),
  };
}

export function zoomMapTransform(
  prev: MapViewTransform,
  factor: number,
  anchorX: number,
  anchorY: number,
  bounds: MapViewportBounds,
): MapViewTransform {
  const clampedScale = Math.max(
    bounds.minScale,
    Math.min(bounds.maxScale, prev.scale * factor),
  );
  const worldX = (anchorX - prev.tx) / prev.scale;
  const worldY = (anchorY - prev.ty) / prev.scale;
  const nextTx = anchorX - worldX * clampedScale;
  const nextTy = anchorY - worldY * clampedScale;
  return clampMapTransform(clampedScale, nextTx, nextTy, bounds);
}

/**
 * Pans the map viewport by a multiple of 20% of the visible viewport width/height.
 * Positive `dx` pans the camera left (shifts content right -> increases `tx`).
 * Negative `dx` pans the camera right (shifts content left -> decreases `tx`).
 * Positive `dy` pans the camera up (shifts content down -> increases `ty`).
 * Negative `dy` pans the camera down (shifts content up -> decreases `ty`).
 */
export function panMapTransform(
  prev: MapViewTransform,
  dx: number,
  dy: number,
  bounds: MapViewportBounds,
  stepRatio = MAP_PAN_STEP_RATIO,
): MapViewTransform {
  if (prev.scale <= bounds.minScale + SCALE_EPSILON) {
    return prev;
  }
  const stepX = bounds.width * stepRatio;
  const stepY = bounds.height * stepRatio;
  return clampMapTransform(
    prev.scale,
    prev.tx + dx * stepX,
    prev.ty + dy * stepY,
    bounds,
  );
}

export function getMapPanAvailability(
  transform: MapViewTransform,
  bounds: MapViewportBounds,
): MapPanAvailability {
  const isZoomed = transform.scale > bounds.minScale + SCALE_EPSILON;
  const minTx = bounds.width * (1 - transform.scale);
  const minTy = bounds.height * (1 - transform.scale);
  return {
    isZoomed,
    canZoomIn: transform.scale < bounds.maxScale - SCALE_EPSILON,
    canZoomOut: isZoomed,
    canPanLeft: isZoomed && transform.tx < -EDGE_EPSILON,
    canPanRight: isZoomed && transform.tx > minTx + EDGE_EPSILON,
    canPanUp: isZoomed && transform.ty < -EDGE_EPSILON,
    canPanDown: isZoomed && transform.ty > minTy + EDGE_EPSILON,
    canReset: isZoomed,
  };
}

export interface ChartXRange {
  min: number;
  max: number;
}

export interface ChartNavigationState {
  isZoomed: boolean;
  zoomPercent: number;
  canZoomIn: boolean;
  canZoomOut: boolean;
  canPanEarlier: boolean;
  canPanLater: boolean;
  canReset: boolean;
}

const CHART_ZOOM_STEP_FACTOR = 0.6;
const CHART_PAN_STEP_RATIO = 0.25;
const CHART_RANGE_EPSILON = 0.5;

export function getChartMinSpan(
  fullMin: number,
  fullMax: number,
  sampleCount: number,
): number {
  const fullSpan = fullMax - fullMin;
  if (!Number.isFinite(fullSpan) || fullSpan <= 0) return 0;
  const avgInterval = sampleCount > 1 ? fullSpan / (sampleCount - 1) : fullSpan;
  const minBySamples = avgInterval * 2;
  const minByMaxZoom = fullSpan / 20;
  return Math.min(fullSpan, Math.max(1, minBySamples, minByMaxZoom));
}

export function clampChartRange(
  min: number,
  max: number,
  fullMin: number,
  fullMax: number,
): ChartXRange {
  const fullSpan = fullMax - fullMin;
  if (!Number.isFinite(fullSpan) || fullSpan <= 0) {
    return { min: fullMin, max: fullMax };
  }
  const span = Math.min(fullSpan, Math.max(0, max - min));
  let nextMin = min;
  let nextMax = min + span;
  if (nextMin < fullMin) {
    nextMin = fullMin;
    nextMax = fullMin + span;
  }
  if (nextMax > fullMax) {
    nextMax = fullMax;
    nextMin = fullMax - span;
  }
  return {
    min: Math.max(fullMin, nextMin),
    max: Math.min(fullMax, nextMax),
  };
}

export function zoomChartRange(
  current: ChartXRange,
  direction: "in" | "out",
  fullMin: number,
  fullMax: number,
  sampleCount: number,
): ChartXRange {
  const fullSpan = fullMax - fullMin;
  if (!Number.isFinite(fullSpan) || fullSpan <= 0 || sampleCount < 2) {
    return { min: fullMin, max: fullMax };
  }
  const curMin = Math.max(fullMin, current.min);
  const curMax = Math.min(fullMax, current.max);
  const curSpan = Math.max(0, curMax - curMin);
  if (curSpan <= 0) {
    return { min: fullMin, max: fullMax };
  }

  const minSpan = getChartMinSpan(fullMin, fullMax, sampleCount);
  const center = (curMin + curMax) / 2;

  if (direction === "in") {
    const nextSpan = Math.max(minSpan, curSpan * CHART_ZOOM_STEP_FACTOR);
    return clampChartRange(
      center - nextSpan / 2,
      center + nextSpan / 2,
      fullMin,
      fullMax,
    );
  }

  const nextSpan = curSpan / CHART_ZOOM_STEP_FACTOR;
  if (nextSpan >= fullSpan * 0.98) {
    return { min: fullMin, max: fullMax };
  }
  return clampChartRange(
    center - nextSpan / 2,
    center + nextSpan / 2,
    fullMin,
    fullMax,
  );
}

export function panChartRange(
  current: ChartXRange,
  direction: -1 | 1,
  fullMin: number,
  fullMax: number,
): ChartXRange {
  const fullSpan = fullMax - fullMin;
  if (!Number.isFinite(fullSpan) || fullSpan <= 0) {
    return { min: fullMin, max: fullMax };
  }
  const curMin = Math.max(fullMin, current.min);
  const curMax = Math.min(fullMax, current.max);
  const curSpan = curMax - curMin;
  if (curSpan <= 0 || curSpan >= fullSpan - CHART_RANGE_EPSILON) {
    return { min: fullMin, max: fullMax };
  }
  const delta = direction * curSpan * CHART_PAN_STEP_RATIO;
  return clampChartRange(curMin + delta, curMax + delta, fullMin, fullMax);
}

export function getChartNavigationState(
  current: ChartXRange | null,
  fullMin: number | undefined,
  fullMax: number | undefined,
  sampleCount: number,
): ChartNavigationState {
  if (
    fullMin === undefined ||
    fullMax === undefined ||
    !Number.isFinite(fullMin) ||
    !Number.isFinite(fullMax) ||
    fullMax <= fullMin ||
    sampleCount < 2
  ) {
    return {
      isZoomed: false,
      zoomPercent: 100,
      canZoomIn: false,
      canZoomOut: false,
      canPanEarlier: false,
      canPanLater: false,
      canReset: false,
    };
  }

  const fullSpan = fullMax - fullMin;
  const minSpan = getChartMinSpan(fullMin, fullMax, sampleCount);
  const curMin = current ? Math.max(fullMin, current.min) : fullMin;
  const curMax = current ? Math.min(fullMax, current.max) : fullMax;
  const curSpan = Math.max(0, curMax - curMin);
  const isZoomed =
    curMin > fullMin + CHART_RANGE_EPSILON ||
    curMax < fullMax - CHART_RANGE_EPSILON;
  const zoomPercent =
    curSpan > 0 ? Math.max(100, Math.round((fullSpan / curSpan) * 100)) : 100;

  return {
    isZoomed,
    zoomPercent,
    canZoomIn: curSpan > minSpan + CHART_RANGE_EPSILON,
    canZoomOut: isZoomed,
    canPanEarlier: isZoomed && curMin > fullMin + CHART_RANGE_EPSILON,
    canPanLater: isZoomed && curMax < fullMax - CHART_RANGE_EPSILON,
    canReset: isZoomed,
  };
}
