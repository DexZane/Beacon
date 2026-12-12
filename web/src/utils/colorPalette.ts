export type ColorPaletteId = "swiss" | "rainbow";

export interface ColorPaletteMeta {
  id: ColorPaletteId;
  name: string;
  shortName: string;
  description: string;
  /** Preview swatches: [primary/cpu, ram, disk, traffic, online, conns] */
  swatches: readonly [string, string, string, string, string, string];
  themeColorLight: string;
  themeColorDark: string;
  /** Optional prismatic spectrum gradient for rainbow preview strips */
  prismGradient?: string;
}

export const DEFAULT_COLOR_PALETTE: ColorPaletteId = "swiss";
export const COLOR_PALETTE_STORAGE_KEY = "beacon_color_palette";

export const COLOR_PALETTES: readonly ColorPaletteMeta[] = [
  {
    id: "swiss",
    name: "瑞士金融终端",
    shortName: "瑞士金融",
    description: "纯黑白强反差 + 深钴蓝主色，利落冷静",
    swatches: ["#0F3D91", "#6D28D9", "#B45309", "#BE123C", "#047857", "#0E7490"],
    themeColorLight: "#ffffff",
    themeColorDark: "#07080a",
  },
  {
    id: "rainbow",
    name: "霓虹极光彩虹",
    shortName: "霓虹彩虹",
    description: "高饱和霓虹极光光谱：流光彩虹边框 · 全指标霓虹渐变条 · 炫彩按钮与光晕",
    swatches: ["#FF2E93", "#FF8C00", "#00E5A0", "#00C2FF", "#8B5CF6", "#FFD000"],
    themeColorLight: "#f4f2ff",
    themeColorDark: "#060714",
    prismGradient:
      "linear-gradient(90deg, #ff2e93 0%, #ff8c00 20%, #ffd000 40%, #00e5a0 60%, #00c2ff 80%, #8b5cf6 100%)",
  },
] as const;

export function isValidColorPalette(value: string | null | undefined): value is ColorPaletteId {
  return value === "swiss" || value === "rainbow";
}

export function getColorPaletteMeta(id: ColorPaletteId): ColorPaletteMeta {
  return COLOR_PALETTES.find((p) => p.id === id) ?? COLOR_PALETTES[0];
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
  if (typeof window === "undefined") return DEFAULT_COLOR_PALETTE;
  try {
    const saved = window.localStorage.getItem(COLOR_PALETTE_STORAGE_KEY);
    if (isValidColorPalette(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_COLOR_PALETTE;
}
