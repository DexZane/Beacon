import { useEffect, useId, useMemo, useState } from "react";
import { AlertTriangle, Cable, ChevronDown, Play, Route, ShieldCheck, Terminal } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LiveStatusRegion } from "@/components/ui/live-status-region";
import { ScrollableOutput } from "@/components/ui/scrollable-output";
import { Spinner } from "@/components/ui/spinner";
import { fetchNodesBackhaul } from "../api/client";
import type { BackhaulNodeRecord, BackhaulRoutePayload, ConnDiagPayload } from "../types/contract";
import { formatDateTime } from "../utils/format";
import { isAbortError } from "../utils/historicalSummary";

export type DiagKind = "dns" | "tcp" | "http" | "traceroute" | "route" | "conns";

export interface DiagResult {
  id: string;
  kind: string;
  target: string;
  ok: boolean;
  duration_ms: number;
  output: string;
  cert_days_left?: number | null;
  error?: string;
}

interface NodeDiagPanelProps {
  nodeId: string;
  online: boolean;
  initialKind?: DiagKind;
  onRun: (req: { kind: DiagKind; target: string }) => Promise<DiagResult>;
}

const QUICK_TARGETS: Record<DiagKind, string[]> = {
  dns: ["github.com", "cloudflare.com", "baidu.com"],
  tcp: ["1.1.1.1:443", "8.8.8.8:443", "github.com:443"],
  http: ["https://github.com", "https://www.cloudflare.com", "https://www.google.com"],
  traceroute: ["1.1.1.1", "8.8.8.8", "114.114.114.114"],
  route: ["all", "ct", "cu", "cm"],
  conns: ["all", "tcp", "udp"],
};

const KIND_LABELS: Array<[DiagKind, string]> = [
  ["dns", "DNS 解析"],
  ["tcp", "TCP 连通"],
  ["http", "HTTP + SSL"],
  ["traceroute", "路由追踪"],
  ["route", "三网回程"],
  ["conns", "连接探测"],
];

