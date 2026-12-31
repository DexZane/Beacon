import { Suspense, lazy, useEffect, useState } from "react";
import {
  Check,
  Copy,
  DatabaseBackup,
  ExternalLink,
  Palette,
  RefreshCw,
  ServerCog,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  FormInputField,
  FormSwitchField,
} from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  downloadSystemBackup,
  fetchBootstrap,
  fetchLatestRelease,
  patchSettings,
  upgradeServer,
} from "../api/client";
import type { NodeAssetExportItem } from "../components/BackupExportCard";
import { DigestReportCard } from "../components/DigestReportCard";
import { copyToClipboard } from "../utils/clipboard";
import { COLOR_PALETTES, type ColorPaletteId } from "../utils/colorPalette";
import { isAgentOutdated } from "../utils/format";

const BackupExportCard = lazy(() =>
  import("../components/BackupExportCard").then((m) => ({ default: m.BackupExportCard })),
);
const BrandStyleCard = lazy(() =>
  import("../components/BrandStyleCard").then((m) => ({ default: m.BrandStyleCard })),
);
import type {
  LatestReleaseInfo,
  NodeItem,
  SiteSettings,
  ThemeInfo,
} from "../types/contract";

type SystemSection = "general" | "branding" | "backup";

interface SystemViewProps {
  site: SiteSettings;
  themes: ThemeInfo[];
  nodes?: NodeItem[];
  appVer?: string;
  colorPalette?: ColorPaletteId;
  onSelectColorPalette?: (next: ColorPaletteId) => void;
  onOpenThemeStudio?: () => void;
  onSiteChange: (next: SiteSettings) => void;
  onThemesChange: (themes: ThemeInfo[]) => void;
  onImportAssets: (
    items: NodeAssetExportItem[],
  ) => Promise<{ updated: number; skipped: number }>;
}

