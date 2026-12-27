export type ColorPaletteId = "rainbow";

export interface ColorPaletteMeta {
  id: ColorPaletteId;
  name: string;
  nameEn: string;
  /** Concise label rendered visibly on xl viewports and used in PaletteSwitcher's accessible name */
  shortName: string;
  shortNameEn: string;
  description: string;
  descriptionEn: string;
  /** Preview swatches: [primary/cpu, ram, disk, traffic, online, conns] */
  swatches: readonly [string, string, string, string, string, string];
  themeColorLight: string;
  themeColorDark: string;
  /** Optional prismatic spectrum gradient for rainbow preview strips */
  prismGradient?: string;
}

export const DEFAULT_COLOR_PALETTE: ColorPaletteId = "rainbow";
export const COLOR_PALETTE_STORAGE_KEY = "beacon_color_palette";

export const COLOR_PALETTES: readonly ColorPaletteMeta[] = [
  {
    id: "rainbow",
    name: "霓虹极光彩虹",
    nameEn: "Neon Aurora Rainbow",
    shortName: "霓虹彩虹",
    shortNameEn: "Neon Rainbow",
    description: "高饱和霓虹极光光谱：流光彩虹边框 · 全指标霓虹渐变条 · 炫彩按钮与光晕",
    descriptionEn: "High-saturation neon aurora spectrum with prismatic borders and glowing gradients",
    swatches: ["#FF2E93", "#FF8C00", "#00E5A0", "#00C2FF", "#8B5CF6", "#FFD000"],
    themeColorLight: "#f4f2ff",
    themeColorDark: "#060714",
    prismGradient:
      "linear-gradient(90deg, #ff2e93 0%, #ff8c00 20%, #ffd000 40%, #00e5a0 60%, #00c2ff 80%, #8b5cf6 100%)",
  },
] as const;

export function getColorPaletteLabels(
  meta: ColorPaletteMeta,
  locale: "zh-CN" | "en-US" = "zh-CN",
): { name: string; shortName: string; description: string } {
  if (locale === "en-US") {
    return {
      name: meta.nameEn,
      shortName: meta.shortNameEn,
      description: meta.descriptionEn,
    };
  }
  return {
    name: meta.name,
    shortName: meta.shortName,
    description: meta.description,
  };
}

export function isValidColorPalette(value: string | null | undefined): value is ColorPaletteId {
  return value === "rainbow";
}

export function getColorPaletteMeta(_id?: ColorPaletteId): ColorPaletteMeta {
  return COLOR_PALETTES[0];
}

export function hasSavedColorPalette(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return isValidColorPalette(window.localStorage.getItem(COLOR_PALETTE_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function loadSavedColorPalette(): ColorPaletteId {
  return DEFAULT_COLOR_PALETTE;
}
