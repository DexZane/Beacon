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
import { createTerminalTicket } from "../api/client";
import { copyToClipboard } from "../utils/clipboard";
import {
  appendTerminalOutputChunks,
  scheduleAnimationFrame,
} from "../utils/terminalOutputBuffer";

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
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const outRef = useRef<HTMLPreElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pendingChunksRef = useRef<string[]>([]);
  const cancelOutputFlushRef = useRef<(() => void) | null>(null);
  const cancelScrollRef = useRef<(() => void) | null>(null);

  const cancelPendingOutputFlush = () => {
    cancelOutputFlushRef.current?.();
    cancelOutputFlushRef.current = null;
    pendingChunksRef.current = [];
  };

  const flushPendingOutput = () => {
    cancelOutputFlushRef.current?.();
    cancelOutputFlushRef.current = null;
    if (pendingChunksRef.current.length === 0) return;
    const chunks = pendingChunksRef.current;
    pendingChunksRef.current = [];
    setOutput((prev) => appendTerminalOutputChunks(prev, chunks));
  };

  const enqueueOutputChunk = (chunk: string) => {
    pendingChunksRef.current.push(chunk);
    if (!cancelOutputFlushRef.current) {
      cancelOutputFlushRef.current = scheduleAnimationFrame(() => {
        cancelOutputFlushRef.current = null;
        flushPendingOutput();
      });
    }
  };

  // Adapt modal height dynamically when mobile soft keyboard opens/closes
  useEffect(() => {
    if (!open || typeof window === "undefined" || !window.visualViewport) {
      setViewportHeight(null);
      return;
    }
    const vv = window.visualViewport;
    const syncViewport = () => {
      if (window.innerWidth < 768) {
        setViewportHeight(Math.max(320, Math.floor(vv.height - 20)));
      } else {
        setViewportHeight(null);
      }
    };
    syncViewport();
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
    return () => {
      vv.removeEventListener("resize", syncViewport);
      vv.removeEventListener("scroll", syncViewport);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !nodeId) {
      cancelPendingOutputFlush();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      setStatus("closed");
      return;
    }

    let cancelled = false;
    cancelPendingOutputFlush();
    setOutput("");
    setErrorMsg(null);
    setStatus("connecting");

    void createTerminalTicket(nodeId)
      .then(({ ticket }) => {
        if (cancelled) return;
        const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
        const ws = new WebSocket(
          `${proto}//${window.location.host}/ws/terminal/${encodeURIComponent(nodeId)}?ticket=${encodeURIComponent(ticket)}`,
        );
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
              enqueueOutputChunk(msg.data);
            } else if (msg.type === "pty.close") {
              flushPendingOutput();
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
          flushPendingOutput();
          setErrorMsg("WebSocket 终端连接异常");
          setStatus("closed");
        };

        ws.onclose = () => {
          flushPendingOutput();
          setStatus("closed");
        };
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMsg(err instanceof Error ? err.message : "获取终端连接票据失败");
        setStatus("closed");
      });

    return () => {
      cancelled = true;
      cancelPendingOutputFlush();
      const ws = wsRef.current;
      if (ws) {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ type: "pty.close" }));
          } catch {
            // ignore
          }
        }
        ws.close();
        wsRef.current = null;
      }
    };
  }, [open, nodeId, reconnectTick]);

  useEffect(() => {
    if (!outRef.current) return;
    cancelScrollRef.current?.();
    cancelScrollRef.current = scheduleAnimationFrame(() => {
      cancelScrollRef.current = null;
      if (outRef.current) {
        outRef.current.scrollTop = outRef.current.scrollHeight;
      }
    });
    return () => {
      cancelScrollRef.current?.();
      cancelScrollRef.current = null;
    };
  }, [output]);

  const sendData = (data: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "pty.in", data }));
  };

  const runCommand = (rawLine: string) => {
    if (status !== "connected") return;
    const trimmed = rawLine.trim();
    flushPendingOutput();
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

  const stepHistory = (dir: "up" | "down") => {
    if (dir === "up") {
      if (history.length === 0) return;
      const nextIdx = historyIdx < 0 ? history.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(nextIdx);
      setCmdInput(history[nextIdx] ?? "");
    } else {
      if (historyIdx < 0) return;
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

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp") {
      e.preventDefault();
      stepHistory("up");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      stepHistory("down");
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

  const mobileShortcuts: Array<{
    label: string;
    title: string;
    action: () => void;
  }> = [
    { label: "Ctrl+C", title: "Ctrl+C 中断当前进程", action: () => sendData("\x03") },
    { label: "Tab", title: "发送 Tab 补全", action: () => sendData("\t") },
    { label: "Esc", title: "发送 Esc", action: () => sendData("\x1b") },
    { label: "↑", title: "上一条历史命令", action: () => stepHistory("up") },
    { label: "↓", title: "下一条历史命令", action: () => stepHistory("down") },
    {
      label: "|",
      title: "插入管道符",
      action: () => {
        setCmdInput((prev) => `${prev}|`);
        inputRef.current?.focus();
      },
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[85vh] w-[calc(100vw-1rem)] max-w-3xl flex-col gap-0 p-0 sm:w-full"
        style={viewportHeight ? { maxHeight: `${viewportHeight}px` } : undefined}
      >
        <DialogHeader className="border-b border-border px-4 py-3 sm:px-5 sm:py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <div className="flex items-center gap-2">
              <Terminal className="size-4 text-primary" />
              <DialogTitle className="text-sm font-semibold">
                远程终端 · {nodeName}
              </DialogTitle>
              <Badge
                role="status"
                aria-live="polite"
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
                className="hidden sm:inline-flex"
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
                onClick={() => {
                  cancelPendingOutputFlush();
                  setOutput("");
                }}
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
          <DialogDescription className="sr-only text-xs sm:not-sr-only">
            需 Agent 启动时显式开启 <code className="font-mono-num">-allow-pty</code>；支持 ↑ / ↓ 翻阅历史命令，所有会话启停均写入审计。
          </DialogDescription>
        </DialogHeader>

        {errorMsg && (
          <div
            role="alert"
            className="flex items-center gap-2 border-b border-error/30 bg-error/10 px-4 py-2 text-xs text-error sm:px-5"
          >
            <XCircle className="size-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <pre
          ref={outRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          aria-label="远程终端输出"
          tabIndex={0}
          className="min-h-[180px] flex-1 overflow-auto bg-[#0d1117] px-3.5 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all text-[#e6edf3] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:min-h-[300px] sm:px-4 sm:py-3"
        >
          {output || (status === "connecting" ? "正在建立加密 WebSocket 终端隧道..." : "等待输出...")}
        </pre>

        {/* Quick commands strip */}
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-t border-border bg-surface/40 px-3.5 py-1.5 sm:px-4">
          <span className="shrink-0 text-[11px] text-muted-foreground">快捷:</span>
          {QUICK_COMMANDS.map((q) => (
            <Button
              key={q.label}
              type="button"
              variant="chip"
              size="xs"
              disabled={status !== "connected"}
              onClick={() => runCommand(q.cmd)}
              className="bg-card px-2.5 font-mono text-[11px] text-foreground"
            >
              {q.label}
            </Button>
          ))}
        </div>

        {/* Mobile terminal virtual shortcut keys */}
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-t border-border/70 bg-surface/70 px-3.5 py-1.5 sm:hidden">
          {mobileShortcuts.map((s) => (
            <button
              key={s.label}
              type="button"
              disabled={status !== "connected" && s.label !== "|"}
              onClick={s.action}
              title={s.title}
              aria-label={s.title}
              className="min-h-6 min-w-[38px] shrink-0 rounded-md border border-border bg-card px-2 py-1 font-mono text-xs font-medium text-foreground active:bg-primary/15 active:text-primary disabled:opacity-45"
            >
              {s.label}
            </button>
          ))}
        </div>

        <form
          onSubmit={handleSubmit}
          className="pb-safe flex items-center gap-2 border-t border-border bg-surface/60 px-3.5 py-2 sm:px-4 sm:py-2.5"
        >
          <span className="font-mono text-xs font-semibold text-primary">$</span>
          <Input
            ref={inputRef}
            aria-label="终端 Shell 命令输入"
            value={cmdInput}
            onChange={(e) => {
              setCmdInput(e.target.value);
              setHistoryIdx(-1);
            }}
            onKeyDown={handleInputKeyDown}
            disabled={status !== "connected"}
            placeholder={status === "connected" ? "输入 Shell 命令并回车..." : "终端未连接"}
            className="h-9 flex-1 font-mono text-xs sm:h-8"
            autoFocus
          />
          <Button
            type="submit"
            size="sm"
            disabled={status !== "connected"}
            className="h-9 gap-1 px-3 text-xs sm:h-8"
          >
            <Send className="size-3" />
            <span>发送</span>
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
