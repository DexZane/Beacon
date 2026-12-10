import { useMemo, useState } from "react";
import { Play, Route, ShieldCheck, Terminal } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import type { BackhaulRoutePayload } from "../types/contract";

export type DiagKind = "dns" | "tcp" | "http" | "traceroute" | "route";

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
  onRun: (req: { kind: DiagKind; target: string }) => Promise<DiagResult>;
}

const QUICK_TARGETS: Record<DiagKind, string[]> = {
  dns: ["github.com", "cloudflare.com", "baidu.com"],
  tcp: ["1.1.1.1:443", "8.8.8.8:443", "github.com:443"],
  http: ["https://github.com", "https://www.cloudflare.com", "https://www.google.com"],
  traceroute: ["1.1.1.1", "8.8.8.8", "114.114.114.114"],
  route: ["all", "ct", "cu", "cm"],
};

const KIND_LABELS: Array<[DiagKind, string]> = [
  ["dns", "DNS 解析"],
  ["tcp", "TCP 连通"],
  ["http", "HTTP + SSL"],
  ["traceroute", "路由追踪"],
  ["route", "三网回程"],
];

export function NodeDiagPanel({ online, onRun }: NodeDiagPanelProps) {
  const [kind, setKind] = useState<DiagKind>("http");
  const [target, setTarget] = useState("https://github.com");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<DiagResult | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const parsedRoute = useMemo<BackhaulRoutePayload | null>(() => {
    if (!result || result.kind !== "route" || !result.output) return null;
    try {
      const obj = JSON.parse(result.output) as BackhaulRoutePayload;
      return Array.isArray(obj.routes) ? obj : null;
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
    if (!target.trim() || running) return;
    setRunning(true);
    setErrMsg(null);
    try {
      const res = await onRun({ kind, target: target.trim() });
      setResult(res);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "诊断执行失败");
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
          <div className="inline-flex rounded-md border border-border bg-surface p-0.5">
            {KIND_LABELS.map(([k, label]) => (
              <Button
                key={k}
                type="button"
                size="xs"
                variant={kind === k ? "outline" : "ghost"}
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
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder="输入诊断目标域名、IP 或 URL..."
            className="h-8 min-w-[200px] flex-1 bg-surface font-mono-num text-xs shadow-none"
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
              <div className="space-y-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {parsedRoute.routes.map((entry) => {
                    const badgeCls =
                      entry.grade === "premium"
                        ? "bg-emerald-500/15 text-emerald-500 border-emerald-500/30"
                        : entry.grade === "standard"
                          ? "bg-amber-500/15 text-amber-500 border-amber-500/30"
                          : "bg-surface-dim text-muted-foreground border-border";
                    return (
                      <div
                        key={`${entry.code}-${entry.target}`}
                        className="space-y-1.5 rounded-lg border border-border-subtle bg-background p-2.5 text-xs"
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                            <Route className="size-3.5 text-primary" />
                            {entry.carrier}
                          </span>
                          <Badge variant="outline" className={`text-[11px] ${badgeCls}`}>
                            {entry.route}
                          </Badge>
                        </div>
                        <div className="font-mono-num text-[11px] text-muted-foreground">
                          {entry.city} · {entry.target} · {entry.hops} 跳
                        </div>
                        {entry.error && (
                          <div className="text-[11px] text-error">{entry.error}</div>
                        )}
                        {entry.raw && (
                          <details className="text-[11px]">
                            <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                              查看原始路由跳数
                            </summary>
                            <pre className="mt-1 max-h-40 overflow-auto rounded bg-surface p-2 font-mono-num text-[10px] leading-relaxed whitespace-pre-wrap text-foreground">
                              {entry.raw}
                            </pre>
                          </details>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <pre className="max-h-72 overflow-auto rounded border border-border-subtle bg-background p-3 font-mono-num text-xs leading-relaxed whitespace-pre-wrap text-foreground">
                <code>{result.output || result.error || "(无输出)"}</code>
              </pre>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
