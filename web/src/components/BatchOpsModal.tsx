import { useRef, useState } from "react";
import { Play, Terminal } from "lucide-react";
import StatusMark from "@/components/ui/react-bits/StatusMark";
import LatticeLoader from "@/components/ui/react-bits/LatticeLoader";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormInputField } from "@/components/ui/form-field";
import { LiveStatusRegion } from "@/components/ui/live-status-region";
import { ScrollableOutput } from "@/components/ui/scrollable-output";
import { runBatchNodeOps } from "../api/client";
import type { BatchOpsResponse, NodeItem } from "../types/contract";

interface BatchOpsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nodes: NodeItem[];
}

const PRESET_OPS = [
  { action: "uptime", label: "系统负载 (uptime)", needsTarget: false },
  { action: "df", label: "磁盘空间 (df -h)", needsTarget: false },
  { action: "free", label: "内存占用 (free -h)", needsTarget: false },
  { action: "top_cpu", label: "CPU Top 进程", needsTarget: false },
  { action: "top_mem", label: "内存 Top 进程", needsTarget: false },
  { action: "docker_ps", label: "Docker 容器列表", needsTarget: false },
  { action: "svc_status", label: "服务状态 (systemctl)", needsTarget: true },
  { action: "svc_restart", label: "重启服务 (systemctl)", needsTarget: true },
];

export function BatchOpsModal({ open, onOpenChange, nodes }: BatchOpsModalProps) {
  const [action, setAction] = useState("uptime");
  const [target, setTarget] = useState("");
  const [targetError, setTargetError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BatchOpsResponse | null>(null);
  const [liveStatus, setLiveStatus] = useState<{ text: string; key: number }>({
    text: "",
    key: 0,
  });

  const targetRef = useRef<HTMLInputElement>(null);
  const submitErrorId = "batch-ops-server-error";

  const selectedOp = PRESET_OPS.find((op) => op.action === action) ?? PRESET_OPS[0];

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (nodes.length === 0 || running) return;
    setSubmitError(null);
    if (selectedOp.needsTarget && !target.trim()) {
      setTargetError("请输入服务名称，例如 nginx / docker");
      targetRef.current?.focus();
      return;
    }
    const trimmedTarget = selectedOp.needsTarget ? target.trim() : undefined;
    setTargetError(null);
    setRunning(true);
    setResult(null);
    setLiveStatus((prev) => ({
      text: `正在对 ${nodes.length} 台节点批量执行 ${selectedOp.label}${trimmedTarget ? ` (${trimmedTarget})` : ""}`,
      key: prev.key + 1,
    }));
    try {
      const res = await runBatchNodeOps({
        ids: nodes.map((n) => n.id),
        action,
        target: trimmedTarget,
        timeout_sec: 12,
      });
      setResult(res);
      setLiveStatus((prev) => ({
        text: `批量执行完成：${res.action}，成功 ${res.success} / ${res.total} 台节点`,
        key: prev.key + 1,
      }));
      toast.success(`批量执行完成：${res.success}/${res.total} 台节点成功`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "批量执行失败");
      setLiveStatus((prev) => ({ text: "", key: prev.key }));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setTargetError(null);
          setSubmitError(null);
          setLiveStatus((prev) => ({ text: "", key: prev.key }));
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Terminal className="size-4 text-primary" />
            <span>批量受控运维巡检 ({nodes.length} 台节点)</span>
          </DialogTitle>
          <DialogDescription>
            并发在所选节点上执行只读巡检或受控服务指令（最多 8 并发），结果实时汇总展示。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleRun} noValidate className="space-y-4">
          <div className="flex flex-wrap gap-1.5">
            {PRESET_OPS.map((op) => (
              <button
                key={op.action}
                type="button"
                aria-pressed={action === op.action}
                onClick={() => {
                  setAction(op.action);
                  if (targetError) setTargetError(null);
                  if (submitError) setSubmitError(null);
                }}
                className={`rounded-md border px-2.5 py-1.5 text-xs transition ${
                  action === op.action
                    ? "border-primary bg-primary/15 font-medium text-primary"
                    : "border-border bg-surface text-muted-foreground hover:text-foreground"
                }`}
              >
                {op.label}
              </button>
            ))}
          </div>

          {selectedOp.needsTarget && (
            <FormInputField
              id="batch-ops-service-target"
              ref={targetRef}
              label="目标 systemd 服务名"
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                if (targetError) setTargetError(null);
                if (submitError) setSubmitError(null);
              }}
              placeholder="输入 systemd 服务名，如 nginx、caddy、docker、xray"
              error={targetError}
              aria-describedby={submitError ? submitErrorId : undefined}
              required
              className="h-9 bg-surface font-mono text-xs"
            />
          )}

          {submitError && (
            <Alert
              id={submitErrorId}
              variant="destructive"
              role="alert"
              className="rounded-md border-error/25 bg-error/10 px-3 py-2 text-xs text-error"
            >
              <AlertDescription className="text-xs text-error">
                {submitError}
              </AlertDescription>
            </Alert>
          )}

          <div className="flex items-center justify-between rounded-lg border border-border-subtle bg-surface/50 px-3 py-2 text-xs">
            <div className="truncate text-muted-foreground">
              目标节点：{nodes.map((n) => n.name).slice(0, 6).join("、")}
              {nodes.length > 6 ? ` 等 ${nodes.length} 台` : ""}
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={running || nodes.length === 0}
            >
              {running ? (
                <LatticeLoader decorative label="并发执行中" fontSize={12} cellSize={4} gap={1.5} showTimer={false} />
              ) : (
                <>
                  <Play className="size-3.5" />
                  <span>立即批量执行</span>
                </>
              )}
            </Button>
          </div>

          <LiveStatusRegion
            visuallyHidden
            message={liveStatus.text}
            announcementKey={liveStatus.key}
          />

          {result && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">
                  执行结果汇总 · <code className="font-mono">{result.action}</code>
                </span>
                <Badge
                  variant="secondary"
                  className={
                    result.success === result.total
                      ? "bg-success/15 text-success"
                      : "bg-warning/15 text-warning"
                  }
                >
                  成功 {result.success} / {result.total}
                </Badge>
              </div>
              <div className="space-y-2">
                {result.results.map((item) => (
                  <div
                    key={item.node_id}
                    className="rounded-lg border border-border bg-card p-3 text-xs"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-medium text-foreground">
                        <StatusMark
                          static
                          status={
                            item.status === "ok"
                              ? "done"
                              : item.status === "offline"
                                ? "cancelled"
                                : "failed"
                          }
                          size={15}
                          strokeWidth={2.2}
                        />
                        <span>{item.node_name}</span>
                      </div>
                      <span className="font-mono-num text-[11px] text-muted-foreground">
                        {item.status === "offline"
                          ? "节点离线"
                          : `${item.duration_ms} ms`}
                      </span>
                    </div>
                    {item.error ? (
                      <div
                        role="alert"
                        className="rounded bg-error/10 px-2.5 py-1.5 font-mono text-[11px] text-error"
                      >
                        {item.error}
                      </div>
                    ) : (
                      <ScrollableOutput
                        aria-label={`${item.node_name} 批量操作输出`}
                        className="max-h-40 whitespace-pre-wrap rounded bg-surface/70 p-2 font-mono text-[11px] leading-relaxed text-foreground"
                      >
                        {item.output || "(无输出)"}
                      </ScrollableOutput>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
