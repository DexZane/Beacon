/**
 * Adapted from React Bits (https://reactbits.dev) — StatusMark, TS + Tailwind variant.
 * Copyright (c) 2026 David Haz. Licensed under MIT + Commons Clause:
 * free to use/modify inside this application; the component itself may not
 * be sold or redistributed standalone. Local changes: Beacon design tokens,
 * zero-motion static SVG extraction, reduced-motion respect.
 */

import React, { type CSSProperties, type ReactNode } from 'react';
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

export const CHECK_PATH = 'M7.5 12.25 10.5 15.25 16.75 8.75';
export const CROSS_PATH = 'M8.5 8.5 15.5 15.5M15.5 8.5 8.5 15.5';
const WARN_TRIANGLE = 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z';

export const MONITORING_STATUSES = new Set<StatusMarkStatus>([
  'online',
  'grace',
  'muted',
  'offline',
  'warning',
]);

export function getFallbackSpokenStatus(status: StatusMarkStatus, t: (key: string) => string): string {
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

export const StaticStatusMark: React.FC<StatusMarkProps> = ({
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
              d={CHECK_PATH}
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
              d={CROSS_PATH}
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

export default StaticStatusMark;
