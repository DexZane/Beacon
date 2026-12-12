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
    description: "纯黑白强反差 + 深钴蓝主色，最配新罗马字体",
    swatches: ["#0F3D91", "#6D28D9", "#B45309", "#BE123C", "#047857", "#0E7490"],
    themeColorLight: "#ffffff",
    themeColorDark: "#07080a",
  },
  {
    id: "jewel",
    name: "暖纸宝石",
    shortName: "暖纸宝石",
    description: "暖羊皮纸 / 深咖啡暗底 + 祖母绿主色与琥珀金、宝石红",
    swatches: ["#047857", "#C2630A", "#A21CAF", "#BE123C", "#0F766E", "#1D4ED8"],
    themeColorLight: "#f4ede0",
    themeColorDark: "#15110d",
  },
  {
    id: "cyber",
    name: "赛博霓虹",
    shortName: "赛博霓虹",
    description: "冷冰靛 / 午夜紫黑基底 + 电光紫罗兰主色与洋红、电光青",
    swatches: ["#7C3AED", "#0284C7", "#DB2777", "#EA580C", "#E11D48", "#059669"],
    themeColorLight: "#ebefff",
    themeColorDark: "#0a071a",
  },
  {
    id: "aurora",
    name: "极光赤陶",
    shortName: "极光赤陶",
    description: "薄荷青雾 / 深松墨基底 + 深海孔雀绿主色与暖珊瑚橙撞色",
    swatches: ["#0F766E", "#EA580C", "#CA8A04", "#E11D48", "#4F46E5", "#059669"],
    themeColorLight: "#e9f6f3",
    themeColorDark: "#061517",
  },
] as const;

export function isValidColorPalette(value: string | null | undefined): value is ColorPaletteId {
  return value === "swiss" || value === "jewel" || value === "cyber" || value === "aurora";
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
