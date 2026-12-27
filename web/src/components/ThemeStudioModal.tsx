import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Cable,
  Check,
  Cpu,
  Globe,
  HardDrive,
  Layers,
  MemoryStick,
  Moon,
  Network,
  Palette,
  Sparkles,
  Sun,
  Type,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LangRegion } from "@/components/ui/lang-region";
import { Progress } from "@/components/ui/progress";
import type { DesignPreference, DesignSystem } from "../utils/browserEngine";
import {
  COLOR_PALETTES,
  getColorPaletteMeta,
  isValidColorPalette,
  type ColorPaletteId,
} from "../utils/colorPalette";
import {
  FONT_FAMILIES,
  type FontFamilyId,
} from "../utils/typography";

interface ThemeStudioModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dark: boolean;
  onToggleDark: () => void;
  designPref: DesignPreference;
  resolvedDesign: DesignSystem;
  browserLabel?: string;
  onSelectDesignPref: (next: DesignPreference) => void;
  colorPalette: ColorPaletteId;
  onSelectColorPalette: (next: ColorPaletteId) => void;
  fontFamily: FontFamilyId;
  onSelectFontFamily: (next: FontFamilyId) => void;
  fontRoundness: number;
  onChangeFontRoundness: (next: number) => void;
  siteDefaultPalette?: string;
  canSaveSiteDefault?: boolean;
  onSaveSiteDefaultPalette?: (next: ColorPaletteId) => Promise<void>;
}

const PREVIEW_NODES = [
  {
    name: "VPS-01 · Frankfurt",
    code: "DE",
    region: "Frankfurt · EU-Core",
    uptime: "42d 18h",
    cpu: 42,
    ram: 68,
    disk: 35,
    netIn: "128 MB/s",
    netOut: "64 MB/s",
    tcp: 412,
    udp: 86,
    quotaLabel: "1.4 TB / 2.0 TB (70%)",
    quotaPct: 70,
  },
  {
    name: "VPS-02 · Tokyo",
    code: "JP",
    region: "Tokyo · AP-Edge",
    uptime: "19d 06h",
    cpu: 24,
    ram: 51,
    disk: 58,
    netIn: "86 MB/s",
    netOut: "41 MB/s",
    tcp: 289,
    udp: 42,
    quotaLabel: "620 GB / 1.0 TB (62%)",
    quotaPct: 62,
  },
] as const;

const ROND_PRESETS = [
  { label: "0 锐利", value: 0 },
  { label: "50 亲和", value: 50 },
  { label: "100 柔和", value: 100 },
] as const;

