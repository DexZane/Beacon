/**
 * Adapted from React Bits (https://reactbits.dev) — ActivityRibbon, TS + Tailwind variant.
 * Copyright (c) 2026 David Haz. Licensed under MIT + Commons Clause:
 * free to use/modify inside this application; the component itself may not
 * be sold or redistributed standalone. Local changes: Beacon design tokens,
 * lucide icons instead of @hugeicons, reduced-motion respect.
 */
import {
  memo,
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  type CSSProperties,
  type PointerEvent
} from 'react';

export type ActivityPoint = {
  label: string;
  value: number;
  /** Sample timed out / was lost: rendered as a red tick, breaks the line. */
  timeout?: boolean;
};
export interface ActivityRibbonProps {
  data?: ActivityPoint[];
  label?: string;
  unit?: string;
  index?: number;
  defaultIndex?: number;
  onIndexChange?: (index: number, point: ActivityPoint) => void;
  formatValue?: (value: number) => string;
  color?: string;
  width?: number | string;
  /** Hide header/readout for inline sparkline use. */
  compact?: boolean;
  height?: number;
  strokeWidth?: number;
  showGrid?: boolean;
  showDelta?: boolean;
  rounded?: boolean;
  showRange?: boolean;
  className?: string;
}
const sample = [
  1840, 2120, 2590, 2110, 2160, 1370, 1720, 3310, 3940, 3580, 3020, 3120, 2840, 3430, 4860, 4570, 5440, 6170, 5820,
  6530, 5860, 4720, 3910, 4370, 4140, 3810, 4990, 5560, 6120, 5880, 7130, 7590, 8240, 7530, 7660, 6630, 5260, 5050,
  4720, 4860, 5490, 5300, 6530, 6670, 6220, 5170, 5580, 5910
].map((value, i) => ({ label: `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`, value }));
const format = new Intl.NumberFormat('en-US');
const clamp = (i: number, n: number) => Math.max(0, Math.min(n - 1, Math.round(i)));
function Readout({ text, index, measure }: { text: string; index: number; measure: string }) {
  const [roll, setRoll] = useState({
    from: { text, index },
    to: { text, index },
    direction: 1,
    position: 0,
    velocity: 0
  });
  const target = useRef({ text, index });
  const start = useRef(() => {});

  useLayoutEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const wheel = { from: target.current, to: target.current, direction: 1, position: 0, velocity: 0 };
    let frame = 0;
    let last = 0;
    function settle() {
      cancelAnimationFrame(frame);
      frame = 0;
      wheel.from = wheel.to = target.current;
      wheel.position = wheel.velocity = 0;
      setRoll({ ...wheel });
    }
    function tick(now: number) {
      const goal = target.current;
      const reverse = (goal.index - wheel.from.index) * wheel.direction < 0;
      const dest = goal.text === wheel.from.text ? 0 : goal.text === wheel.to.text ? 1 : reverse ? -1 : 2;
      const dt = Math.max(0, Math.min((now - last) / 1000, 0.05));
      last = now;
      const rate = dest === 2 || dest === -1 ? 18 : 27;
      const distance = wheel.position - dest;
      const slope = wheel.velocity + rate * distance;
      const decay = Math.exp(-rate * dt);
      wheel.position = dest + (distance + slope * dt) * decay;
      wheel.velocity = (wheel.velocity - rate * slope * dt) * decay;
      if (dest === 2 && wheel.position >= 1) {
        wheel.from = wheel.to;
        wheel.to = goal;
        wheel.position -= 1;
      } else if (dest === -1 && wheel.position <= 0) {
        wheel.to = wheel.from;
        wheel.from = goal;
        wheel.position += 1;
      }
      if ((dest === 0 && wheel.position < 0.002) || (dest === 1 && wheel.position > 0.998)) {
        settle();
        return;
      }
      setRoll({ ...wheel });
      frame = requestAnimationFrame(tick);
    }
    start.current = () => {
      const next = target.current;
      if (reduced.matches) {
        settle();
        return;
      }
      if (frame) {
        if (wheel.position < 0.03 && (next.index - wheel.from.index) * wheel.direction > 0) wheel.to = next;
        return;
      }
      if (next.text === wheel.from.text) {
        wheel.from = next;
        return;
      }
      wheel.direction = next.index >= wheel.from.index ? 1 : -1;
      wheel.to = next;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };
    reduced.addEventListener('change', settle);
    return () => {
      cancelAnimationFrame(frame);
      reduced.removeEventListener('change', settle);
    };
  }, []);
  useLayoutEffect(() => {
    target.current = { text, index };
    start.current();
  }, [text, index]);

  const before = Array.from(roll.from.text);
  const after = Array.from(roll.to.text);
  const aligned = before.length === after.length;
  const blur = Math.min(1.05, Math.abs(roll.velocity) * 0.072);
  const style = (offset: number) => {
    const y = (offset - roll.position) * roll.direction;
    return {
      transform: `translateY(${y * 84}%) scaleY(${1 - y * y * 0.15})`,
      opacity: Math.min(1, (1 - Math.abs(y)) * 2.5),
      filter: blur > 0.1 ? `blur(${blur.toFixed(2)}px)` : undefined
    };
  };
  return (
    <span
      className="text-[34px] leading-[40px] font-medium tracking-[-.055em] inline-grid whitespace-pre before:content-[attr(data-measure)] before:invisible before:[grid-area:1/1]"
      data-measure={measure}
    >
      <span className="flex [grid-area:1/1] -my-[4px] -mx-[6px] py-[4px] px-[6px] [mask-image:linear-gradient(to_bottom,transparent,#000_21%,#000_81%,transparent)]">
        {(aligned ? before : [roll.from.text]).map((char, i) => {
          const next = aligned ? after[i] : roll.to.text;
          return (
            <span className="relative" key={i}>
              {char === next ? (
                char
              ) : (
                <>
                  <span className="block" style={style(0)}>
                    {char}
                  </span>
                  <span
                    className="absolute top-0 left-0 before:content-[attr(data-in)]"
                    style={style(1)}
                    data-in={next}
                  />
                </>
              )}
            </span>
          );
        })}
      </span>
    </span>
  );
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
function trace(data: ActivityPoint[], rounded: boolean) {
  const valid = data.map(p => !p.timeout && Number.isFinite(p.value));
  const values = data.map((p, i) => (valid[i] ? Math.max(0, p.value) : 0));
  const peak = values.reduce((max, v) => Math.max(v, max), 0) || 1;
  const order = 10 ** Math.floor(Math.log10(peak));
  const top = Math.ceil(peak / order) * order;
  const last = values.length - 1;
  const y = values.map((v, i) => (valid[i] ? 100 - (v / top) * 100 : 100));
  const tangent = y.map((v, i) => {
    if (!valid[i]) return 0;
    const left = valid[i - 1] ? v - y[i - 1] : 0;
    const right = valid[i + 1] ? y[i + 1] - v : 0;
    if (!valid[i - 1]) return right;
    if (!valid[i + 1]) return left;
    return left * right > 0 ? (2 * left * right) / (left + right) : 0;
  });
  const step = 1000 / Math.max(1, last);
  // One subpath per contiguous run of valid samples; timeouts break the
  // line instead of being interpolated over (packet loss must stay visible).
  let d = '';
  let fill = '';
  let runStart = -1;
  const closeRun = (end: number) => {
    if (runStart < 0) return;
    if (end === runStart) {
      d += `M${runStart * step} ${y[runStart]}h0.01`;
    } else {
      fill += `M${runStart * step} ${y[runStart]}`;
      for (let i = runStart + 1; i <= end; i++) {
        const seg = !rounded
          ? `L${i * step} ${y[i]}`
          : `C${(i - 2 / 3) * step} ${y[i - 1] + tangent[i - 1] / 3} ${(i - 1 / 3) * step} ${y[i] - tangent[i] / 3} ${i * step} ${y[i]}`;
        d += (i === runStart + 1 ? `M${runStart * step} ${y[runStart]}` : '') + seg;
        fill += seg;
      }
      fill += `L${end * step} 100H${runStart * step}Z`;
    }
    runStart = -1;
  };
  for (let i = 0; i <= last; i++) {
    if (valid[i] && runStart < 0) runStart = i;
    if (!valid[i] && runStart >= 0) closeRun(i - 1);
  }
  closeRun(last);
  if (last === 0 && valid[0]) {
    d = `M0 ${y[0]}H1000`;
    fill = `M0 ${y[0]}H1000V100H0Z`;
  }
  const sampleY = (f: number) => {
    if (last < 1) return y[0] ?? 100;
    const i = Math.min(Math.floor(f * last), last - 1);
    if (!valid[i] || !valid[i + 1]) return valid[Math.round(f * last)] ? y[Math.round(f * last)] : 100;
    const u = f * last - i;
    if (!rounded) return y[i] + (y[i + 1] - y[i]) * u;
    return y[i] + (y[i + 1] - y[i]) * u * u * (3 - 2 * u) + u * (1 - u) * ((1 - u) * tangent[i] - u * tangent[i + 1]);
  };
  const timeouts = data.flatMap((_p, i) => (valid[i] ? [] : [last === 0 ? 500 : i * step]));
  return { d, fill, sampleY, top, timeouts };
}

