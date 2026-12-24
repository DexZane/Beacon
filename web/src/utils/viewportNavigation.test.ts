import assert from "node:assert/strict";
import test from "node:test";
import {
  clampMapTransform,
  getChartNavigationState,
  getMapPanAvailability,
  panChartRange,
  panMapTransform,
  zoomChartRange,
  zoomMapTransform,
} from "./viewportNavigation.ts";

const MAP_BOUNDS = {
  width: 1000,
  height: 500,
  minScale: 1,
  maxScale: 8,
};

test("map pan availability disables pan and reset at scale 1", () => {
  const state = getMapPanAvailability({ scale: 1, tx: 0, ty: 0 }, MAP_BOUNDS);
  assert.equal(state.isZoomed, false);
  assert.equal(state.canZoomIn, true);
  assert.equal(state.canZoomOut, false);
  assert.equal(state.canPanUp, false);
  assert.equal(state.canPanDown, false);
  assert.equal(state.canPanLeft, false);
  assert.equal(state.canPanRight, false);
  assert.equal(state.canReset, false);
});

test("panMapTransform shifts by 20% of visible viewport and clamps to edges", () => {
  const zoomed = zoomMapTransform({ scale: 1, tx: 0, ty: 0 }, 2, 500, 250, MAP_BOUNDS);
  assert.deepEqual(zoomed, { scale: 2, tx: -500, ty: -250 });

  // Pan right (dx = -1) decreases tx by 200 (20% of 1000)
  const pannedRight = panMapTransform(zoomed, -1, 0, MAP_BOUNDS);
  assert.deepEqual(pannedRight, { scale: 2, tx: -700, ty: -250 });

  // Pan up (dy = 1) increases ty by 100 (20% of 500)
  const pannedUp = panMapTransform(zoomed, 0, 1, MAP_BOUNDS);
  assert.deepEqual(pannedUp, { scale: 2, tx: -500, ty: -150 });

  // Pan past left/top edge clamps to 0 and disables canPanLeft/canPanUp
  const topLeft = panMapTransform({ scale: 2, tx: -50, ty: -50 }, 1, 1, MAP_BOUNDS);
  assert.deepEqual(topLeft, { scale: 2, tx: 0, ty: 0 });
  const topLeftAvail = getMapPanAvailability(topLeft, MAP_BOUNDS);
  assert.equal(topLeftAvail.canPanLeft, false);
  assert.equal(topLeftAvail.canPanUp, false);
  assert.equal(topLeftAvail.canPanRight, true);
  assert.equal(topLeftAvail.canPanDown, true);

  // Pan past bottom/right edge clamps to minTx/minTy and disables canPanRight/canPanDown
  const bottomRight = clampMapTransform(2, -1500, -800, MAP_BOUNDS);
  assert.deepEqual(bottomRight, { scale: 2, tx: -1000, ty: -500 });
  const bottomRightAvail = getMapPanAvailability(bottomRight, MAP_BOUNDS);
  assert.equal(bottomRightAvail.canPanRight, false);
  assert.equal(bottomRightAvail.canPanDown, false);
  assert.equal(bottomRightAvail.canPanLeft, true);
  assert.equal(bottomRightAvail.canPanUp, true);
});

test("chart zoom and pan clamp to [fullMin, fullMax] and update edge availability", () => {
  const fullMin = 1700000000;
  const fullMax = 1700003600; // 1 hour (3600s)
  const sampleCount = 120;

  const initialState = getChartNavigationState(null, fullMin, fullMax, sampleCount);
  assert.equal(initialState.isZoomed, false);
  assert.equal(initialState.zoomPercent, 100);
  assert.equal(initialState.canZoomIn, true);
  assert.equal(initialState.canZoomOut, false);
  assert.equal(initialState.canPanEarlier, false);
  assert.equal(initialState.canPanLater, false);
  assert.equal(initialState.canReset, false);

  // Zoom in once -> 60% of 3600s = 2160s centered around fullMin + 1800
  const zoomedIn = zoomChartRange(
    { min: fullMin, max: fullMax },
    "in",
    fullMin,
    fullMax,
    sampleCount,
  );
  assert.equal(zoomedIn.min, fullMin + 720);
  assert.equal(zoomedIn.max, fullMax - 720);

  const zoomedState = getChartNavigationState(zoomedIn, fullMin, fullMax, sampleCount);
  assert.equal(zoomedState.isZoomed, true);
  assert.equal(zoomedState.zoomPercent, 167);
  assert.equal(zoomedState.canZoomOut, true);
  assert.equal(zoomedState.canPanEarlier, true);
  assert.equal(zoomedState.canPanLater, true);
  assert.equal(zoomedState.canReset, true);

  // Pan earlier by 25% of visible span (540s)
  const pannedEarlier = panChartRange(zoomedIn, -1, fullMin, fullMax);
  assert.equal(pannedEarlier.min, fullMin + 180);
  assert.equal(pannedEarlier.max, fullMax - 1260);

  // Pan earlier again -> clamps to fullMin while preserving span
  const clampedStart = panChartRange(pannedEarlier, -1, fullMin, fullMax);
  assert.equal(clampedStart.min, fullMin);
  assert.equal(clampedStart.max, fullMin + 2160);
  const startState = getChartNavigationState(clampedStart, fullMin, fullMax, sampleCount);
  assert.equal(startState.canPanEarlier, false);
  assert.equal(startState.canPanLater, true);

  // Zoom out returns to full range
  const zoomedOut = zoomChartRange(clampedStart, "out", fullMin, fullMax, sampleCount);
  assert.deepEqual(zoomedOut, { min: fullMin, max: fullMax });
});
