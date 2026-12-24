export type SpotlightShape = 'circle' | 'beam';

export type RectBox = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const falloff = (color: string, softness: number): string => {
  const soft = clamp(softness, 0, 1);
  const core = (1 - soft) ** 1.5 * 0.85;
  const stop = (alpha: number, at: number) =>
    `color-mix(in srgb, ${color} ${(alpha * 100).toFixed(2)}%, transparent) ${(at * 100).toFixed(2)}%`;
  const list = [stop(1, 0)];
  for (let i = 0; i <= 14; i++) {
    const t = core + ((1 - core) * i) / 14;
    const g = (t - core) / (1 - core);
    const smooth = 1 - g * g * (3 - 2 * g);
    const glow = Math.exp(-4.6 * g * g) * (1 - g ** 6);
    list.push(stop(smooth + (glow - smooth) * soft, t));
  }
  return list.join(', ');
};

export const distanceToRect = (pointerX: number, pointerY: number, rect: RectBox): number => {
  const localX = pointerX - rect.left;
  const localY = pointerY - rect.top;
  return Math.hypot(
    Math.max(0, -localX, localX - rect.width),
    Math.max(0, -localY, localY - rect.height)
  );
};

export const computePointerTarget = (
  pointerX: number,
  pointerY: number,
  rect: RectBox,
  proximity: number
): { tx: number; ty: number; gap: number; target: number } => {
  const tx = pointerX - rect.left;
  const ty = pointerY - rect.top;
  const gap = Math.hypot(Math.max(0, -tx, tx - rect.width), Math.max(0, -ty, ty - rect.height));
  let target = 0;
  if (gap === 0) {
    target = 1;
  } else if (proximity > 0) {
    target = Math.max(0, 1 - gap / proximity) ** 2;
  }
  return { tx, ty, gap, target };
};

export const shouldWakeForPointer = (params: {
  rect: RectBox | null;
  rectDirty: boolean;
  pointerX: number;
  pointerY: number;
  proximity: number;
  presence: number;
  flare: number;
  isTargetInside: boolean;
}): boolean => {
  const { rect, rectDirty, pointerX, pointerY, proximity, presence, flare, isTargetInside } = params;
  if (presence > 0 || flare > 0 || isTargetInside) return true;
  if (rect === null || rectDirty) return true;
  const gap = distanceToRect(pointerX, pointerY, rect);
  if (gap === 0) return true;
  return proximity > 0 && gap < proximity;
};

export const shouldSkipHiddenInterpolation = (params: {
  target: number;
  presence: number;
  flare: number;
  press: number;
}): boolean =>
  params.target === 0 && params.presence === 0 && params.flare === 0 && params.press === 0;

export const isSpotlightSettled = (params: {
  tx: number;
  ty: number;
  x: number;
  y: number;
  target: number;
  presence: number;
  flare: number;
  press: number;
  ambient: boolean;
  visible: boolean;
  reduce: boolean;
}): boolean => {
  if (params.ambient && params.visible && !params.reduce) return false;
  if (
    shouldSkipHiddenInterpolation({
      target: params.target,
      presence: params.presence,
      flare: params.flare,
      press: params.press
    })
  ) {
    return true;
  }
  const moving = Math.abs(params.tx - params.x) > 0.1 || Math.abs(params.ty - params.y) > 0.1;
  return !moving && params.presence === params.target && params.flare === params.press;
};

export const formatSpotlightGradient = (
  shape: SpotlightShape,
  size: number,
  x: number,
  y: number,
  stops: string
): string => {
  if (shape === 'beam') {
    const reach = Math.max(size * 0.6, y + size * 0.55);
    return `radial-gradient(${(size * 0.55).toFixed(1)}px ${reach.toFixed(1)}px at ${x.toFixed(1)}px 0px, ${stops})`;
  }
  return `radial-gradient(circle ${size.toFixed(1)}px at ${x.toFixed(1)}px ${y.toFixed(1)}px, ${stops})`;
};
