import { memo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { AlertTriangle, Info, Megaphone } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { getInlineLang } from "@/components/ui/lang-region";
import { useI18n, type Locale } from "../i18n";
import type { NodeUptimeSummary, SiteSettings } from "../types/contract";

interface PublicAnnouncementBannerProps {
  site: SiteSettings;
}

export const PublicAnnouncementBanner = memo(function PublicAnnouncementBanner({ site }: PublicAnnouncementBannerProps) {
  const { documentLang } = useI18n();
  const msg = site.announcement?.trim();
  if (!msg) return null;

  const tone = site.announcement_tone || "info";
  const styles =
    tone === "danger"
      ? "border-error/30 bg-error/10 text-error"
      : tone === "warning"
        ? "border-warning/35 bg-warning/10 text-warning"
        : "border-primary/25 bg-primary/8 text-primary";

  const Icon = tone === "danger" || tone === "warning" ? AlertTriangle : tone === "info" ? Megaphone : Info;

  return (
    <Alert
      role="status"
      className={`rounded-xl px-4 py-3 text-xs leading-relaxed ${styles}`}
    >
      <Icon className="size-4 shrink-0" />
      <AlertDescription
        className="min-w-0 text-xs font-medium text-foreground"
        lang={getInlineLang(msg, documentLang)}
      >
        {msg}
      </AlertDescription>
    </Alert>
  );
});

interface PublicUptimeBarProps {
  uptime?: NodeUptimeSummary;
}

function getUptimeStatusText(pct: number, locale: Locale): string {
  if (locale === "en-US") {
    if (pct < 0) return "No samples";
    if (pct >= 99) return "Operational";
    if (pct >= 95) return "Degraded";
    return "Outage";
  }
  if (pct < 0) return "无采样数据";
  if (pct >= 99) return "运行正常";
  if (pct >= 95) return "轻微波动";
  return "存在中断";
}

function formatUptimeDaySummary(day: { date: string; pct: number }, locale: Locale): string {
  if (day.pct < 0) return `${day.date} · ${locale === "en-US" ? "No data" : "无采样"}`;
  return `${day.date} · ${day.pct.toFixed(2)}% (${getUptimeStatusText(day.pct, locale)})`;
}

export const PublicUptimeBar = memo(function PublicUptimeBar({ uptime }: PublicUptimeBarProps) {
  const { locale } = useI18n();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  if (!uptime || !uptime.days || uptime.days.length === 0) return null;

  const days = uptime.days;
  const clampedActiveIndex =
    activeIndex !== null ? Math.min(Math.max(activeIndex, 0), days.length - 1) : null;
  const selectedDay = clampedActiveIndex !== null ? days[clampedActiveIndex] : null;
  const ariaIndex = clampedActiveIndex ?? days.length - 1;
  const ariaDay = days[ariaIndex];
  const defaultRangeLabel =
    locale === "en-US" ? `${days.length}-day uptime` : `${days.length} 天可用性`;

  const selectFromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(0.999999, (e.clientX - rect.left) / rect.width));
    setActiveIndex(Math.floor(ratio * days.length));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      setActiveIndex((cur) => Math.max(0, (cur ?? days.length - 1) - 1));
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setActiveIndex((cur) => Math.min(days.length - 1, (cur ?? -1) + 1));
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      setActiveIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      setActiveIndex(days.length - 1);
    } else if (e.key === "Escape") {
      e.stopPropagation();
      setActiveIndex(null);
    }
  };

  return (
    <div className="space-y-1 border-t border-border/70 pt-2">
      <div className="flex items-center justify-between gap-2 font-mono-num text-[11px] text-muted-foreground">
        <span className="truncate">
          {selectedDay ? formatUptimeDaySummary(selectedDay, locale) : defaultRangeLabel}
        </span>
        <span className="shrink-0 font-semibold text-foreground">
          {uptime.uptime_30d > 0 ? `${uptime.uptime_30d.toFixed(2)}%` : "--"}
        </span>
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label={defaultRangeLabel}
        aria-valuemin={1}
        aria-valuemax={days.length}
        aria-valuenow={ariaIndex + 1}
        aria-valuetext={formatUptimeDaySummary(ariaDay, locale)}
        onFocus={() =>
          setActiveIndex((cur) =>
            cur !== null ? Math.min(cur, days.length - 1) : days.length - 1,
          )
        }
        onBlur={() => setActiveIndex(null)}
        onKeyDown={handleKeyDown}
        onPointerDown={(e) => {
          e.stopPropagation();
          selectFromPointer(e);
          if (e.pointerType !== "mouse") {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          }
        }}
        onPointerMove={(e) => {
          if (e.pointerType === "mouse" || e.buttons > 0) {
            selectFromPointer(e);
          }
        }}
        onPointerLeave={(e) => {
          if (document.activeElement !== e.currentTarget) {
            setActiveIndex(null);
          }
        }}
        onClick={(e) => {
          e.stopPropagation();
        }}
        className="flex min-h-6 w-full cursor-pointer items-center gap-[2px] rounded-sm py-[5px] touch-pan-y select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
      >
        {days.map((d, idx) => {
          const color =
            d.pct < 0
              ? "bg-border/60"
              : d.pct >= 99
                ? "bg-success"
                : d.pct >= 95
                  ? "bg-warning"
                  : "bg-error";
          const isSelected = clampedActiveIndex === idx;
          return (
            <span
              key={d.date}
              aria-hidden="true"
              className={`h-3.5 flex-1 rounded-[1.5px] transition-all ${color} ${
                isSelected
                  ? "scale-y-115 opacity-100 ring-1 ring-foreground/50"
                  : clampedActiveIndex !== null
                    ? "opacity-75"
                    : ""
              }`}
            />
          );
        })}
      </div>
    </div>
  );
});