export function NodeDiagPanel({ nodeId, online, initialKind, onRun }: NodeDiagPanelProps) {
  const [kind, setKind] = useState<DiagKind>(initialKind ?? "http");
  const [target, setTarget] = useState(
    QUICK_TARGETS[initialKind ?? "http"][0],
  );
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<DiagResult | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [expandedRoutes, setExpandedRoutes] = useState<Record<string, boolean>>({});
  const [cachedBackhaul, setCachedBackhaul] = useState<BackhaulNodeRecord | null>(null);
  const [liveStatus, setLiveStatus] = useState<{ text: string; key: number }>({
    text: "",
    key: 0,
  });
  const routePanelIdPrefix = useId();

  useEffect(() => {
    if (!initialKind) return;
    setKind(initialKind);
    setTarget(QUICK_TARGETS[initialKind][0]);
  }, [initialKind]);

  useEffect(() => {
    const controller = new AbortController();
    fetchNodesBackhaul(controller.signal, nodeId)
      .then((res) => {
        if (controller.signal.aborted) return;
        const hit = res.items.find((item) => item.node_id === nodeId) ?? null;
        setCachedBackhaul(hit && hit.routes.length > 0 ? hit : null);
      })
      .catch((err) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setCachedBackhaul(null);
      });
    return () => {
      controller.abort();
    };
  }, [nodeId]);

  const parsedRoute = useMemo<BackhaulRoutePayload | null>(() => {
    if (!result || result.kind !== "route" || !result.output) return null;
    try {
      const obj = JSON.parse(result.output) as BackhaulRoutePayload;
      return Array.isArray(obj.routes) ? obj : null;
    } catch {
      return null;
    }
  }, [result]);

  const parsedConns = useMemo<ConnDiagPayload | null>(() => {
    if (!result || result.kind !== "conns" || !result.output) return null;
    try {
      const obj = JSON.parse(result.output) as ConnDiagPayload;
      return obj && obj.summary ? obj : null;
    } catch {
      return null;
    }
  }, [result]);

  const handleKindChange = (next: DiagKind) => {
    setKind(next);
    setTarget(QUICK_TARGETS[next][0]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTarget = target.trim();
    if (!trimmedTarget || running) return;
    const kindLabel = KIND_LABELS.find(([k]) => k === kind)?.[1] ?? kind.toUpperCase();
    setRunning(true);
    setErrMsg(null);
    setLiveStatus((prev) => ({
      text: `正在执行 ${kindLabel} 诊断，目标 ${trimmedTarget}`,
      key: prev.key + 1,
    }));
    try {
      const res = await onRun({ kind, target: trimmedTarget });
      setResult(res);
      setExpandedRoutes({});
      const sslPart =
        typeof res.cert_days_left === "number"
          ? `，SSL 剩 ${res.cert_days_left} 天`
          : "";
      setLiveStatus((prev) => ({
        text: `诊断${res.ok ? "成功" : "失败"}：${res.kind.toUpperCase()} ${res.target}${sslPart}，耗时 ${res.duration_ms} ms`,
        key: prev.key + 1,
      }));
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "诊断执行失败");
      setLiveStatus((prev) => ({ text: "", key: prev.key }));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card className="apple-card border-0 py-4">
      <CardContent className="space-y-3.5 px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">远程即时网络诊断</h3>
          </div>
          <div className="inline-flex flex-wrap rounded-md border border-border bg-surface p-0.5">
            {KIND_LABELS.map(([k, label]) => (
              <Button
                key={k}
                type="button"
                size="xs"
                variant={kind === k ? "outline" : "ghost"}
                aria-pressed={kind === k}
                onClick={() => handleKindChange(k)}
                className={kind === k ? "bg-card text-primary shadow-2xs" : ""}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2">
          <Input
            aria-label={kind === "conns" ? "连接过滤范围" : "诊断目标域名、IP 或 URL"}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder={
              kind === "conns"
                ? "过滤范围: all / tcp / udp"
                : "输入诊断目标域名、IP 或 URL..."
            }
            className="h-8 min-w-0 flex-1 bg-surface font-mono-num text-xs shadow-none"
            disabled={running}
          />
          <Button
            type="submit"
            size="sm"
            disabled={!online || running || !target.trim()}
            className="h-8 text-xs"
          >
            {running ? (
              <Spinner className="size-3.5" />
            ) : (
              <Play className="size-3.5" />
            )}
            <span>{running ? "诊断中..." : "开始诊断"}</span>
          </Button>
        </form>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          <span>快捷目标:</span>
          {QUICK_TARGETS[kind].map((qt) => (
            <button
              key={qt}
              type="button"
              onClick={() => setTarget(qt)}
              className="rounded border border-border-subtle bg-surface px-2 py-0.5 font-mono-num transition-colors hover:border-primary/40 hover:text-primary"
            >
              {qt}
            </button>
          ))}
        </div>

        {!online && (
          <Alert className="rounded-md border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
            <AlertDescription className="text-xs text-warning">
              当前节点不在线，无法通过 Agent 隧道发起实时诊断。
            </AlertDescription>
          </Alert>
        )}

        {errMsg && (
          <Alert
            variant="destructive"
            className="rounded-md border-error/30 bg-error/10 px-3 py-2 text-xs text-error"
          >
            <AlertDescription className="text-xs text-error">
              {errMsg}
            </AlertDescription>
          </Alert>
        )}

        {cachedBackhaul && (!result || result.kind !== "route") && (
          <div className="space-y-2 rounded-lg border border-border-subtle bg-surface/60 p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-foreground">
                <Route className="size-3.5 text-primary" />
                <span>最近缓存的三网回程</span>
              </div>
              <span className="font-mono-num text-[11px] text-muted-foreground">
                {cachedBackhaul.checked_at ? formatDateTime(cachedBackhaul.checked_at) : ""}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {cachedBackhaul.routes.map((entry) => {
                const badgeCls =
                  entry.grade === "premium"
                    ? "border-success/35 bg-success/12 text-success"
                    : entry.grade === "standard"
                      ? "border-warning/35 bg-warning/12 text-warning"
                      : "border-border bg-card text-muted-foreground";
                return (
                  <Badge
                    key={`${entry.code}-${entry.target}`}
                    variant="outline"
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badgeCls}`}
                  >
                    {entry.carrier}: {entry.route} ({entry.hops}跳)
                  </Badge>
                );
              })}
            </div>
            {cachedBackhaul.last_downgrade_summary && (
              <div className="flex items-center gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning">
                <AlertTriangle className="size-3.5 shrink-0" />
                <span>{cachedBackhaul.last_downgrade_summary}</span>
              </div>
            )}
          </div>
        )}

        <LiveStatusRegion
          visuallyHidden
          message={liveStatus.text}
          announcementKey={liveStatus.key}
        />

        {result && (
          <div className="space-y-2 rounded-lg border border-border bg-surface p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <Badge
                  variant="secondary"
                  className={
                    result.ok
                      ? "bg-success/10 text-success"
                      : "bg-error/10 text-error"
                  }
                >
                  {result.ok ? "成功" : "失败"}
                </Badge>
                <span className="font-mono-num text-muted-foreground">
                  {result.kind.toUpperCase()} · {result.target}
                </span>
              </div>
              <div className="flex items-center gap-2 font-mono-num text-xs">
                {typeof result.cert_days_left === "number" && (
                  <Badge
                    variant="outline"
                    className={
                      result.cert_days_left <= 14
                        ? "border-warning/40 text-warning"
                        : "border-success/40 text-success"
                    }
                  >
                    <ShieldCheck className="mr-1 size-3" />
                    SSL 剩 {result.cert_days_left} 天
                  </Badge>
                )}
                <span className="text-muted-foreground">{result.duration_ms} ms</span>
              </div>
            </div>
            {parsedRoute ? (
              <div className="divide-y divide-border/80 overflow-hidden rounded-lg border border-border bg-background">
                {parsedRoute.routes.map((entry, idx) => {
                  const key = `${entry.code}-${entry.target}`;
                  const isExpanded = Boolean(expandedRoutes[key]);
                  const panelId = `${routePanelIdPrefix}-hop-${idx}`;
                  const badgeCls =
                    entry.grade === "premium"
                      ? "border-success/35 bg-success/12 text-success"
                      : entry.grade === "standard"
                        ? "border-warning/35 bg-warning/12 text-warning"
                        : "border-border bg-surface text-muted-foreground";
                  return (
                    <div key={key} className="p-3 text-xs">
                      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-3">
                        {/* Left: Carrier + Route Quality Badge */}
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="inline-flex w-14 shrink-0 items-center gap-1.5 whitespace-nowrap font-semibold text-foreground">
                            <Route className="size-3.5 shrink-0 text-primary" />
                            <span>{entry.carrier}</span>
                          </span>
                          <Badge
                            variant="outline"
                            className={`max-w-full whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badgeCls}`}
                          >
                            {entry.route}
                          </Badge>
                        </div>

                        {/* Right: City · Target IP · Hops + Expand Button */}
                        <div className="flex w-full flex-wrap items-center justify-between gap-2 font-mono-num text-xs text-muted-foreground sm:w-auto sm:justify-end sm:gap-2.5">
                          <span className="truncate whitespace-nowrap">
                            {entry.city} · <span className="text-foreground">{entry.target}</span> ·{" "}
                            <strong className="text-foreground">{entry.hops}</strong> 跳
                          </span>
                          {entry.raw && (
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              aria-controls={panelId}
                              onClick={() =>
                                setExpandedRoutes((prev) => ({
                                  ...prev,
                                  [key]: !prev[key],
                                }))
                              }
                              className="inline-flex min-h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border bg-surface/80 px-2 py-0.5 font-sans text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
                            >
                              <span>{isExpanded ? "收起跳数" : "原始跳数"}</span>
                              <ChevronDown
                                aria-hidden="true"
                                className={`size-3 transition-transform duration-150 ${
                                  isExpanded ? "rotate-180" : ""
                                }`}
                              />
                            </button>
                          )}
                        </div>
                      </div>

                      {entry.error && (
                        <div className="mt-1.5 text-[11px] text-error">{entry.error}</div>
                      )}

                      {entry.raw && (
                        <div id={panelId} hidden={!isExpanded}>
                          {isExpanded && (
                            <ScrollableOutput
                              aria-label={`${entry.carrier} ${entry.city} 原始跳数输出`}
                              className="mt-2.5 max-h-52 max-w-full rounded-md border border-border-subtle bg-surface p-2.5 font-mono-num text-[11px] leading-relaxed whitespace-pre text-foreground beacon-scroll"
                            >
                              {entry.raw}
                            </ScrollableOutput>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : parsedConns ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-subtle bg-background px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2 font-mono-num">
                    <span className="inline-flex items-center gap-1 font-sans font-semibold text-foreground">
                      <Cable className="size-3.5 text-metric-conns" />
                      TCP 活跃 {parsedConns.summary.tcp_established}
                    </span>
                    <span className="text-muted-foreground">
                      (总 {parsedConns.summary.tcp_total})
                    </span>
                    <span className="text-warning">
                      TW {parsedConns.summary.tcp_time_wait}
                    </span>
                    <span className="text-metric-cpu">
                      LISTEN {parsedConns.summary.tcp_listen}
                    </span>
                    {parsedConns.summary.tcp_close_wait > 0 && (
                      <span className="text-error">
                        CW {parsedConns.summary.tcp_close_wait}
                      </span>
                    )}
                    <span className="text-muted-foreground">|</span>
                    <span className="font-semibold text-foreground">
                      UDP 活跃 {parsedConns.summary.udp_active ?? 0}
                    </span>
                    <span className="text-muted-foreground">
                      (v4:{parsedConns.summary.tcp_v4 + parsedConns.summary.udp_v4} / v6:
                      {parsedConns.summary.tcp_v6 + parsedConns.summary.udp_v6})
                    </span>
                  </div>
                  <Badge
                    variant="outline"
                    className="font-mono-num text-[10px] text-muted-foreground"
                  >
                    {parsedConns.scope}
                  </Badge>
                </div>

                {parsedConns.summary.conntrack_max &&
                  parsedConns.summary.conntrack_max > 0 && (
                    <div className="rounded-md border border-border-subtle bg-background px-3 py-1.5 font-mono-num text-[11px] text-muted-foreground">
                      NAT Conntrack:{" "}
                      <span className="font-semibold text-foreground">
                        {parsedConns.summary.conntrack_used ?? 0}
                      </span>{" "}
                      / {parsedConns.summary.conntrack_max} (
                      {(
                        ((parsedConns.summary.conntrack_used ?? 0) /
                          parsedConns.summary.conntrack_max) *
                        100
                      ).toFixed(1)}
                      %)
                    </div>
                  )}

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="rounded-lg border border-border-subtle bg-background p-2.5">
                    <div className="mb-1.5 text-xs font-semibold text-foreground">
                      Top 10 本地端口 (活跃/非监听)
                    </div>
                    {parsedConns.top_local_ports.length === 0 ? (
                      <div className="py-3 text-center text-[11px] text-muted-foreground">
                        暂无活跃端口记录
                      </div>
                    ) : (
                      <div className="space-y-1 font-mono-num text-[11px]">
                        <div className="grid grid-cols-5 border-b border-border-subtle pb-1 text-muted-foreground">
                          <span>端口</span>
                          <span className="text-right">TCP</span>
                          <span className="text-right">UDP</span>
                          <span className="text-right">活跃</span>
                          <span className="text-right">合计</span>
                        </div>
                        {parsedConns.top_local_ports.map((p) => (
                          <div
                            key={p.port}
                            className="grid grid-cols-5 py-0.5 text-foreground"
                          >
                            <span className="font-semibold text-primary">:{p.port}</span>
                            <span className="text-right">{p.tcp}</span>
                            <span className="text-right">{p.udp}</span>
                            <span className="text-right text-success">
                              {p.established}
                            </span>
                            <span className="text-right font-semibold">{p.total}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="rounded-lg border border-border-subtle bg-background p-2.5">
                    <div className="mb-1.5 text-xs font-semibold text-foreground">
                      Top 10 对端 IP
                    </div>
                    {parsedConns.top_remote_ips.length === 0 ? (
                      <div className="py-3 text-center text-[11px] text-muted-foreground">
                        暂无对端连接记录
                      </div>
                    ) : (
                      <div className="space-y-1 font-mono-num text-[11px]">
                        <div className="grid grid-cols-12 border-b border-border-subtle pb-1 text-muted-foreground">
                          <span className="col-span-5">对端 IP</span>
                          <span className="col-span-2 text-right">TCP</span>
                          <span className="col-span-2 text-right">UDP</span>
                          <span className="col-span-1 text-right">TW</span>
                          <span className="col-span-2 text-right">合计</span>
                        </div>
                        {parsedConns.top_remote_ips.map((pr) => (
                          <div
                            key={pr.ip}
                            className="grid grid-cols-12 py-0.5 text-foreground"
                          >
                            <span
                              className="col-span-5 truncate font-medium"
                              title={pr.ip}
                            >
                              {pr.ip}
                            </span>
                            <span className="col-span-2 text-right">{pr.tcp}</span>
                            <span className="col-span-2 text-right">{pr.udp}</span>
                            <span className="col-span-1 text-right text-warning">
                              {pr.time_wait}
                            </span>
                            <span className="col-span-2 text-right font-semibold">
                              {pr.total}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <ScrollableOutput
                aria-label="节点诊断命令输出"
                className="max-h-72 rounded border border-border-subtle bg-background p-3 font-mono-num text-xs leading-relaxed whitespace-pre-wrap text-foreground"
              >
                <code>{result.output || result.error || "(无输出)"}</code>
              </ScrollableOutput>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
