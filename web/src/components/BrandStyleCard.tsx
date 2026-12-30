import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bot,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Palette,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteBrandingAsset,
  fetchBrandingAssets,
  fetchThemes,
  uploadBrandingAsset,
  type BrandingAssetItem,
} from "../api/client";
import { isSafeLogoUrl, isValidHexColor } from "../hooks/usePublicBranding";
import type { SiteSettings, ThemeInfo } from "../types/contract";
import { COLOR_PALETTES, DEFAULT_COLOR_PALETTE } from "../utils/colorPalette";
import { formatBytes } from "../utils/format";

interface BrandStyleCardProps {
  site: SiteSettings;
  themes: ThemeInfo[];
  onThemesChange: (themes: ThemeInfo[]) => void;
  onPatchSite: (patch: Partial<SiteSettings>, successMsg?: string) => Promise<void>;
}

const MAX_CSS_BYTES = 16384;

type UploadTarget =
  | "bg_url"
  | "mascot_normal_url"
  | "mascot_warning_url"
  | "mascot_offline_url"
  | "mascot_night_url";

type BrandFieldKey =
  | "logo_url"
  | "primary_color"
  | "bg_url"
  | "mascot_normal_url"
  | "mascot_warning_url"
  | "mascot_offline_url"
  | "mascot_night_url"
  | "custom_css";

const BRAND_FIELD_ORDER: readonly BrandFieldKey[] = [
  "logo_url",
  "primary_color",
  "bg_url",
  "mascot_normal_url",
  "mascot_warning_url",
  "mascot_offline_url",
  "mascot_night_url",
  "custom_css",
];

const BRAND_FIELD_IDS: Record<BrandFieldKey, string> = {
  logo_url: "brand-logo-url",
  primary_color: "brand-primary-color",
  bg_url: "brand-bg-url",
  mascot_normal_url: "brand-mascot_normal_url",
  mascot_warning_url: "brand-mascot_warning_url",
  mascot_offline_url: "brand-mascot_offline_url",
  mascot_night_url: "brand-mascot_night_url",
  custom_css: "brand-custom-css",
};

