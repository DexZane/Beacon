import { memo } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpCircle,
  Cpu,
  ExternalLink,
  Eye,
  GitCompareArrows,
  MemoryStick,
  Microchip,
  MoreHorizontal,
  Pencil,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Progress } from "@/components/ui/progress";
import { TableCell, TableRow } from "@/components/ui/table";
import { isInteractiveTarget } from "@/lib/utils";
import type { NodeItem } from "../types/contract";
import {
  computeBandwidthPct,
  formatBandwidth,
  formatBytes,
  formatClock,
  formatExpiry,
  formatPrice,
  trafficTypeLabel,
} from "../utils/format";
import { AgentVersionBadge } from "./AgentVersionBadge";
import { summarizeNodeGPUs } from "./NodeGpuCard";
import { OsIcon } from "./OsIcon";
import { RegionFlag } from "./RegionFlag";

interface FleetNodeRowProps {
  node: NodeItem;
  serverVersion: string;
  isMuted: boolean;
  isChecked: boolean;
  canCompare: boolean;
  upgradingBatch: boolean;
  onToggleCheck: (id: string, checked: boolean) => void;
  onSelect: (id: string) => void;
  onEdit: (id: string) => void;
  onCompare: (ids: string[]) => void;
  onUpgrade: (ids: string[]) => void;
}