export function ThemeStudioModal({
  open,
  onOpenChange,
  dark,
  onToggleDark,
  designPref,
  resolvedDesign,
  browserLabel,
  onSelectDesignPref,
  colorPalette,
  onSelectColorPalette,
  fontFamily,
  onSelectFontFamily,
  fontRoundness,
  onChangeFontRoundness,
  siteDefaultPalette,
  canSaveSiteDefault = false,
  onSaveSiteDefaultPalette,
}: ThemeStudioModalProps) {
  const [savingDefault, setSavingDefault] = useState(false);
  const activePalette = getColorPaletteMeta(colorPalette);
  const normalizedSiteDefault: ColorPaletteId = isValidColorPalette(siteDefaultPalette)
    ? siteDefaultPalette
    : "rainbow";
  const isSiteDefault = normalizedSiteDefault === colorPalette;

  const handleSaveDefault = async () => {
    if (!onSaveSiteDefaultPalette || savingDefault) return;
    setSavingDefault(true);
    try {
      await onSaveSiteDefaultPalette(colorPalette);
    } finally {
      setSavingDefault(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <LangRegion lang="zh-CN" asChild>
        <DialogContent className="max-h-[90dvh] w-[calc(100vw-1.5rem)] max-w-5xl gap-0 overflow-hidden p-0">
        {/* Studio Header */}
        <DialogHeader className="flex-row flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4 pr-12 text-left">
          <div className="flex items-center gap-3">
            <div
              className="flex size-9 shrink-0 items-center justify-center rounded-xl text-white shadow-xs"
              style={{
                background:
                  "linear-gradient(135deg, #f87171 0%, #fbbf24 28%, #34d399 56%, #38bdf8 80%, #818cf8 100%)",
              }}
            >
              <Sparkles className="size-4.5 drop-shadow-xs" />
            </div>
            <div>
              <DialogTitle className="text-base font-semibold tracking-tight">
                主题工作台
              </DialogTitle>
              <DialogDescription className="text-xs">
                实时定制色彩光谱、设计语言与 Allo 可变字体圆润度
              </DialogDescription>
            </div>
          </div>

          <div className="flex items-center gap-1 rounded-full border border-border bg-surface/80 p-1">
            <button
              type="button"
              aria-pressed={!dark}
              onClick={() => {
                if (dark) onToggleDark();
              }}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                !dark
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Sun className="size-3.5" />
              <span>浅色</span>
            </button>
            <button
              type="button"
              aria-pressed={dark}
              onClick={() => {
                if (!dark) onToggleDark();
              }}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                dark
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Moon className="size-3.5" />
              <span>暗色</span>
            </button>
          </div>
        </DialogHeader>

        {/* Split-View Body */}
        <div className="grid max-h-[calc(90dvh-4.75rem)] grid-cols-1 divide-y divide-border overflow-y-auto beacon-scroll lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* Left Controls */}
          <div className="space-y-5 p-5 lg:col-span-5 lg:max-h-[calc(90dvh-4.75rem)] lg:overflow-y-auto beacon-scroll">
            {/* 1. Design System */}
            <section className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Layers className="size-3.5 text-primary" />
                <span>设计语言</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-border bg-surface/60 p-1">
                {(
                  [
                    {
                      id: "auto",
                      label: "自动跟随",
                      sub: browserLabel || "内核",
                    },
                    { id: "material", label: "Material 3", sub: "极简轮廓" },
                    { id: "apple", label: "LiquidGlass", sub: "通透折射" },
                  ] as const
                ).map((item) => {
                  const active = designPref === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onSelectDesignPref(item.id)}
                      className={`flex flex-col items-center justify-center rounded-lg px-2 py-2 text-center transition-all ${
                        active
                          ? "bg-card text-primary shadow-xs ring-1 ring-primary/25"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <span className="text-xs font-semibold">{item.label}</span>
                      <span
                        className={`mt-0.5 text-[10px] ${
                          active ? "text-primary" : "text-muted-foreground"
                        }`}
                      >
                        {item.sub}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 2. Color Palettes */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Palette className="size-3.5 text-primary" />
                  <span>色彩光谱（霓虹极光彩虹）</span>
                </div>
                <span className="text-[11px] text-muted-foreground">支持明暗双模</span>
              </div>

              <div className="space-y-2">
                {COLOR_PALETTES.map((p) => {
                  const active = p.id === colorPalette;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onSelectColorPalette(p.id)}
                      className={`group flex w-full flex-col gap-2 rounded-xl border p-3 text-left transition-all ${
                        active
                          ? "border-primary bg-primary/8 ring-1 ring-primary/30"
                          : "border-border bg-surface/45 hover:border-primary/40 hover:bg-surface/80"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-xs font-semibold ${
                              active ? "text-primary" : "text-foreground"
                            }`}
                          >
                            {p.name}
                          </span>
                          {p.prismGradient && (
                            <Badge
                              variant="secondary"
                              className="rounded-full px-1.5 py-0 text-[10px] font-medium"
                            >
                              彩虹光谱
                            </Badge>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          {p.swatches.map((hex, idx) => (
                            <span
                              key={idx}
                              className="size-2.5 rounded-full ring-1 ring-black/10 dark:ring-white/20"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                          {active && <Check className="ml-1 size-3.5 text-primary" />}
                        </div>
                      </div>

                      {p.prismGradient && (
                        <div
                          className="h-1.5 w-full rounded-full"
                          style={{ background: p.prismGradient }}
                        />
                      )}

                      <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                        {p.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 3. Typography & Allo Roundness */}
            <section className="space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Type className="size-3.5 text-primary" />
                <span>界面字体与圆润度</span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {FONT_FAMILIES.map((f) => {
                  const active = fontFamily === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onSelectFontFamily(f.id)}
                      className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-all ${
                        active
                          ? "border-primary bg-primary/8 ring-1 ring-primary/30"
                          : "border-border bg-surface/45 hover:border-primary/40"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-1">
                        <span
                          className={`text-xs font-semibold ${
                            active ? "text-primary" : "text-foreground"
                          }`}
                          style={{
                            fontFamily:
                              f.id === "allo"
                                ? '"Allo", sans-serif'
                                : '"Times New Roman", Times, serif',
                          }}
                        >
                          {f.name}
                        </span>
                        {active && <Check className="size-3.5 text-primary" />}
                      </div>
                      <span
                        className="text-sm font-medium text-foreground"
                        style={{
                          fontFamily:
                            f.id === "allo"
                              ? '"Allo", sans-serif'
                              : '"Times New Roman", Times, serif',
                          fontVariationSettings:
                            f.id === "allo" ? `"ROND" ${fontRoundness}` : undefined,
                        }}
                      >
                        Aa 0123 · 99.9%
                      </span>
                      <span className="line-clamp-2 text-[10px] leading-snug text-muted-foreground">
                        {f.description}
                      </span>
                    </button>
                  );
                })}
              </div>

              {fontFamily === "allo" && (
                <div className="space-y-2 rounded-xl border border-border bg-surface/50 p-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-foreground">
                      Allo 圆润度轴 (ROND)
                    </span>
                    <span className="rounded-md bg-card px-2 py-0.5 font-mono-num text-[11px] font-semibold text-primary ring-1 ring-border">
                      {fontRoundness} / 100
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={fontRoundness}
                    onChange={(e) => onChangeFontRoundness(Number(e.target.value))}
                    aria-label="调节 Allo 字体圆润度"
                    className="w-full cursor-pointer accent-primary"
                  />
                  <div className="flex items-center justify-between gap-1.5">
                    {ROND_PRESETS.map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        aria-pressed={fontRoundness === preset.value}
                        onClick={() => onChangeFontRoundness(preset.value)}
                        className={`flex-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors ${
                          fontRoundness === preset.value
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-card text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* 4. Admin Site Default Action */}
            {canSaveSiteDefault && onSaveSiteDefaultPalette && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface/60 px-3.5 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Globe className="size-3.5 text-primary" />
                    <span>公开页访客默认配色</span>
                  </div>
                  <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                    当前全站默认：{getColorPaletteMeta(normalizedSiteDefault).name}
                  </p>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant={isSiteDefault ? "secondary" : "default"}
                  disabled={isSiteDefault || savingDefault}
                  onClick={() => void handleSaveDefault()}
                  className="shrink-0 rounded-full"
                >
                  {isSiteDefault
                    ? "已是默认"
                    : savingDefault
                      ? "保存中..."
                      : "设为全站默认"}
                </Button>
              </div>
            )}
          </div>

          {/* Right Live Preview */}
          <div className="flex flex-col gap-4 bg-background/80 p-5 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="beacon-live-dot size-2 rounded-full bg-success text-success" />
                <span className="text-xs font-semibold text-foreground">实时效果预览</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <Badge variant="outline" className="rounded-full bg-card/80 font-normal">
                  {resolvedDesign === "apple" ? "LiquidGlass" : "Material 3"}
                </Badge>
                <Badge variant="outline" className="rounded-full bg-card/80 font-normal">
                  {activePalette.shortName}
                </Badge>
                <Badge variant="outline" className="rounded-full bg-card/80 font-mono-num font-normal">
                  {fontFamily === "allo" ? `Allo · ROND ${fontRoundness}` : "Times New Roman"}
                </Badge>
              </div>
            </div>

            {/* Preview Node Cards (Plan A Symmetric Two-Column Layout) */}
            <div className="space-y-3">
              {PREVIEW_NODES.map((node) => (
                <Card
                  key={node.name}
                  className="m3-outlined-card py-0 transition-all duration-200"
                >
                  <CardContent className="space-y-2.5 p-3.5 sm:p-4">
                    <div className="flex items-center justify-between gap-2 border-b border-border/80 pb-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="inline-flex h-5 items-center rounded bg-surface px-1.5 font-mono-num text-[10px] font-semibold text-muted-foreground">
                          {node.code}
                        </span>
                        <span className="truncate text-sm font-semibold text-foreground">
                          {node.name}
                        </span>
                        <Badge
                          variant="outline"
                          className="shrink-0 gap-1 rounded-full border-border bg-surface/70 px-2 py-0 text-[10px] font-medium"
                        >
                          <span className="size-1.5 rounded-full bg-success" />
                          <span>在线</span>
                        </Badge>
                        <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                          {node.region}
                        </span>
                      </div>
                      <span className="shrink-0 font-mono-num text-xs text-muted-foreground">
                        在线 {node.uptime}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-3 font-mono-num sm:grid-cols-2 sm:gap-0">
                      {/* Left Column: CPU / RAM / Disk */}
                      <div className="flex flex-col justify-center space-y-2 sm:border-r sm:border-border/80 sm:pr-4">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex w-12 shrink-0 items-center gap-1 text-xs font-medium text-metric-cpu">
                            <Cpu className="size-3.5 shrink-0" />
                            <span>CPU</span>
                          </span>
                          <Progress
                            value={node.cpu}
                            variant="cpu"
                            aria-label={`${node.name} CPU`}
                            className="h-1.5 flex-1"
                          />
                          <span className="w-9 shrink-0 text-right text-xs font-semibold text-foreground">
                            {node.cpu}%
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="inline-flex w-12 shrink-0 items-center gap-1 text-xs font-medium text-metric-ram">
                            <MemoryStick className="size-3.5 shrink-0" />
                            <span>内存</span>
                          </span>
                          <Progress
                            value={node.ram}
                            variant="ram"
                            aria-label={`${node.name} 内存`}
                            className="h-1.5 flex-1"
                          />
                          <span className="w-9 shrink-0 text-right text-xs font-semibold text-foreground">
                            {node.ram}%
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="inline-flex w-12 shrink-0 items-center gap-1 text-xs font-medium text-metric-disk">
                            <HardDrive className="size-3.5 shrink-0" />
                            <span>磁盘</span>
                          </span>
                          <Progress
                            value={node.disk}
                            variant="disk"
                            aria-label={`${node.name} 磁盘`}
                            className="h-1.5 flex-1"
                          />
                          <span className="w-9 shrink-0 text-right text-xs font-semibold text-foreground">
                            {node.disk}%
                          </span>
                        </div>
                      </div>

                      {/* Right Column: Speed / Conns / Quota */}
                      <div className="flex flex-col justify-center space-y-2 border-t border-border/70 pt-2 sm:border-t-0 sm:pt-0 sm:pl-4">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="text-muted-foreground">实时速率</span>
                          <span className="inline-flex items-center gap-2 font-semibold text-foreground">
                            <span className="inline-flex items-center gap-0.5">
                              <ArrowDown className="size-3 text-metric-net-in" />
                              <span>{node.netIn}</span>
                            </span>
                            <span className="inline-flex items-center gap-0.5">
                              <ArrowUp className="size-3 text-metric-net-out" />
                              <span>{node.netOut}</span>
                            </span>
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="inline-flex items-center gap-1 font-medium text-metric-conns">
                            <Cable className="size-3.5 shrink-0" />
                            <span>活跃连接</span>
                          </span>
                          <span className="text-foreground">
                            TCP <strong>{node.tcp}</strong> · UDP <strong>{node.udp}</strong>
                          </span>
                        </div>
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="inline-flex items-center gap-1 font-medium text-metric-traffic">
                              <Network className="size-3 shrink-0" />
                              <span>月度配额</span>
                            </span>
                            <span className="truncate font-semibold text-foreground">
                              {node.quotaLabel}
                            </span>
                          </div>
                          <Progress
                            value={node.quotaPct}
                            variant="traffic"
                            aria-label={`${node.name} 月度配额`}
                            className="h-1.5"
                          />
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>

            {/* Typography & Monospace Specimen Strip */}
            <Card className="m3-outlined-card py-0">
              <CardContent className="space-y-2 p-3.5">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>排版与等宽数字样本</span>
                  <span>安装命令保持等宽终端字体</span>
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-base font-semibold tracking-tight text-foreground">
                    Beacon 全球节点实时观测 · Allo / Times
                  </span>
                  <span className="font-mono-num text-sm font-semibold text-primary">
                    0123456789 · 99.98% · 14.2 ms
                  </span>
                </div>
                <div className="rounded-lg border border-border bg-surface/70 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                  <code className="block truncate">
                    curl -fsSL https://beacon.local/install.sh | sh -s -- agent --group edge
                  </code>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </DialogContent>
      </LangRegion>
    </Dialog>
  );
}
