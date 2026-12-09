import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  DatabaseBackup,
  ExternalLink,
  History,
  Key,
  KeyRound,
  Palette,
  RefreshCw,
  RotateCw,
  SlidersHorizontal,
  Terminal,
} from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  changeAdminPassword,
  downloadSystemBackup,
  fetchInstallScript,
  fetchBootstrap,
  fetchLatestRelease,
  upgradeServer,
  patchSettings,
  rotateEnrollToken,
} from "../api/client";
import { ApiTokensCard } from "../components/ApiTokensCard";
import { AuditLogPanel } from "../components/AuditLogPanel";
import {
  BackupExportCard,
  type NodeAssetExportItem,
} from "../components/BackupExportCard";
import { BrandStyleCard } from "../components/BrandStyleCard";
import { TagMultiSelect } from "../components/TagMultiSelect";
import { copyToClipboard } from "../utils/clipboard";
import type {
  AuditLogItem,
  LatestReleaseInfo,
  NodeItem,
  ProbeTask,
  SiteSettings,
  ThemeInfo,
} from "../types/contract";
import {
  PRESET_GROUPS,
  PRESET_TAGS,
  isAgentOutdated,
  matchesSelector,
} from "../utils/format";

type SystemSection =
  | "general"
  | "branding"
  | "enroll"
  | "tokens"
  | "backup"
  | "security"
  | "audit";

const SYSTEM_MENU: Array<{
  id: SystemSection;
  label: string;
  desc: string;
  icon: typeof SlidersHorizontal;
}> = [
  { id: "general", label: "常规与脱敏", desc: "站点名称、IP 与账单隐藏", icon: SlidersHorizontal },
  { id: "branding", label: "品牌与主题", desc: "Logo、主色与公开页主题", icon: Palette },
  { id: "enroll", label: "Agent 接入", desc: "一键安装命令与密钥轮换", icon: Terminal },
  { id: "tokens", label: "API Token", desc: "只读外部接口访问令牌", icon: Key },
  { id: "backup", label: "备份与导入", desc: "数据库快照与资产配置", icon: DatabaseBackup },
  { id: "security", label: "安全与密码", desc: "管理员凭据、版本与检查更新", icon: KeyRound },
  { id: "audit", label: "操作审计", desc: "不可变控制面审计日志", icon: History },
];

interface SystemViewProps {
  authenticated: boolean;
  initialized: boolean;
  adminUsername: string;
  appVer: string;
  site: SiteSettings;
  themes: ThemeInfo[];
  nodes: NodeItem[];
  groups: string[];
  allTags: string[];
  probes: ProbeTask[];
  audits: AuditLogItem[];
  auditNextCursor: number;
  auditHasMore: boolean;
  activeEnrollToken: string;
  normalizedQuery: string;
  onSiteChange: (next: SiteSettings) => void;
  onThemesChange: (themes: ThemeInfo[]) => void;
  onEnrollTokenChange: (token: string) => void;
  onImportAssets: (
    items: NodeAssetExportItem[],
  ) => Promise<{ updated: number; skipped: number }>;
  onAuditsReplace: (items: AuditLogItem[], nextCursor: number, hasMore: boolean) => void;
  onAuditsAppend: (items: AuditLogItem[], nextCursor: number, hasMore: boolean) => void;
}

