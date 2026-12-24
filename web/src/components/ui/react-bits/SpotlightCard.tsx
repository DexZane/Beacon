/**
 * Adapted from React Bits (https://reactbits.dev) — SpotlightCard, TS + Tailwind variant.
 * Copyright (c) 2026 David Haz. Licensed under MIT + Commons Clause:
 * free to use/modify inside this application; the component itself may not
 * be sold or redistributed standalone. Local changes: Beacon design tokens,
 * lucide icons instead of @hugeicons, reduced-motion respect.
 */

import React, { useEffect, useMemo, useRef } from 'react';
import {
  clamp,
  computePointerTarget,
  falloff,
  formatSpotlightGradient,
  isSpotlightSettled,
  shouldSkipHiddenInterpolation,
  shouldWakeForPointer,
  type RectBox,
  type SpotlightShape
} from './spotlightMath';

export type { SpotlightShape };

export type SpotlightCardProps = React.HTMLAttributes<HTMLDivElement> & {
  spotlightColor?: string;
  intensity?: number;
  spotlightSize?: number;
  softness?: number;
  shape?: SpotlightShape;
  borderGlow?: number;
  proximity?: number;
  smoothing?: number;
  ambient?: boolean;
  flare?: boolean;
  grain?: number;
  theme?: 'dark' | 'light';
};

type Palette = { surface: string; border: string; shadow: string; light: string; fill: number; edge: number };

type Settings = {
  shape: SpotlightShape;
  fill: string;
  edge: string;
  size: number;
  intensity: number;
  borderGlow: number;
  proximity: number;
  smoothing: number;
  ambient: boolean;
  flare: boolean;
  grain: number;
};

type CoordinatorCard = {
  onPointerMove: (x: number, y: number, target: Node | null) => boolean;
  onPointerUp: (pointerType: string) => boolean;
  onPointerOut: () => boolean;
  onScrollOrResize: (pointerActive: boolean) => boolean;
  markRectDirty: () => void;
  measure: () => void;
  step: (now: number, pointer: { x: number; y: number; active: boolean }) => boolean;
  resetClock: (now: number) => void;
};

const THEMES: Record<'dark' | 'light', Palette> = {
  dark: {
    surface: 'transparent',
    border: 'transparent',
    shadow: 'none',
    light: 'var(--primary)',
    fill: 1,
    edge: 1
  },
  light: {
    surface: 'transparent',
    border: 'transparent',
    shadow: 'none',
    light: 'var(--primary)',
    fill: 0.28,
    edge: 0.7
  }
};

const SHAPES: SpotlightShape[] = ['circle', 'beam'];

const NOISE =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

const CARD = 'relative isolate overflow-hidden rounded-[inherit]';

/**
 * Module-level coordinator shared across all mounted SpotlightCard instances.
 * Owns one set of global window/document listeners and executes a single
 * two-phase requestAnimationFrame pass (all rect reads before any style writes).
 */
