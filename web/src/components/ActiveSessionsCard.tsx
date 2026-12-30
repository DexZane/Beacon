import { useEffect, useState } from "react";
import {
  Globe,
  Laptop,
  RefreshCw,
  Smartphone,
  Tablet,
  Terminal,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  fetchAdminSessions,
  revokeAdminSession,
  type AdminSessionItem,
} from "../api/client";

type DeviceKind = "desktop" | "mobile" | "tablet" | "cli" | "unknown";

interface ParsedClient {
  label: string;
  device: DeviceKind;
  raw: string;
}

function majorVer(raw?: string): string {
  if (!raw) return "";
  const cleaned = raw.replace(/_/g, ".");
  const parts = cleaned.split(".");
  return parts.length >= 2 && parts[1] !== "0" ? `${parts[0]}.${parts[1]}` : parts[0];
}

function parseClientInfo(ua: string): ParsedClient {
  const raw = ua.trim();
  if (!raw) {
    return {
      label: "旧版会话（未记录客户端信息）",
      device: "unknown",
      raw: "",
    };
  }

  // CLI / automated clients
  const cliMatch = raw.match(/(curl|Wget|HTTPie|Go-http-client|python-requests|PostmanRuntime)\/?([\d.]*)/i);
  if (cliMatch) {
    const name = cliMatch[1];
    const ver = majorVer(cliMatch[2]);
    return {
      label: ver ? `${name} ${ver} · CLI` : `${name} · CLI`,
      device: "cli",
      raw,
    };
  }

  // Browser detection (order matters: specific Chromium forks before Chrome, Chrome before Safari)
  let browser = "未知浏览器";
  let browserVer = "";
  const browserRules: Array<[RegExp, string]> = [
    [/MicroMessenger\/([\d.]+)/i, "微信内置浏览器"],
    [/EdgA?\/([\d.]+)/i, "Edge"],
    [/OPR\/([\d.]+)/i, "Opera"],
    [/Vivaldi\/([\d.]+)/i, "Vivaldi"],
    [/YaBrowser\/([\d.]+)/i, "Yandex"],
    [/Arc\/([\d.]+)/i, "Arc"],
    [/Brave\/([\d.]+)/i, "Brave"],
    [/CriOS\/([\d.]+)/i, "Chrome"],
    [/FxiOS\/([\d.]+)/i, "Firefox"],
    [/Firefox\/([\d.]+)/i, "Firefox"],
    [/Chrome\/([\d.]+)/i, "Chrome"],
    [/Version\/([\d.]+).*Safari/i, "Safari"],
    [/Safari\/([\d.]+)/i, "Safari"],
  ];
  for (const [re, name] of browserRules) {
    const m = raw.match(re);
    if (m) {
      browser = name;
      browserVer = majorVer(m[1]);
      break;
    }
  }

  // OS & device detection
  let os = "";
  let device: DeviceKind = "desktop";
  if (/iPad/i.test(raw) || (/Macintosh/i.test(raw) && /Mobile/i.test(raw))) {
    const v = majorVer(raw.match(/OS ([\d_]+)/i)?.[1]);
    os = v ? `iPadOS ${v}` : "iPadOS";
    device = "tablet";
  } else if (/iPhone|iPod/i.test(raw)) {
    const v = majorVer(raw.match(/iPhone OS ([\d_]+)/i)?.[1]);
    os = v ? `iOS ${v}` : "iOS";
    device = "mobile";
  } else if (/Android/i.test(raw)) {
    const v = majorVer(raw.match(/Android ([\d.]+)/i)?.[1]);
    os = v ? `Android ${v}` : "Android";
    device = /Mobile/i.test(raw) ? "mobile" : "tablet";
  } else if (/Windows NT/i.test(raw)) {
    const nt = raw.match(/Windows NT ([\d.]+)/i)?.[1];
    const winMap: Record<string, string> = {
      "10.0": "Windows 10/11",
      "6.3": "Windows 8.1",
      "6.2": "Windows 8",
      "6.1": "Windows 7",
    };
    os = (nt && winMap[nt]) || "Windows";
    device = "desktop";
  } else if (/Mac OS X|Macintosh/i.test(raw)) {
    const v = majorVer(raw.match(/Mac OS X ([\d_]+)/i)?.[1]);
    os = v ? `macOS ${v}` : "macOS";
    device = "desktop";
  } else if (/CrOS/i.test(raw)) {
    os = "ChromeOS";
    device = "desktop";
  } else if (/Linux/i.test(raw)) {
    os = "Linux";
    device = "desktop";
  } else {
    device = "unknown";
  }

  const browserStr = browserVer ? `${browser} ${browserVer}` : browser;
  return {
    label: os ? `${browserStr} · ${os}` : browserStr,
    device,
    raw,
  };
}

