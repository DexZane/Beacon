import { memo } from "react";
import { ArrowDown, ArrowUp, MapPin } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { TableCell, TableRow } from "@/components/ui/table";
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

function statusMeta(status: NodeItem["status"]) {
  switch (status) {
    case "online":
      return { dot: "bg-success", label: "在线", tone: "text-success" };
    case "grace":
      return { dot: "bg-warning", label: "宽限", tone: "text-warning" };
    case "muted":
      return { dot: "bg-muted-foreground", label: "已静默", tone: "text-muted-foreground" };
    default:
      return { dot: "bg-error", label: "离线", tone: "text-error" };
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
  const sp = statusMeta(n.status);
  const ramPct =
    n.mem_total > 0
      ? Math.min(100, (n.live.ram_used / n.mem_total) * 100)
      : 0;
  const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
  const unlimited = n.traffic_limit <= 0;

  return (
    <TableRow
      onClick={() => onSelect(n.id)}
      onMouseEnter={() => onHover(n.id)}
      onMouseLeave={() => onHover(null)}
      className={`group cursor-pointer transition-colors ${
        isMapHighlighted ? "bg-primary/8" : "hover:bg-surface/70"
      }`}
    >
      <TableCell className="min-w-[168px] py-2.5 pl-4">
        <div className="flex items-center gap-2">
          <RegionFlag region={n.region} size="sm" />
          <span className="whitespace-nowrap font-medium text-foreground">
            {n.name}
          </span>
          <AgentVersionBadge
            agentVersion={n.agent_version}
            serverVersion={serverVersion}
            compact
          />
          <button
            type="button"
            title="在地图上定位"
            aria-label={`在地图上定位 ${n.name}`}
            onClick={(e) => {
              e.stopPropagation();
              onLocate(n.id);
            }}
            className="inline-flex size-6 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-all hover:bg-primary/10 hover:text-primary group-hover:opacity-100 focus-visible:opacity-100"
          >
            <MapPin className="size-3.5" />
          </button>
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
          <span>{n.region || "默认区"}</span>
          {n.group && <span>· {n.group}</span>}
        </div>
      </TableCell>

      <TableCell className="w-[84px] min-w-[84px] py-2.5">
        <span
          className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium ${sp.tone}`}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${sp.dot}`} />
          {sp.label}
        </span>
      </TableCell>

      <TableCell className="w-[96px] min-w-[96px] py-2.5 font-mono-num text-xs tabular-nums">
        <div className="w-20 space-y-1">
          <div>{n.live.cpu.toFixed(1)}%</div>
          <Progress value={Math.min(100, n.live.cpu)} variant="cpu" className="h-1" />
        </div>
      </TableCell>

      <TableCell className="w-[96px] min-w-[96px] py-2.5 font-mono-num text-xs tabular-nums">
        <div className="w-20 space-y-1">
          <div>{ramPct.toFixed(1)}%</div>
          <Progress value={ramPct} variant="ram" className="h-1" />
        </div>
      </TableCell>

      <TableCell className="w-[128px] min-w-[128px] max-w-[128px] whitespace-nowrap py-2.5 text-right font-mono-num text-xs">
        <div className="ml-auto flex w-[112px] flex-col gap-0.5 tabular-nums">
          <div className="flex items-center justify-between gap-1.5 text-foreground">
            <ArrowDown className="size-3 shrink-0 text-metric-net-in" />
            <span className="truncate text-right">{formatBytes(n.live.net_in_bps, true)}</span>
          </div>
          <div className="flex items-center justify-between gap-1.5 text-muted-foreground">
            <ArrowUp className="size-3 shrink-0 text-metric-net-out" />
            <span className="truncate text-right">{formatBytes(n.live.net_out_bps, true)}</span>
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
                  className="flex items-center justify-end gap-1 truncate text-right text-[10px] text-metric-conns"
                  title="活跃连接数 (TCP ESTABLISHED / UDP 活跃会话)"
                >
                  <span>
                    TCP {n.live.net_conns?.tcp_established ?? n.live.tcp_conns ?? 0} · UDP{" "}
                    {n.live.net_conns?.udp_active ?? n.live.udp_conns ?? 0}
                  </span>
                  {ctMax > 0 && ctPct >= 80 && (
                    <span
                      title={`Conntrack 使用率 ${ctPct}% (${ctUsed}/${ctMax})`}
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

      <TableCell className="w-[196px] min-w-[196px] py-2.5 pr-4 font-mono-num text-xs tabular-nums">
        {unlimited ? (
          <div className="whitespace-nowrap">
            <div className="text-foreground">{formatBytes(periodUsed)}</div>
            <div className="text-muted-foreground">不限配额</div>
          </div>
        ) : (
          <div className="w-44 space-y-1 whitespace-nowrap">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate">
                <span className="text-foreground">{formatBytes(n.quota_used)}</span>
                <span className="text-muted-foreground">
                  {" "}/ {formatBytes(n.traffic_limit)} ({trafficTypeLabel(n.traffic_limit_type)})
                </span>
              </span>
              <span className="shrink-0 text-muted-foreground">
                {n.quota_pct.toFixed(0)}%
              </span>
            </div>
            <Progress
              value={Math.min(100, n.quota_pct)}
              variant="traffic"
              className="h-1"
            />
          </div>
        )}
      </TableCell>
    </TableRow>
  );
});
