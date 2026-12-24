import { memo } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpCircle,
  Cpu,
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
import type { NodeItem } from "../types/contract";
import {
  formatBandwidth,
  formatBytes,
  formatExpiry,
  formatPrice,
} from "../utils/format";
import { AgentVersionBadge } from "./AgentVersionBadge";
import { summarizeNodeGPUs } from "./NodeGpuCard";
import { OsIcon } from "./OsIcon";
import { RegionFlag } from "./RegionFlag";

export interface FleetMobileNodeCardProps {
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

export const FleetMobileNodeCard = memo(function FleetMobileNodeCard({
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
}: FleetMobileNodeCardProps) {
  const ramPct = n.mem_total > 0 ? (n.live.ram_used / n.mem_total) * 100 : 0;
  const isSynced = n.synced_version >= n.config_version;
  const unlimited = n.traffic_limit <= 0;
  const periodUsed = (n.period_in ?? 0) + (n.period_out ?? 0);
  const exp = formatExpiry(n.expired_at);
  const priceText = formatPrice(n.price, n.currency, n.billing_cycle);
  const gpu = summarizeNodeGPUs(n.live.gpus);

  return (
    <div className={`space-y-2.5 p-3.5 ${isChecked ? "bg-primary/5" : ""}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2.5">
          <Checkbox
            aria-label={`选择节点 ${n.name}`}
            checked={isChecked}
            className="mt-1"
            onCheckedChange={(checked) => onToggleCheck(n.id, Boolean(checked))}
          />
          <button
            type="button"
            onClick={() => onSelect(n.id)}
            className="min-w-0 text-left"
          >
            <div className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
              <RegionFlag region={n.region} size="sm" />
              <span className="truncate">{n.name}</span>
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
            <div className="mt-0.5 flex flex-wrap items-center gap-1 font-mono-num text-[11px] text-muted-foreground">
              <OsIcon os={n.os} size="xs" />
              <span>
                {n.ipv4 || "--"} · {n.region || "默认区"}
                {formatBandwidth(n.bandwidth_mbps) ? ` · ${formatBandwidth(n.bandwidth_mbps)}` : ""}
                {n.provider ? ` · ${n.provider}` : ""}
              </span>
            </div>
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Badge
            variant="secondary"
            className={`rounded-full text-[11px] ${
              isMuted
                ? "bg-surface-dim text-muted-foreground"
                : n.status === "online"
                  ? "bg-success/10 text-success"
                  : n.status === "grace"
                    ? "bg-warning/10 text-warning"
                    : "bg-error/10 text-error"
            }`}
          >
            <span className="mr-1 size-1.5 rounded-full bg-current" />
            {isMuted
              ? "已静默"
              : n.status === "online"
                ? "在线"
                : n.status === "grace"
                  ? "宽限期"
                  : "离线"}
          </Badge>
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
                <MoreHorizontal className="size-4" />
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
      </div>

      <div className="grid grid-cols-1 gap-2.5 rounded-lg border border-border-subtle bg-surface/50 px-2.5 py-2 font-mono-num text-xs min-[360px]:grid-cols-2 min-[360px]:gap-3 sm:px-3">
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px]">
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <Cpu className="size-3 text-metric-cpu" />
              <span>CPU</span>
            </span>
            <span>{Math.round(n.live.cpu)}%</span>
          </div>
          <Progress
            value={Math.min(100, n.live.cpu)}
            variant="cpu"
            aria-label={`${n.name} CPU`}
            className="h-1.5 bg-surface-container"
          />
          <div className="flex items-center justify-between text-[11px]">
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <MemoryStick className="size-3 text-metric-ram" />
              <span>MEM</span>
            </span>
            <span>{Math.round(ramPct)}%</span>
          </div>
          <Progress
            value={Math.min(100, ramPct)}
            variant="ram"
            aria-label={`${n.name} 内存`}
            className="h-1.5 bg-surface-container"
          />
        </div>
        <div className="flex flex-col justify-between text-right">
          <div className="space-y-0.5">
            <div className="flex items-center justify-end gap-1 text-metric-net-out">
              <ArrowUp className="size-3 shrink-0" />
              <span>{formatBytes(n.live.net_out_bps, true)}</span>
            </div>
            <div className="flex items-center justify-end gap-1 text-metric-net-in">
              <ArrowDown className="size-3 shrink-0" />
              <span>{formatBytes(n.live.net_in_bps, true)}</span>
            </div>
          </div>
          <div className="text-[11px] text-muted-foreground">
            {unlimited
              ? `月流量 ${formatBytes(periodUsed)}`
              : `${formatBytes(n.quota_used)} / ${formatBytes(n.traffic_limit)}`}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-1">
          <Badge variant="outline" className="rounded-sm bg-card px-1.5 py-0 text-[11px]">
            {n.group}
          </Badge>
          {n.tags.slice(0, 3).map((t) => (
            <Badge
              key={t}
              variant="secondary"
              className="rounded-sm bg-surface px-1.5 py-0 text-[11px] font-normal text-muted-foreground"
            >
              {t}
            </Badge>
          ))}
          {(priceText || exp.dateStr) && (
            <span className={`font-mono-num ${exp.urgent ? "text-warning" : "text-muted-foreground"}`}>
              {priceText ? `${priceText} ` : ""}
              {exp.dateStr ? `· ${exp.label}` : ""}
            </span>
          )}
        </div>
        <Badge
          variant="secondary"
          className={`font-mono-num text-[11px] ${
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
              ? `v${n.synced_version}`
              : `待下发 v${n.config_version}`}
        </Badge>
      </div>
    </div>
  );
});
