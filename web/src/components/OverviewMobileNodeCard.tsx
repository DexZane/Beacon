import { memo } from "react";
import { ArrowDown, ArrowUp, Cpu, MapPin, MemoryStick } from "lucide-react";
import { getInlineLang } from "@/components/ui/lang-region";
import { Progress } from "@/components/ui/progress";
import { isInteractiveTarget } from "@/lib/utils";
import { useI18n } from "../i18n";
import type { NodeItem } from "../types/contract";
import { formatBytes } from "../utils/format";
import { RegionFlag } from "./RegionFlag";

export interface OverviewMobileNodeCardProps {
  node: NodeItem;
  isMapHighlighted: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string) => void;
  onHoverLeave: (id: string) => void;
  onLocate: (id: string) => void;
}

function statusPill(status: NodeItem["status"], isEn: boolean) {
  switch (status) {
    case "online":
      return { dot: "bg-success", label: isEn ? "Online" : "在线", tone: "text-success" };
    case "grace":
      return { dot: "bg-warning", label: isEn ? "Grace" : "宽限", tone: "text-warning" };
    case "muted":
      return { dot: "bg-muted-foreground", label: isEn ? "Muted" : "已静默", tone: "text-muted-foreground" };
    default:
      return { dot: "bg-error", label: isEn ? "Offline" : "离线", tone: "text-error" };
  }
}

export const OverviewMobileNodeCard = memo(function OverviewMobileNodeCard({
  node: n,
  isMapHighlighted,
  onSelect,
  onHover,
  onHoverLeave,
  onLocate,
}: OverviewMobileNodeCardProps) {
  const { locale, documentLang } = useI18n();
  const isEn = locale === "en-US";
  const sp = statusPill(n.status, isEn);
  const ramPct =
    n.mem_total > 0
      ? Math.min(100, (n.live.ram_used / n.mem_total) * 100)
      : 0;
  const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
  const unlimited = n.traffic_limit <= 0;

  return (
    <div
      onClick={(e) => {
        if (isInteractiveTarget(e.target, e.currentTarget)) return;
        onSelect(n.id);
      }}
      onMouseEnter={() => onHover(n.id)}
      onMouseLeave={() => onHoverLeave(n.id)}
      className={`block w-full cursor-pointer space-y-2 p-3.5 text-left transition-colors ${
        isMapHighlighted ? "bg-primary/8 ring-1 ring-inset ring-primary/35" : "hover:bg-surface/70"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSelect(n.id);
          }}
          onFocus={() => onHover(n.id)}
          onBlur={() => onHoverLeave(n.id)}
          className="flex min-h-6 min-w-0 cursor-pointer items-center gap-2 rounded-sm text-left outline-none transition-colors hover:text-primary focus-visible:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <RegionFlag region={n.region} size="sm" />
          <span
            className="whitespace-normal break-words text-sm font-medium text-foreground"
            lang={getInlineLang(n.name, documentLang)}
          >
            {n.name}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            title={isEn ? "Locate on map" : "在地图上定位"}
            aria-label={isEn ? `Locate ${n.name} on map` : `在地图上定位 ${n.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onLocate(n.id);
            }}
            className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:bg-primary/10 hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <MapPin className="size-3.5" />
          </button>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium ${sp.tone}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${sp.dot}`} />
            {sp.label}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 font-mono-num text-xs">
        <div>
          <div className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <Cpu className="size-3 text-metric-cpu" />
            <span>{n.live.cpu.toFixed(0)}%</span>
          </div>
          <Progress
            value={Math.min(100, n.live.cpu)}
            variant="cpu"
            aria-label={`${n.name} CPU`}
            className="mt-1 h-1"
          />
        </div>
        <div>
          <div className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <MemoryStick className="size-3 text-metric-ram" />
            <span>{ramPct.toFixed(0)}%</span>
          </div>
          <Progress
            value={ramPct}
            variant="ram"
            aria-label={isEn ? `${n.name} RAM` : `${n.name} 内存`}
            className="mt-1 h-1"
          />
        </div>
        <div className="space-y-0.5 text-right text-[11px]">
          <div className="flex items-center justify-end gap-1 text-foreground">
            <ArrowDown className="size-3 shrink-0 text-metric-net-in" />
            <span>{formatBytes(n.live.net_in_bps, true)}</span>
          </div>
          <div className="flex items-center justify-end gap-1 text-muted-foreground">
            <ArrowUp className="size-3 shrink-0 text-metric-net-out" />
            <span>{formatBytes(n.live.net_out_bps, true)}</span>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num text-[11px] text-muted-foreground">
        <span>
          <span lang={n.region ? getInlineLang(n.region, documentLang) : undefined}>
            {n.region || (isEn ? "Default" : "默认区")}
          </span>
          {n.group ? (
            <span lang={getInlineLang(n.group, documentLang)}>{` · ${n.group}`}</span>
          ) : null}
          {n.status !== "offline" &&
            (n.live.net_conns != null ||
              (n.live.tcp_conns ?? 0) > 0 ||
              (n.live.udp_conns ?? 0) > 0) &&
            ` · TCP ${n.live.net_conns?.tcp_established ?? n.live.tcp_conns ?? 0} / UDP ${n.live.net_conns?.udp_active ?? n.live.udp_conns ?? 0}`}
        </span>
        <span>
          {unlimited
            ? isEn
              ? `Monthly ${formatBytes(periodUsed)}`
              : `月用 ${formatBytes(periodUsed)}`
            : `${formatBytes(n.quota_used)} / ${formatBytes(n.traffic_limit)} (${n.quota_pct.toFixed(0)}%)`}
        </span>
      </div>
    </div>
  );
});
