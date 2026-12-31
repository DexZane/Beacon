import { AlertTriangle, Cable, Radar } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { NetConnStat } from "../types/contract";

interface NodeConnsCardProps {
  stats?: NetConnStat;
  tcpTotal?: number;
  udpTotal?: number;
  canInspect?: boolean;
  onInspect?: () => void;
}

const TCP_STATES: Array<{
  key: keyof Pick<
    NetConnStat,
    | "tcp_established"
    | "tcp_time_wait"
    | "tcp_listen"
    | "tcp_close_wait"
    | "tcp_syn"
    | "tcp_other"
  >;
  label: string;
  barCls: string;
  dotCls: string;
}> = [
  {
    key: "tcp_established",
    label: "ESTABLISHED",
    barCls: "bg-success",
    dotCls: "bg-success",
  },
  {
    key: "tcp_time_wait",
    label: "TIME_WAIT",
    barCls: "bg-warning",
    dotCls: "bg-warning",
  },
  {
    key: "tcp_listen",
    label: "LISTEN",
    barCls: "bg-metric-cpu",
    dotCls: "bg-metric-cpu",
  },
  {
    key: "tcp_close_wait",
    label: "CLOSE_WAIT",
    barCls: "bg-error",
    dotCls: "bg-error",
  },
  {
    key: "tcp_syn",
    label: "SYN",
    barCls: "bg-metric-ram",
    dotCls: "bg-metric-ram",
  },
  {
    key: "tcp_other",
    label: "OTHER",
    barCls: "bg-muted-foreground/50",
    dotCls: "bg-muted-foreground/50",
  },
];

export function NodeConnsCard({
  stats,
  tcpTotal,
  udpTotal,
  canInspect = false,
  onInspect,
}: NodeConnsCardProps) {
  const tcpActive = stats?.tcp_established ?? tcpTotal ?? 0;
  const udpActive = stats?.udp_active ?? udpTotal ?? 0;
  if (!stats && tcpActive === 0 && udpActive === 0) return null;

  const conntrackUsed = stats?.conntrack_used ?? 0;
  const conntrackMax = stats?.conntrack_max ?? 0;
  const conntrackPct =
    conntrackMax > 0 ? Math.min(100, Math.round((conntrackUsed / conntrackMax) * 1000) / 10) : null;

  const warnings: string[] = [];
  if (stats) {
    if (stats.tcp_close_wait >= 50) {
      warnings.push(`CLOSE_WAIT 堆积 (${stats.tcp_close_wait})，可能存在连接未释放`);
    }
    if (
      stats.tcp_time_wait >= 500 ||
      (stats.tcp_total > 0 && stats.tcp_time_wait >= 100 && stats.tcp_time_wait / stats.tcp_total > 0.5)
    ) {
      warnings.push(`TIME_WAIT 占比较高 (${stats.tcp_time_wait})，关注短连接复用或端口回收`);
    }
  }
  if (conntrackPct !== null && conntrackPct >= 80) {
    warnings.push(`NAT Conntrack 表使用率 ${conntrackPct}%，接近上限`);
  }

  return (
    <Card className="py-4 shadow-none">
      <CardContent className="space-y-3 px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cable className="size-4 text-metric-conns" />
            <h3 className="text-sm font-bold">TCP / UDP 活跃连接</h3>
            <Badge
              variant="secondary"
              className="rounded-full bg-surface px-2 py-0 text-[10px] font-normal text-muted-foreground"
            >
              独立 netns
            </Badge>
          </div>
          {canInspect && onInspect && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={onInspect}
              className="h-6 gap-1 px-2 text-[11px]"
            >
              <Radar className="size-3 text-primary" />
              <span>端口与对端探测</span>
            </Button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          <div className="rounded-lg border border-border-subtle bg-surface/60 px-3 py-2">
            <div className="text-[11px] text-muted-foreground">TCP 活跃 (EST)</div>
            <div className="mt-0.5 font-mono-num text-lg font-bold text-foreground">
              {tcpActive.toLocaleString()}
            </div>
            {stats && (
              <div className="font-mono-num text-[11px] text-muted-foreground">
                v4: {stats.tcp_v4} · v6: {stats.tcp_v6}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-border-subtle bg-surface/60 px-3 py-2">
            <div className="text-[11px] text-muted-foreground">UDP 活跃会话</div>
            <div className="mt-0.5 font-mono-num text-lg font-bold text-foreground">
              {udpActive.toLocaleString()}
            </div>
            {stats && (
              <div className="font-mono-num text-[11px] text-muted-foreground">
                v4: {stats.udp_v4} · v6: {stats.udp_v6}
              </div>
            )}
          </div>

          <div className="col-span-2 rounded-lg border border-border-subtle bg-surface/60 px-3 py-2 sm:col-span-1">
            {conntrackMax > 0 ? (
              <>
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>Conntrack</span>
                  <span
                    className={`font-mono-num font-semibold ${
                      (conntrackPct ?? 0) >= 85
                        ? "text-error"
                        : (conntrackPct ?? 0) >= 65
                          ? "text-warning"
                          : "text-foreground"
                    }`}
                  >
                    {conntrackPct}%
                  </span>
                </div>
                <div className="mt-0.5 font-mono-num text-sm font-bold text-foreground">
                  {conntrackUsed.toLocaleString()} / {conntrackMax.toLocaleString()}
                </div>
                <Progress
                  value={conntrackPct ?? 0}
                  aria-label="Conntrack 使用率"
                  className="mt-1.5 h-1.5"
                />
              </>
            ) : (
              <>
                <div className="text-[11px] text-muted-foreground">活跃 / 监听</div>
                <div className="mt-0.5 font-mono-num text-lg font-bold text-success">
                  {(stats?.tcp_established ?? 0).toLocaleString()}
                  <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                    / {(stats?.tcp_listen ?? 0).toLocaleString()} LISTEN
                  </span>
                </div>
                <div className="font-mono-num text-[11px] text-muted-foreground">
                  TW: {stats?.tcp_time_wait ?? 0} · CW: {stats?.tcp_close_wait ?? 0}
                </div>
              </>
            )}
          </div>
        </div>

        {stats && stats.tcp_total > 0 && (
          <div className="space-y-2">
            <div className="flex h-2 w-full overflow-hidden rounded-full border border-progress-track-border bg-progress-track">
              {TCP_STATES.map((st) => {
                const count = stats[st.key] ?? 0;
                if (count <= 0) return null;
                const pct = (count / stats.tcp_total) * 100;
                return (
                  <div
                    key={st.key}
                    style={{ width: `${Math.max(pct, 1.5)}%` }}
                    className={st.barCls}
                    title={`${st.label}: ${count}`}
                  />
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 font-mono-num text-[11px] text-muted-foreground">
              {TCP_STATES.map((st) => {
                const count = stats[st.key] ?? 0;
                if (
                  count === 0 &&
                  st.key !== "tcp_established" &&
                  st.key !== "tcp_time_wait" &&
                  st.key !== "tcp_listen"
                ) {
                  return null;
                }
                return (
                  <span key={st.key} className="inline-flex items-center gap-1.5">
                    <span className={`size-2 rounded-full ${st.dotCls}`} />
                    <span>{st.label}</span>
                    <span className="font-semibold text-foreground">{count}</span>
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {warnings.length > 0 && (
          <div className="space-y-1">
            {warnings.map((w) => (
              <div
                key={w}
                className="flex items-center gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning"
              >
                <AlertTriangle className="size-3.5 shrink-0" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
