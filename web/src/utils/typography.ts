export type FontFamilyId = "allo" | "times";

export interface FontFamilyMeta {
  id: FontFamilyId;
  name: string;
  shortName: string;
  description: string;
  sampleText: string;
  supportsRoundness: boolean;
}

export const DEFAULT_FONT_FAMILY: FontFamilyId = "allo";
export const DEFAULT_FONT_ROUNDNESS = 50;
export const FONT_FAMILY_STORAGE_KEY = "beacon_font_family";
export const FONT_ROUNDNESS_STORAGE_KEY = "beacon_font_roundness";

export const FONT_FAMILIES: readonly FontFamilyMeta[] = [
  {
    id: "allo",
    name: "Allo Variable",
    shortName: "Allo 现代",
    description: "开源可变界面无衬线，支持等宽数字 (tnum) 与 ROND 圆润度轴",
    sampleText: "VPS-01 · 42.8% · 128 MB/s",
    supportsRoundness: true,
  },
  {
    id: "times",
    name: "Times New Roman",
    shortName: "经典衬线",
    description: "经典金融报刊衬线字形，高对比度冷静克制",
    sampleText: "VPS-01 · 42.8% · 128 MB/s",
    supportsRoundness: false,
  },
] as const;

export function isValidFontFamily(value: string | null | undefined): value is FontFamilyId {
  return value === "allo" || value === "times";
}

export function clampFontRoundness(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_FONT_ROUNDNESS;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function loadSavedFontFamily(): FontFamilyId {
  if (typeof window === "undefined") return DEFAULT_FONT_FAMILY;
  try {
    const saved = window.localStorage.getItem(FONT_FAMILY_STORAGE_KEY);
    if (isValidFontFamily(saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_FONT_FAMILY;
}

export function loadSavedFontRoundness(): number {
  if (typeof window === "undefined") return DEFAULT_FONT_ROUNDNESS;
  try {
    const raw = window.localStorage.getItem(FONT_ROUNDNESS_STORAGE_KEY);
    if (raw !== null) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return clampFontRoundness(parsed);
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_FONT_ROUNDNESS;
}

export function applyTypographyToDocument(font: FontFamilyId, roundness: number): void {
  if (typeof document === "undefined") return;
  const clamped = clampFontRoundness(roundness);
  document.documentElement.dataset.font = font;
  document.documentElement.style.setProperty("--font-allo-rond", String(clamped));
}
