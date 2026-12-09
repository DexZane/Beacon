import { useEffect, useState } from "react";
import { ExternalLink, Palette, RefreshCw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fetchThemes } from "../api/client";
import { isSafeLogoUrl, isValidHexColor } from "../hooks/usePublicBranding";
import type { SiteSettings, ThemeInfo } from "../types/contract";

interface BrandStyleCardProps {
  site: SiteSettings;
  themes: ThemeInfo[];
  onThemesChange: (themes: ThemeInfo[]) => void;
  onPatchSite: (patch: Partial<SiteSettings>, successMsg?: string) => Promise<void>;
}

const MAX_CSS_BYTES = 16384;

export function BrandStyleCard({
  site,
  themes,
  onThemesChange,
  onPatchSite,
}: BrandStyleCardProps) {
  const [logoUrl, setLogoUrl] = useState(site.logo_url ?? "");
  const [primaryColor, setPrimaryColor] = useState(site.primary_color ?? "");
  const [customCss, setCustomCss] = useState(site.custom_css ?? "");
  const [savingBrand, setSavingBrand] = useState(false);
  const [refreshingThemes, setRefreshingThemes] = useState(false);

  useEffect(() => {
    setLogoUrl(site.logo_url ?? "");
    setPrimaryColor(site.primary_color ?? "");
    setCustomCss(site.custom_css ?? "");
  }, [site.logo_url, site.primary_color, site.custom_css]);

  const cssByteLen = new TextEncoder().encode(customCss).length;
  const activeTheme = themes.find((t) => t.id === site.public_view_mode);
  const isExternalThemeActive = Boolean(activeTheme && !activeTheme.builtin);

  const handleSaveBrand = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedLogo = logoUrl.trim();
    const trimmedColor = primaryColor.trim();

    if (trimmedLogo && !isSafeLogoUrl(trimmedLogo)) {
      toast.warning("Logo 地址必须以 http://、https:// 或 / 开头");
      return;
    }
    if (trimmedLogo.length > 512) {
      toast.warning("Logo 地址长度不能超过 512 个字符");
      return;
    }
    if (trimmedColor && !isValidHexColor(trimmedColor)) {
      toast.warning("主色必须为有效的十六进制颜色（如 #2383e2 或 #3cc）");
      return;
    }
    if (cssByteLen > MAX_CSS_BYTES) {
      toast.warning(`自定义 CSS 超出大小限制（最大 ${MAX_CSS_BYTES} 字节）`);
      return;
    }
    if (/<\/style/i.test(customCss)) {
      toast.warning("自定义 CSS 不能包含 </style 标签");
      return;
    }

    setSavingBrand(true);
    try {
      await onPatchSite(
        {
          logo_url: trimmedLogo,
          primary_color: trimmedColor,
          custom_css: customCss,
        },
        "品牌与公开看板样式已保存",
      );
    } finally {
      setSavingBrand(false);
    }
  };

  const handleRefreshThemes = async () => {
    setRefreshingThemes(true);
    try {
      const next = await fetchThemes();
      if (next && next.length > 0) {
        onThemesChange(next);
        toast.success(`已扫描到 ${next.length} 个可用主题`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "刷新主题列表失败");
    } finally {
      setRefreshingThemes(false);
    }
  };

  return (
    <Card className="apple-card border-0 py-5">
      <CardContent className="space-y-5 px-5">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Palette className="size-4 text-primary" />
            <h2 className="text-sm font-semibold">品牌定制与外部主题包</h2>
          </div>
          <span className="text-xs text-muted-foreground">仅应用于公开状态页</span>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-sm font-medium">公开看板默认主题</div>
              <div className="text-xs text-muted-foreground">
                支持内置主题与 <code className="font-mono-num">data/themes/&lt;id&gt;</code> 外部主题包
              </div>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={refreshingThemes}
              onClick={() => void handleRefreshThemes()}
            >
              <RefreshCw className={`size-3 ${refreshingThemes ? "animate-spin" : ""}`} />
              <span>重新扫描</span>
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {themes.map((theme) => {
              const selected = site.public_view_mode === theme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  onClick={() =>
                    void onPatchSite(
                      { public_view_mode: theme.id },
                      theme.builtin
                        ? `默认公开看板已切换为「${theme.name}」`
                        : `已切换为外部主题「${theme.name}」，点击下方链接访问生效`,
                    )
                  }
                  className={`flex flex-col items-start gap-1 rounded-md border p-3 text-left transition-colors ${
                    selected
                      ? "border-primary bg-primary/5"
                      : "border-border bg-surface/50 hover:border-primary/40"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                      {!theme.builtin && <Sparkles className="size-3.5 text-primary" />}
                      {theme.name}
                    </span>
                    <Badge
                      variant={selected ? "default" : "secondary"}
                      className="rounded-sm px-1.5 py-0 font-mono-num text-xs"
                    >
                      {theme.builtin ? "内置" : `v${theme.version || "1.0"}`}
                    </Badge>
                  </div>
                  <div className="line-clamp-1 text-xs text-muted-foreground">
                    {theme.description || theme.id}
                  </div>
                  <div className="font-mono-num text-xs text-text-muted">
                    id: {theme.id}
                    {theme.author ? ` · ${theme.author}` : ""}
                  </div>
                </button>
              );
            })}
          </div>

          {isExternalThemeActive && activeTheme && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-primary/5 px-3.5 py-2.5 text-xs">
              <div>
                当前默认主题为外部主题包{" "}
                <strong className="font-mono-num text-primary">{activeTheme.id}</strong>
                ，需由服务端直接渲染根路径 <code className="font-mono-num">/</code> 生效。
              </div>
              <Button
                type="button"
                size="xs"
                onClick={() => window.location.assign("/")}
              >
                <ExternalLink className="size-3" />
                <span>打开公开页 /</span>
              </Button>
            </div>
          )}
        </div>

        <form onSubmit={handleSaveBrand} className="space-y-3.5 border-t border-border-subtle pt-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium text-muted-foreground">站点 Logo URL</Label>
              <div className="flex items-center gap-2">
                <Input
                  type="text"
                  value={logoUrl}
                  onChange={(e) => setLogoUrl(e.target.value)}
                  placeholder="https://example.com/logo.png 或 /logo.svg"
                  className="flex-1 bg-surface/60 font-mono-num text-xs"
                />
                {isSafeLogoUrl(logoUrl) && (
                  <img
                    src={logoUrl.trim()}
                    alt="Logo 预览"
                    className="size-8 shrink-0 rounded border border-border bg-card object-contain p-0.5"
                  />
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium text-muted-foreground">
                公开看板主色 (Hex)
              </Label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  aria-label="选择主色"
                  value={isValidHexColor(primaryColor) ? primaryColor.trim() : "#2383E2"}
                  onChange={(e) => setPrimaryColor(e.target.value)}
                  className="h-9 w-10 shrink-0 cursor-pointer rounded border border-border bg-surface p-0.5"
                />
                <Input
                  type="text"
                  value={primaryColor}
                  onChange={(e) => setPrimaryColor(e.target.value)}
                  placeholder="#2383E2 (留空使用默认)"
                  className="flex-1 bg-surface/60 font-mono-num text-xs"
                />
                {primaryColor && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setPrimaryColor("")}
                  >
                    清除
                  </Button>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <Label className="text-xs font-medium text-muted-foreground">公开看板自定义 CSS</Label>
              <span
                className={`font-mono-num text-xs ${
                  cssByteLen > MAX_CSS_BYTES ? "text-error" : "text-muted-foreground"
                }`}
              >
                {cssByteLen} / {MAX_CSS_BYTES} B
              </span>
            </div>
            <Textarea
              value={customCss}
              onChange={(e) => setCustomCss(e.target.value)}
              rows={4}
              placeholder="/* 仅注入公开看板，不会影响 /admin 管理后台 */"
              className="bg-surface/60 font-mono-num text-xs leading-relaxed"
            />
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              样式仅在公开看板挂载时生效，进入控制台时自动隔离
            </span>
            <Button
              type="submit"
              size="sm"
              disabled={savingBrand}
              className="bg-primary text-on-primary hover:bg-primary-hover"
            >
              {savingBrand ? "保存中..." : "保存品牌与样式"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
