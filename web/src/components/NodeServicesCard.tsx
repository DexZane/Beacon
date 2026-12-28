import { useMemo } from "react";
import { Box, Cpu, ServerCog } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import StatusMark from "@/components/ui/react-bits/StatusMark";
import { Card, CardContent } from "@/components/ui/card";
import type { ExtMetric } from "../types/contract";

interface NodeServicesCardProps {
  ext?: Record<string, ExtMetric>;
}

export function NodeServicesCard({ ext }: NodeServicesCardProps) {
  const parsed = useMemo(() => {
    if (!ext) return null;
    const containers: Array<{ key: string; name: string; running: boolean }> = [];
    const services: Array<{ key: string; name: string; active: boolean }> = [];
    let runningCount: number | null = null;
    let totalCount: number | null = null;
    let maxTempC: number | null = null;

    for (const [k, m] of Object.entries(ext)) {
      if (k === "docker.containers_running") {
        runningCount = Math.round(m.value);
      } else if (k === "docker.containers_total") {
        totalCount = Math.round(m.value);
      } else if (k.startsWith("docker.c.")) {
        containers.push({
          key: k,
          name: m.label || k.slice("docker.c.".length),
          running: m.value >= 1,
        });
      } else if (k.startsWith("service.")) {
        services.push({
          key: k,
          name: m.label || k.slice("service.".length),
          active: m.value >= 1,
        });
      } else if (k === "thermal.max_c") {
        maxTempC = m.value;
      }
    }

    if (
      runningCount === null &&
      totalCount === null &&
      containers.length === 0 &&
      services.length === 0 &&
      maxTempC === null
    ) {
      return null;
    }

    containers.sort((a, b) => Number(b.running) - Number(a.running) || a.name.localeCompare(b.name));
    services.sort((a, b) => a.name.localeCompare(b.name));

    return { containers, services, runningCount, totalCount, maxTempC };
  }, [ext]);

  if (!parsed) return null;

  return (
    <Card className="apple-card border-0 py-4">
      <CardContent className="space-y-3.5 px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ServerCog className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">容器、系统服务与硬件温度</h3>
          </div>
          {parsed.maxTempC !== null && (
            <Badge
              variant="outline"
              className={`font-mono-num text-xs ${
                parsed.maxTempC >= 80
                  ? "border-error/40 text-error"
                  : parsed.maxTempC >= 70
                    ? "border-warning/40 text-warning"
                    : "bg-surface text-foreground"
              }`}
            >
              <Cpu className="mr-1 size-3" />
              最高温度 {parsed.maxTempC.toFixed(1)}°C
            </Badge>
          )}
        </div>

        {(parsed.totalCount !== null || parsed.containers.length > 0) && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <Box className="size-3.5 text-primary" />
                Docker 容器
              </span>
              {parsed.totalCount !== null && (
                <span className="font-mono-num">
                  运行中 {parsed.runningCount ?? 0} / {parsed.totalCount}
                </span>
              )}
            </div>
            {parsed.containers.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {parsed.containers.map((c) => (
                  <Badge
                    key={c.key}
                    variant="secondary"
                    className={`gap-1.5 font-mono-num text-[11px] ${
                      c.running
                        ? "bg-success/10 text-success"
                        : "bg-surface text-muted-foreground"
                    }`}
                  >
                    <StatusMark static status={c.running ? "done" : "cancelled"} size={13} strokeWidth={2.4} />
                    {c.name}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        )}

        {parsed.services.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-foreground">系统服务状态</div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {parsed.services.map((s) => (
                <div
                  key={s.key}
                  className="flex items-center justify-between rounded-md border border-border-subtle bg-surface px-2.5 py-1.5 text-xs"
                >
                  <span className="truncate font-mono-num">{s.name}</span>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 font-medium ${
                      s.active ? "text-success" : "text-error"
                    }`}
                  >
                    <StatusMark static status={s.active ? "done" : "failed"} size={13} strokeWidth={2.4} />
                    {s.active ? "运行中" : "已停止"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
