import assert from "node:assert/strict";
import test from "node:test";
import {
  clamp,
  computePointerTarget,
  distanceToRect,
  falloff,
  formatSpotlightGradient,
  isSpotlightSettled,
  shouldSkipHiddenInterpolation,
  shouldWakeForPointer,
  type RectBox,
} from "./spotlightMath.ts";

const RECT: RectBox = { left: 100, top: 200, width: 300, height: 120 };

test("clamp bounds values between min and max", () => {
  assert.equal(clamp(-5, 0, 1), 0);
  assert.equal(clamp(0.4, 0, 1), 0.4);
  assert.equal(clamp(2.5, 0, 1), 1);
});

test("falloff generates 16 color-mix stops and clamps softness", () => {
  const stops = falloff("var(--primary)", 0.7);
  const parts = stops.split(/, (?=color-mix\()/);
  assert.equal(parts.length, 16);
  assert.equal(parts[0], "color-mix(in srgb, var(--primary) 100.00%, transparent) 0.00%");
  assert.equal(parts[15], "color-mix(in srgb, var(--primary) 0.00%, transparent) 100.00%");
  assert.equal(falloff("var(--primary)", -1), falloff("var(--primary)", 0));
  assert.equal(falloff("var(--primary)", 3), falloff("var(--primary)", 1));
});

test("distanceToRect computes Euclidean distance outside rect and 0 inside", () => {
  assert.equal(distanceToRect(250, 260, RECT), 0);
  assert.equal(distanceToRect(100, 200, RECT), 0);
  assert.equal(distanceToRect(400, 320, RECT), 0);
  assert.equal(distanceToRect(70, 260, RECT), 30);
  assert.equal(distanceToRect(250, 360, RECT), 40);
  assert.equal(distanceToRect(70, 360, RECT), 50);
});

test("computePointerTarget returns 1 inside, quadratic falloff in proximity, and 0 beyond", () => {
  const inside = computePointerTarget(200, 250, RECT, 80);
  assert.equal(inside.tx, 100);
  assert.equal(inside.ty, 50);
  assert.equal(inside.gap, 0);
  assert.equal(inside.target, 1);

  const mid = computePointerTarget(60, 250, RECT, 80);
  assert.equal(mid.gap, 40);
  assert.equal(mid.target, 0.25);

  const edge = computePointerTarget(20, 250, RECT, 80);
  assert.equal(edge.gap, 80);
  assert.equal(edge.target, 0);

  const far = computePointerTarget(0, 800, RECT, 80);
  assert.equal(far.target, 0);

  const zeroProx = computePointerTarget(99, 250, RECT, 0);
  assert.equal(zeroProx.gap, 1);
  assert.equal(zeroProx.target, 0);
});

test("shouldWakeForPointer gates idle off-target cards while allowing dirty, nearby, or active cards", () => {
  // Idle card far outside proximity with clean cached rect does not wake
  assert.equal(
    shouldWakeForPointer({
      rect: RECT,
      rectDirty: false,
      pointerX: 500,
      pointerY: 700,
      proximity: 80,
      presence: 0,
      flare: 0,
      isTargetInside: false,
    }),
    false,
  );

  // Exact proximity boundary (gap === 80) produces target === 0 so idle card does not wake
  assert.equal(
    shouldWakeForPointer({
      rect: RECT,
      rectDirty: false,
      pointerX: 20,
      pointerY: 250,
      proximity: 80,
      presence: 0,
      flare: 0,
      isTargetInside: false,
    }),
    false,
  );

  // Within proximity wakes
  assert.equal(
    shouldWakeForPointer({
      rect: RECT,
      rectDirty: false,
      pointerX: 21,
      pointerY: 250,
      proximity: 80,
      presence: 0,
      flare: 0,
      isTargetInside: false,
    }),
    true,
  );

  // Inside rect with proximity === 0 still wakes
  assert.equal(
    shouldWakeForPointer({
      rect: RECT,
      rectDirty: false,
      pointerX: 200,
      pointerY: 250,
      proximity: 0,
      presence: 0,
      flare: 0,
      isTargetInside: false,
    }),
    true,
  );

  // Dirty or unmeasured rect wakes to perform batched measurement
  assert.equal(
    shouldWakeForPointer({
      rect: null,
      rectDirty: false,
      pointerX: 0,
      pointerY: 0,
      proximity: 80,
      presence: 0,
      flare: 0,
      isTargetInside: false,
    }),
    true,
  );
  assert.equal(
    shouldWakeForPointer({
      rect: RECT,
      rectDirty: true,
      pointerX: 0,
      pointerY: 0,
      proximity: 80,
      presence: 0,
      flare: 0,
      isTargetInside: false,
    }),
    true,
  );

  // Active presence, flare, or target inside card always wakes
  assert.equal(
    shouldWakeForPointer({
      rect: RECT,
      rectDirty: false,
      pointerX: 0,
      pointerY: 800,
      proximity: 80,
      presence: 0.2,
      flare: 0,
      isTargetInside: false,
    }),
    true,
  );
  assert.equal(
    shouldWakeForPointer({
      rect: RECT,
      rectDirty: false,
      pointerX: 0,
      pointerY: 800,
      proximity: 80,
      presence: 0,
      flare: 0.1,
      isTargetInside: false,
    }),
    true,
  );
  assert.equal(
    shouldWakeForPointer({
      rect: RECT,
      rectDirty: false,
      pointerX: 0,
      pointerY: 800,
      proximity: 0,
      presence: 0,
      flare: 0,
      isTargetInside: true,
    }),
    true,
  );
});

test("shouldSkipHiddenInterpolation and isSpotlightSettled prevent animating hidden gradients", () => {
  assert.equal(
    shouldSkipHiddenInterpolation({ target: 0, presence: 0, flare: 0, press: 0 }),
    true,
  );
  assert.equal(
    shouldSkipHiddenInterpolation({ target: 0.1, presence: 0, flare: 0, press: 0 }),
    false,
  );
  assert.equal(
    shouldSkipHiddenInterpolation({ target: 0, presence: 0.05, flare: 0, press: 0 }),
    false,
  );
  assert.equal(
    shouldSkipHiddenInterpolation({ target: 0, presence: 0, flare: 0.1, press: 0 }),
    false,
  );

  // Hidden card with distant tx/ty settles immediately without chasing pointer
  assert.equal(
    isSpotlightSettled({
      tx: 900,
      ty: 800,
      x: 10,
      y: 20,
      target: 0,
      presence: 0,
      flare: 0,
      press: 0,
      ambient: false,
      visible: true,
      reduce: false,
    }),
    true,
  );

  // Visible active card still moving does not settle
  assert.equal(
    isSpotlightSettled({
      tx: 120,
      ty: 60,
      x: 100,
      y: 60,
      target: 1,
      presence: 1,
      flare: 0,
      press: 0,
      ambient: false,
      visible: true,
      reduce: false,
    }),
    false,
  );

  // Ambient card keeps running when visible and motion not reduced, settles under reduced motion
  assert.equal(
    isSpotlightSettled({
      tx: 100,
      ty: 60,
      x: 100,
      y: 60,
      target: 0.6,
      presence: 0.6,
      flare: 0,
      press: 0,
      ambient: true,
      visible: true,
      reduce: false,
    }),
    false,
  );
  assert.equal(
    isSpotlightSettled({
      tx: 100,
      ty: 60,
      x: 100,
      y: 60,
      target: 0.6,
      presence: 0.6,
      flare: 0,
      press: 0,
      ambient: true,
      visible: true,
      reduce: true,
    }),
    true,
  );
});

test("formatSpotlightGradient formats circle and beam shapes identically to SpotlightCard", () => {
  assert.equal(
    formatSpotlightGradient("circle", 220, 42.34, 18.67, "red 0%, transparent 100%"),
    "radial-gradient(circle 220.0px at 42.3px 18.7px, red 0%, transparent 100%)",
  );
  assert.equal(
    formatSpotlightGradient("beam", 200, 50, 100, "red 0%, transparent 100%"),
    "radial-gradient(110.0px 210.0px at 50.0px 0px, red 0%, transparent 100%)",
  );
  assert.equal(
    formatSpotlightGradient("beam", 200, 50, -100, "red 0%, transparent 100%"),
    "radial-gradient(110.0px 120.0px at 50.0px 0px, red 0%, transparent 100%)",
  );
});