const coordinator = (() => {
  const cards = new Set<CoordinatorCard>();
  const pending = new Set<CoordinatorCard>();
  const pointer = { x: 0, y: 0, active: false };
  let rafId = 0;
  let listenersAttached = false;

  const ensureFrame = () => {
    if (rafId !== 0 || pending.size === 0) return;
    rafId = requestAnimationFrame(flush);
  };

  const schedule = (card: CoordinatorCard) => {
    if (!cards.has(card)) return;
    if (!pending.has(card)) {
      card.resetClock(performance.now());
      pending.add(card);
    }
    ensureFrame();
  };

  const flush = (now: number) => {
    rafId = 0;
    if (pending.size === 0) return;

    const batch = Array.from(pending);
    pending.clear();

    // Phase 1 (READ): refresh all dirty card rects and active focus rects before any DOM writes.
    for (const card of batch) {
      if (cards.has(card)) {
        card.measure();
      }
    }

    // Phase 2 (WRITE): step animation physics and apply style writes.
    for (const card of batch) {
      if (!cards.has(card)) continue;
      if (card.step(now, pointer)) {
        pending.add(card);
      }
    }

    if (pending.size > 0 && rafId === 0) {
      rafId = requestAnimationFrame(flush);
    }
  };

  const onMove = (event: PointerEvent) => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.active = true;
    const target = event.target as Node | null;
    for (const card of cards) {
      if (card.onPointerMove(pointer.x, pointer.y, target)) {
        schedule(card);
      }
    }
  };

  const onUp = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') pointer.active = false;
    for (const card of cards) {
      if (card.onPointerUp(event.pointerType)) {
        schedule(card);
      }
    }
  };

  const onOut = (event: PointerEvent) => {
    if (event.relatedTarget) return;
    pointer.active = false;
    for (const card of cards) {
      if (card.onPointerOut()) {
        schedule(card);
      }
    }
  };

  const onScrollOrResize = () => {
    for (const card of cards) {
      card.markRectDirty();
      if (card.onScrollOrResize(pointer.active)) {
        schedule(card);
      }
    }
  };

  const attachListeners = () => {
    if (listenersAttached) return;
    listenersAttached = true;
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    window.addEventListener('pointercancel', onUp, { passive: true });
    window.addEventListener('scroll', onScrollOrResize, { capture: true, passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });
    document.addEventListener('pointerout', onOut);
  };

  const detachListeners = () => {
    if (!listenersAttached) return;
    listenersAttached = false;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    window.removeEventListener('scroll', onScrollOrResize, { capture: true });
    window.removeEventListener('resize', onScrollOrResize);
    document.removeEventListener('pointerout', onOut);
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    pointer.active = false;
  };

  return {
    pointer,
    register(card: CoordinatorCard) {
      cards.add(card);
      attachListeners();
    },
    unregister(card: CoordinatorCard) {
      cards.delete(card);
      pending.delete(card);
      if (cards.size === 0) {
        detachListeners();
      }
    },
    schedule,
    markAllRectsDirty() {
      for (const card of cards) {
        card.markRectDirty();
      }
    },
    setPointer(x: number, y: number, active: boolean) {
      pointer.x = x;
      pointer.y = y;
      pointer.active = active;
    }
  };
})();

