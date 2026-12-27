import { Palette, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LangRegion } from "@/components/ui/lang-region";
import { useI18n } from "../i18n";
import {
  COLOR_PALETTES,
  getColorPaletteLabels,
  getColorPaletteMeta,
  isValidColorPalette,
  type ColorPaletteId,
} from "../utils/colorPalette";

interface PaletteSwitcherProps {
  palette: ColorPaletteId;
  onSelectPalette: (next: ColorPaletteId) => void;
  onOpenThemeStudio?: () => void;
  compact?: boolean;
}

export function PaletteSwitcher({
  palette,
  onSelectPalette,
  onOpenThemeStudio,
  compact = false,
}: PaletteSwitcherProps) {
  const { locale } = useI18n();
  const current = getColorPaletteMeta(palette);
  const currentLabels = getColorPaletteLabels(current, locale);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size={compact ? "icon" : "sm"}
          className={
            compact
              ? "h-9 w-9 shrink-0 rounded-full border-border bg-card sm:h-8 sm:w-8"
              : "min-h-8 h-auto max-w-full shrink gap-1.5 rounded-full border-border bg-card px-2.5 py-1 text-xs"
          }
          title={
            locale === "en-US"
              ? `Color palette: ${currentLabels.name} (click to switch or open Theme Studio)`
              : `配色方案：${currentLabels.name}（点击切换或打开主题工作台）`
          }
          aria-label={
            compact
              ? locale === "en-US"
                ? `Switch color palette, current: ${currentLabels.name}`
                : `切换配色方案，当前为${currentLabels.name}`
              : locale === "en-US"
                ? `${currentLabels.shortName}, switch color palette`
                : `${currentLabels.shortName}，切换配色方案`
          }
        >
          <Palette className="h-3.5 w-3.5 shrink-0 text-primary" />
          {!compact && (
            <>
              <span className="hidden truncate xl:inline">{currentLabels.shortName}</span>
              {current.prismGradient ? (
                <span
                  className="hidden h-2.5 w-7 rounded-full ring-1 ring-black/10 dark:ring-white/20 sm:inline-block"
                  style={{ background: current.prismGradient }}
                  aria-hidden="true"
                />
              ) : (
                <span className="hidden items-center -space-x-1 sm:flex" aria-hidden="true">
                  {current.swatches.slice(0, 4).map((hex, i) => (
                    <span
                      key={i}
                      className="size-2.5 rounded-full ring-1 ring-card"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </span>
              )}
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <LangRegion lang={locale} asChild>
      <DropdownMenuContent align="end" className="w-68 p-1.5 text-xs">
        <DropdownMenuLabel className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
          {locale === "en-US" ? "Color Palettes (Light & Dark)" : "系统配色方案（含明暗双模）"}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={palette}
          onValueChange={(next) => {
            if (isValidColorPalette(next)) {
              onSelectPalette(next);
            }
          }}
        >
          {COLOR_PALETTES.map((item) => {
            const active = item.id === palette;
            const labels = getColorPaletteLabels(item, locale);
            return (
              <DropdownMenuRadioItem
                key={item.id}
                value={item.id}
                className={`flex cursor-pointer flex-col items-start gap-1.5 rounded-lg py-2 pr-2.5 pl-8 [&>span:first-child]:top-2.5 [&>span:first-child]:text-primary ${
                  active ? "bg-primary/10" : ""
                }`}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className={`font-medium ${active ? "text-primary" : "text-foreground"}`}>
                    {labels.name}
                  </span>
                  <div className="flex items-center gap-1" aria-hidden="true">
                    {item.prismGradient ? (
                      <span
                        className="h-2.5 w-11 rounded-full ring-1 ring-black/10 dark:ring-white/20"
                        style={{ background: item.prismGradient }}
                      />
                    ) : (
                      item.swatches.map((hex, idx) => (
                        <span
                          key={idx}
                          className="size-2.5 rounded-full ring-1 ring-black/10 dark:ring-white/20"
                          style={{ backgroundColor: hex }}
                        />
                      ))
                    )}
                  </div>
                </div>
                <span className="line-clamp-1 text-[11px] text-muted-foreground">
                  {labels.description}
                </span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
        {onOpenThemeStudio && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={onOpenThemeStudio}
              className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 font-medium text-primary focus:text-primary"
            >
              <span className="inline-flex items-center gap-1.5">
                <Sparkles className="size-3.5" />
                <span>
                  {locale === "en-US"
                    ? "Open Theme Studio (Fonts / Roundness / Preview)"
                    : "打开主题工作台（字体 / 圆润度 / 预览）"}
                </span>
              </span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
      </LangRegion>
    </DropdownMenu>
  );
}
