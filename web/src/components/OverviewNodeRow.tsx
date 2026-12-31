import { memo, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getInlineLang } from "@/components/ui/lang-region";
import { Progress } from "@/components/ui/progress";
import { TableCell, TableRow } from "@/components/ui/table";
import { isInteractiveTarget } from "@/lib/utils";
import { useI18n } from "../i18n";
import type { NodeItem } from "../types/contract";
import { formatBytes, trafficTypeLabel } from "../utils/format";
import { AgentVersionBadge } from "./AgentVersionBadge";
import { RegionFlag } from "./RegionFlag";

interface OverviewNodeRowProps {
  node: NodeItem;
  serverVersion: string;
  isMapHighlighted: boolean;
  onSelect: (id: string) => void;
  onHover: (id: string | null) => void;
  onLocate: (id: string) => void;
}

function statusMeta(status: NodeItem["status"], isEn: boolean) {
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

export const OverviewNodeRow = memo(function OverviewNodeRow({
  node: n,
  serverVersion,
  isMapHighlighted,
  onSelect,
  onHover,
  onLocate,
}: OverviewNodeRowProps) {
  const { locale, documentLang } = useI18n();
  const isEn = locale === "en-US";
  const sp = statusMeta(n.status, isEn);
  const prevStatusRef = useRef(n.status);
  const [flashClass, setFlashClass] = useState("");
  useEffect(() => {
    if (prevStatusRef.current === n.status) return;
    const wasOnline = prevStatusRef.current !== "offline";
    prevStatusRef.current = n.status;
    setFlashClass(
      n.status === "offline"
        ? "animate-status-flash-offline"
        : wasOnline
          ? ""
          : "animate-status-flash-online",
    );
    const t = setTimeout(() => setFlashClass(""), 950);
    return () => clearTimeout(t);
  }, [n.status]);
  const ramPct =
    n.mem_total > 0
      ? Math.min(100, (n.live.ram_used / n.mem_total) * 100)
      : 0;
  const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
  const unlimited = n.traffic_limit <= 0;

  return (
    <TableRow
      onClick={(e) => {
        if (isInteractiveTarget(e.target, e.currentTarget)) return;
        onSelect(n.id);
      }}
      onMouseEnter={() => onHover(n.id)}
      onMouseLeave={() => onHover(null)}
      className={`group cursor-pointer transition-colors ${flashClass} ${
        isMapHighlighted ? "bg-primary/8" : "hover:bg-surface/70"
      }`}
    >
      <TableCell className="min-w-[14rem] max-w-[24rem] py-2.5 pl-4">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect(n.id);
            }}
            onFocus={() => onHover(n.id)}
            onBlur={() => onHover(null)}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left font-medium text-foreground outline-none transition-colors hover:text-primary focus-visible:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span
              className={`size-2 shrink-0 rounded-full transition-colors duration-300 ${sp.dot}`}
              aria-hidden="true"
            />
            <RegionFlag region={n.region} size="sm" />
            <span className="break-words" lang={getInlineLang(n.name, documentLang)}>
              {n.name}
            </span>
          </button>
          <span className="hidden shrink-0 2xl:inline-flex">
            <AgentVersionBadge
              agentVersion={n.agent_version}
              serverVersion={serverVersion}
              compact
            />
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title={isEn ? "Locate on map" : "在地图上定位"}
            aria-label={isEn ? `Locate ${n.name} on map` : `在地图上定位 ${n.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onLocate(n.id);
            }}
            className="text-muted-foreground opacity-0 transition-all hover:bg-primary/10 hover:text-primary group-hover:opacity-100 focus-visible:opacity-100"
          >
            <MapPin className="size-3" />
          </Button>
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap pl-3.5 text-[11px] text-muted-foreground">
          <span lang={n.region ? getInlineLang(n.region, documentLang) : undefined}>
            {n.region || (isEn ? "Default" : "默认区")}
          </span>
          {n.group && (
            <span lang={getInlineLang(n.group, documentLang)}>· {n.group}</span>
          )}
          <span className={`font-medium ${sp.tone}`}>· {sp.label}</span>
        </div>
      </TableCell>

      <TableCell className="w-[74px] py-2.5 font-mono-num text-xs tabular-nums">
        <div className="w-14 space-y-1">
          <div>{n.live.cpu.toFixed(1)}%</div>
          <Progress
            value={Math.min(100, n.live.cpu)}
            variant="cpu"
            aria-label={`${n.name} CPU`}
            className="h-1"
          />
        </div>
      </TableCell>

      <TableCell className="min-w-[4.75rem] py-2.5 font-mono-num text-xs tabular-nums">
        <div className="min-w-[3.5rem] space-y-1">
          <div>{ramPct.toFixed(1)}%</div>
          <Progress
            value={ramPct}
            variant="ram"
            aria-label={isEn ? `${n.name} RAM` : `${n.name} 内存`}
            className="h-1"
          />
        </div>
      </TableCell>

      <TableCell className="min-w-[6.75rem] py-2.5 text-right font-mono-num text-xs">
        <div className="ml-auto flex min-w-[5.75rem] flex-col gap-0.5 tabular-nums">
          <div className="flex items-center justify-between gap-1 text-foreground">
            <ArrowDown className="size-3 shrink-0 text-metric-net-in" />
            <span className="whitespace-normal break-words text-right">{formatBytes(n.live.net_in_bps, true)}</span>
          </div>
          <div className="flex items-center justify-between gap-1 text-muted-foreground">
            <ArrowUp className="size-3 shrink-0 text-metric-net-out" />
            <span className="whitespace-normal break-words text-right">{formatBytes(n.live.net_out_bps, true)}</span>
          </div>
          {n.status !== "offline" &&
            (n.live.net_conns != null ||
              (n.live.tcp_conns ?? 0) > 0 ||
              (n.live.udp_conns ?? 0) > 0) && (() => {
              const ctMax = n.live.net_conns?.conntrack_max ?? 0;
              const ctUsed = n.live.net_conns?.conntrack_used ?? 0;
              const ctPct = ctMax > 0 ? Math.round((ctUsed / ctMax) * 100) : 0;
              return (
                <div
                  className="flex flex-wrap items-center justify-end gap-1 whitespace-normal break-words text-right text-[10px] text-metric-conns"
                  title={
                    isEn
                      ? "Active connections (TCP ESTABLISHED / UDP active)"
                      : "活跃连接数 (TCP ESTABLISHED / UDP 活跃会话)"
                  }
                >
                  <span>
                    T {n.live.net_conns?.tcp_established ?? n.live.tcp_conns ?? 0} · U{" "}
                    {n.live.net_conns?.udp_active ?? n.live.udp_conns ?? 0}
                  </span>
                  {ctMax > 0 && ctPct >= 80 && (
                    <span
                      title={
                        isEn
                          ? `Conntrack usage ${ctPct}% (${ctUsed}/${ctMax})`
                          : `Conntrack 使用率 ${ctPct}% (${ctUsed}/${ctMax})`
                      }
                      className={`font-semibold ${ctPct >= 90 ? "text-error" : "text-warning"}`}
                    >
                      CT{ctPct}%
                    </span>
                  )}
                </div>
              );
            })()}
        </div>
      </TableCell>

      <TableCell className="min-w-[8.75rem] py-2.5 pr-4 font-mono-num text-xs tabular-nums">
        {unlimited ? (
          <div className="whitespace-normal break-words">
            <div className="text-foreground">{formatBytes(periodUsed)}</div>
            <div className="text-[11px] text-muted-foreground">
              {isEn ? "Unlimited" : "不限配额"}
            </div>
          </div>
        ) : (
          <div className="min-w-[7.75rem] space-y-1">
            <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5 text-[11px]">
              <span
                className="whitespace-normal break-words text-foreground"
                title={`${formatBytes(n.quota_used)} / ${formatBytes(n.traffic_limit)} (${trafficTypeLabel(n.traffic_limit_type, locale)})`}
              >
                {formatBytes(n.quota_used)}
                <span className="text-muted-foreground">/{formatBytes(n.traffic_limit)}</span>
              </span>
              <span className="shrink-0 text-muted-foreground">
                {n.quota_pct.toFixed(0)}%
              </span>
            </div>
            <Progress
              value={Math.min(100, n.quota_pct)}
              variant="traffic"
              aria-label={isEn ? `${n.name} traffic quota` : `${n.name} 流量配额`}
              className="h-1"
            />
          </div>
        )}
      </TableCell>
    </TableRow>
  );
});