export const FleetNodeRow = memo(function FleetNodeRow({
  node: n,
  serverVersion,
  isMuted,
  isChecked,
  canCompare,
  upgradingBatch,
  onToggleCheck,
  onSelect,
  onEdit,
  onCompare,
  onUpgrade,
}: FleetNodeRowProps) {
  const ramPct = n.mem_total > 0 ? (n.live.ram_used / n.mem_total) * 100 : 0;
  const isSynced = n.synced_version >= n.config_version;
  const unlimited = n.traffic_limit <= 0;
  const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
  const exp = formatExpiry(n.expired_at);
  const priceText = formatPrice(n.price, n.currency, n.billing_cycle);
  const gpu = summarizeNodeGPUs(n.live.gpus);

  return (
    <TableRow
      onClick={(e) => {
        if (isInteractiveTarget(e.target, e.currentTarget)) return;
        onSelect(n.id);
      }}
      className={`cursor-pointer transition-colors ${isChecked ? "bg-primary/5" : "hover:bg-surface/70"}`}
    >
      <TableCell className="pl-4" onClick={(e) => e.stopPropagation()}>
        <Checkbox
          aria-label={`选择节点 ${n.name}`}
          checked={isChecked}
          onCheckedChange={(checked) => onToggleCheck(n.id, Boolean(checked))}
        />
      </TableCell>
      <TableCell>
        <div className="group text-left">
          <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold group-hover:text-primary">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSelect(n.id);
              }}
              className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none transition-colors hover:text-primary focus-visible:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <RegionFlag region={n.region} size="sm" />
              <span className="whitespace-normal break-words">{n.name}</span>
              <ExternalLink className="size-3 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
            </button>
            <AgentVersionBadge
              agentVersion={n.agent_version}
              serverVersion={serverVersion}
              compact
            />
            {gpu && (
              <Badge
                variant="secondary"
                className={`rounded-full px-1.5 py-0 font-mono-num text-[10px] ${
                  gpu.maxTemp >= 80
                    ? "bg-error/10 text-error"
                    : gpu.maxTemp >= 65
                      ? "bg-warning/10 text-warning"
                      : "bg-primary/10 text-primary"
                }`}
              >
                <Microchip className="mr-0.5 size-3" />
                {gpu.count}×GPU · 显存 {gpu.vramPct}% · {gpu.maxTemp.toFixed(0)}°C
              </Badge>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 font-mono-num text-xs text-muted-foreground">
            <OsIcon os={n.os} size="xs" />
            <span>
              {n.ipv4 || "--"} · {n.region || "默认区"}
              {formatBandwidth(n.bandwidth_mbps) ? ` · ${formatBandwidth(n.bandwidth_mbps)}` : ""}
              {n.provider ? ` · ${n.provider}` : ""}
            </span>
          </div>
          {(priceText || exp.dateStr) && (
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono-num text-[11px] 2xl:hidden">
              {priceText && <span className="text-foreground/80">{priceText}</span>}
              {exp.dateStr && (
                <span className={exp.urgent ? "text-warning" : "text-muted-foreground"}>
                  {exp.label}
                </span>
              )}
            </div>
          )}
        </div>
      </TableCell>
      <TableCell className="hidden font-mono-num text-xs 2xl:table-cell">
        {priceText || exp.dateStr ? (
          <div className="space-y-0.5">
            {priceText && (
              <div className="text-foreground">
                {priceText}
                {n.auto_renew ? " (自动续费)" : ""}
              </div>
            )}
            {exp.dateStr && (
              <div className={exp.urgent ? "text-warning" : "text-muted-foreground"}>
                {exp.dateStr} · {exp.label}
              </div>
            )}
          </div>
        ) : (
          <span className="text-muted-foreground">--</span>
        )}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap items-center gap-1">
          <Badge variant="outline" className="rounded-sm bg-card text-xs">
            {n.group}
          </Badge>
          {n.tags.map((t) => (
            <Badge
              key={t}
              variant="secondary"
              className="rounded-sm bg-surface text-xs font-normal text-muted-foreground"
            >
              {t}
            </Badge>
          ))}
        </div>
      </TableCell>
      <TableCell>
        <Badge
          variant="secondary"
          className={`rounded-full text-xs ${
            isMuted
              ? "bg-surface-dim text-muted-foreground"
              : n.status === "online"
                ? "bg-success/10 text-success"
                : n.status === "grace"
                  ? "bg-warning/10 text-warning"
                  : "bg-error/10 text-error"
          }`}
        >
          <span className="mr-1.5 size-1.5 rounded-full bg-current" />
          {isMuted
            ? "已静默"
            : n.status === "online"
              ? "在线"
              : n.status === "grace"
                ? "宽限期"
                : "离线"}
        </Badge>
      </TableCell>
      <TableCell className="min-w-[9.75rem]">
        <div className="min-w-[9rem] space-y-1 font-mono-num text-xs tabular-nums">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex min-w-[2.5rem] shrink-0 items-center gap-1 text-metric-cpu">
              <Cpu className="size-3 shrink-0" />
              <span>CPU</span>
            </span>
            <Progress
              value={Math.min(100, n.live.cpu)}
              variant="cpu"
              aria-label={`${n.name} CPU`}
              className="h-1.5 flex-1"
            />
            <span className="min-w-[2rem] shrink-0 text-right">{Math.round(n.live.cpu)}%</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="inline-flex min-w-[2.5rem] shrink-0 items-center gap-1 text-metric-ram">
              <MemoryStick className="size-3 shrink-0" />
              <span>MEM</span>
            </span>
            <Progress
              value={Math.min(100, ramPct)}
              variant="ram"
              aria-label={`${n.name} 内存`}
              className="h-1.5 flex-1"
            />
            <span className="min-w-[2rem] shrink-0 text-right">{Math.round(ramPct)}%</span>
          </div>
        </div>
      </TableCell>
      <TableCell className="min-w-[8rem] text-right font-mono-num text-xs">
        <div className="ml-auto flex min-w-[7rem] flex-col gap-0.5 tabular-nums">
          <div className="flex items-center justify-between gap-1.5 text-metric-net-out">
            <ArrowUp className="size-3 shrink-0 opacity-90" />
            <span className="whitespace-normal break-words text-right">{formatBytes(n.live.net_out_bps, true)}</span>
          </div>
          <div className="flex items-center justify-between gap-1.5 text-metric-net-in">
            <ArrowDown className="size-3 shrink-0 opacity-90" />
            <span className="whitespace-normal break-words text-right">{formatBytes(n.live.net_in_bps, true)}</span>
          </div>
          {(() => {
            const bwPct = n.status !== "offline" ? computeBandwidthPct(n.live.net_in_bps, n.live.net_out_bps, n.bandwidth_mbps) : null;
            if (bwPct === null) return null;
            return (
              <div className={`text-right text-[10px] ${bwPct >= 85 ? "text-error" : bwPct >= 60 ? "text-warning" : "text-muted-foreground"}`}>
                带宽 {bwPct}%
              </div>
            );
          })()}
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
      <TableCell className="min-w-[10.25rem] font-mono-num text-xs tabular-nums">
        {unlimited ? (
          <div className="space-y-0.5">
            <div className="text-foreground">{formatBytes(periodUsed)}</div>
            <div className="text-muted-foreground">
              不限配额 · {n.traffic_reset_day}日重置
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap justify-between gap-x-1 text-muted-foreground">
              <span className="text-foreground">{formatBytes(n.quota_used)}</span>
              <span>{formatBytes(n.traffic_limit)}</span>
            </div>
            <Progress
              value={Math.min(100, n.quota_pct)}
              variant="traffic"
              aria-label={`${n.name} 流量配额`}
              className="h-1.5"
            />
            <div className="text-muted-foreground">
              {trafficTypeLabel(n.traffic_limit_type)} · {n.traffic_reset_day}日重置
            </div>
          </div>
        )}
      </TableCell>
      <TableCell className="pr-4 text-right" onClick={(e) => e.stopPropagation()}>
        <div className="inline-flex items-center justify-end gap-1.5">
          <div className="text-right">
            <Badge
              variant="secondary"
              className={`font-mono-num text-xs ${
                isMuted
                  ? "bg-surface-dim text-muted-foreground"
                  : isSynced
                    ? "bg-success/10 text-success"
                    : "bg-warning/10 text-warning"
              }`}
            >
              {isMuted
                ? "已静默"
                : isSynced
                  ? `已同步 v${n.synced_version}`
                  : `待下发 v${n.config_version}`}
            </Badge>
            <div className="mt-0.5 font-mono-num text-xs text-muted-foreground">
              {formatClock(n.last_seen_at)}
            </div>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                title="节点操作"
                aria-label={`节点 ${n.name} 更多操作`}
                className="text-muted-foreground hover:text-primary"
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40 text-xs">
              <DropdownMenuItem onClick={() => onSelect(n.id)}>
                <Eye className="size-3.5" />
                <span>查看详情</span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onEdit(n.id)}>
                <Pencil className="size-3.5" />
                <span>编辑配置</span>
              </DropdownMenuItem>
              {canCompare && (
                <DropdownMenuItem onClick={() => onCompare([n.id])}>
                  <GitCompareArrows className="size-3.5" />
                  <span>多节点对比</span>
                </DropdownMenuItem>
              )}
              {(n.status === "online" || n.status === "muted") && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={upgradingBatch}
                    onClick={() => onUpgrade([n.id])}
                  >
                    <ArrowUpCircle className="size-3.5" />
                    <span>升级探针</span>
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
});