export function SystemView({
  site,
  themes,
  nodes,
  appVer = "",
  colorPalette = "rainbow",
  onSelectColorPalette,
  onOpenThemeStudio,
  onSiteChange,
  onThemesChange,
  onImportAssets,
}: SystemViewProps) {
  const [section, setSection] = useState<SystemSection>("general");
  const [siteNameDraft, setSiteNameDraft] = useState(site.site_name);
  const [siteNameError, setSiteNameError] = useState<string | null>(null);
  const [announcementDraft, setAnnouncementDraft] = useState(site.announcement || "");
  const [announcementTone, setAnnouncementTone] = useState<"info" | "warning" | "danger">(
    (site.announcement_tone as "info" | "warning" | "danger") || "info",
  );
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
        toast.success(`当前 ${appVer || "版本"} 已是最新版本`);
        return;
      }
      setUpgradePhase("downloading");
      toast.info(`发现新版本 ${rel.version}，正在自动下载并安装…`);
      try {
        const res = await upgradeServer();
        if (res.status === "up_to_date") {
          setUpgradePhase("idle");
          toast.success(`当前 ${appVer || "版本"} 已是最新版本`);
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
    <div className="max-w-6xl space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">系统设置</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            站点全局配置、公开页脱敏与公告、服务端版本更新、品牌主题及数据库备份导入
          </p>
        </div>
        <Badge
          variant="secondary"
          className="self-start whitespace-nowrap rounded-full bg-success/10 px-3 py-1 text-xs text-success"
        >
          <span className="mr-1.5 size-1.5 rounded-full bg-success" />
          配置同步正常{appVer ? ` · ${appVer}` : ""}
        </Badge>
      </div>

      <Tabs
        value={section}
        onValueChange={(v) => setSection(v as SystemSection)}
        className="space-y-5"
      >
        <div className="border-b border-border">
          <TabsList
            wrap
            className="underline-tabs justify-start gap-x-5 gap-y-1 rounded-none border-0 bg-transparent p-0"
          >
            <TabsTrigger
              value="general"
              className="shrink-0 gap-1.5 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none dark:data-[state=active]:text-primary-hover"
            >
              <SlidersHorizontal className="size-3.5" />
              <span>常规与更新</span>
            </TabsTrigger>
            <TabsTrigger
              value="branding"
              className="shrink-0 gap-1.5 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none dark:data-[state=active]:text-primary-hover"
            >
              <Palette className="size-3.5" />
              <span>品牌与主题</span>
            </TabsTrigger>
            <TabsTrigger
              value="backup"
              className="shrink-0 gap-1.5 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none dark:data-[state=active]:text-primary-hover"
            >
              <DatabaseBackup className="size-3.5" />
              <span>备份与导入</span>
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="general" className="mt-0 space-y-6">
          {/* Split Row 1: General & Public Masking */}
          <section className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
            <div className="space-y-1 lg:col-span-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <SlidersHorizontal className="size-4 text-primary" />
                <h2>站点常规与公开脱敏</h2>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                配置控制面与公开状态页标题、敏感字段脱敏规则以及顶部维护公告横幅。
              </p>
            </div>
            <div className="lg:col-span-8">
              <Card className="m3-outlined-card py-5">
                <CardContent className="space-y-5 px-5">
                  <FormInputField
                    label="站点名称"
                    type="text"
                    value={siteNameDraft}
                    onChange={(e) => {
                      setSiteNameDraft(e.target.value);
                      if (siteNameError && e.target.value.trim()) {
                        setSiteNameError(null);
                      }
                    }}
                    error={siteNameError}
                    className="flex-1 bg-surface/60"
                    inputWrapperClassName="gap-2.5"
                    trailing={
                      <Button
                        type="button"
                        className="bg-primary text-on-primary hover:bg-primary-hover"
                        onClick={() => {
                          if (!siteNameDraft.trim()) {
                            setSiteNameError("请输入站点名称");
                            return;
                          }
                          setSiteNameError(null);
                          void handlePatchSite(
                            { site_name: siteNameDraft.trim() },
                            `站点名称已更新为「${siteNameDraft.trim()}」`,
                          );
                        }}
                      >
                        保存名称
                      </Button>
                    }
                  />

                  <div>
                    <span className="mb-1.5 block text-xs font-medium text-muted-foreground">
                      公开状态页数据脱敏策略
                    </span>
                    <div className="divide-y divide-border-subtle rounded-md border border-border bg-surface/50">
                      <FormSwitchField
                        containerClassName="px-4 py-3"
                        label="公开看板隐藏真实 IP"
                        description="公开页仅展示节点区域与脱敏段（如 137.xx.xx.189）"
                        checked={site.mask_ip_on_public}
                        onCheckedChange={(next) => {
                          void handlePatchSite(
                            { mask_ip_on_public: next },
                            next ? "已开启公开看板 IP 脱敏" : "已关闭公开看板 IP 脱敏",
                          );
                        }}
                      />

                      <FormSwitchField
                        containerClassName="px-4 py-3"
                        label="公开看板隐藏账单价格"
                        description="屏蔽实例月付成本与续费周期"
                        checked={site.mask_billing_on_public}
                        onCheckedChange={(next) => {
                          void handlePatchSite(
                            { mask_billing_on_public: next },
                            next ? "已开启公开看板账单脱敏" : "已关闭公开看板账单脱敏",
                          );
                        }}
                      />

                      <FormSwitchField
                        containerClassName="px-4 py-3"
                        label="公开看板隐藏活跃连接数"
                        description="对未登录访客屏蔽单机与汇总的 TCP/UDP 活跃连接数与 Conntrack 详情"
                        checked={Boolean(site.mask_conns_on_public)}
                        onCheckedChange={(next) => {
                          void handlePatchSite(
                            { mask_conns_on_public: next },
                            next ? "已开启公开看板连接数脱敏" : "已关闭公开看板连接数脱敏",
                          );
                        }}
                      />
                    </div>
                  </div>

                  <div className="space-y-2 border-t border-border-subtle pt-4">
                    <Label
                      htmlFor="system-announcement-input"
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      公开页维护 / 故障公告横幅（留空不显示）
                    </Label>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <Select
                        value={announcementTone}
                        onValueChange={(v) =>
                          setAnnouncementTone(v as "info" | "warning" | "danger")
                        }
                      >
                        <SelectTrigger
                          accessibleContext="公开页公告类型"
                          className="w-full bg-surface/60 sm:w-32"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="info">常规通知</SelectItem>
                          <SelectItem value="warning">维护预警</SelectItem>
                          <SelectItem value="danger">故障通告</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        id="system-announcement-input"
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
            </div>
          </section>

          {/* Split Row 2: Digest Report */}
          <section className="grid grid-cols-1 items-start gap-4 border-t border-border pt-5 lg:grid-cols-12">
            <div className="space-y-1 lg:col-span-4">
              <h2 className="text-sm font-semibold text-foreground">定时巡检与摘要推送</h2>
              <p className="text-xs leading-relaxed text-muted-foreground">
                按周期汇总在线率、流量配额与临期节点并推送至已配置的告警渠道。
              </p>
            </div>
            <div className="lg:col-span-8">
              <DigestReportCard site={site} onPatchSite={handlePatchSite} />
            </div>
          </section>

          {/* Split Row 3: Unified Server Version & Upgrade */}
          <section className="grid grid-cols-1 items-start gap-4 border-t border-border pt-5 lg:grid-cols-12">
            <div className="space-y-1 lg:col-span-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <ServerCog className="size-4 text-primary" />
                <h2>服务端版本与更新</h2>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                统一在此检查 Beacon 控制面新版本，支持一键下载校验并平滑重启升级。
              </p>
            </div>
            <div className="lg:col-span-8">
              <Card className="m3-outlined-card py-5">
                <CardContent className="space-y-4 px-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-foreground">
                        Beacon 控制面服务端
                      </div>
                      <div className="mt-0.5 font-mono-num text-xs text-muted-foreground">
                        当前运行版本：{appVer || "dev"}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={
                        checkingUpdate ||
                        upgradePhase === "downloading" ||
                        upgradePhase === "restarting"
                      }
                      onClick={() => void handleCheckUpdate()}
                    >
                      <RefreshCw
                        aria-hidden="true"
                        className={`size-3.5 ${
                          checkingUpdate ||
                          upgradePhase === "downloading" ||
                          upgradePhase === "restarting"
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
                              : "检查并更新"}
                      </span>
                    </Button>
                  </div>

                  {(() => {
                    const hasUpdate = latestRelease
                      ? isAgentOutdated(appVer, latestRelease.version)
                      : false;
                    const serverUpgradeCmd = latestRelease
                      ? `sh install.sh server --version ${latestRelease.version}`
                      : "";

                    return (
                      <div
                        className={
                          latestRelease
                            ? `space-y-2.5 rounded-md border p-3.5 text-xs ${
                                hasUpdate
                                  ? "border-primary/35 bg-primary/5"
                                  : "border-success/30 bg-success/5"
                              }`
                            : "sr-only"
                        }
                      >
                        <div
                          className={
                            latestRelease
                              ? "flex flex-wrap items-start justify-between gap-2"
                              : undefined
                          }
                        >
                          <Alert
                            role="status"
                            className={
                              latestRelease
                                ? "block min-w-0 flex-1 border-0 bg-transparent p-0 text-xs"
                                : "sr-only"
                            }
                          >
                            <AlertDescription className="block space-y-2 text-xs text-foreground">
                              {latestRelease && (
                                <>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Badge
                                      variant="secondary"
                                      className={`rounded-sm font-mono-num text-xs ${
                                        hasUpdate
                                          ? "bg-primary/15 text-primary"
                                          : "bg-success/15 text-success"
                                      }`}
                                    >
                                      {hasUpdate
                                        ? `发现新版本 ${latestRelease.version}`
                                        : "已是最新版本"}
                                    </Badge>
                                    {latestRelease.published_at && (
                                      <span className="font-mono-num text-muted-foreground">
                                        发布于{" "}
                                        {new Date(latestRelease.published_at).toLocaleString(
                                          "zh-CN",
                                        )}
                                      </span>
                                    )}
                                  </div>
                                  {hasUpdate && upgradePhase === "downloading" && (
                                    <div className="flex items-center gap-2 text-foreground">
                                      <RefreshCw
                                        aria-hidden="true"
                                        className="size-3.5 animate-spin text-primary"
                                      />
                                      <span>正在自动下载并校验最新版二进制文件…</span>
                                    </div>
                                  )}
                                  {hasUpdate && upgradePhase === "restarting" && (
                                    <div className="flex items-center gap-2 text-foreground">
                                      <RefreshCw
                                        aria-hidden="true"
                                        className="size-3.5 animate-spin text-success"
                                      />
                                      <span>新版已安装，服务端正在重启，即将自动刷新页面…</span>
                                    </div>
                                  )}
                                </>
                              )}
                            </AlertDescription>
                          </Alert>
                          {latestRelease?.html_url && (
                            <a
                              href={latestRelease.html_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex shrink-0 items-center gap-1 text-primary hover:underline"
                            >
                              <span>Release 详情</span>
                              <ExternalLink aria-hidden="true" className="size-3" />
                            </a>
                          )}
                        </div>
                        {latestRelease && hasUpdate && upgradePhase === "error" && (
                          <div className="space-y-1.5">
                            <Alert
                              variant="destructive"
                              role="alert"
                              className="block border-0 bg-transparent p-0 text-xs text-error"
                            >
                              <AlertDescription className="block text-xs text-error">
                                自动升级失败：{upgradeError || "未知错误"}。可在控制面服务器手动执行：
                              </AlertDescription>
                            </Alert>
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
                                  <Check aria-hidden="true" className="size-3.5 text-success" />
                                ) : (
                                  <Copy aria-hidden="true" className="size-3.5" />
                                )}
                                <span>{copiedUpgradeCmd ? "已复制" : "复制"}</span>
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </CardContent>
              </Card>
            </div>
          </section>
        </TabsContent>

        <TabsContent value="branding" className="mt-0 space-y-6">
          {onSelectColorPalette && (
            <section className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
              <div className="space-y-1 lg:col-span-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Palette className="size-4 text-primary" />
                  <h2>系统配色方案</h2>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  全局明暗双模配色方案，即时切换并本地持久化。也可以打开主题工作台调节字体圆角与全站默认配色。
                </p>
                {onOpenThemeStudio && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={onOpenThemeStudio}
                    className="mt-2 gap-1 rounded-full"
                  >
                    <Sparkles className="size-3 text-primary" />
                    <span>打开主题工作台</span>
                  </Button>
                )}
              </div>
              <div className="lg:col-span-8">
                <Card className="m3-outlined-card py-5">
                  <CardContent className="px-5">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {COLOR_PALETTES.map((item) => {
                        const active = item.id === colorPalette;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onSelectColorPalette(item.id)}
                            className={`flex flex-col items-start gap-2 rounded-xl border p-3.5 text-left transition-colors ${
                              active
                                ? "border-primary bg-primary/8 ring-1 ring-primary/30"
                                : "border-border bg-surface/50 hover:border-primary/45"
                            }`}
                          >
                            <div className="flex w-full items-center justify-between gap-2">
                              <span
                                className={`text-sm font-semibold ${
                                  active ? "text-primary" : "text-foreground"
                                }`}
                              >
                                {item.name}
                              </span>
                              {active && (
                                <Badge
                                  variant="default"
                                  className="gap-1 rounded-full px-2 py-0 text-[11px]"
                                >
                                  <Check className="size-3" />
                                  <span>当前使用</span>
                                </Badge>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground">{item.description}</p>
                            <div className="flex items-center gap-1.5 pt-0.5">
                              {item.swatches.map((hex, i) => (
                                <span
                                  key={i}
                                  className="h-4 w-7 rounded-md ring-1 ring-black/10 dark:ring-white/15"
                                  style={{ backgroundColor: hex }}
                                  title={hex}
                                />
                              ))}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </CardContent>
                </Card>
              </div>
            </section>
          )}

          {section === "branding" && (
            <section className="grid grid-cols-1 items-start gap-4 border-t border-border pt-5 lg:grid-cols-12">
              <div className="space-y-1 lg:col-span-4">
                <h2 className="text-sm font-semibold text-foreground">品牌资产与自定义主题</h2>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  上传站点 Logo、自定义公开状态页背景媒体、Beca 吉祥物及扩展主题包。
                </p>
              </div>
              <div className="lg:col-span-8">
                <Suspense fallback={<Skeleton className="h-72 w-full rounded-xl" />}>
                  <BrandStyleCard
                    site={site}
                    themes={themes}
                    onThemesChange={onThemesChange}
                    onPatchSite={handlePatchSite}
                  />
                </Suspense>
              </div>
            </section>
          )}
        </TabsContent>

        <TabsContent value="backup" className="mt-0">
          {section === "backup" && (
            <section className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
              <div className="space-y-1 lg:col-span-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <DatabaseBackup className="size-4 text-primary" />
                  <h2>数据备份与资产导入</h2>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  下载 SQLite 在线一致性快照、配置自动定时备份，或批量导出/导入节点资产与计费清单。
                </p>
              </div>
              <div className="lg:col-span-8">
                <Suspense fallback={<Skeleton className="h-72 w-full rounded-xl" />}>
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
                </Suspense>
              </div>
            </section>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