const SpotlightCard = ({
  children,
  className = '',
  style,
  spotlightColor,
  intensity = 0.15,
  spotlightSize = 240,
  softness = 0.7,
  shape = 'circle',
  borderGlow = 0.6,
  proximity = 80,
  smoothing = 0.3,
  ambient = false,
  flare = true,
  grain = 0,
  theme = 'dark',
  ...rest
}: SpotlightCardProps) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const lightRef = useRef<HTMLSpanElement>(null);
  const grainRef = useRef<HTMLSpanElement>(null);
  const edgeRef = useRef<HTMLSpanElement>(null);
  const wakeOnSettingsRef = useRef<(() => void) | null>(null);
  const palette = THEMES[theme] ?? THEMES.dark;
  const color = spotlightColor ?? palette.light;
  const form = SHAPES.includes(shape) ? shape : 'circle';
  const fill = useMemo(() => falloff(color, softness), [color, softness]);
  const edge = useMemo(() => falloff(color, 1), [color]);
  const size = Math.max(20, spotlightSize);
  const normalizedIntensity = clamp(intensity, 0, 1) * palette.fill;
  const normalizedBorderGlow = clamp(borderGlow, 0, 1) * palette.edge;
  const normalizedProximity = Math.max(0, proximity);
  const normalizedSmoothing = clamp(smoothing, 0, 1);
  const normalizedGrain = clamp(grain, 0, 1);

  const settings: Settings = {
    shape: form,
    fill,
    edge,
    size,
    intensity: normalizedIntensity,
    borderGlow: normalizedBorderGlow,
    proximity: normalizedProximity,
    smoothing: normalizedSmoothing,
    ambient,
    flare,
    grain: normalizedGrain
  };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Only wake when visual spotlight props actually change (wakeOnSettingsRef is null on initial mount).
  useEffect(() => {
    wakeOnSettingsRef.current?.();
  }, [
    form,
    fill,
    edge,
    size,
    normalizedIntensity,
    normalizedBorderGlow,
    normalizedProximity,
    normalizedSmoothing,
    ambient,
    flare,
    normalizedGrain
  ]);

  useEffect(() => {
    const root = rootRef.current;
    const light = lightRef.current;
    const noise = grainRef.current;
    const edgeEl = edgeRef.current;
    if (!root || !light || !noise || !edgeEl) return undefined;

    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const state = { x: 0, y: 0, presence: 0, flare: 0, time: Math.random() * 60, pressed: false, visible: true };
    const drawn = {
      light: '',
      edge: '',
      noise: '',
      lightOpacity: '0',
      edgeOpacity: '0',
      noiseOpacity: '0'
    };
    let rect: RectBox | null = null;
    let rectDirty = true;
    let focus: Element | null = null;
    let focusRect: RectBox | null = null;
    let last = performance.now();

    const setOpacity = (
      el: HTMLSpanElement,
      key: 'lightOpacity' | 'edgeOpacity' | 'noiseOpacity',
      value: string
    ) => {
      if (drawn[key] !== value) {
        drawn[key] = value;
        el.style.opacity = value;
      }
    };

    const paint = (s: Settings) => {
      if (state.presence === 0) {
        setOpacity(light, 'lightOpacity', '0');
        setOpacity(edgeEl, 'edgeOpacity', '0');
        setOpacity(noise, 'noiseOpacity', '0');
        return;
      }

      const nextSize = s.size * (1 + 0.2 * state.flare);
      const boost = 1 + 0.7 * state.flare;
      const fillGrad = formatSpotlightGradient(s.shape, nextSize, state.x, state.y, s.fill);
      const rimGrad = formatSpotlightGradient(
        s.shape,
        nextSize * 0.6,
        state.x,
        s.shape === 'beam' ? 0 : state.y,
        s.edge
      );
      if (fillGrad !== drawn.light) {
        drawn.light = fillGrad;
        light.style.background = fillGrad;
      }
      if (rimGrad !== drawn.edge) {
        drawn.edge = rimGrad;
        edgeEl.style.background = rimGrad;
      }
      setOpacity(light, 'lightOpacity', String(Math.min(1, state.presence * s.intensity * boost)));
      setOpacity(edgeEl, 'edgeOpacity', String(Math.min(1, state.presence * s.borderGlow * boost)));

      const grainy =
        s.grain > 0
          ? formatSpotlightGradient(s.shape, nextSize, state.x, state.y, '#000 0%, transparent 100%')
          : 'none';
      if (grainy !== drawn.noise) {
        drawn.noise = grainy;
        noise.style.webkitMaskImage = grainy;
        noise.style.maskImage = grainy;
      }
      setOpacity(noise, 'noiseOpacity', String(state.presence * s.grain));
    };

    const card: CoordinatorCard = {
      resetClock(now: number) {
        last = now;
      },
      markRectDirty() {
        rectDirty = true;
      },
      onPointerMove(x: number, y: number, target: Node | null) {
        return shouldWakeForPointer({
          rect,
          rectDirty,
          pointerX: x,
          pointerY: y,
          proximity: settingsRef.current.proximity,
          presence: state.presence,
          flare: state.flare,
          isTargetInside: target !== null && root.contains(target)
        });
      },
      onPointerUp(pointerType: string) {
        if (!state.pressed && pointerType === 'mouse') return false;
        const wasActive = state.pressed || state.presence > 0 || state.flare > 0;
        state.pressed = false;
        return wasActive;
      },
      onPointerOut() {
        return state.presence > 0 || state.flare > 0 || state.pressed || settingsRef.current.ambient;
      },
      onScrollOrResize(pointerActive: boolean) {
        return pointerActive || state.presence > 0 || state.flare > 0 || focus !== null;
      },
      measure() {
        if (rectDirty || rect === null) {
          const r = root.getBoundingClientRect();
          rect = { left: r.left, top: r.top, width: r.width, height: r.height };
          rectDirty = false;
        }
        if (focus && root.contains(focus)) {
          const b = focus.getBoundingClientRect();
          focusRect = { left: b.left, top: b.top, width: b.width, height: b.height };
        } else {
          focus = null;
          focusRect = null;
        }
      },
      step(now: number, pointer: { x: number; y: number; active: boolean }) {
        const s = settingsRef.current;
        const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
        last = now;
        const r = rect ?? { left: 0, top: 0, width: 0, height: 0 };

        let tx = state.x;
        let ty = state.y;
        let target = 0;

        if (focusRect) {
          tx = focusRect.left + focusRect.width / 2 - r.left;
          ty = focusRect.top + focusRect.height / 2 - r.top;
          target = 1;
        } else if (pointer.active) {
          const computed = computePointerTarget(pointer.x, pointer.y, r, s.proximity);
          tx = computed.tx;
          ty = computed.ty;
          target = computed.target;
        }

        if (target < 0.6 && s.ambient && state.visible) {
          if (!reduce) state.time += dt;
          const drift = 0.6 - target;
          tx += (r.width * (0.5 + 0.34 * Math.sin(state.time * 0.43)) - tx) * (drift / 0.6);
          ty += (r.height * (0.5 + 0.3 * Math.sin(state.time * 0.61 + 1.3)) - ty) * (drift / 0.6);
          target = 0.6;
        }

        const press = state.pressed && s.flare && !reduce ? 1 : 0;
        const skipHidden = shouldSkipHiddenInterpolation({
          target,
          presence: state.presence,
          flare: state.flare,
          press
        });

        if (!skipHidden) {
          if (state.presence < 0.02 && target > 0 && !s.ambient) {
            state.x = tx;
            state.y = ty;
          }
          const follow = reduce || s.smoothing === 0 ? 1 : 1 - Math.exp(-dt / (0.015 + s.smoothing * 0.22));
          state.x += (tx - state.x) * follow;
          state.y += (ty - state.y) * follow;
          const fade = reduce ? 1 : 1 - Math.exp(-dt / (target > state.presence ? 0.1 : 0.32));
          state.presence += (target - state.presence) * fade;
          if (Math.abs(target - state.presence) < 0.002) state.presence = target;
          state.flare += (press - state.flare) * (1 - Math.exp(-dt / (press ? 0.05 : 0.28)));
          if (Math.abs(press - state.flare) < 0.002) state.flare = press;
          paint(s);
        }

        return !isSpotlightSettled({
          tx,
          ty,
          x: state.x,
          y: state.y,
          target,
          presence: state.presence,
          flare: state.flare,
          press,
          ambient: s.ambient,
          visible: state.visible,
          reduce
        });
      }
    };

    wakeOnSettingsRef.current = () => {
      if (
        settingsRef.current.ambient ||
        state.presence > 0 ||
        state.flare > 0 ||
        focus !== null ||
        coordinator.pointer.active
      ) {
        coordinator.schedule(card);
      }
    };

    const onDown = (event: PointerEvent) => {
      coordinator.setPointer(event.clientX, event.clientY, true);
      state.pressed = true;
      coordinator.schedule(card);
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!(event.target instanceof Element) || !event.target.matches(':focus-visible')) return;
      focus = event.target;
      coordinator.schedule(card);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (root.contains(event.relatedTarget as Node | null)) return;
      focus = null;
      focusRect = null;
      if (state.presence > 0 || state.flare > 0 || settingsRef.current.ambient) {
        coordinator.schedule(card);
      }
    };

    const intersectionObserver = new IntersectionObserver(entries => {
      state.visible = entries.some(entry => entry.isIntersecting);
      if (state.visible && settingsRef.current.ambient) {
        coordinator.schedule(card);
      }
    });
    intersectionObserver.observe(root);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        coordinator.markAllRectsDirty();
        if (state.presence > 0 || state.flare > 0 || focus !== null) {
          coordinator.schedule(card);
        }
      });
      resizeObserver.observe(root);
    }

    coordinator.register(card);
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);

    if (settingsRef.current.ambient) {
      coordinator.schedule(card);
    }

    return () => {
      coordinator.unregister(card);
      intersectionObserver.disconnect();
      resizeObserver?.disconnect();
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      wakeOnSettingsRef.current = null;
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className={`${CARD}${className ? ` ${className}` : ''}`}
      style={
        {
          '--spotlight-card-surface': palette.surface,
          '--spotlight-card-border': palette.border,
          '--spotlight-card-shadow': palette.shadow,
          ...style
        } as React.CSSProperties
      }
      {...rest}
    >
      {children}
      {/* Glow sits above the (opaque) card background but below the edge
          highlight; pointer-events-none keeps content interactive. */}
      <span
        ref={lightRef}
        className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit] opacity-0"
        aria-hidden="true"
      />
      <span
        ref={grainRef}
        className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit] bg-[length:160px_160px] opacity-0 mix-blend-overlay"
        style={{ backgroundImage: NOISE }}
        aria-hidden="true"
      />
      <span
        className="pointer-events-none absolute inset-0 z-[2] rounded-[inherit] p-px [background:var(--spotlight-card-border)] [-webkit-mask:linear-gradient(#000_0_0)_content-box,linear-gradient(#000_0_0)] [-webkit-mask-composite:xor] [mask:linear-gradient(#000_0_0)_content-box_exclude,linear-gradient(#000_0_0)]"
        aria-hidden="true"
      />
      <span
        ref={edgeRef}
        className="pointer-events-none absolute inset-0 z-[2] rounded-[inherit] p-px opacity-0 [-webkit-mask:linear-gradient(#000_0_0)_content-box,linear-gradient(#000_0_0)] [-webkit-mask-composite:xor] [mask:linear-gradient(#000_0_0)_content-box_exclude,linear-gradient(#000_0_0)]"
        aria-hidden="true"
      />
    </div>
  );
};

export default SpotlightCard;