export function SystemView({
  authenticated,
  initialized,
  adminUsername,
  appVer,
  site,
  themes,
  nodes,
  groups,
  allTags,
  probes,
  audits,
  auditNextCursor,
  auditHasMore,
  activeEnrollToken,
  normalizedQuery,
  onSiteChange,
  onThemesChange,
  onEnrollTokenChange,
  onImportAssets,
  onAuditsReplace,
  onAuditsAppend,
}: SystemViewProps) {
  const [section, setSection] = useState<SystemSection>("general");
  const [siteNameDraft, setSiteNameDraft] = useState(site.site_name);
  const [announcementDraft, setAnnouncementDraft] = useState(site.announcement || "");
  const [announcementTone, setAnnouncementTone] = useState<"info" | "warning" | "danger">(
    (site.announcement_tone as "info" | "warning" | "danger") || "info",
  );
  const [installGroup, setInstallGroup] = useState<string>(PRESET_GROUPS[0]);
  const [installTags, setInstallTags] = useState("");
  const [installDocker, setInstallDocker] = useState(false);
  const [installThermal, setInstallThermal] = useState(false);
  const [installServices, setInstallServices] = useState("");
  const [remoteInstallCmd, setRemoteInstallCmd] = useState("");
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [confirmRotateOpen, setConfirmRotateOpen] = useState(false);

  const [oldPasswordDraft, setOldPasswordDraft] = useState("");
  const [newPasswordDraft, setNewPasswordDraft] = useState("");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [upgradePhase, setUpgradePhase] = useState<"idle" | "downloading" | "restarting" | "error">("idle");
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const [latestRelease, setLatestRelease] = useState<LatestReleaseInfo | null>(null);
  const [copiedUpgradeCmd, setCopiedUpgradeCmd] = useState(false);

  useEffect(() => {
    setSiteNameDraft(site.site_name);
    setAnnouncementDraft(site.announcement || "");
    setAnnouncementTone(
      (site.announcement_tone as "info" | "warning" | "danger") || "info",
    );
  }, [site.site_name, site.announcement, site.announcement_tone]);

  useEffect(() => {
    if (!authenticated || !initialized) return;
    let cancelled = false;
    const origin =
      typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";
    const cleanTags = installTags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const cleanServices = installServices
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    fetchInstallScript({
      server_url: origin,
      group: installGroup || "default",
      tags: cleanTags,
      docker: installDocker,
      services: cleanServices,
      thermal: installThermal,
    })
      .then((res) => {
        if (cancelled) return;
        setRemoteInstallCmd(res.command);
        onEnrollTokenChange(res.enroll_token);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    authenticated,
    initialized,
    installGroup,
    installTags,
    installDocker,
    installServices,
    installThermal,
    activeEnrollToken,
  ]);

  const installCommand = useMemo(() => {
    if (remoteInstallCmd) return remoteInstallCmd;
    const origin =
      typeof window !== "undefined" ? window.location.origin : "http://localhost:8080";
    const cleanTags = installTags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .join(",");
    const cleanServices = installServices
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .join(",");
    const tok = activeEnrollToken || "<ENROLL_TOKEN>";
    return `sh install.sh agent --server ${origin} --token ${tok} --group ${installGroup || "default"}${cleanTags ? ` --tags ${cleanTags}` : ""}${installDocker ? " --docker" : ""}${cleanServices ? ` --services ${cleanServices}` : ""}${installThermal ? " --thermal" : ""}`;
  }, [
    remoteInstallCmd,
    activeEnrollToken,
    installGroup,
    installTags,
    installDocker,
    installServices,
    installThermal,
  ]);

  const installPreviewProbes = useMemo(() => {
    const mockNode = {
      group: installGroup || "default",
      tags: installTags
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
    return probes.filter((p) => matchesSelector(mockNode, p.selector));
  }, [installGroup, installTags, probes]);

  const handlePatchSite = async (patch: Partial<SiteSettings>, successMsg?: string) => {
    try {
      const updated = await patchSettings(patch);
      onSiteChange(updated);
      setSiteNameDraft(updated.site_name);
      if (successMsg) toast.success(successMsg);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存设置失败");
    }
  };

  const handleRotateEnrollToken = async () => {
    try {
      const res = await rotateEnrollToken();
      onEnrollTokenChange(res.enroll_token);
      setConfirmRotateOpen(false);
      toast.success("已轮换 Agent 注册密钥，旧注册令牌立即失效");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "轮换密钥失败");
    }
  };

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
    <div className="space-y-5">
      <div className="flex flex-col justify-between gap-4 border-b border-border-subtle pb-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">系统设置</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            控制面全局配置、主题外观、节点一键接入与操作审计日志
          </p>
        </div>
        <Badge
          variant="secondary"
          className="self-start rounded-full bg-success/10 px-3 py-1 text-xs text-success"
        >
          <span className="mr-1.5 size-1.5 rounded-full bg-success" />
          配置同步正常
        </Badge>
      </div>

      {/* Apple System Settings Layout: Left Sub-Nav + Right Focused Panel */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        <aside className="lg:col-span-3">
          <Card className="apple-card border-0 p-2">
            <nav aria-label="系统设置分类" className="space-y-1">
              {SYSTEM_MENU.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id)}
                    className={`flex w-full items-start gap-2.5 rounded-md px-3 py-2 text-left transition-colors ${
                      active
                        ? "bg-surface-dim text-foreground"
                        : "text-muted-foreground hover:bg-surface hover:text-foreground"
                    }`}
                  >
                    <Icon
                      className={`mt-0.5 size-4 shrink-0 ${
                        active ? "text-primary" : "text-muted-foreground"
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-medium">{item.label}</div>
                      <div className="truncate text-xs text-muted-foreground">{item.desc}</div>
                    </div>
                  </button>
                );
              })}
            </nav>
          </Card>
        </aside>

        <div className="min-w-0 lg:col-span-9">
          {section === "general" && (
            <Card className="apple-card border-0 py-5">
              <CardContent className="space-y-5 px-5">
                <div className="flex items-center gap-2 border-b border-border pb-3">
                  <SlidersHorizontal className="size-4 text-primary" />
                  <h2 className="text-sm font-semibold">站点常规设置与公开脱敏</h2>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-medium text-muted-foreground">
                    站点名称
                  </label>
                  <div className="flex items-center gap-2.5">
                    <Input
                      type="text"
                      value={siteNameDraft}
                      onChange={(e) => setSiteNameDraft(e.target.value)}
                      className="flex-1 bg-surface/60"
                    />
                    <Button
                      type="button"
                      className="bg-primary text-on-primary hover:bg-primary-hover"
                      onClick={() => {
                        if (!siteNameDraft.trim()) return;
                        void handlePatchSite(
                          { site_name: siteNameDraft.trim() },
                          `站点名称已更新为「${siteNameDraft.trim()}」`,
                        );
                      }}
                    >
                      保存名称
                    </Button>
                  </div>
                </div>

                <div>
                  <span className="mb-1.5 block text-xs font-medium text-muted-foreground">
                    公开状态页数据脱敏策略
                  </span>
                  <div className="divide-y divide-border-subtle rounded-md border border-border bg-surface/50">
                    <div className="flex items-center justify-between px-4 py-3">
                      <div>
                        <div className="text-sm font-medium">公开看板隐藏真实 IP</div>
                        <div className="text-xs text-muted-foreground">
                          公开页仅展示节点区域与脱敏段（如 137.xx.xx.189）
                        </div>
                      </div>
                      <Switch
                        checked={site.mask_ip_on_public}
                        onCheckedChange={(next) => {
                          void handlePatchSite(
                            { mask_ip_on_public: next },
                            next ? "已开启公开看板 IP 脱敏" : "已关闭公开看板 IP 脱敏",
                          );
                        }}
                      />
                    </div>

                    <div className="flex items-center justify-between px-4 py-3">
                      <div>
                        <div className="text-sm font-medium">公开看板隐藏账单价格</div>
                        <div className="text-xs text-muted-foreground">
                          屏蔽实例月付成本与续费周期
                        </div>
                      </div>
                      <Switch
                        checked={site.mask_billing_on_public}
                        onCheckedChange={(next) => {
                          void handlePatchSite(
                            { mask_billing_on_public: next },
                            next ? "已开启公开看板账单脱敏" : "已关闭公开看板账单脱敏",
                          );
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-2 border-t border-border-subtle pt-4">
                  <span className="block text-xs font-medium text-muted-foreground">
                    公开页维护 / 故障公告横幅（留空不显示）
                  </span>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Select
                      value={announcementTone}
                      onValueChange={(v) =>
                        setAnnouncementTone(v as "info" | "warning" | "danger")
                      }
                    >
                      <SelectTrigger className="w-full bg-surface/60 sm:w-32">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="info">常规通知</SelectItem>
                        <SelectItem value="warning">维护预警</SelectItem>
                        <SelectItem value="danger">故障通告</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      type="text"
                      value={announcementDraft}
                      onChange={(e) => setAnnouncementDraft(e.target.value)}
                      placeholder="例如：今晚 02:00-03:00 进行东京机房网络割接维护"
                      className="flex-1 bg-surface/60"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        void handlePatchSite(
                          {
                            announcement: announcementDraft.trim(),
                            announcement_tone: announcementTone,
                          },
                          announcementDraft.trim() ? "已发布公开页公告" : "已清空公开页公告",
                        );
                      }}
                    >
                      保存公告
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {section === "branding" && (
            <BrandStyleCard
              site={site}
              themes={themes}
              onThemesChange={onThemesChange}
              onPatchSite={handlePatchSite}
            />
          )}

          {section === "enroll" && (
            <Card className="apple-card border-0 py-5">
              <CardContent className="space-y-4 px-5">
                <div className="flex items-center justify-between border-b border-border pb-3">
                  <div className="flex items-center gap-2">
                    <Terminal className="size-4 text-primary" />
                    <h2 className="text-sm font-semibold">一键 Agent 安装命令生成器</h2>
                  </div>
                  <span className="font-mono-num text-xs text-muted-foreground">
                    已选 {installPreviewProbes.length} 项自动探测任务
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1 text-xs">
                    <span className="block text-muted-foreground">目标分组 (--group)</span>
                    <Select value={installGroup} onValueChange={setInstallGroup}>
                      <SelectTrigger className="w-full bg-surface/60">
                        <SelectValue placeholder="选择分组" />
                      </SelectTrigger>
                      <SelectContent>
                        {Array.from(new Set([...PRESET_GROUPS, ...groups])).map((g) => (
                          <SelectItem key={g} value={g}>
                            {g}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1 text-xs">
                    <span className="block text-muted-foreground">节点标签 (--tags，可多选)</span>
                    <TagMultiSelect
                      options={Array.from(new Set([...PRESET_TAGS, ...allTags]))}
                      value={installTags
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean)}
                      onChange={(next) => setInstallTags(next.join(","))}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 rounded-md border border-border-subtle bg-surface/40 p-3 sm:grid-cols-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-medium text-foreground">Docker 容器观测</div>
                      <div className="text-muted-foreground">附加 --docker</div>
                    </div>
                    <Switch checked={installDocker} onCheckedChange={setInstallDocker} />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-medium text-foreground">硬件温度观测</div>
                      <div className="text-muted-foreground">附加 --thermal</div>
                    </div>
                    <Switch checked={installThermal} onCheckedChange={setInstallThermal} />
                  </div>
                  <div className="space-y-1 text-xs">
                    <span className="block text-muted-foreground">系统服务 (--services)</span>
                    <Input
                      value={installServices}
                      onChange={(e) => setInstallServices(e.target.value)}
                      placeholder="如 nginx,docker"
                      className="h-7 bg-card font-mono-num text-xs"
                    />
                  </div>
                </div>

                <div className="rounded-md border border-border bg-surface/60 p-3.5">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono-num text-xs text-muted-foreground">
                      接入令牌：
                      {activeEnrollToken ? `${activeEnrollToken.slice(0, 14)}...` : "动态令牌"}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => setConfirmRotateOpen(true)}
                        title="吊销当前注册密钥并生成新密钥"
                      >
                        <RotateCw className="size-3.5" />
                        <span>轮换注册密钥</span>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          void copyToClipboard(installCommand).then((ok) => {
                            if (!ok) {
                              toast.error("复制失败，请手动选中命令复制");
                              return;
                            }
                            setCopiedCmd(true);
                            toast.success("Agent 安装命令已复制到剪贴板");
                            setTimeout(() => setCopiedCmd(false), 1800);
                          });
                        }}
                      >
                        {copiedCmd ? (
                          <Check className="size-3.5 text-success" />
                        ) : (
                          <Copy className="size-3.5" />
                        )}
                        <span>{copiedCmd ? "已复制" : "一键复制"}</span>
                      </Button>
                    </div>
                  </div>
                  <pre className="overflow-x-auto font-mono-num text-xs leading-relaxed">
                    <code>{installCommand}</code>
                  </pre>
                </div>

                <div className="text-xs text-muted-foreground">
                  接入后将自动继承{" "}
                  <strong className="font-mono-num text-primary">
                    {installPreviewProbes.length}
                  </strong>{" "}
                  条探测任务：{installPreviewProbes.map((p) => p.name).join("、") || "无"}
                </div>
              </CardContent>
            </Card>
          )}

          {section === "tokens" && <ApiTokensCard />}

          {section === "backup" && (
            <BackupExportCard
              nodes={nodes}
              site={site}
              onPatchSite={handlePatchSite}
              onDownloadBackup={async () => {
                try {
                  await downloadSystemBackup();
                  toast.success("数据库在线快照已开始下载");
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "下载备份失败");
                }
              }}
              onImportAssets={onImportAssets}
            />
          )}

          {section === "security" && (
            <Card className="apple-card border-0 py-5">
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
          )}

          {section === "audit" && (
            <AuditLogPanel
              audits={audits}
              auditNextCursor={auditNextCursor}
              auditHasMore={auditHasMore}
              normalizedQuery={normalizedQuery}
              onAuditsReplace={onAuditsReplace}
              onAuditsAppend={onAuditsAppend}
            />
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmRotateOpen}
        onOpenChange={setConfirmRotateOpen}
        title="确认轮换 Agent 注册密钥"
        description="生成新注册密钥后，旧安装命令中的注册令牌将立即失效，已连接的现有节点不受影响。"
        confirmLabel="确认轮换"
        destructive
        onConfirm={handleRotateEnrollToken}
      />
    </div>
  );
}
