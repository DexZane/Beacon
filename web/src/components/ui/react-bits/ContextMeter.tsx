/**
 * Adapted from React Bits (https://reactbits.dev) — ContextMeter, TS + Tailwind variant.
 * Copyright (c) 2026 David Haz. Licensed under MIT + Commons Clause:
 * free to use/modify inside this application; the component itself may not
 * be sold or redistributed standalone. Local changes: Beacon design tokens,
 * lucide icons instead of @hugeicons, reduced-motion respect.
 */
import { memo, useId, useState, useRef, type CSSProperties } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ChevronDown } from 'lucide-react';

export interface ContextItem {
  label: string;
  tokens: number;
  color?: string;
}
export interface ContextMeterProps {
  items?: readonly ContextItem[];
  limit?: number;
  /**
   * Amount counted toward the limit (drives %, available, over-limit).
   * Defaults to the sum of items. Pass explicitly when the breakdown
   * segments don't sum to the metered usage (e.g. traffic quota counted
   * by max/up/down while segments show in+out).
   */
  used?: number;
  /** No cap: show absolute usage instead of a percentage of a limit. */
  unlimited?: boolean;
  title?: string;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onSelect?: (item: ContextItem | null) => void;
  segments?: number;
  showRemaining?: boolean;
  width?: number;
  radius?: number;
  duration?: number;
  color?: string;
  surfaceColor?: string;
  /** Format a segment value (default: locale number). */
  formatValue?: (value: number) => string;
  className?: string;
  style?: CSSProperties;
}

const examples = [
  { label: 'Conversation', tokens: 43200 },
  { label: 'Files', tokens: 24800 },
  { label: 'Tool calls', tokens: 10800 },
  { label: 'Instructions', tokens: 3120 }
];
const palette = ['var(--metric-cpu)', 'var(--metric-ram)', 'var(--metric-disk)', 'var(--metric-traffic)'];
const amount = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0);
const format = (n: number) => n.toLocaleString('en-US');

