import { useState } from "react";
import { RefreshCw, ShieldAlert, TerminalSquare } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LiveStatusRegion } from "@/components/ui/live-status-region";
import { ScrollableOutput } from "@/components/ui/scrollable-output";
import { Spinner } from "@/components/ui/spinner";

export type OpsAction =
  | "uptime"
  | "df"
  | "free"
  | "top_procs"
  | "service_status"
  | "service_logs"
  | "service_restart";

export interface OpsResult {
  id: string;
  action: string;
  target?: string;
  ok: boolean;
  duration_ms: number;
  output: string;
  error?: string;
}

interface NodeOpsPanelProps {
  online: boolean;
  onRun: (req: { action: OpsAction; target?: string }) => Promise<OpsResult>;
}

const READONLY_ACTIONS: Array<{ action: OpsAction; label: string }> = [
  { action: "df", label: "磁盘 df -h" },
  { action: "free", label: "内存 free -h" },
  { action: "top_procs", label: "高负载进程 Top 15" },
  { action: "uptime", label: "负载 uptime" },
];

export function NodeOpsPanel({ online, onRun }: NodeOpsPanelProps) {
  const [serviceName, setServiceName] = useState("nginx");
  const [runningAction, setRunningAction] = useState<string | null>(null);
  const [result, setResult] = useState<OpsResult | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [confirmRestartOpen, setConfirmRestartOpen] = useState(false);
  const [liveStatus, setLiveStatus] = useState<{ text: string; key: number }>({
    text: "",
    key: 0,
  });

  const execute = async (action: OpsAction, target?: string) => {
    if (!online || runningAction) return;
    const trimmedTarget = target?.trim() || undefined;
    setRunningAction(action);
    setErrMsg(null);
    setLiveStatus((prev) => ({
      text: `正在执行远程指令 ${action}${trimmedTarget ? ` (${trimmedTarget})` : ""}`,
      key: prev.key + 1,
    }));
    try {
      const res = await onRun({ action, target: trimmedTarget });
      setResult(res);
      setLiveStatus((prev) => ({
        text: `指令${res.ok ? "成功" : "失败"}：${res.action}${res.target ? ` (${res.target})` : ""}，耗时 ${res.duration_ms} ms`,
        key: prev.key + 1,
      }));
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "远程指令执行失败");
      setLiveStatus((prev) => ({ text: "", key: prev.key }));
    } finally {
      setRunningAction(null);
    }
  };

  return (
    <>
      <Card className="apple-card border-0 py-4">
        <CardContent className="space-y-3.5 px-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TerminalSquare className="size-4 text-primary" />
              <h3 className="text-sm font-semibold">受控快捷运维指令</h3>
            </div>
            <Badge variant="outline" className="bg-surface font-mono-num text-[11px] text-muted-foreground">
              白名单 · 全程审计
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {READONLY_ACTIONS.map((item) => (
              <Button
                key={item.action}
                type="button"
                size="xs"
                variant="outline"
                disabled={!online || Boolean(runningAction)}
                onClick={() => void execute(item.action)}
                className="h-7 text-xs"
              >
                {runningAction === item.action && <Spinner className="size-3" />}
                <span>{item.label}</span>
              </Button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 rounded-md border border-border-subtle bg-surface/60 p-2.5">
            <Input
              aria-label="systemd 或 OpenRC 服务名"
              value={serviceName}
              onChange={(e) => setServiceName(e.target.value)}
              placeholder="systemd / OpenRC 服务名 (如 nginx)"
              className="h-7 min-w-[160px] flex-1 bg-card font-mono-num text-xs shadow-none"
              disabled={Boolean(runningAction)}
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!online || Boolean(runningAction) || !serviceName.trim()}
              onClick={() => void execute("service_status", serviceName)}
              className="h-7 text-xs"
            >
              状态
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!online || Boolean(runningAction) || !serviceName.trim()}
              onClick={() => void execute("service_logs", serviceName)}
              className="h-7 text-xs"
            >
              最近日志
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!online || Boolean(runningAction) || !serviceName.trim()}
              onClick={() => setConfirmRestartOpen(true)}
              className="h-7 border-warning/40 text-xs text-warning hover:bg-warning/10"
            >
              <RefreshCw className="size-3" />
              <span>重启服务</span>
            </Button>
          </div>

          {!online && (
            <Alert className="rounded-md border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
              <AlertDescription className="text-xs text-warning">
                当前节点不在线，无法通过 Agent 隧道执行受控运维指令。
              </AlertDescription>
            </Alert>
          )}

          {errMsg && (
            <Alert
              variant="destructive"
              className="rounded-md border-error/30 bg-error/10 px-3 py-2 text-xs text-error"
            >
              <ShieldAlert className="size-3.5 shrink-0" />
              <AlertDescription className="text-xs text-error">
                {errMsg}
              </AlertDescription>
            </Alert>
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
                      result.ok ? "bg-success/10 text-success" : "bg-error/10 text-error"
                    }
                  >
                    {result.ok ? "成功" : "失败"}
                  </Badge>
                  <span className="font-mono-num text-muted-foreground">
                    {result.action}
                    {result.target ? ` (${result.target})` : ""}
                  </span>
                </div>
                <span className="font-mono-num text-muted-foreground">
                  {result.duration_ms} ms
                </span>
              </div>
              <ScrollableOutput
                aria-label="远程运维命令输出"
                className="max-h-72 rounded border border-border-subtle bg-background p-3 font-mono-num text-xs leading-relaxed whitespace-pre-wrap text-foreground"
              >
                <code>{result.output || result.error || "(无输出)"}</code>
              </ScrollableOutput>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmRestartOpen}
        onOpenChange={setConfirmRestartOpen}
        title="确认远程重启服务"
        description={`将通过 Agent 在该节点执行服务重启（${serviceName.trim()}），此操作会写入操作审计日志。`}
        confirmLabel="确认重启"
        destructive
        onConfirm={() => {
          setConfirmRestartOpen(false);
          void execute("service_restart", serviceName);
        }}
      />
    </>
  );
}
