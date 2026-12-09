import { useEffect, useRef, useState } from "react";
import { Check, Copy, RotateCcw, Send, Terminal, Trash2, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { copyToClipboard } from "../utils/clipboard";

interface NodeTerminalModalProps {
  open: boolean;
  nodeId: string;
  nodeName: string;
  onOpenChange: (open: boolean) => void;
}

const QUICK_COMMANDS = [
  { label: "uptime", cmd: "uptime" },
  { label: "df -h", cmd: "df -h" },
  { label: "free -m", cmd: "free -m" },
  { label: "Top CPU", cmd: "ps aux --sort=-%cpu | head -n 10" },
];

// Strip ANSI escape sequences for clean zero-dependency terminal rendering
function stripAnsi(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

export function NodeTerminalModal({
  open,
  nodeId,
  nodeName,
  onOpenChange,
}: NodeTerminalModalProps) {
  const [status, setStatus] = useState<"connecting" | "connected" | "closed">("closed");
  const [output, setOutput] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cmdInput, setCmdInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [copiedOutput, setCopiedOutput] = useState(false);
  const [reconnectTick, setReconnectTick] = useState(0);
  const wsRef = useRef<WebSocket | null>(null);
  const outRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (!open || !nodeId) {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      setStatus("closed");
      return;
    }

    setOutput("");
    setErrorMsg(null);
    setStatus("connecting");

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/terminal/${encodeURIComponent(nodeId)}`);
    wsRef.current = ws;

    ws.onopen = () => {
      setStatus("connected");
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          type?: string;
          data?: string;
          error?: string;
        };
        if (msg.type === "pty.out" && msg.data) {
          setOutput((prev) => {
            const next = prev + stripAnsi(msg.data ?? "");
            return next.length > 120_000 ? next.slice(-100_000) : next;
          });
        } else if (msg.type === "pty.close") {
          if (msg.error) {
            setErrorMsg(msg.error);
          }
          setStatus("closed");
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onerror = () => {
      setErrorMsg("WebSocket 终端连接异常");
      setStatus("closed");
    };

    ws.onclose = () => {
      setStatus("closed");
    };

    return () => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "pty.close" }));
        } catch {
          // ignore
        }
      }
      ws.close();
      wsRef.current = null;
    };
  }, [open, nodeId, reconnectTick]);

  useEffect(() => {
    if (outRef.current) {
      outRef.current.scrollTop = outRef.current.scrollHeight;
    }
  }, [output]);

  const sendData = (data: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "pty.in", data }));
  };

  const runCommand = (rawLine: string) => {
    if (status !== "connected") return;
    const trimmed = rawLine.trim();
    setOutput((prev) => `${prev}$ ${rawLine}\n`);
    sendData(rawLine + "\n");
    if (trimmed) {
      setHistory((prev) => {
        const next = prev[prev.length - 1] === trimmed ? prev : [...prev.slice(-49), trimmed];
        return next;
      });
    }
    setHistoryIdx(-1);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    runCommand(cmdInput);
    setCmdInput("");
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      if (history.length === 0) return;
      e.preventDefault();
      const nextIdx = historyIdx < 0 ? history.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(nextIdx);
      setCmdInput(history[nextIdx] ?? "");
    } else if (e.key === "ArrowDown") {
      if (historyIdx < 0) return;
      e.preventDefault();
      const nextIdx = historyIdx + 1;
      if (nextIdx >= history.length) {
        setHistoryIdx(-1);
        setCmdInput("");
      } else {
        setHistoryIdx(nextIdx);
        setCmdInput(history[nextIdx] ?? "");
      }
    }
  };

  const handleCopyOutput = () => {
    if (!output) return;
    void copyToClipboard(output).then((ok) => {
      if (!ok) return;
      setCopiedOutput(true);
      setTimeout(() => setCopiedOutput(false), 1600);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col gap-0 p-0">
        <DialogHeader className="border-b border-border px-5 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <div className="flex items-center gap-2">
              <Terminal className="size-4 text-primary" />
              <DialogTitle className="text-sm font-semibold">
                远程终端 · {nodeName}
              </DialogTitle>
              <Badge
                variant="secondary"
                className={`rounded-full text-[11px] ${
                  status === "connected"
                    ? "bg-success/15 text-success"
                    : status === "connecting"
                      ? "bg-warning/15 text-warning"
                      : "bg-surface-dim text-muted-foreground"
                }`}
              >
                {status === "connected"
                  ? "已连接"
                  : status === "connecting"
                    ? "连接中..."
                    : "已断开"}
              </Badge>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={status !== "connected"}
                onClick={() => sendData("\x03")}
                title="发送 Ctrl+C 中断当前命令"
              >
                Ctrl+C
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!output}
                onClick={handleCopyOutput}
                title="复制当前终端输出"
              >
                {copiedOutput ? (
                  <Check className="size-3 text-success" />
                ) : (
                  <Copy className="size-3" />
                )}
                <span>{copiedOutput ? "已复制" : "复制"}</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setOutput("")}
                title="清空屏幕"
              >
                <Trash2 className="size-3" />
                <span>清屏</span>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => setReconnectTick((t) => t + 1)}
                title="重新建立终端会话"
              >
                <RotateCcw className="size-3" />
                <span>重连</span>
              </Button>
            </div>
          </div>
          <DialogDescription className="text-xs">
            需 Agent 启动时显式开启 <code className="font-mono-num">-allow-pty</code>；支持 ↑ / ↓ 翻阅历史命令，所有会话启停均写入审计。
          </DialogDescription>
        </DialogHeader>

        {errorMsg && (
          <div className="flex items-center gap-2 border-b border-error/30 bg-error/10 px-5 py-2 text-xs text-error">
            <XCircle className="size-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <pre
          ref={outRef}
          className="min-h-[300px] flex-1 overflow-auto bg-[#0d1117] px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all text-[#e6edf3]"
        >
          {output || (status === "connecting" ? "正在建立加密 WebSocket 终端隧道..." : "等待输出...")}
        </pre>

        <div className="flex flex-wrap items-center gap-1.5 border-t border-border bg-surface/40 px-4 py-1.5">
          <span className="text-[11px] text-muted-foreground">快捷命令:</span>
          {QUICK_COMMANDS.map((q) => (
            <button
              key={q.label}
              type="button"
              disabled={status !== "connected"}
              onClick={() => runCommand(q.cmd)}
              className="rounded-full border border-border bg-card px-2 py-0.5 font-mono text-[11px] text-foreground transition-colors hover:border-primary/50 hover:text-primary disabled:opacity-50"
            >
              {q.label}
            </button>
          ))}
        </div>

        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-2 border-t border-border bg-surface/60 px-4 py-2.5"
        >
          <span className="font-mono text-xs font-semibold text-primary">$</span>
          <Input
            value={cmdInput}
            onChange={(e) => {
              setCmdInput(e.target.value);
              setHistoryIdx(-1);
            }}
            onKeyDown={handleInputKeyDown}
            disabled={status !== "connected"}
            placeholder={status === "connected" ? "输入 Shell 命令并回车（↑ / ↓ 翻阅历史）..." : "终端未连接"}
            className="h-8 flex-1 font-mono text-xs"
            autoFocus
          />
          <Button
            type="submit"
            size="sm"
            disabled={status !== "connected"}
            className="h-8 gap-1 px-3 text-xs"
          >
            <Send className="size-3" />
            <span>发送</span>
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