const ContextMeter = memo(function ContextMeter({
  items = examples,
  limit = 128000,
  used,
  unlimited = false,
  title = '用量',
  defaultOpen = false,
  onOpenChange,
  onSelect,
  segments = 48,
  showRemaining = true,
  width = 320,
  radius = 22,
  duration = 360,
  surfaceColor = 'var(--surface)',
  color = 'var(--fg)',
  formatValue,
  className = '',
  style
}: ContextMeterProps = {}) {
  const [open, setOpen] = useState(defaultOpen);
  const [hover, setHover] = useState(-1);
  const [focused, setFocused] = useState(-1);
  const [pinned, setPinned] = useState(-1);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const descriptionId = `${id}-description`;
  const max = Math.max(1, amount(limit));
  const count = Math.max(16, Math.min(96, amount(segments)));
  const data = items.map((item, i) => ({
    ...item,
    tokens: amount(item.tokens),
    color: item.color ?? palette[i % palette.length]
  }));
  const itemsTotal = data.reduce((sum, item) => sum + item.tokens, 0);
  // `total` is what counts toward the limit; segment proportions are
  // scaled so the lit ring matches total/limit even when the breakdown
  // sums to something else. Free space is the unlit remainder, never a
  // "used" segment.
  const total = unlimited ? itemsTotal : amount(used ?? itemsTotal);
  const scale = itemsTotal > 0 ? total / itemsTotal : 0;
  let acc = 0;
  const ends = data.map(item => {
    acc += item.tokens * scale;
    return acc / max;
  });
  const current = hover >= 0 ? hover : focused >= 0 ? focused : pinned;
  const chosen = data[current];
  const percentage = (value: number) => {
    const pct = Math.round((value / max) * 100);
    return pct > 999 ? '999%+' : `${pct}%`;
  };
  const over = !unlimited && total > max;
  const pctText = unlimited && !chosen ? '无上限' : percentage(chosen?.tokens ?? total);
  const reduce = useReducedMotion();
  const time = reduce ? 0 : Math.max(0, duration) / 1000;
  const spring = time ? { type: 'spring' as const, duration: time, bounce: 0 } : { duration: 0 };
  const fade = { duration: time * 0.55 };
  const reset = () => {
    setHover(-1);
    setFocused(-1);
    setPinned(-1);
    if (pinned !== -1) onSelect?.(null);
  };
  const toggle = () => {
    if (open) reset();
    setOpen(!open);
    onOpenChange?.(!open);
  };
  const headline = chosen?.label ?? title;
  const fmtVal = formatValue ?? format;
  const caption = chosen ? fmtVal(chosen.tokens) : unlimited ? `累计 ${fmtVal(total)}` : `${fmtVal(total)} / ${fmtVal(max)}`;
  const descriptionText = unlimited
    ? `${title}，累计 ${fmtVal(total)}，无上限`
    : `${title}，已用 ${fmtVal(total)} / ${fmtVal(max)}${over ? '，超出上限' : ''}`;
  return (
    <div
      className={`[--cm-muted:color-mix(in_srgb,var(--cm-ink)_68%,transparent)] [--cm-empty:color-mix(in_srgb,var(--cm-ink)_14%,transparent)] [--cm-alert:var(--error)] [--cm-inner:max(4px,calc(var(--cm-radius)_-_6px))] max-w-full flex justify-center [container-type:inline-size] [font-family:inherit] [color:var(--cm-ink)] tabular-nums ${className}`}
      style={
        { width, '--cm-ink': color, '--cm-bg': surfaceColor, '--cm-radius': `${radius}px`, ...style } as CSSProperties
      }
      onKeyDown={e => {
        if (e.key === 'Escape' && open) {
          e.preventDefault();
          toggle();
          button.current?.focus({ preventScroll: true });
        }
      }}
    >
      <motion.div
        initial={false}
        animate={{ width: open ? 'calc(100% + 0px)' : 'calc(0% + 168px)' }}
        transition={spring}
        className="box-border overflow-hidden rounded-[var(--cm-radius)] [background:var(--cm-bg)] p-[6px] max-w-full [box-shadow:0_0_0_1px_light-dark(#0000000c,transparent),_0_2px_3px_#0000000a,_0_10px_24px_-10px_#00000030]"
      >
        <button
          ref={button}
          type="button"
          className="box-border cursor-pointer touch-manipulation [-webkit-tap-highlight-color:transparent] border-0 m-0 [font-family:inherit] w-full flex gap-[12px] items-center [padding:6px_9px_6px_6px] [color:inherit] bg-transparent text-left rounded-[var(--cm-inner)] focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
          aria-expanded={open}
          aria-controls={id}
          aria-describedby={descriptionId}
          onClick={toggle}
        >
          <motion.span
            className="relative grid place-items-center shrink-0"
            initial={false}
            animate={{ width: open ? 68 : 32, height: open ? 68 : 32 }}
            transition={spring}
            aria-hidden="true"
          >
            <svg viewBox="0 0 80 80" width="100%" height="100%">
              {Array.from({ length: count }, (_, i) => {
                const owner = ends.findIndex(end => end > (i + 0.5) / count);
                const segment = data[owner];
                const lit = chosen && owner === current;
                return (
                  <g key={i} transform={`rotate(${(360 * i) / count} 40 40)`}>
                    <line
                      x1="40"
                      y1="3"
                      x2="40"
                      y2={lit ? 15 : open ? 12 : 14}
                      stroke={segment?.color ?? 'var(--cm-empty)'}
                      strokeWidth={Math.min(5, 138 / count)}
                      strokeLinecap="round"
                      style={{
                        opacity: chosen && !lit ? 0.24 : 1,
                        transition: reduce
                          ? 'none'
                          : `opacity ${time * 0.5}s ease ${lit ? (time * 0.18 * i) / count : 0}s, stroke ${time * 0.35}s ease`,
                      }}
                    />
                  </g>
                );
              })}
            </svg>
            <motion.span
              className="absolute text-[13px] font-[600] tracking-[-.03em]"
              initial={false}
              animate={{ opacity: open ? 1 : 0, scale: open ? 1 : 0.6 }}
              transition={spring}
              style={{ color: over && !chosen ? 'var(--cm-alert)' : undefined }}
            >
              {pctText}
            </motion.span>
          </motion.span>
          <span className="relative grid items-center min-w-0 flex-1 tabular-nums">
            <motion.span
              className="absolute block [width:calc(100cqw_-_136px)]"
              aria-hidden={!open}
              initial={false}
              animate={{ opacity: open ? 1 : 0 }}
              transition={{ duration: time * 0.36, delay: open ? time * 0.26 : 0 }}
            >
              <span className="block font-[570] text-[14px] tracking-[-.025em] whitespace-nowrap leading-[20px] overflow-hidden text-ellipsis">
                {headline}
              </span>
              <span className="block overflow-hidden whitespace-nowrap text-ellipsis text-[12px] mt-[3px] [color:var(--cm-muted)] tracking-[-.016em] leading-[18px]">
                {caption}
              </span>
            </motion.span>
            <motion.span
              className="block font-[570] text-[14px] tracking-[-.025em] whitespace-nowrap leading-[20px] overflow-hidden text-ellipsis absolute max-w-full"
              style={{ color: over ? 'var(--cm-alert)' : undefined }}
              aria-hidden={open}
              initial={false}
              animate={{ opacity: open ? 0 : 1 }}
              transition={{ duration: time * 0.24, delay: open ? 0 : time * 0.32 }}
            >
              {unlimited ? fmtVal(total) : `已用 ${percentage(total)}`}
            </motion.span>
          </span>
          <motion.span
            className="grid place-items-center shrink-0 [color:var(--cm-muted)]"
            initial={false}
            animate={{ rotate: open ? 180 : 0 }}
            transition={spring}
          >
            <ChevronDown size={17} strokeWidth={1.85} aria-hidden="true" />
          </motion.span>
        </button>
        <span id={descriptionId} className="sr-only">
          {descriptionText}
        </span>
        <motion.div
          className="grid [grid-template-columns:minmax(0,1fr)] overflow-hidden"
          aria-hidden={!open}
          id={id}
          initial={false}
          animate={{ gridTemplateRows: open ? '1fr' : '0fr', opacity: open ? 1 : 0 }}
          transition={{ ...spring, opacity: fade }}
          inert={!open}
        >
          <div className="overflow-hidden min-h-[0]">
            <div
              className="grid box-border gap-[2px] max-h-[232px] overflow-y-auto p-[5px] [width:calc(100cqw_-_12px)] rounded-[var(--cm-inner)] [background:var(--card)] mt-[5px] [box-shadow:inset_0_0_0_1px_light-dark(#0000000a,transparent)]"
              onPointerLeave={() => setHover(-1)}
            >
              {data.map((item, i) => (
                <button
                  key={i}
                  type="button"
                  className="box-border cursor-pointer touch-manipulation [-webkit-tap-highlight-color:transparent] border-0 m-0 [font-family:inherit] flex items-center gap-[9px] [padding:0_10px] min-w-0 h-[36px] [border-radius:max(3px,calc(var(--cm-inner)_-_5px))] [color:inherit] bg-transparent tracking-[-.01em] text-[13px] text-left tabular-nums motion-safe:[transition:background_160ms_ease] data-[active]:[background:color-mix(in_srgb,var(--cm-ink)_7%,transparent)] focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
                  data-active={current === i ? '' : undefined}
                  aria-pressed={pinned === i}
                  onPointerMove={e => {
                    if (e.pointerType === 'mouse') setHover(i);
                  }}
                  onFocus={e => {
                    if (e.currentTarget.matches(':focus-visible')) setFocused(i);
                  }}
                  onBlur={() => setFocused(-1)}
                  onClick={() => {
                    const next = pinned === i ? -1 : i;
                    setPinned(next);
                    onSelect?.(items[next] ?? null);
                  }}
                >
                  <span className="w-[9px] h-[9px] shrink-0 rounded-[3px]" style={{ background: item.color }} />
                  <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap flex-1">{item.label}</span>
                  <span className="flex w-[24%] h-[5px] rounded-[5px] [background:var(--cm-empty)] overflow-hidden">
                    <motion.span
                      initial={false}
                      animate={{
                        width: open ? `${Math.min(100, ((item.tokens * scale) / max) * 100)}%` : '0%',
                        opacity: chosen && current !== i ? 0.45 : 1
                      }}
                      className="block h-full [border-radius:inherit]"
                      style={{ background: item.color }}
                      transition={{ ...spring, delay: open ? time * 0.045 * Math.min(i, 5) : 0 }}
                    />
                  </span>
                  <span className="min-w-[52px] [text-align:right] text-[12px] font-[500] tracking-[-.02em]">
                    {fmtVal(item.tokens)}
                  </span>
                </button>
              ))}
              {!unlimited && (!data.length || showRemaining || over) && (
                <div
                  className="flex justify-between items-center gap-[8px] [padding:9px_10px_8px] text-[12px] leading-[16px] [color:var(--cm-muted)]"
                  onPointerEnter={() => setHover(-1)}
                  style={{ color: over ? 'var(--cm-alert)' : undefined }}
                >
                  <span>{over ? '超出上限' : '可用'}</span>
                  <span>{fmtVal(Math.abs(max - total))}</span>
                </div>
              )}
            </div>
          </div>
        </motion.div>
      </motion.div>
    </div>
  );
});

export default ContextMeter;
