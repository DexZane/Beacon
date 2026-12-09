import { useEffect, useState } from "react";
import { Laptop, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  fetchAdminSessions,
  revokeAdminSession,
  type AdminSessionItem,
} from "../api/client";

function summarizeUA(ua: string): string {
  if (!ua) return "未知客户端";
  let browser = "浏览器";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/Chrome\//i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua)) browser = "Safari";
  else if (/curl/i.test(ua)) browser = "curl";

  let os = "";
  if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/iPhone|iPad/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Linux/i.test(ua)) os = "Linux";

  return os ? `${browser} · ${os}` : browser;
}

export function ActiveSessionsCard() {
  const [sessions, setSessions] = useState<AdminSessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [revokingId, setRevokingId] = useState<string | null>(null);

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

  return (
    <Card className="apple-card border-0 py-5">
      <CardContent className="space-y-4 px-5">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Laptop className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">活跃登录会话 ({sessions.length})</h2>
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
            {sessions.map((sess) => (
              <div
                key={sess.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface/40 px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">
                      {summarizeUA(sess.user_agent)}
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
                    登录于 {new Date(sess.created_at * 1000).toLocaleString("zh-CN")} · 到期{" "}
                    {new Date(sess.expires_at * 1000).toLocaleDateString("zh-CN")}
                  </div>
                </div>
                {!sess.current && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={revokingId === sess.id}
                    onClick={() => void handleRevoke(sess.id)}
                    className="text-error hover:bg-error/10 hover:text-error"
                  >
                    <Trash2 className="size-3" />
                    <span>{revokingId === sess.id ? "吊销中" : "吊销"}</span>
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
