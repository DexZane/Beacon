import { Suspense, lazy, useEffect, useState } from "react";
import { Check, DatabaseBackup, Palette, SlidersHorizontal, Sparkles } from "lucide-react";
import { toast } from "sonner";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { downloadSystemBackup, patchSettings } from "../api/client";
import type { NodeAssetExportItem } from "../components/BackupExportCard";
import { DigestReportCard } from "../components/DigestReportCard";
import { COLOR_PALETTES, type ColorPaletteId } from "../utils/colorPalette";

const BackupExportCard = lazy(() =>
  import("../components/BackupExportCard").then((m) => ({ default: m.BackupExportCard })),
);
const BrandStyleCard = lazy(() =>
  import("../components/BrandStyleCard").then((m) => ({ default: m.BrandStyleCard })),
);
import type {
  NodeItem,
  SiteSettings,
  ThemeInfo,
} from "../types/contract";

type SystemSection = "general" | "branding" | "backup";

interface SystemViewProps {
  site: SiteSettings;
  themes: ThemeInfo[];
  nodes: NodeItem[];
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
  colorPalette = "rainbow",
  onSelectColorPalette,
  onOpenThemeStudio,
  onSiteChange,
  onThemesChange,
  onImportAssets,
}: SystemViewProps) {
  const [section, setSection] = useState<SystemSection>("general");
  const [siteNameDraft, setSiteNameDraft] = useState(site.site_name);
  const [announcementDraft, setAnnouncementDraft] = useState(site.announcement || "");
  const [announcementTone, setAnnouncementTone] = useState<"info" | "warning" | "danger">(
    (site.announcement_tone as "info" | "warning" | "danger") || "info",
  );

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

  return (
    <div className="max-w-4xl space-y-5">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">系统设置</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            站点全局配置、公开页脱敏与公告、品牌主题及数据库备份导入
          </p>
        </div>
        <Badge
          variant="secondary"
          className="self-start whitespace-nowrap rounded-full bg-success/10 px-3 py-1 text-xs text-success"
        >
          <span className="mr-1.5 size-1.5 rounded-full bg-success" />
          配置同步正常
        </Badge>
      </div>

      <Tabs
        value={section}
        onValueChange={(v) => setSection(v as SystemSection)}
        className="space-y-4"
      >
        <div className="overflow-x-auto no-scrollbar border-b border-border">
          <TabsList className="underline-tabs h-auto w-max min-w-full justify-start gap-5 rounded-none border-0 bg-transparent p-0">
            <TabsTrigger
              value="general"
              className="shrink-0 gap-1.5 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none"
            >
              <SlidersHorizontal className="size-3.5" />
              <span>常规与脱敏</span>
            </TabsTrigger>
            <TabsTrigger
              value="branding"
              className="shrink-0 gap-1.5 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none"
            >
              <Palette className="size-3.5" />
              <span>品牌与主题</span>
            </TabsTrigger>
            <TabsTrigger
              value="backup"
              className="shrink-0 gap-1.5 whitespace-nowrap rounded-none border-0 border-b-2 border-transparent bg-transparent px-1 pb-2.5 pt-1 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none"
            >
              <DatabaseBackup className="size-3.5" />
              <span>备份与导入</span>
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="general" className="mt-0">
          <Card className="m3-outlined-card py-5">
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

                  <div className="flex items-center justify-between px-4 py-3">
                    <div>
                      <div className="text-sm font-medium">公开看板隐藏活跃连接数</div>
                      <div className="text-xs text-muted-foreground">
                        对未登录访客屏蔽单机与汇总的 TCP/UDP 活跃连接数与 Conntrack 详情
                      </div>
                    </div>
                    <Switch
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

          <div className="mt-4">
            <DigestReportCard site={site} onPatchSite={handlePatchSite} />
          </div>
        </TabsContent>

        <TabsContent value="branding" className="mt-0 space-y-4">
          {onSelectColorPalette && (
            <Card className="m3-outlined-card py-5">
              <CardContent className="space-y-4 px-5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                  <div className="flex items-center gap-2">
                    <Palette className="size-4 text-primary" />
                    <h2 className="text-sm font-semibold">系统配色方案（全局生效 · 明暗双模）</h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">即时切换并本地持久化</span>
                    {onOpenThemeStudio && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={onOpenThemeStudio}
                        className="gap-1 rounded-full"
                      >
                        <Sparkles className="size-3 text-primary" />
                        <span>打开主题工作台</span>
                      </Button>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {COLOR_PALETTES.map((item) => {
                    const active = item.id === colorPalette;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => onSelectColorPalette(item.id)}
                        className={`flex flex-col items-start gap-2 rounded-xl border p-3.5 text-left transition-colors ${
                          active
                            ? "border-primary bg-primary/8 ring-1 ring-primary/30"
                            : "border-border bg-surface/50 hover:border-primary/45"
                        }`}
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className={`text-sm font-semibold ${active ? "text-primary" : "text-foreground"}`}>
                            {item.name}
                          </span>
                          {active && (
                            <Badge variant="default" className="gap-1 rounded-full px-2 py-0 text-[11px]">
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
          )}
          {section === "branding" && (
            <Suspense fallback={<Skeleton className="h-72 w-full rounded-xl" />}>
              <BrandStyleCard
                site={site}
                themes={themes}
                onThemesChange={onThemesChange}
                onPatchSite={handlePatchSite}
              />
            </Suspense>
          )}
        </TabsContent>

        <TabsContent value="backup" className="mt-0">
          {section === "backup" && (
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
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
