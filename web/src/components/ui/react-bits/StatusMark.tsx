/**
 * Adapted from React Bits (https://reactbits.dev) — StatusMark, TS + Tailwind variant.
 * Copyright (c) 2026 David Haz. Licensed under MIT + Commons Clause:
 * free to use/modify inside this application; the component itself may not
 * be sold or redistributed standalone. Local changes: Beacon design tokens,
 * zero-motion static fast-path with lazy-loaded animated variant.
 */

import React, { Suspense, lazy } from 'react';
import {
  MONITORING_STATUSES,
  StaticStatusMark,
  type AnimatedStatusMarkStatus,
  type MonitoringStatusMarkStatus,
  type StatusMarkProps,
  type StatusMarkStatus,
} from './StaticStatusMark';

export {
  StaticStatusMark,
  type AnimatedStatusMarkStatus,
  type MonitoringStatusMarkStatus,
  type StatusMarkProps,
  type StatusMarkStatus,
};

const LazyAnimatedStatusMark = lazy(() => import('./AnimatedStatusMark'));

const StatusMark: React.FC<StatusMarkProps> = (props) => {
  const status = props.status ?? 'pending';
  if (props.static || MONITORING_STATUSES.has(status)) {
    return <StaticStatusMark {...props} status={status} />;
  }
  return (
    <Suspense fallback={<StaticStatusMark {...props} status={status} />}>
      <LazyAnimatedStatusMark
        {...props}
        status={status as AnimatedStatusMarkStatus}
      />
    </Suspense>
  );
};

export default StatusMark;
