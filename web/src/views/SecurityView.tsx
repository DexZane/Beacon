import { useState } from "react";
import { Check, Copy, ExternalLink, KeyRound, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  changeAdminPassword,
  fetchBootstrap,
  fetchLatestRelease,
  upgradeServer,
} from "../api/client";
import { ActiveSessionsCard } from "../components/ActiveSessionsCard";
import { ApiTokensCard } from "../components/ApiTokensCard";
import { PasskeySecurityCard } from "../components/PasskeySecurityCard";
import { TotpSecurityCard } from "../components/TotpSecurityCard";
import type { LatestReleaseInfo } from "../types/contract";
import { copyToClipboard } from "../utils/clipboard";
import { isAgentOutdated } from "../utils/format";

interface SecurityViewProps {
  adminUsername: string;
  appVer: string;
}

export function SecurityView({ adminUsername, appVer }: SecurityViewProps) {
  const [oldPasswordDraft, setOldPasswordDraft] = useState("");
  const [newPasswordDraft, setNewPasswordDraft] = useState("");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [upgradePhase, setUpgradePhase] = useState<"idle" | "downloading" | "restarting" | "error">("idle");
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const [latestRelease, setLatestRelease] = useState<LatestReleaseInfo | null>(null);
  const [copiedUpgradeCmd, setCopiedUpgradeCmd] = useState(false);

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oldPasswordDraft || newPasswordDraft.length < 8) {
      toast.warning("请输入当前密码，且新密码长度至少 8 位");
      return;
    }
    try {
      await changeAdminPassword(oldPasswordDraft, newPasswordDraft);
      setOldPasswordDraft("");
      setNewPasswordDraft("");
      toast.success("管理员密码已更新，其他历史会话已自动注销");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "修改密码失败");
    }
  };

  const pollUntilRestarted = async (targetVersion: string) => {
    await new Promise((r) => setTimeout(r, 1500));
    for (let i = 0; i < 24; i++) {
      try {
        await fetchBootstrap();
        toast.success(`已升级至 ${targetVersion}，即将刷新页面`);
        window.location.reload();
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    setUpgradePhase("error");
    setUpgradeError("服务端重启超时，请手动刷新页面确认版本");
  };

  const handleCheckUpdate = async () => {
    if (checkingUpdate || upgradePhase === "downloading" || upgradePhase === "restarting") return;
    setCheckingUpdate(true);
    setUpgradeError(null);
    try {
      const rel = await fetchLatestRelease(true);
      setLatestRelease(rel);
      if (!isAgentOutdated(appVer, rel.version)) {
        setUpgradePhase("idle");
        toast.success(`当前 ${appVer} 已是最新版本`);
        return;
      }
      setUpgradePhase("downloading");
      toast.info(`发现新版本 ${rel.version}，正在自动下载并安装…`);
      try {
        const res = await upgradeServer();
        if (res.status === "up_to_date") {
          setUpgradePhase("idle");
          toast.success(`当前 ${appVer} 已是最新版本`);
          return;
        }
        setUpgradePhase("restarting");
        void pollUntilRestarted(res.version || rel.version);
      } catch (upErr) {
        setUpgradePhase("error");
        const msg = upErr instanceof Error ? upErr.message : "自动更新失败";
        setUpgradeError(msg);
        toast.error(msg);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "检查更新失败");
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">凭证与安全</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            管理外部只读 API Token、管理员凭据以及控制面服务端版本更新
          </p>
        </div>
        <Badge
          variant="secondary"
          className="self-start whitespace-nowrap rounded-full bg-surface px-3 py-1 font-mono-num text-xs text-muted-foreground"
        >
          当前版本 {appVer}
        </Badge>
      </div>

      <Card className="m3-outlined-card py-5">
        <CardContent className="space-y-5 px-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <KeyRound className="size-4 text-primary" />
              <h2 className="text-sm font-semibold">管理员凭据与系统版本 ({adminUsername})</h2>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono-num text-xs text-muted-foreground">
                当前版本 {appVer}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={checkingUpdate || upgradePhase === "downloading" || upgradePhase === "restarting"}
                onClick={() => void handleCheckUpdate()}
              >
                <RefreshCw
                  className={`size-3.5 ${
                    checkingUpdate || upgradePhase === "downloading" || upgradePhase === "restarting"
                      ? "animate-spin"
                      : ""
                  }`}
                />
                <span>
                  {upgradePhase === "downloading"
                    ? "下载安装中..."
                    : upgradePhase === "restarting"
                      ? "重启中..."
                      : checkingUpdate
                        ? "检查中..."
                        : "检查更新"}
                </span>
              </Button>
            </div>
          </div>

          {latestRelease && (() => {
            const hasUpdate = isAgentOutdated(appVer, latestRelease.version);
            const serverUpgradeCmd = `sh install.sh server --version ${latestRelease.version}`;
            return (
              <div
                className={`space-y-2.5 rounded-md border p-3.5 text-xs ${
                  hasUpdate
                    ? "border-primary/35 bg-primary/5"
                    : "border-success/30 bg-success/5"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant="secondary"
                      className={`rounded-sm font-mono-num text-xs ${
                        hasUpdate
                          ? "bg-primary/15 text-primary"
                          : "bg-success/15 text-success"
                      }`}
                    >
                      {hasUpdate ? `发现新版本 ${latestRelease.version}` : "已是最新版本"}
                    </Badge>
                    {latestRelease.published_at && (
                      <span className="font-mono-num text-muted-foreground">
                        发布于 {new Date(latestRelease.published_at).toLocaleString("zh-CN")}
                      </span>
                    )}
                  </div>
                  {latestRelease.html_url && (
                    <a
                      href={latestRelease.html_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                    >
                      <span>Release 详情</span>
                      <ExternalLink className="size-3" />
                    </a>
                  )}
                </div>
                {hasUpdate && upgradePhase === "downloading" && (
                  <div className="flex items-center gap-2 text-foreground">
                    <RefreshCw className="size-3.5 animate-spin text-primary" />
                    <span>正在自动下载并校验最新版二进制文件…</span>
                  </div>
                )}
                {hasUpdate && upgradePhase === "restarting" && (
                  <div className="flex items-center gap-2 text-foreground">
                    <RefreshCw className="size-3.5 animate-spin text-success" />
                    <span>新版已安装，服务端正在重启，即将自动刷新页面…</span>
                  </div>
                )}
                {hasUpdate && upgradePhase === "error" && (
                  <div className="space-y-1.5">
                    <div className="text-error">
                      自动升级失败：{upgradeError || "未知错误"}。可在控制面服务器手动执行：
                    </div>
                    <div className="flex items-center gap-2 rounded border border-border bg-card px-2.5 py-1.5">
                      <code className="min-w-0 flex-1 overflow-x-auto font-mono-num text-xs">
                        {serverUpgradeCmd}
                      </code>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          void copyToClipboard(serverUpgradeCmd).then((ok) => {
                            if (!ok) {
                              toast.error("复制失败，请手动选中命令复制");
                              return;
                            }
                            setCopiedUpgradeCmd(true);
                            toast.success("升级命令已复制到剪贴板");
                            setTimeout(() => setCopiedUpgradeCmd(false), 1800);
                          });
                        }}
                      >
                        {copiedUpgradeCmd ? (
                          <Check className="size-3.5 text-success" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                        <span>{copiedUpgradeCmd ? "已复制" : "复制"}</span>
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          <form
            onSubmit={handleChangePassword}
            className="grid grid-cols-1 gap-3 sm:grid-cols-3"
          >
            <Input
              type="password"
              autoComplete="current-password"
              value={oldPasswordDraft}
              onChange={(e) => setOldPasswordDraft(e.target.value)}
              placeholder="当前密码"
              className="bg-surface/60"
            />
            <Input
              type="password"
              autoComplete="new-password"
              value={newPasswordDraft}
              onChange={(e) => setNewPasswordDraft(e.target.value)}
              placeholder="新密码 (至少 8 位)"
              className="bg-surface/60"
            />
            <Button
              type="submit"
              className="bg-primary text-on-primary hover:bg-primary-hover"
            >
              更新管理员密码
            </Button>
          </form>
        </CardContent>
      </Card>

      <PasskeySecurityCard />

      <TotpSecurityCard />

      <ActiveSessionsCard />

      <ApiTokensCard />
    </div>
  );
}
