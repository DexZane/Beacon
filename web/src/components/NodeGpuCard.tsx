import { Cpu, Flame, Thermometer, Zap } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { GPUStat } from "../types/contract";

interface NodeGpuCardProps {
  gpus?: GPUStat[];
}

function formatMBtoGB(mb: number): string {
  return (mb / 1024).toFixed(1);
}

function tempBadgeClass(tempC: number): string {
  if (tempC >= 80) return "bg-error/10 text-error";
  if (tempC >= 65) return "bg-warning/10 text-warning";
  return "bg-success/10 text-success";
}

export function summarizeNodeGPUs(gpus?: GPUStat[]) {
  if (!gpus || gpus.length === 0) return null;
  let usedMB = 0;
  let totalMB = 0;
  let maxTemp = 0;
  for (const g of gpus) {
    usedMB += g.mem_used_mb;
    totalMB += g.mem_total_mb;
    if (g.temp_c > maxTemp) maxTemp = g.temp_c;
  }
  const vramPct = totalMB > 0 ? Math.round((usedMB / totalMB) * 100) : 0;
  return {
    count: gpus.length,
    usedMB,
    totalMB,
    vramPct,
    maxTemp,
  };
}

export function NodeGpuCard({ gpus }: NodeGpuCardProps) {
  const summary = summarizeNodeGPUs(gpus);
  if (!gpus || !summary) return null;

  return (
    <Card className="py-4 shadow-none">
      <CardContent className="space-y-3 px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cpu className="size-4 text-primary" />
            <h3 className="text-sm font-bold">GPU 算力与显存</h3>
            <Badge variant="outline" className="bg-surface font-mono-num text-xs text-muted-foreground">
              {summary.count} 张
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono-num text-xs">
            <span className="text-text-secondary">
              总显存{" "}
              <strong className="text-foreground">{formatMBtoGB(summary.usedMB)}</strong> /{" "}
              {formatMBtoGB(summary.totalMB)} GB ({summary.vramPct}%)
            </span>
            <Badge variant="secondary" className={`rounded-full font-mono-num text-xs ${tempBadgeClass(summary.maxTemp)}`}>
              <Thermometer className="mr-1 size-3" />
              最高 {summary.maxTemp.toFixed(0)}°C
            </Badge>
          </div>
        </div>

        <div className={`grid grid-cols-1 gap-2.5 ${gpus.length > 1 ? "sm:grid-cols-2" : ""}`}>
          {gpus.map((g) => {
            const vramPct =
              g.mem_total_mb > 0
                ? Math.min(100, (g.mem_used_mb / g.mem_total_mb) * 100)
                : 0;
            return (
              <div
                key={`${g.index}-${g.uuid || g.name}`}
                className="space-y-2 rounded-lg border border-border-subtle bg-surface/60 p-3 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <span className="rounded bg-primary/10 px-1.5 py-0.5 font-mono-num text-[11px] text-primary">
                        GPU {g.index}
                      </span>
                      <span className="truncate">{g.name}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 font-mono-num">
                    {g.power_w && g.power_w > 0 ? (
                      <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground">
                        <Zap className="size-3 text-warning" />
                        {Math.round(g.power_w)}W
                      </span>
                    ) : null}
                    <Badge
                      variant="secondary"
                      className={`rounded-full px-2 py-0 font-mono-num text-[11px] ${tempBadgeClass(g.temp_c)}`}
                    >
                      {g.temp_c.toFixed(0)}°C
                    </Badge>
                  </div>
                </div>

                <div className="space-y-1.5 font-mono-num">
                  <div>
                    <div className="mb-1 flex items-center justify-between text-[11px]">
                      <span className="text-muted-foreground">显存 VRAM</span>
                      <span>
                        {formatMBtoGB(g.mem_used_mb)} / {formatMBtoGB(g.mem_total_mb)} GB (
                        {Math.round(vramPct)}%)
                      </span>
                    </div>
                    <Progress
                      value={vramPct}
                      aria-label={`GPU ${g.index} ${g.name} 显存 VRAM`}
                      className="h-1.5 bg-surface-container"
                    />
                  </div>

                  <div>
                    <div className="mb-1 flex items-center justify-between text-[11px]">
                      <span className="text-muted-foreground">核心利用率</span>
                      <span>{Math.round(g.util_pct)}%</span>
                    </div>
                    <Progress
                      value={Math.min(100, g.util_pct)}
                      aria-label={`GPU ${g.index} ${g.name} 核心利用率`}
                      className="h-1.5 bg-surface-container [&_[data-slot=progress-indicator]]:bg-success"
                    />
                  </div>
                </div>

                {g.top_proc && (
                  <div className="flex items-center gap-1.5 truncate rounded bg-card px-2 py-1 font-mono-num text-[11px] text-text-secondary">
                    <Flame className="size-3 shrink-0 text-primary" />
                    <span className="truncate">主进程: {g.top_proc}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
