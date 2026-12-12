export type ColorPaletteId = "swiss" | "jewel" | "cyber" | "aurora";

export interface ColorPaletteMeta {
  id: ColorPaletteId;
  name: string;
  shortName: string;
  description: string;
  /** Preview swatches: [primary/cpu, ram, disk, traffic, online, conns] */
  swatches: readonly [string, string, string, string, string, string];
  themeColorLight: string;
  themeColorDark: string;
}

export const DEFAULT_COLOR_PALETTE: ColorPaletteId = "swiss";
export const COLOR_PALETTE_STORAGE_KEY = "beacon_color_palette";

export const COLOR_PALETTES: readonly ColorPaletteMeta[] = [
  {
    id: "swiss",
    name: "瑞士金融终端",
    shortName: "瑞士金融",
    description: "纯黑白强反差与沉稳六色语义，最配新罗马字体",
    swatches: ["#0F3D91", "#6D28D9", "#B45309", "#BE123C", "#047857", "#0E7490"],
    themeColorLight: "#ffffff",
    themeColorDark: "#08090c",
  },
  {
    id: "jewel",
    name: "宝石仪表盘",
    shortName: "宝石色系",
    description: "象牙白与深黑曜石底色，高饱和宝石六色层次分明",
    swatches: ["#1D4ED8", "#7C3AED", "#D97706", "#DB2777", "#059669", "#0891B2"],
    themeColorLight: "#faf9f5",
    themeColorDark: "#0d0e12",
  },
  {
    id: "cyber",
    name: "赛博信号高饱和",
    shortName: "赛博信号",
    description: "冷白与午夜蓝黑基底，电光高饱和多色信号锐利醒目",
    swatches: ["#0284C7", "#9333EA", "#EA580C", "#E11D48", "#059669", "#06B6D4"],
    themeColorLight: "#f4f7fc",
    themeColorDark: "#060913",
  },
  {
    id: "aurora",
    name: "极光多色阶",
    shortName: "极光多色",
    description: "柔白与深靛墨基底，海洋蓝绿、极光紫与暖珊瑚撞色",
    swatches: ["#0369A1", "#8B5CF6", "#F97316", "#F43F5E", "#059669", "#0D9488"],
    themeColorLight: "#f6f8fb",
    themeColorDark: "#0b1020",
  },
] as const;

export function isValidColorPalette(value: string | null | undefined): value is ColorPaletteId {
  return value === "swiss" || value === "jewel" || value === "cyber" || value === "aurora";
}

export function getColorPaletteMeta(id: ColorPaletteId): ColorPaletteMeta {
  return COLOR_PALETTES.find((p) => p.id === id) ?? COLOR_PALETTES[0];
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