function DeviceIcon({ kind }: { kind: DeviceKind }) {
  switch (kind) {
    case "mobile":
      return <Smartphone className="size-3.5 shrink-0 text-primary" />;
    case "tablet":
      return <Tablet className="size-3.5 shrink-0 text-primary" />;
    case "cli":
      return <Terminal className="size-3.5 shrink-0 text-primary" />;
    case "desktop":
      return <Laptop className="size-3.5 shrink-0 text-primary" />;
    default:
      return <Globe className="size-3.5 shrink-0 text-muted-foreground" />;
  }
}

export function ActiveSessionsCard() {
  const [sessions, setSessions] = useState<AdminSessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<{
    session: AdminSessionItem;
    clientLabel: string;
  } | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const list = await fetchAdminSessions();
      setSessions(list);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleRevoke = async (id: string) => {
    setRevokingId(id);
    try {
      await revokeAdminSession(id);
      setSessions((prev) => prev.filter((s) => s.id !== id));
      toast.success("已吊销该登录会话并断开其实时连接");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "吊销会话失败");
    } finally {
      setRevokingId(null);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!pendingRevoke) return;
    const targetId = pendingRevoke.session.id;
    setPendingRevoke(null);
    await handleRevoke(targetId);
  };

  return (
    <>
    <Card className="apple-card border-0 py-5">
      <CardContent className="space-y-4 px-5">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Laptop className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">活跃登录会话 ({sessions.length})</h3>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
            <span>刷新</span>
          </Button>
        </div>

        {sessions.length === 0 ? (
          <div className="py-3 text-center text-xs text-muted-foreground">
            {loading ? "正在加载活跃会话..." : "暂无活跃会话记录"}
          </div>
        ) : (
          <div className="space-y-2">
            {sessions.map((sess) => {
              const client = parseClientInfo(sess.user_agent);
              return (
                <div
                  key={sess.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface/40 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <DeviceIcon kind={client.device} />
                      <span className="font-medium text-foreground">
                        {client.label}
                      </span>
                      <span className="font-mono-num text-muted-foreground">
                        {sess.ip || "本机/未知 IP"}
                      </span>
                      {sess.current && (
                        <Badge
                          variant="secondary"
                          className="rounded-sm bg-success/15 text-xs text-success"
                        >
                          当前设备
                        </Badge>
                      )}
                    </div>
                    <div className="font-mono-num text-[11px] text-muted-foreground">
                      登录于 {new Date(sess.created_at * 1000).toLocaleString("zh-CN")} · 最近活跃{" "}
                      {new Date((sess.last_seen_at || sess.created_at) * 1000).toLocaleString("zh-CN")} · 到期{" "}
                      {new Date(sess.expires_at * 1000).toLocaleDateString("zh-CN")}
                    </div>
                    {client.raw && (
                      <div
                        className="truncate font-mono text-[10px] text-muted-foreground"
                        title={client.raw}
                      >
                        UA: {client.raw}
                      </div>
                    )}
                  </div>
                  {!sess.current && (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={revokingId === sess.id}
                      onClick={() => setPendingRevoke({ session: sess, clientLabel: client.label })}
                      className="text-error hover:bg-error/10 hover:text-error"
                    >
                      <Trash2 className="size-3" />
                      <span>{revokingId === sess.id ? "吊销中" : "吊销"}</span>
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>

    <ConfirmDialog
      open={Boolean(pendingRevoke)}
      onOpenChange={(open) => {
        if (!open) setPendingRevoke(null);
      }}
      title="确认吊销活跃登录会话"
      description={
        pendingRevoke
          ? `吊销会话「${pendingRevoke.clientLabel}」（IP：${pendingRevoke.session.ip || "本机/未知 IP"}）后，该设备将被立即强制登出并断开实时连接，且此操作不可撤销。`
          : ""
      }
      confirmLabel="确认吊销"
      destructive
      onConfirm={handleConfirmRevoke}
    />
    </>
  );
}
