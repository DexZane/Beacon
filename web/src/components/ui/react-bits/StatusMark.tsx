/**
 * Adapted from React Bits (https://reactbits.dev) — StatusMark, TS + Tailwind variant.
 * Copyright (c) 2026 David Haz. Licensed under MIT + Commons Clause:
 * free to use/modify inside this application; the component itself may not
 * be sold or redistributed standalone. Local changes: Beacon design tokens,
 * lucide icons instead of @hugeicons, reduced-motion respect.
 */

import React, { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { animate, useMotionValue, useReducedMotion } from 'motion/react';
import { useI18n } from '@/i18n';

export type AnimatedStatusMarkStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
export type MonitoringStatusMarkStatus = 'online' | 'grace' | 'muted' | 'offline' | 'warning';
export type StatusMarkStatus = AnimatedStatusMarkStatus | MonitoringStatusMarkStatus;

export interface StatusMarkProps {
  status?: StatusMarkStatus;
  /**
   * When true, renders a lightweight static SVG glyph without spawning motion/react
   * animation hooks. Monitoring statuses (`online`, `grace`, `muted`, `offline`, `warning`)
   * always render in static mode regardless of this flag.
   */
  static?: boolean;
  progress?: number;
  label?: ReactNode;
  /**
   * Optional explicit accessible status label overriding the localized fallback when
   * `decorative={false}`.
   */
  ariaLabel?: string;
  /**
   * When true (default), renders as a decorative icon hidden from assistive technology
   * (`aria-hidden="true"`, no `role="status"`) so adjacent domain text serves as the
   * single accessible label. Pass `decorative={false}` for standalone icon-only usages
   * and provide an explicit `label` or rely on localized fallback status text.
   */
  decorative?: boolean;
  /**
   * Opt-in live region (`role="status"`). Only applied when `decorative={false}` and `live={true}`.
   */
  live?: boolean;
  color?: string;
  doneColor?: string;
  warningColor?: string;
  mutedColor?: string;
  errorColor?: string;
  size?: number;
  strokeWidth?: number;
  dashes?: number;
  fontSize?: number;
  spinDuration?: number;
  arcLength?: number;
  drawDuration?: number;
  fillOpacity?: number;
  strike?: boolean;
  strikeDelay?: number;
  className?: string;
  style?: CSSProperties;
}

const UI = { type: 'spring' as const, duration: 0.3, bounce: 0 };
const MORPH = { duration: 0.3, ease: [0.77, 0, 0.175, 1] as [number, number, number, number] };
const CHECK = 'M7.5 12.25 10.5 15.25 16.75 8.75';
const CROSS = 'M8.5 8.5 15.5 15.5M15.5 8.5 8.5 15.5';
const WARN_TRIANGLE = 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z';
const IDLE_DASH = 0.3;

const MONITORING_STATUSES = new Set<StatusMarkStatus>([
  'online',
  'grace',
  'muted',
  'offline',
  'warning',
]);

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function getFallbackSpokenStatus(status: StatusMarkStatus, t: (key: string) => string): string {
  switch (status) {
    case 'online':
      return t('public.status.online');
    case 'grace':
      return t('public.status.grace');
    case 'muted':
      return t('public.status.muted');
    case 'offline':
      return t('public.status.offline');
    case 'warning':
      return t('statusMark.warning');
    default:
      return t(`statusMark.${status}`);
  }
}

const StaticStatusMark: React.FC<StatusMarkProps> = ({
  status = 'online',
  label,
  ariaLabel,
  decorative = true,
  live = false,
  color,
  doneColor = 'var(--success)',
  warningColor = 'var(--warning)',
  mutedColor = 'var(--muted-foreground)',
  errorColor = 'var(--error)',
  size = 20,
  strokeWidth = 2,
  fontSize = 14,
  fillOpacity = 0.08,
  className = '',
  style,
}) => {
  const { t } = useI18n();
  const r = 10 - strokeWidth / 2;
  const resolvedColor =
    color !== undefined
      ? color
      : status === 'online' || status === 'done'
        ? doneColor
        : status === 'grace' || status === 'warning'
          ? warningColor
          : status === 'muted' || status === 'cancelled'
            ? mutedColor
            : status === 'offline' || status === 'failed'
              ? errorColor
              : 'currentColor';

  const spoken = ariaLabel ?? getFallbackSpokenStatus(status, t);
  const hasLabel = label !== undefined && label !== null;
  const exposeLive = !decorative && live;

  const renderGlyph = () => {
    switch (status) {
      case 'online':
      case 'done':
        return (
          <>
            <circle
              cx="12"
              cy="12"
              r={r}
              fill="currentColor"
              fillOpacity={fillOpacity}
              stroke="currentColor"
              strokeWidth={strokeWidth}
            />
            <path
              d={CHECK}
              fill="none"
              stroke="currentColor"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        );
      case 'grace':
      case 'warning':
        return (
          <>
            <path
              d={WARN_TRIANGLE}
              fill="currentColor"
              fillOpacity={fillOpacity}
              stroke="currentColor"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <line
              x1="12"
              y1="9"
              x2="12"
              y2="13.2"
              stroke="currentColor"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
            />
            <circle cx="12" cy="17" r={Math.max(1, strokeWidth * 0.52)} fill="currentColor" />
          </>
        );
      case 'muted':
      case 'cancelled':
        return (
          <>
            <circle
              cx="12"
              cy="12"
              r={r}
              fill="currentColor"
              fillOpacity={fillOpacity}
              stroke="currentColor"
              strokeWidth={strokeWidth}
            />
            <line
              x1="8"
              y1="12"
              x2="16"
              y2="12"
              stroke="currentColor"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
            />
          </>
        );
      case 'offline':
      case 'failed':
        return (
          <>
            <circle
              cx="12"
              cy="12"
              r={r}
              fill="currentColor"
              fillOpacity={fillOpacity}
              stroke="currentColor"
              strokeWidth={strokeWidth}
            />
            <path
              d={CROSS}
              fill="none"
              stroke="currentColor"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        );
      default:
        return (
          <circle
            cx="12"
            cy="12"
            r={r}
            fill="none"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeDasharray="3 3"
            strokeLinecap="round"
          />
        );
    }
  };

  return (
    <span
      className={`group relative inline-flex items-center align-middle leading-none [gap:calc(var(--sm-size)*0.42)] ${className}`}
      role={exposeLive ? 'status' : undefined}
      aria-hidden={decorative && !hasLabel ? true : undefined}
      data-status={status}
      data-static="true"
      style={
        {
          '--sm-size': `${size}px`,
          '--sm-stroke': strokeWidth,
          '--sm-color': resolvedColor,
          '--sm-font': `${fontSize}px`,
          ...style,
        } as CSSProperties
      }
    >
      <svg
        className="shrink-0 overflow-visible [color:var(--sm-color)]"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        role={!decorative && !hasLabel ? 'img' : undefined}
        aria-label={!decorative && !hasLabel ? spoken : undefined}
        aria-hidden={decorative || hasLabel || undefined}
      >
        {renderGlyph()}
      </svg>
      {!decorative && hasLabel ? (
        <span className="sr-only">{ariaLabel ? spoken : `${spoken}: `}</span>
      ) : null}
      {hasLabel ? (
        <span className="relative font-medium leading-[1.25] tracking-[-0.012em] [color:var(--sm-color)] [font-size:var(--sm-font)]">
          {label}
        </span>
      ) : null}
    </span>
  );
};

const AnimatedStatusMark: React.FC<
  StatusMarkProps & { status: AnimatedStatusMarkStatus }
> = ({
  status = 'pending',
  progress,
  label,
  ariaLabel,
  decorative = true,
  live = false,
  color = 'currentColor',
  doneColor = 'var(--success)',
  errorColor = 'var(--error)',
  size = 20,
  strokeWidth = 2,
  dashes = 8,
  fontSize = 14,
  spinDuration = 1100,
  arcLength = 0.68,
  drawDuration = 240,
  fillOpacity = 0.06,
  strike = true,
  strikeDelay = 60,
  className = '',
  style
}) => {
  const { t } = useI18n();
  const reduce = useReducedMotion();
  const r = 10 - strokeWidth / 2;
  const C = 2 * Math.PI * r;
  const P = C / Math.max(1, dashes);
  const determinate = status === 'running' && typeof progress === 'number' && Number.isFinite(progress);
  const indeterminate = status === 'running' && !determinate;
  const solid = status === 'running' || status === 'done' || status === 'failed';
  const targetArc = indeterminate ? clamp01(arcLength) : determinate ? clamp01(progress as number) : 1;

  const mode = useMotionValue(solid ? 1 : 0);
  const arc = useMotionValue(targetArc);
  const travel = useMotionValue(0);
  const ringRef = useRef<SVGCircleElement>(null);
  const geo = useRef({ C, P });
  geo.current = { C, P };
  const gen = useRef(0);

  const writeDash = () => {
    const g = geo.current;
    const m = mode.get();
    const a = arc.get();
    const dash = IDLE_DASH * g.P + (a * g.C - IDLE_DASH * g.P) * m;
    const gap = (1 - IDLE_DASH) * g.P + ((1 - a) * g.C - (1 - IDLE_DASH) * g.P) * m;
    if (ringRef.current) ringRef.current.style.opacity = dash <= 0.01 ? '0' : '';
    ringRef.current?.setAttribute('stroke-dasharray', `${Math.max(0, dash)} ${Math.max(0, gap)}`);
  };
  useLayoutEffect(() => {
    writeDash();
    ringRef.current?.setAttribute('stroke-dashoffset', String(travel.get()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [C, P]);
  useEffect(() => {
    const offs = [
      mode.on('change', writeDash),
      arc.on('change', writeDash),
      travel.on('change', (v: number) => ringRef.current?.setAttribute('stroke-dashoffset', String(v)))
    ];
    return () => {
      offs.forEach(off => off());
      mode.stop();
      arc.stop();
      travel.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const g = ++gen.current;
    if (reduce) {
      mode.jump(solid ? 1 : 0);
      arc.jump(targetArc);
      travel.jump(0);
      return;
    }
    if (mode.get() === 0) arc.jump(targetArc);
    animate(mode, solid ? 1 : 0, MORPH);
    animate(arc, targetArc, UI);
    if (indeterminate) {
      const t0 = travel.get();
      animate(travel, [t0, t0 - C], { duration: spinDuration / 1000, ease: 'linear', repeat: Infinity });
      return;
    }
    const unit = determinate ? C : P;
    const to = Math.floor(travel.get() / unit) * unit;
    animate(travel, to, UI).then(() => {
      if (gen.current === g) travel.jump(0);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, determinate, targetArc, reduce, C, P, spinDuration]);

  const spoken =
    ariaLabel ??
    t(`statusMark.${status}`) + (determinate ? `, ${Math.round(clamp01(progress as number) * 100)}%` : '');
  const hasLabel = label !== undefined && label !== null;
  const exposeLive = !decorative && live;

  return (
    <span
      className={`group relative inline-flex items-center align-middle leading-none [gap:calc(var(--sm-size)*0.42)] ${className}`}
      role={exposeLive ? 'status' : undefined}
      aria-hidden={decorative && !hasLabel ? true : undefined}
      data-status={status}
      data-indeterminate={indeterminate ? '' : undefined}
      data-strike={strike ? '' : undefined}
      style={
        {
          '--sm-size': `${size}px`,
          '--sm-stroke': strokeWidth,
          '--sm-color': color,
          '--sm-done': doneColor,
          '--sm-error': errorColor,
          '--sm-fill': fillOpacity,
          '--sm-font': `${fontSize}px`,
          '--sm-draw': `${drawDuration}ms`,
          '--sm-strike-delay': `${120 + strikeDelay}ms`,
          '--sm-check-delay': '120ms',
          ...style
        } as CSSProperties
      }
    >
      <svg
        className="shrink-0 overflow-visible motion-safe:group-data-[status=done]:animate-[sm-settle_350ms_ease-out] motion-safe:group-data-[status=failed]:animate-[sm-settle_350ms_ease-out] [color:var(--sm-color)] [transition:color_200ms_ease] group-data-[status=done]:[color:var(--sm-done)] group-data-[status=failed]:[color:var(--sm-error)]"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        role={!decorative && !hasLabel ? 'img' : undefined}
        aria-label={!decorative && !hasLabel ? spoken : undefined}
        aria-hidden={decorative || hasLabel || undefined}
      >
        <circle
          className="[fill:currentColor] [stroke:currentColor] [stroke-width:var(--sm-stroke)] [fill-opacity:0] [stroke-opacity:0] [transition:fill-opacity_180ms_ease,stroke-opacity_200ms_ease] group-data-[status=running]:[stroke-opacity:0.2] group-data-[status=done]:[fill-opacity:var(--sm-fill)] group-data-[status=failed]:[fill-opacity:var(--sm-fill)]"
          cx="12"
          cy="12"
          r={r}
          transform="rotate(-90 12 12)"
        />
        <circle
          ref={ringRef}
          className="fill-none [stroke:currentColor] [stroke-width:var(--sm-stroke)] [stroke-linecap:round] opacity-[0.55] [transition:opacity_200ms_ease] group-data-[status=running]:opacity-100 group-data-[status=done]:opacity-100 group-data-[status=failed]:opacity-100"
          cx="12"
          cy="12"
          r={r}
          transform="rotate(-90 12 12)"
        />
        <path
          className="fill-none [stroke:currentColor] [stroke-width:var(--sm-stroke)] [stroke-linecap:round] [stroke-linejoin:round] [stroke-dasharray:1_2] [stroke-dashoffset:1.05] opacity-0 [transition:stroke-dashoffset_160ms_cubic-bezier(0.23,1,0.32,1),opacity_0ms_linear_160ms] group-data-[status=done]:[stroke-dashoffset:0] group-data-[status=done]:opacity-100 group-data-[status=done]:[transition:stroke-dashoffset_var(--sm-draw)_cubic-bezier(0.23,1,0.32,1)_var(--sm-check-delay),opacity_0ms_linear_var(--sm-check-delay)] motion-reduce:[stroke-dashoffset:0] motion-reduce:[transition:opacity_200ms_ease] motion-reduce:group-data-[status=done]:[transition:opacity_200ms_ease]"
          d={CHECK}
          pathLength="1"
        />
        <path
          className="fill-none [stroke:currentColor] [stroke-width:var(--sm-stroke)] [stroke-linecap:round] [stroke-linejoin:round] [stroke-dasharray:1_2] [stroke-dashoffset:1.05] opacity-0 [transition:stroke-dashoffset_160ms_cubic-bezier(0.23,1,0.32,1),opacity_0ms_linear_160ms] group-data-[status=failed]:[stroke-dashoffset:0] group-data-[status=failed]:opacity-100 group-data-[status=failed]:[transition:stroke-dashoffset_var(--sm-draw)_cubic-bezier(0.23,1,0.32,1)_var(--sm-check-delay),opacity_0ms_linear_var(--sm-check-delay)] group-data-[status=cancelled]:[stroke-dashoffset:0] group-data-[status=cancelled]:opacity-100 group-data-[status=cancelled]:[transition:stroke-dashoffset_var(--sm-draw)_cubic-bezier(0.23,1,0.32,1)_var(--sm-check-delay),opacity_0ms_linear_var(--sm-check-delay)] motion-reduce:[stroke-dashoffset:0] motion-reduce:[transition:opacity_200ms_ease] motion-reduce:group-data-[status=failed]:[transition:opacity_200ms_ease] motion-reduce:group-data-[status=cancelled]:[transition:opacity_200ms_ease]"
          d={CROSS}
          pathLength="1"
        />
      </svg>
      {!decorative && hasLabel ? (
        <span className="sr-only">{ariaLabel ? spoken : `${spoken}: `}</span>
      ) : null}
      {hasLabel ? (
        <span className="relative font-medium leading-[1.25] tracking-[-0.012em] opacity-75 [color:var(--sm-color)] [font-size:var(--sm-font)] [transition:opacity_200ms_ease] group-data-[status=running]:opacity-100 group-data-[status=done]:opacity-70 group-data-[status=failed]:opacity-100 group-data-[status=cancelled]:opacity-[0.55]">
          {label}
          <span
            className="pointer-events-none absolute inset-x-0 top-1/2 origin-left [transform:scaleX(0)] bg-current [translate:0_-50%] [height:max(1px,calc(var(--sm-font)/14))] [transition:transform_160ms_cubic-bezier(0.23,1,0.32,1)] group-data-[status=done]:group-data-[strike]:[transform:scaleX(1)] group-data-[status=done]:group-data-[strike]:[transition:transform_280ms_cubic-bezier(0.23,1,0.32,1)_var(--sm-strike-delay)] motion-reduce:[transform:scaleX(1)]! motion-reduce:opacity-0 motion-reduce:[transition:opacity_200ms_ease] motion-reduce:group-data-[status=done]:group-data-[strike]:opacity-100 motion-reduce:group-data-[status=done]:group-data-[strike]:[transition:opacity_200ms_ease]"
            aria-hidden="true"
          />
        </span>
      ) : null}
    </span>
  );
};

const StatusMark: React.FC<StatusMarkProps> = (props) => {
  const status = props.status ?? 'pending';
  if (props.static || MONITORING_STATUSES.has(status)) {
    return <StaticStatusMark {...props} status={status} />;
  }
  return (
    <AnimatedStatusMark
      {...props}
      status={status as AnimatedStatusMarkStatus}
    />
  );
};

export default StatusMark;