export function BrandStyleCard({
  site,
  themes,
  onThemesChange,
  onPatchSite,
}: BrandStyleCardProps) {
  const [logoUrl, setLogoUrl] = useState(site.logo_url ?? "");
  const [primaryColor, setPrimaryColor] = useState(site.primary_color ?? "");
  const [customCss, setCustomCss] = useState(site.custom_css ?? "");
  const [customLinks, setCustomLinks] = useState<Array<{ label: string; url: string }>>(
    site.custom_links ?? [],
  );

  const [bgType, setBgType] = useState<"none" | "image">(
    site.bg_type === "none" ? "none" : "image",
  );
  const [bgUrl, setBgUrl] = useState(site.bg_url ?? "/branding/rainbow-bg.jpg");
  const [bgBlur, setBgBlur] = useState<number>(site.bg_blur ?? 2);
  const [bgOverlayOpacity, setBgOverlayOpacity] = useState<number>(
    site.bg_overlay_opacity ?? 25,
  );

  const [mascotEnabled, setMascotEnabled] = useState<boolean>(
    Boolean(site.mascot_enabled),
  );
  const [mascotName, setMascotName] = useState(site.mascot_name ?? "Beca");
  const [mascotNormalUrl, setMascotNormalUrl] = useState(site.mascot_normal_url ?? "");
  const [mascotWarningUrl, setMascotWarningUrl] = useState(site.mascot_warning_url ?? "");
  const [mascotOfflineUrl, setMascotOfflineUrl] = useState(site.mascot_offline_url ?? "");
  const [mascotNightUrl, setMascotNightUrl] = useState(site.mascot_night_url ?? "");
  const [mascotGreeting, setMascotGreeting] = useState(site.mascot_greeting ?? "");

  const [savingBrand, setSavingBrand] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<BrandFieldKey, string>>
  >({});
  const [refreshingThemes, setRefreshingThemes] = useState(false);

  const clearFieldError = (key: BrandFieldKey) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };
  const [uploadingField, setUploadingField] = useState<UploadTarget | null>(null);
  const [assets, setAssets] = useState<BrandingAssetItem[]>([]);
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [deletingAsset, setDeletingAsset] = useState<string | null>(null);
  const [pendingDeleteAsset, setPendingDeleteAsset] = useState<BrandingAssetItem | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetRef = useRef<UploadTarget>("bg_url");

  const loadAssets = useCallback(async () => {
    setLoadingAssets(true);
    try {
      const list = await fetchBrandingAssets();
      setAssets(list);
    } catch {
      // ignore non-critical asset list fetch error
    } finally {
      setLoadingAssets(false);
    }
  }, []);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  const handleDeleteAsset = async (name: string) => {
    setDeletingAsset(name);
    try {
      await deleteBrandingAsset(name);
      toast.success(`已删除素材 ${name}`);
      await loadAssets();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除素材失败");
    } finally {
      setDeletingAsset(null);
    }
  };

  const handleConfirmDeleteAsset = async () => {
    if (!pendingDeleteAsset) return;
    const filename = pendingDeleteAsset.filename;
    setPendingDeleteAsset(null);
    await handleDeleteAsset(filename);
  };

  useEffect(() => {
    setLogoUrl(site.logo_url ?? "");
    setPrimaryColor(site.primary_color ?? "");
    setCustomCss(site.custom_css ?? "");
    setCustomLinks(site.custom_links ?? []);
    setBgType(site.bg_type === "none" ? "none" : "image");
    setBgUrl(site.bg_url ?? "/branding/rainbow-bg.jpg");
    setBgBlur(site.bg_blur ?? 2);
    setBgOverlayOpacity(site.bg_overlay_opacity ?? 25);
    setMascotEnabled(Boolean(site.mascot_enabled));
    setMascotName(site.mascot_name ?? "Beca");
    setMascotNormalUrl(site.mascot_normal_url ?? "");
    setMascotWarningUrl(site.mascot_warning_url ?? "");
    setMascotOfflineUrl(site.mascot_offline_url ?? "");
    setMascotNightUrl(site.mascot_night_url ?? "");
    setMascotGreeting(site.mascot_greeting ?? "");
    setFieldErrors({});
  }, [site]);

  const cssByteLen = new TextEncoder().encode(customCss).length;
  const activeTheme = themes.find((t) => t.id === site.public_view_mode);
  const isExternalThemeActive = Boolean(activeTheme && !activeTheme.builtin);

  const triggerUpload = (target: UploadTarget) => {
    uploadTargetRef.current = target;
    if (fileInputRef.current) {
      fileInputRef.current.accept = ".png,.jpg,.jpeg,.webp,.gif";
      fileInputRef.current.click();
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const target = uploadTargetRef.current;
    setUploadingField(target);
    try {
      const res = await uploadBrandingAsset(file);
      switch (target) {
        case "bg_url":
          setBgUrl(res.url);
          setBgType("image");
          clearFieldError("bg_url");
          break;
        case "mascot_normal_url":
          setMascotNormalUrl(res.url);
          clearFieldError("mascot_normal_url");
          break;
        case "mascot_warning_url":
          setMascotWarningUrl(res.url);
          clearFieldError("mascot_warning_url");
          break;
        case "mascot_offline_url":
          setMascotOfflineUrl(res.url);
          clearFieldError("mascot_offline_url");
          break;
        case "mascot_night_url":
          setMascotNightUrl(res.url);
          clearFieldError("mascot_night_url");
          break;
      }
      toast.success(`已上传 ${res.filename}，点击下方保存生效`);
      void loadAssets();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "上传失败");
    } finally {
      setUploadingField(null);
    }
  };

  const handleSaveBrand = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedLogo = logoUrl.trim();
    const trimmedColor = primaryColor.trim();
    const nextErrors: Partial<Record<BrandFieldKey, string>> = {};

    if (trimmedLogo && !isSafeLogoUrl(trimmedLogo)) {
      nextErrors.logo_url = "Logo 地址必须以 http://、https:// 或 / 开头";
    } else if (trimmedLogo.length > 512) {
      nextErrors.logo_url = "Logo 地址长度不能超过 512 个字符";
    }

    if (trimmedColor && !isValidHexColor(trimmedColor)) {
      nextErrors.primary_color = "主色必须为有效的十六进制颜色（如 #2383e2 或 #3cc）";
    }

    if (cssByteLen > MAX_CSS_BYTES) {
      nextErrors.custom_css = `自定义 CSS 超出大小限制（最大 ${MAX_CSS_BYTES} 字节）`;
    } else if (/<\/style/i.test(customCss)) {
      nextErrors.custom_css = "自定义 CSS 不能包含 </style 标签";
    }

    const urlChecks: Array<[BrandFieldKey, string, string]> = [
      ["bg_url", "背景图片 URL", bgUrl.trim()],
      ["mascot_normal_url", "角色常规态 URL", mascotNormalUrl.trim()],
      ["mascot_warning_url", "角色告警态 URL", mascotWarningUrl.trim()],
      ["mascot_offline_url", "角色离线态 URL", mascotOfflineUrl.trim()],
      ["mascot_night_url", "角色夜间态 URL", mascotNightUrl.trim()],
    ];
    for (const [key, label, val] of urlChecks) {
      if (val && !isSafeLogoUrl(val)) {
        nextErrors[key] = `${label} 必须以 http://、https:// 或 / 开头`;
      } else if (val.length > 512) {
        nextErrors[key] = `${label} 长度不能超过 512 个字符`;
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      if (nextErrors.bg_url && bgType === "none") {
        setBgType("image");
      }
      if (
        (nextErrors.mascot_normal_url ||
          nextErrors.mascot_warning_url ||
          nextErrors.mascot_offline_url ||
          nextErrors.mascot_night_url) &&
        !mascotEnabled
      ) {
        setMascotEnabled(true);
      }
      const firstInvalidKey = BRAND_FIELD_ORDER.find((k) => Boolean(nextErrors[k]));
      if (firstInvalidKey) {
        requestAnimationFrame(() => {
          const el = document.getElementById(BRAND_FIELD_IDS[firstInvalidKey]);
          el?.scrollIntoView({ behavior: "smooth", block: "center" });
          el?.focus();
        });
      }
      return;
    }

    setFieldErrors({});

    setSavingBrand(true);
    try {
      await onPatchSite(
        {
          logo_url: trimmedLogo,
          primary_color: trimmedColor,
          custom_css: customCss,
          custom_links: customLinks
            .map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
            .filter((l) => l.label && isSafeLogoUrl(l.url)),
          bg_type: bgType,
          bg_url: bgUrl.trim(),
          bg_poster_url: "",
          bg_blur: Math.min(24, Math.max(0, bgBlur)),
          bg_overlay_opacity: Math.min(90, Math.max(0, bgOverlayOpacity)),
          mascot_enabled: mascotEnabled,
          mascot_name: mascotName.trim() || "Beca",
          mascot_normal_url: mascotNormalUrl.trim(),
          mascot_warning_url: mascotWarningUrl.trim(),
          mascot_offline_url: mascotOfflineUrl.trim(),
          mascot_night_url: mascotNightUrl.trim(),
          mascot_greeting: mascotGreeting.trim(),
        },
        "品牌、背景与虚拟角色配置已保存",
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
    <>
    <Card className="apple-card border-0 py-5">
      <CardContent className="space-y-5 px-5">
        <input
          ref={fileInputRef}
          type="file"
          aria-label="上传品牌视觉素材"
          accept=".png,.jpg,.jpeg,.webp,.gif"
          className="hidden"
          onChange={(e) => void handleFileSelected(e)}
        />

        <div className="flex items-center justify-between border-b border-border pb-3">
          <div className="flex items-center gap-2">
            <Palette className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">品牌定制、背景与虚拟角色</h3>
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
                  aria-pressed={selected}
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

          {/* 访客默认配色方案 */}
          <div className="space-y-2 border-t border-border-subtle pt-4">
            <div>
              <div className="text-sm font-medium">访客默认配色方案</div>
              <div className="text-xs text-muted-foreground">
                首次访问公开页且未手动切换过配色的访客将默认呈现该配色，访客仍可在顶栏随时切换
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {COLOR_PALETTES.map((p) => {
                const activeId = site.default_palette || DEFAULT_COLOR_PALETTE;
                const selected = activeId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      void onPatchSite(
                        { default_palette: p.id },
                        `访客默认配色已设为「${p.name}」`,
                      )
                    }
                    className={`flex items-center justify-between gap-2 rounded-md border p-2.5 text-left transition-colors ${
                      selected
                        ? "border-primary bg-primary/5"
                        : "border-border bg-surface/50 hover:border-primary/40"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-foreground">{p.name}</div>
                      <div className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                        {p.description}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {p.swatches.slice(0, 4).map((hex, i) => (
                        <span
                          key={i}
                          className="size-3 rounded-full ring-1 ring-black/10 dark:ring-white/15"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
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

        <form
          onSubmit={handleSaveBrand}
          noValidate
          className="space-y-5 border-t border-border-subtle pt-4"
        >
          {/* Logo & 主色 */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField
              id={BRAND_FIELD_IDS.logo_url}
              label="站点 Logo URL"
              error={fieldErrors.logo_url}
            >
              {(field) => (
                <div className="flex items-center gap-2">
                  <Input
                    id={field.id}
                    type="text"
                    value={logoUrl}
                    aria-invalid={field.ariaInvalid}
                    aria-describedby={field.ariaDescribedBy}
                    onChange={(e) => {
                      setLogoUrl(e.target.value);
                      clearFieldError("logo_url");
                    }}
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
              )}
            </FormField>

            <FormField
              id={BRAND_FIELD_IDS.primary_color}
              label="公开看板主色 (Hex)"
              error={fieldErrors.primary_color}
            >
              {(field) => (
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="选择主色"
                    value={isValidHexColor(primaryColor) ? primaryColor.trim() : "#2383E2"}
                    onChange={(e) => {
                      setPrimaryColor(e.target.value);
                      clearFieldError("primary_color");
                    }}
                    className="h-9 w-10 shrink-0 cursor-pointer rounded border border-border bg-surface p-0.5"
                  />
                  <Input
                    id={field.id}
                    type="text"
                    value={primaryColor}
                    aria-invalid={field.ariaInvalid}
                    aria-describedby={field.ariaDescribedBy}
                    onChange={(e) => {
                      setPrimaryColor(e.target.value);
                      clearFieldError("primary_color");
                    }}
                    placeholder="#2383E2 (留空使用默认)"
                    className="flex-1 bg-surface/60 font-mono-num text-xs"
                  />
                  {primaryColor && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setPrimaryColor("");
                        clearFieldError("primary_color");
                        requestAnimationFrame(() =>
                          document.getElementById(BRAND_FIELD_IDS.primary_color)?.focus(),
                        );
                      }}
                    >
                      清除
                    </Button>
                  )}
                </div>
              )}
            </FormField>
          </div>

          {/* 公开页背景设置 */}
          <div className="space-y-3 rounded-lg border border-border bg-surface/35 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ImageIcon className="size-4 text-primary" />
                <span className="text-xs font-semibold">公开页自定义背景图</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setBgType("image");
                    setBgUrl("/branding/rainbow-bg.jpg");
                    setBgBlur(2);
                    setBgOverlayOpacity(25);
                  }}
                >
                  彩虹流光壁纸
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setBgType("none")}
                >
                  无背景
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(["none", "image"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={bgType === mode}
                  onClick={() => setBgType(mode)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    bgType === mode
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {mode === "image" && <ImageIcon className="size-3" />}
                  <span>{mode === "none" ? "关闭" : "静态图片"}</span>
                </button>
              ))}
            </div>

            {bgType !== "none" && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField
                  id={BRAND_FIELD_IDS.bg_url}
                  label="背景图片 URL（支持上传 .png/.jpg/.webp/.gif）"
                  error={fieldErrors.bg_url}
                  className="sm:col-span-2"
                >
                  {(field) => (
                    <div className="flex items-center gap-1.5">
                      <Input
                        id={field.id}
                        type="text"
                        value={bgUrl}
                        aria-invalid={field.ariaInvalid}
                        aria-describedby={field.ariaDescribedBy}
                        onChange={(e) => {
                          setBgUrl(e.target.value);
                          clearFieldError("bg_url");
                        }}
                        placeholder="/branding/rainbow-bg.jpg"
                        className="flex-1 bg-card font-mono-num text-xs"
                      />
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={uploadingField === "bg_url"}
                        onClick={() => triggerUpload("bg_url")}
                      >
                        <Upload className="size-3" />
                        <span>{uploadingField === "bg_url" ? "上传中" : "上传"}</span>
                      </Button>
                    </div>
                  )}
                </FormField>

                <div className="space-y-1">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <Label htmlFor="brand-bg-blur" className="text-xs font-normal text-muted-foreground">背景模糊半径</Label>
                    <span className="font-mono-num text-foreground">{bgBlur} px</span>
                  </div>
                  <input
                    id="brand-bg-blur"
                    type="range"
                    min={0}
                    max={24}
                    step={1}
                    value={bgBlur}
                    onChange={(e) => setBgBlur(Number(e.target.value))}
                    className="w-full accent-primary"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <Label htmlFor="brand-bg-overlay" className="text-xs font-normal text-muted-foreground">可读性遮罩浓度</Label>
                    <span className="font-mono-num text-foreground">{bgOverlayOpacity}%</span>
                  </div>
                  <input
                    id="brand-bg-overlay"
                    type="range"
                    min={0}
                    max={90}
                    step={5}
                    value={bgOverlayOpacity}
                    onChange={(e) => setBgOverlayOpacity(Number(e.target.value))}
                    className="w-full accent-primary"
                  />
                </div>
              </div>
            )}
          </div>

          {/* 品牌虚拟角色设置 */}
          <div className="space-y-3 rounded-lg border border-border bg-surface/35 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bot className="size-4 text-primary" />
                <span className="text-xs font-semibold">品牌虚拟角色（状态联动看板娘）</span>
                <Switch
                  checked={mascotEnabled}
                  onCheckedChange={setMascotEnabled}
                  aria-label="启用虚拟角色"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setMascotEnabled(true);
                    setMascotName("Beca");
                    setMascotNormalUrl("/branding/beca-normal.webp");
                    setMascotWarningUrl("/branding/beca-warning.webp");
                    setMascotOfflineUrl("/branding/beca-offline.webp");
                    setMascotNightUrl("/branding/beca-night.webp");
                  }}
                >
                  Beca 默认套装
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setMascotEnabled(false)}
                >
                  停用角色
                </Button>
              </div>
            </div>

            {mascotEnabled && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="brand-mascot-name" className="text-xs text-muted-foreground">角色名称</Label>
                    <Input
                      id="brand-mascot-name"
                      type="text"
                      value={mascotName}
                      onChange={(e) => setMascotName(e.target.value)}
                      placeholder="Beca"
                      className="bg-card text-xs"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="brand-mascot-greeting" className="text-xs text-muted-foreground">自定义迎宾语（留空自动播报集群状态）</Label>
                    <Input
                      id="brand-mascot-greeting"
                      type="text"
                      value={mascotGreeting}
                      onChange={(e) => setMascotGreeting(e.target.value)}
                      placeholder="例如：节点全速运转中~"
                      className="bg-card text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {(
                    [
                      ["mascot_normal_url", "常规巡检态 URL", mascotNormalUrl, setMascotNormalUrl],
                      ["mascot_warning_url", "告警 / 波动 URL", mascotWarningUrl, setMascotWarningUrl],
                      ["mascot_offline_url", "节点离线态 URL", mascotOfflineUrl, setMascotOfflineUrl],
                      ["mascot_night_url", "夜间暗色态 URL", mascotNightUrl, setMascotNightUrl],
                    ] as const
                  ).map(([fieldKey, label, val, setter]) => (
                    <FormField
                      key={fieldKey}
                      id={BRAND_FIELD_IDS[fieldKey]}
                      label={label}
                      error={fieldErrors[fieldKey]}
                      className="space-y-1"
                    >
                      {(field) => (
                        <div className="flex items-center gap-1.5">
                          <Input
                            id={field.id}
                            type="text"
                            value={val}
                            aria-invalid={field.ariaInvalid}
                            aria-describedby={field.ariaDescribedBy}
                            onChange={(e) => {
                              setter(e.target.value);
                              clearFieldError(fieldKey);
                            }}
                            className="flex-1 bg-card font-mono-num text-xs"
                          />
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            title={`上传${label}`}
                            aria-label={`上传${label}`}
                            disabled={uploadingField === fieldKey}
                            onClick={() => triggerUpload(fieldKey)}
                          >
                            <Upload className="size-3" />
                          </Button>
                        </div>
                      )}
                    </FormField>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 自定义导航/页脚外链 */}
          <div className="space-y-2 rounded-lg border border-border bg-surface/35 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold">公开页自定义导航 / 页脚外链</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={customLinks.length >= 12}
                onClick={() => setCustomLinks((prev) => [...prev, { label: "", url: "" }])}
              >
                添加外链
              </Button>
            </div>
            {customLinks.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                暂未添加自定义外链（例如：博客、工单系统、GitHub 仓库等）。
              </p>
            ) : (
              <div className="space-y-2">
                {customLinks.map((lnk, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <Input
                      aria-label={`外链 ${idx + 1} 名称`}
                      value={lnk.label}
                      onChange={(e) =>
                        setCustomLinks((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)),
                        )
                      }
                      placeholder="名称（如 官网）"
                      className="h-8 w-36 bg-card text-xs"
                    />
                    <Input
                      aria-label={`外链 ${idx + 1} 地址`}
                      value={lnk.url}
                      onChange={(e) =>
                        setCustomLinks((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, url: e.target.value } : x)),
                        )
                      }
                      placeholder="https://example.com"
                      className="h-8 flex-1 bg-card font-mono-num text-xs"
                    />
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      title="删除外链"
                      aria-label={`删除外链 ${lnk.label || idx + 1}`}
                      onClick={() =>
                        setCustomLinks((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-muted-foreground hover:text-error"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <FormField
            id={BRAND_FIELD_IDS.custom_css}
            label="公开看板自定义 CSS"
            labelExtra={
              <span
                className={`font-mono-num text-xs ${
                  cssByteLen > MAX_CSS_BYTES ? "text-error" : "text-muted-foreground"
                }`}
              >
                {cssByteLen} / {MAX_CSS_BYTES} B
              </span>
            }
            error={fieldErrors.custom_css}
          >
            {(field) => (
              <Textarea
                id={field.id}
                value={customCss}
                aria-invalid={field.ariaInvalid}
                aria-describedby={field.ariaDescribedBy}
                onChange={(e) => {
                  setCustomCss(e.target.value);
                  clearFieldError("custom_css");
                }}
                rows={4}
                placeholder="/* 仅注入公开看板，不会影响 /admin 管理后台 */"
                className="bg-surface/60 font-mono-num text-xs leading-relaxed"
              />
            )}
          </FormField>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              样式、背景与角色仅在公开看板挂载时生效，进入控制台时自动隔离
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

        {/* 已上传品牌资源管理 */}
        <div className="space-y-2.5 border-t border-border-subtle pt-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <FolderOpen className="size-3.5 text-primary" />
              <span>已上传品牌资源 ({assets.length})</span>
            </div>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={loadingAssets}
              onClick={() => void loadAssets()}
            >
              <RefreshCw className={`size-3 ${loadingAssets ? "animate-spin" : ""}`} />
              <span>刷新</span>
            </Button>
          </div>
          {assets.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              暂无自行上传的背景或角色素材（内置 Beca 与彩虹壁纸位于程序内嵌资源中，不占用磁盘）。
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {assets.map((asset) => (
                <div
                  key={asset.filename}
                  className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface/40 px-2.5 py-2 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <a
                      href={asset.url}
                      target="_blank"
                      rel="noreferrer"
                      className="block truncate font-mono-num text-foreground hover:text-primary"
                    >
                      {asset.filename}
                    </a>
                    <div className="font-mono-num text-[11px] text-muted-foreground">
                      {formatBytes(asset.size)}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={deletingAsset === asset.filename}
                    onClick={() => setPendingDeleteAsset(asset)}
                    className="h-7 px-2 text-error hover:bg-error/10 hover:text-error"
                    aria-label={`删除 ${asset.filename}`}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>

    <ConfirmDialog
      open={Boolean(pendingDeleteAsset)}
      onOpenChange={(open) => {
        if (!open) setPendingDeleteAsset(null);
      }}
      title="确认删除品牌素材"
      description={
        pendingDeleteAsset
          ? `永久删除素材文件「${pendingDeleteAsset.filename}」后不可恢复，所有引用该文件的背景、Logo 或角色配置都将失效。`
          : ""
      }
      confirmLabel="确认删除"
      destructive
      onConfirm={handleConfirmDeleteAsset}
    />
    </>
  );
}