const ActivityRibbon = memo(function ActivityRibbon({
  data = sample,
  label = '趋势',
  unit = '',
  index,
  defaultIndex,
  onIndexChange,
  formatValue = format.format,
  color = 'var(--primary)',
  width = 388,
  height = 115,
  strokeWidth = 2.25,
  rounded = true,
  showGrid = true,
  showDelta = true,
  showRange = true,
  compact: compactMode = false,
  className = ''
}: ActivityRibbonProps) {
  const n = data.length;
  const [cursor, setCursor] = useState(defaultIndex ?? Math.max(0, n - 1));
  const selected = clamp(index ?? cursor, n);
  const [engaged, setEngaged] = useState(false);
  const engagedRef = useRef(false);
  engagedRef.current = engaged;

  const graphic = useMemo(() => trace(data, rounded), [data, rounded]);
  const measure = useMemo(
    () =>
      data.reduce((widest, p) => {
        const next = p.timeout ? '超时' : formatValue(p.value);
        return next.length > widest.length ? next : widest;
      }, ''),
    [data, formatValue]
  );
  const id = useId().replace(/:/g, '');
  const plot = useRef<HTMLDivElement>(null);
  const fraction = n > 1 ? selected / (n - 1) : 0.5;
  const progress = useRef(fraction);
  const layoutLabels = useRef<(fraction: number) => void>(() => {});
  useEffect(() => {
    const el = plot.current;
    const stamp = el?.querySelector<HTMLElement>('[data-stamp]');
    if (!el || !stamp || !showRange || !engaged) return;
    const ticks = Array.from(el.querySelectorAll<HTMLElement>('[data-tick]'));
    let frame = 0;
    const resize = () => {
      // Batch all DOM layout reads before any style writes to avoid forced reflows.
      const width = el.clientWidth;
      const half = stamp.offsetWidth / 2;
      const tickWidths = ticks.map(tick => tick.offsetWidth);

      // Chip is centered on the playhead; clamp by its real half-width so
      // it never overflows the plot (and card) at either edge.
      el.style.setProperty('--ac-stamp-half', `${Math.ceil(half)}px`);
      const boxes = ticks.map((tick, i) => {
        const tickWidth = tickWidths[i];
        const left = Number(tick.dataset.tick) * (width - tickWidth);
        return { tick, left, right: left + tickWidth };
      });
      layoutLabels.current = f => {
        // Chip only shows while scrubbing/hovering/focused; at rest the
        // axis labels stay fully visible and unobstructed.
        if (!engagedRef.current) {
          for (const { tick } of boxes) tick.style.opacity = '1';
          return;
        }
        const x = Math.min(width - half, Math.max(half, width * f));
        for (const { tick, left, right } of boxes) {
          const gap = Math.max(left - x, x - right) - half;
          tick.style.opacity = String(Math.max(0, Math.min(1, (gap - 4) / 12)));
        }
      };
      layoutLabels.current(progress.current);
    };
    const scheduleResize = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        resize();
      });
    };
    const observer = new ResizeObserver(scheduleResize);
    [el, stamp, ...ticks].forEach(target => observer.observe(target));
    scheduleResize();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      layoutLabels.current = () => {};
      for (const tick of ticks) tick.style.opacity = '1';
    };
  }, [n, showRange, engaged]);
  useEffect(() => {
    const el = plot.current;
    if (!el) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = progress.current;
    const duration = still ? 0 : Math.min(260, 80 + Math.abs(from - fraction) * 350);
    let frame = 0;
    const start = performance.now();
    function draw(now: number) {
      const t = duration ? Math.max(0, Math.min(1, (now - start) / duration)) : 1;
      const f = fraction + (from - fraction) * (1 - t) ** 3;
      progress.current = f;
      layoutLabels.current(f);
      el?.style.setProperty('--ac-x', `${f * 100}%`);
      el?.style.setProperty('--ac-y', `${graphic.sampleY(f)}%`);
      if (t < 1 && from !== fraction) frame = requestAnimationFrame(draw);
    }
    draw(start);
    return () => cancelAnimationFrame(frame);
  }, [fraction, graphic]);
  const current = data[selected];

  if (!current) return null;
  const choose = (i: number) => {
    const next = clamp(i, n);
    if (selected === next) return;
    if (index === undefined) setCursor(next);
    onIndexChange?.(next, data[next]);
  };
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    if (bounds.width) choose(((n - 1) * (e.clientX - bounds.left)) / bounds.width);
  };
  const value = current.timeout ? '超时' : formatValue(current.value);

  const prev = data[selected - 1]?.value;
  const delta = !current.timeout && prev > 0 && !data[selected - 1]?.timeout ? ((current.value - prev) / prev) * 100 : null;
  const scale = [graphic.top, graphic.top / 2, 0];
  const labels = [...new Set([0, Math.floor(n / 2), n - 1])];
  return (
    <div
      className={`[--ac-muted:var(--muted-fg)] [--ac-base:var(--card)] text-foreground max-w-full tabular-nums select-none ${className}`}
      style={
        {
          width,
          '--ac-ink': color,
          '--ac-x': `${fraction * 100}%`,
          '--ac-y': `${graphic.sampleY(fraction)}%`
        } as CSSProperties
      }
    >
      {!compactMode && (
      <div className="flex items-center justify-between gap-[12px]">
        <span className="flex items-center gap-[8px] text-[13px] font-medium leading-[22px] [&>svg]:text-[color:var(--ac-muted)]">
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M2 12V9m4 3V4m4 8V7m4 5V2" />
          </svg>
          {label}
        </span>
        {showDelta && delta !== null && (
          <span
            className="inline-flex items-center gap-[5px] font-medium py-[3px] px-[8px] rounded-[8px] text-[12px] leading-[16px] tracking-[-.01em] text-[color:var(--error)] bg-[color-mix(in_srgb,currentColor_10%,transparent)] data-[up=true]:text-[color:var(--success)]"
            data-up={delta >= 0}
            title={`较上一个采样 ${delta.toFixed(1)}%`}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.65"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ transform: delta < 0 ? 'scaleY(-1)' : undefined }}
            >
              <path d={delta === 0 ? 'M2 8h12' : 'M1.5 11.5 6 7l3 3 5.5-6M10 4h4.5v4.5'} />
            </svg>
            {delta > 0 ? '+' : ''}
            {delta.toFixed(1)}%
          </span>
        )}
      </div>
      )}
      {!compactMode && (
      <div className="flex items-baseline gap-[8px] mt-[6px] mb-[22px] flex-wrap" aria-hidden="true">
        <Readout index={selected} text={value} measure={measure} />
        {unit && <span className="text-[color:var(--ac-muted)] text-[13px]">{unit}</span>}
      </div>
      )}
      <div className={`flex gap-[13px] text-[11px] leading-[14px] tracking-[-.01em] ${compactMode ? 'mb-[26px]' : 'mb-[35px]'}`}>
        <div
          role="slider"
          aria-label={label}
          aria-valuetext={current.timeout ? `${current.label}，超时（丢包）` : `${current.label}, ${value} ${unit}`}
          aria-valuenow={selected}
          aria-valuemin={0}
          aria-valuemax={n - 1}
          tabIndex={0}
          className="group relative flex-1 min-w-0 touch-pan-y cursor-crosshair [-webkit-tap-highlight-color:transparent] rounded-[4px] focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
          style={{ height }}
          ref={plot}
          data-engaged={engaged}
          onKeyDown={e => {
            const page = Math.max(1, Math.floor(n / 10));
            const map: Record<string, number> = {
              ArrowLeft: selected - 1,
              ArrowDown: selected - 1,
              ArrowUp: selected + 1,
              ArrowRight: selected + 1,
              Home: 0,
              End: n - 1,
              PageUp: selected + page,
              PageDown: selected - page
            };
            if (Object.prototype.hasOwnProperty.call(map, e.key)) {
              e.preventDefault();
              choose(map[e.key]);
            }
          }}
          onPointerEnter={e => {
            if (e.pointerType === 'mouse') setEngaged(true);
          }}
          onPointerMove={e => {
            if (e.pointerType === 'mouse' || e.currentTarget.hasPointerCapture(e.pointerId)) point(e);
          }}
          onPointerDown={e => {
            if (!e.isPrimary || e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            e.currentTarget.focus({ preventScroll: true });
            setEngaged(true);
            point(e);
          }}
          onPointerLeave={e => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) setEngaged(false);
          }}
          onLostPointerCapture={e => {
            if (e.pointerType !== 'mouse' || !e.currentTarget.matches(':hover')) setEngaged(false);
          }}
          onFocus={e => {
            if (e.currentTarget.matches(':focus-visible')) setEngaged(true);
          }}
          onBlur={() => setEngaged(false)}
        >
          {showGrid &&
            scale.map((_v, i) => (
              <span
                aria-hidden="true"
                key={i}
                className="absolute inset-x-0 h-px opacity-[.13] bg-[repeating-linear-gradient(90deg,currentColor_0_3px,transparent_3px_7px)]"
                style={{ top: `${i * 50}%` }}
              />
            ))}
          <svg
            aria-hidden="true"
            className="absolute inset-0 size-full block overflow-visible pointer-events-none"
            viewBox="0 0 1000 100"
            preserveAspectRatio="none"
            fill="none"
          >
            <defs>
              <linearGradient id={id} x1="0" x2="0" y1="0" y2="100" gradientUnits="userSpaceOnUse">
                <stop stopColor="var(--ac-ink)" stopOpacity=".4" />
                <stop offset="1" stopColor="var(--ac-ink)" stopOpacity=".015" />
              </linearGradient>
            </defs>
            <path
              d={graphic.d}
              vectorEffect="non-scaling-stroke"
              stroke="currentColor"
              opacity=".23"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <g style={{ clipPath: 'inset(-10% calc(100% - var(--ac-x)) -10% -1%)' }}>
              {graphic.fill && <path d={graphic.fill} fill={`url(#${id})`} />}
              <path
                d={graphic.d}
                vectorEffect="non-scaling-stroke"
                stroke="var(--ac-ink)"
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>
            {graphic.timeouts.map((x, i) => (
              <line
                key={i}
                x1={x}
                y1="86"
                x2={x}
                y2="100"
                stroke="var(--error)"
                strokeWidth="2"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          <div
            className="absolute top-0 bottom-0 left-[clamp(8px,var(--ac-x),calc(100%_-_8px))] w-px -translate-x-1/2 bg-[linear-gradient(transparent,var(--ac-ink)_32%,var(--ac-ink)_68%,transparent)] opacity-[.64] pointer-events-none"
            aria-hidden="true"
          />
          <div
            className={`absolute left-[clamp(8px,var(--ac-x),calc(100%_-_8px))] top-[clamp(8px,var(--ac-y),calc(100%_-_8px))] -translate-1/2 size-[10px] rounded-full ${current.timeout ? "bg-[var(--error)]" : "bg-[var(--ac-ink)]"} shadow-[0_0_0_2px_var(--ac-base),0_0_0_6px_color-mix(in_srgb,var(--ac-ink)_18%,transparent)] pointer-events-none motion-safe:[transition:width_.18s_ease-out,height_.18s_ease-out] motion-safe:group-data-[engaged=true]:size-[12px]`}
            aria-hidden="true"
          />
          {showRange &&
            labels.map(i => {
              const at = n === 1 ? 0.5 : i / (n - 1);
              return (
                <span
                  aria-hidden="true"
                  data-tick={at}
                  className="absolute top-[calc(100%+13px)] py-[4px] truncate pointer-events-none text-[color:var(--ac-muted)] max-w-[26%]"
                  key={i}
                  style={{ left: `${at * 100}%`, transform: `translateX(-${at * 100}%)` }}
                >
                  {data[i].label}
                </span>
              );
            })}
          <span
            data-stamp=""
            className="absolute top-[calc(100%+13px)] py-[4px] truncate pointer-events-none left-[clamp(var(--ac-stamp-half,28px),var(--ac-x),calc(100%_-_var(--ac-stamp-half,28px)))] -translate-x-1/2 text-[color:var(--ac-base)] bg-[var(--fg)] rounded-[7px] min-w-[49px] max-w-[42%] px-[7px] text-center font-[550] opacity-0 transition-opacity duration-150 group-data-[engaged=true]:opacity-100"
            aria-hidden="true"
          >
            {current.label}
          </span>
        </div>
        {showGrid && (
          <div
            className="flex flex-col justify-between text-end text-[color:var(--ac-muted)] -my-[7px]"
            aria-hidden="true"
          >
            {scale.map((v, i) => (
              <span key={i}>{compact.format(v)}</span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

export default ActivityRibbon;
