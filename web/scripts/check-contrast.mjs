#!/usr/bin/env node
/**
 * Beacon WCAG 2.2 Level AA theme token contrast gate (zero external dependencies).
 *
 * Parses CSS custom properties from web/src/index.css for every theme block
 * (Swiss light/dark, Apple LiquidGlass light/dark, Rainbow light/dark) and
 * verifies:
 *  - Normal text pairs meet WCAG 2.2 SC 1.4.3 (>= 4.5:1)
 *  - Non-text UI control pairs meet WCAG 2.2 SC 1.4.11 (>= 3.0:1)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname, "..", "src");
const cssPath = path.resolve(srcDir, "index.css");

const TEXT_MIN_RATIO = 4.5;
const UI_MIN_RATIO = 3.0;

/**
 * Extract top-level CSS rule blocks matching exact selectors.
 * Comments are stripped before parsing so commented tokens are ignored.
 */
function parseThemeBlocks(cssText) {
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks = new Map();

  let i = 0;
  const len = cleaned.length;

  while (i < len) {
    // Skip whitespace
    while (i < len && /\s/.test(cleaned[i])) i++;
    if (i >= len) break;

    const start = i;
    while (i < len && cleaned[i] !== "{" && cleaned[i] !== ";") i++;
    if (i >= len) break;

    if (cleaned[i] === ";") {
      // Top-level at-rule like @import or @custom-variant
      i++;
      continue;
    }

    const selector = cleaned.slice(start, i).trim().replace(/\s+/g, " ");
    // Find matching closing brace (handles nested @media / @keyframes)
    let depth = 0;
    const bodyStart = i + 1;
    while (i < len) {
      if (cleaned[i] === "{") depth++;
      else if (cleaned[i] === "}") {
        depth--;
        if (depth === 0) {
          const body = cleaned.slice(bodyStart, i);
          if (!selector.startsWith("@")) {
            const props = blocks.get(selector) ?? {};
            for (const m of body.matchAll(/(--[a-zA-Z0-9_-]+|background(?:-color)?)\s*:\s*([^;]+);/g)) {
              props[m[1].trim()] = m[2].replace(/\s*!important\s*$/i, "").trim();
            }
            blocks.set(selector, props);
          }
          i++;
          break;
        }
      }
      i++;
    }
  }

  return blocks;
}

function resolveToken(tokens, name, seen = new Set()) {
  if (seen.has(name)) {
    throw new Error(`Circular CSS variable reference detected for ${name}`);
  }
  const raw = tokens[name];
  if (raw == null) return null;

  const varMatch = raw.match(/^var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)$/);
  if (varMatch) {
    seen.add(name);
    const resolved = resolveToken(tokens, varMatch[1], seen);
    if (resolved != null) return resolved;
    return varMatch[2] ? varMatch[2].trim() : null;
  }
  return raw;
}

function parseColor(value) {
  if (!value) return null;
  const v = value.trim().toLowerCase();

  // #rgb or #rrggbb
  const hexMatch = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (hexMatch) {
    let hex = hexMatch[1];
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: 1,
    };
  }

  // rgb(r, g, b) or rgba(r, g, b, a)
  const rgbMatch = v.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/,
  );
  if (rgbMatch) {
    return {
      r: Number(rgbMatch[1]),
      g: Number(rgbMatch[2]),
      b: Number(rgbMatch[3]),
      a: rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1,
    };
  }

  return null;
}

/** Alpha-composite foreground over an opaque background (Porter-Duff source-over). */
function compositeOver(fg, bg) {
  const a = Math.max(0, Math.min(1, fg.a));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

function linearize(channel8Bit) {
  const s = channel8Bit / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb) {
  return (
    0.2126 * linearize(rgb.r) +
    0.7152 * linearize(rgb.g) +
    0.0722 * linearize(rgb.b)
  );
}

function contrastRatio(fgRgb, bgRgb) {
  const l1 = relativeLuminance(fgRgb);
  const l2 = relativeLuminance(bgRgb);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function formatRgb(c) {
  const hex = (n) => Math.round(n).toString(16).padStart(2, "0");
  return `#${hex(c.r)}${hex(c.g)}${hex(c.b)}`;
}

if (!fs.existsSync(cssPath)) {
  console.error(`[check-contrast] FAIL: CSS file not found at ${cssPath}`);
  process.exit(1);
}

const cssText = fs.readFileSync(cssPath, "utf8");
const blocks = parseThemeBlocks(cssText);

const requiredSelectors = [
  ":root",
  "html.dark",
  'html[data-design="apple"]',
  'html.dark[data-design="apple"]',
  'html[data-palette="rainbow"]',
  'html.dark[data-palette="rainbow"]',
];

for (const sel of requiredSelectors) {
  if (!blocks.has(sel)) {
    console.error(`[check-contrast] FAIL: Missing required theme selector "${sel}" in ${cssPath}`);
    process.exit(1);
  }
}

const swissLight = { ...blocks.get(":root") };
const swissDark = { ...swissLight, ...blocks.get("html.dark") };

const themes = [
  { name: "swiss-light (:root)", tokens: swissLight },
  { name: "swiss-dark (html.dark)", tokens: swissDark },
  {
    name: 'apple-light (html[data-design="apple"])',
    tokens: { ...swissLight, ...blocks.get('html[data-design="apple"]') },
  },
  {
    name: 'apple-dark (html.dark[data-design="apple"])',
    tokens: { ...swissDark, ...blocks.get('html.dark[data-design="apple"]') },
  },
  {
    name: 'rainbow-light (html[data-palette="rainbow"])',
    tokens: { ...swissLight, ...blocks.get('html[data-palette="rainbow"]') },
  },
  {
    name: 'rainbow-dark (html.dark[data-palette="rainbow"])',
    tokens: { ...swissDark, ...blocks.get('html.dark[data-palette="rainbow"]') },
  },
  {
    name: 'apple+rainbow-light (html[data-palette="rainbow"][data-design="apple"])',
    tokens: {
      ...swissLight,
      ...blocks.get('html[data-palette="rainbow"]'),
      ...blocks.get('html[data-design="apple"]'),
    },
  },
  {
    name: 'apple+rainbow-dark (html.dark[data-palette="rainbow"][data-design="apple"])',
    tokens: {
      ...swissDark,
      ...blocks.get('html.dark[data-palette="rainbow"]'),
      ...blocks.get('html.dark[data-design="apple"]'),
    },
  },
];

// Normal text pairs checked across all themes: WCAG 2.2 SC 1.4.3 (>= 4.5:1)
const textPairs = [
  ["--fg", "--bg"],
  ["--fg", "--card"],
  ["--fg", "--surface"],
  ["--fg", "--surface-container"],
  ["--muted-fg", "--bg"],
  ["--muted-fg", "--card"],
  ["--muted-fg", "--surface"],
  ["--muted-fg", "--surface-container"],
  ["--muted-fg", "--surface-dim"],
  ["--muted-fg", "--muted"],
  ["--text-secondary", "--bg"],
  ["--text-secondary", "--card"],
  ["--text-secondary", "--surface"],
  ["--text-secondary", "--surface-container"],
  ["--text-secondary", "--surface-dim"],
  ["--text-secondary", "--muted"],
  ["--text-muted", "--bg"],
  ["--text-muted", "--card"],
  ["--text-muted", "--md-sys-color-surface-container"],
  ["--on-primary", "--primary"],
  ["--md-sys-color-on-primary", "--md-sys-color-primary"],
  ["--md-sys-color-on-primary-container", "--md-sys-color-primary-container"],
  ["--on-error", "--error"],
  ["--accent-fg", "--accent"],
  ["--primary", "--bg"],
  ["--primary", "--card"],
  ["--primary", "--popover"],
  ["--primary", "--surface"],
  ["--primary", "--muted"],
  ["--primary", "--surface-container"],
  ["--primary", "--md-sys-color-surface-container-high"],
  ["--success", "--bg"],
  ["--success", "--card"],
  ["--warning", "--bg"],
  ["--warning", "--card"],
  ["--error", "--bg"],
  ["--error", "--card"],
];

// Metric label / icon tokens checked across all themes on --bg, --card, and --surface
const metricTokens = [
  "--metric-cpu",
  "--metric-ram",
  "--metric-disk",
  "--metric-traffic",
  "--metric-conns",
  "--metric-net-in",
  "--metric-net-out",
];
const metricSurfaces = ["--bg", "--card", "--surface"];
const metricPairs = metricTokens.flatMap((token) =>
  metricSurfaces.map((surface) => [token, surface]),
);

// Alpha-composited tinted badge / chip text pairs across all six themes
// (e.g. bg-primary/10 text-primary, bg-error/15 text-error)
const tintedBadgeTokens = ["--primary", "--success", "--warning", "--error"];
const tintedBadgeAlphas = [0.1, 0.15];
const tintedBadgeSurfaces = ["--bg", "--card", "--surface", "--surface-dim"];
const tintedBadgeChecks = [
  ...tintedBadgeTokens.flatMap((token) =>
    tintedBadgeAlphas.map((alpha) => ({
      fgToken: token,
      tintToken: token,
      alpha,
      surfaces: tintedBadgeSurfaces,
    })),
  ),
  // Compact ErrorBoundary alert: --muted-fg text over bg-error/5 tinted surfaces
  {
    fgToken: "--muted-fg",
    tintToken: "--error",
    alpha: 0.05,
    surfaces: tintedBadgeSurfaces,
  },
];

const LIGHT_APPLE_THEME_NAME = 'apple-light (html[data-design="apple"])';
const LIGHT_APPLE_DIALOG_SELECTOR =
  'html[data-design="apple"] [data-slot="dialog-content"]';
const LIGHT_APPLE_SWITCH_UNCHECKED_SELECTOR =
  'html[data-design="apple"] [data-slot="switch"]';
const LIGHT_APPLE_SWITCH_CHECKED_SELECTOR =
  'html[data-design="apple"] [data-slot="switch"][data-state="checked"]';
const DARK_APPLE_THEME_NAME = 'apple-dark (html.dark[data-design="apple"])';
const DARK_APPLE_ZEBRA_SELECTOR =
  'html.dark[data-design="apple"] [data-slot="table-body"] [data-slot="table-row"]:nth-child(even)';
const DARK_APPLE_SWITCH_UNCHECKED_SELECTOR =
  'html.dark[data-design="apple"] [data-slot="switch"]';
const DARK_APPLE_SWITCH_CHECKED_SELECTOR =
  'html.dark[data-design="apple"] [data-slot="switch"][data-state="checked"]';

// Additional surface-container text pairs for recalibrated Rainbow and Apple themes
const themeExtraTextPairs = {
  'rainbow-light (html[data-palette="rainbow"])': [
    ["--text-muted", "--surface-container"],
    ["--success", "--surface-container"],
    ["--warning", "--surface-container"],
    ["--error", "--surface-container"],
  ],
  'rainbow-dark (html.dark[data-palette="rainbow"])': [
    ["--text-muted", "--surface-container"],
  ],
  'apple-light (html[data-design="apple"])': [
    ["--text-muted", "--surface-container"],
    ["--success", "--surface-container"],
    ["--warning", "--surface-container"],
    ["--error", "--surface-container"],
  ],
  'apple-dark (html.dark[data-design="apple"])': [
    ["--text-muted", "--surface-container"],
  ],
  'apple+rainbow-light (html[data-palette="rainbow"][data-design="apple"])': [
    ["--text-muted", "--surface-container"],
    ["--success", "--surface-container"],
    ["--warning", "--surface-container"],
    ["--error", "--surface-container"],
  ],
  'apple+rainbow-dark (html.dark[data-palette="rainbow"][data-design="apple"])': [
    ["--text-muted", "--surface-container"],
  ],
};

// Non-text UI control / icon / data-viz pairs: WCAG 2.2 SC 1.4.11 (>= 3.0:1)
const chartSeriesTokens = [
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--chart-6",
  "--chart-7",
  "--chart-8",
];
const uiControlPairs = [
  ["--input", "--card"],
  ["--input", "--surface"],
  ["--progress-track-border", "--card"],
  ["--progress-track-border", "--surface"],
  ["--md-sys-color-outline", "--md-sys-color-surface-container-highest"],
  ["--md-sys-color-outline", "--card"],
  ["--uptime-nodata-border", "--card"],
  ...chartSeriesTokens.flatMap((token) => [
    [token, "--card"],
    [token, "--bg"],
  ]),
  ["--primary", "--bg"],
  ["--primary", "--card"],
  ["--primary", "--md-sys-color-surface-container"],
  ["--md-sys-color-primary", "--md-sys-color-surface"],
  ["--md-sys-color-primary", "--md-sys-color-surface-container"],
  ["--success", "--bg"],
  ["--success", "--card"],
  ["--warning", "--bg"],
  ["--warning", "--card"],
  ["--error", "--bg"],
  ["--error", "--card"],
];

const failures = [];
let totalChecks = 0;

// Verify @theme maps --color-input to dedicated --input token (not decorative --border)
totalChecks++;
if (!/--color-input\s*:\s*var\(\s*--input\s*\)\s*;/.test(cssText)) {
  failures.push(
    "[theme-mapping] FAIL: @theme must map --color-input: var(--input) (distinct from decorative --border)",
  );
}
totalChecks++;
if (!/--color-progress-track\s*:\s*var\(\s*--progress-track\s*\)\s*;/.test(cssText)) {
  failures.push(
    "[theme-mapping] FAIL: @theme must map --color-progress-track: var(--progress-track)",
  );
}
totalChecks++;
if (!/--color-progress-track-border\s*:\s*var\(\s*--progress-track-border\s*\)\s*;/.test(cssText)) {
  failures.push(
    "[theme-mapping] FAIL: @theme must map --color-progress-track-border: var(--progress-track-border)",
  );
}

for (const theme of themes) {
  const baseBgRaw = resolveToken(theme.tokens, "--bg");
  const baseBg = parseColor(baseBgRaw);
  if (!baseBg || baseBg.a < 1) {
    failures.push(`[${theme.name}] --bg (${baseBgRaw}) must resolve to an opaque color`);
    continue;
  }

  const runPairs = (pairs, minRatio, kind) => {
    for (const [fgToken, bgToken] of pairs) {
      const fgRaw = resolveToken(theme.tokens, fgToken);
      const bgRaw = resolveToken(theme.tokens, bgToken);
      const fgParsed = parseColor(fgRaw);
      const bgParsed = parseColor(bgRaw);

      if (!fgParsed || !bgParsed) {
        failures.push(
          `[${theme.name}] Unable to parse ${kind} pair ${fgToken} (${fgRaw}) on ${bgToken} (${bgRaw})`,
        );
        continue;
      }

      const effectiveBg = bgParsed.a < 1 ? compositeOver(bgParsed, baseBg) : bgParsed;
      const effectiveFg = fgParsed.a < 1 ? compositeOver(fgParsed, effectiveBg) : fgParsed;
      const ratio = contrastRatio(effectiveFg, effectiveBg);
      totalChecks++;

      if (ratio < minRatio) {
        failures.push(
          `[${theme.name}] ${kind} FAIL: ${fgToken} (${fgRaw} -> ${formatRgb(effectiveFg)}) on ${bgToken} (${bgRaw} -> ${formatRgb(effectiveBg)}) = ${ratio.toFixed(2)}:1 (required >= ${minRatio.toFixed(1)}:1)`,
        );
      }
    }
  };

  runPairs(textPairs, TEXT_MIN_RATIO, "text");
  runPairs(metricPairs, TEXT_MIN_RATIO, "metric");
  if (themeExtraTextPairs[theme.name]) {
    runPairs(themeExtraTextPairs[theme.name], TEXT_MIN_RATIO, "text");
  }
  runPairs(uiControlPairs, UI_MIN_RATIO, "ui-control");

  // Verify Apple light muted/secondary tokens on composited dialog glass surfaces
  // (rgba(252, 252, 255, 0.8) over bg-black/30 on --bg, plus nested --muted and bg-surface/60)
  if (theme.name === LIGHT_APPLE_THEME_NAME) {
    const dialogBlock = blocks.get(LIGHT_APPLE_DIALOG_SELECTOR);
    const dialogRaw = dialogBlock?.background ?? dialogBlock?.["background-color"] ?? null;
    const dialogGlass = parseColor(dialogRaw);
    const mutedRaw = resolveToken(theme.tokens, "--muted");
    const mutedParsed = parseColor(mutedRaw);
    const surfaceRaw = resolveToken(theme.tokens, "--surface");
    const surfaceParsed = parseColor(surfaceRaw);

    if (!dialogGlass || !mutedParsed || !surfaceParsed) {
      failures.push(
        `[${theme.name}] Unable to parse Apple light dialog surfaces (dialog=${dialogRaw}, --muted=${mutedRaw}, --surface=${surfaceRaw})`,
      );
    } else {
      const scrimBg = compositeOver({ r: 0, g: 0, b: 0, a: 0.3 }, baseBg);
      const dialogBg =
        dialogGlass.a < 1 ? compositeOver(dialogGlass, scrimBg) : dialogGlass;
      const dialogMutedBg =
        mutedParsed.a < 1 ? compositeOver(mutedParsed, dialogBg) : mutedParsed;
      const dialogSurface60Bg = compositeOver({ ...surfaceParsed, a: 0.6 }, dialogBg);

      const compositedSurfaces = [
        { label: "apple-dialog-glass (over bg-black/30)", bg: dialogBg },
        { label: "apple-dialog-glass + --muted", bg: dialogMutedBg },
        { label: "apple-dialog-glass + bg-surface/60", bg: dialogSurface60Bg },
      ];

      for (const fgToken of ["--muted-fg", "--text-secondary"]) {
        const fgRaw = resolveToken(theme.tokens, fgToken);
        const fgParsed = parseColor(fgRaw);
        if (!fgParsed) {
          failures.push(`[${theme.name}] Unable to parse ${fgToken} (${fgRaw}) for dialog glass check`);
          continue;
        }
        for (const surf of compositedSurfaces) {
          const effectiveFg = fgParsed.a < 1 ? compositeOver(fgParsed, surf.bg) : fgParsed;
          const ratio = contrastRatio(effectiveFg, surf.bg);
          totalChecks++;
          if (ratio < TEXT_MIN_RATIO) {
            failures.push(
              `[${theme.name}] dialog-glass FAIL: ${fgToken} (${fgRaw} -> ${formatRgb(effectiveFg)}) on ${surf.label} (${formatRgb(surf.bg)}) = ${ratio.toFixed(2)}:1 (required >= ${TEXT_MIN_RATIO.toFixed(1)}:1)`,
            );
          }
        }
      }
    }
  }

  let darkAppleZebraBg = null;
  if (theme.name === DARK_APPLE_THEME_NAME) {
    const zebraBlock = blocks.get(DARK_APPLE_ZEBRA_SELECTOR);
    const zebraRaw = zebraBlock?.["background-color"] ?? null;
    const zebraTint = parseColor(zebraRaw);
    const cardRaw = resolveToken(theme.tokens, "--card");
    const cardParsed = parseColor(cardRaw);
    if (!zebraTint || !cardParsed) {
      failures.push(
        `[${theme.name}] Unable to parse dark Apple zebra row tint (${zebraRaw}) over --card (${cardRaw})`,
      );
    } else {
      const effectiveCard = cardParsed.a < 1 ? compositeOver(cardParsed, baseBg) : cardParsed;
      darkAppleZebraBg = zebraTint.a < 1 ? compositeOver(zebraTint, effectiveCard) : zebraTint;
    }
  }

  for (const check of tintedBadgeChecks) {
    const fgRaw = resolveToken(theme.tokens, check.fgToken);
    const tintRaw = resolveToken(theme.tokens, check.tintToken);
    const fgParsed = parseColor(fgRaw);
    const tintParsed = parseColor(tintRaw);
    if (!fgParsed || !tintParsed) {
      failures.push(
        `[${theme.name}] Unable to parse tinted badge pair ${check.fgToken} (${fgRaw}) on ${check.tintToken}/${Math.round(check.alpha * 100)} (${tintRaw})`,
      );
      continue;
    }
    const surfaceEntries = check.surfaces.map((surfaceToken) => ({
      label: surfaceToken,
      raw: resolveToken(theme.tokens, surfaceToken),
      parsed: parseColor(resolveToken(theme.tokens, surfaceToken)),
    }));
    if (darkAppleZebraBg) {
      surfaceEntries.push({
        label: "dark-apple-zebra-row",
        raw: formatRgb(darkAppleZebraBg),
        parsed: darkAppleZebraBg,
      });
    }
    for (const surf of surfaceEntries) {
      if (!surf.parsed) {
        failures.push(`[${theme.name}] Unable to parse surface ${surf.label} (${surf.raw})`);
        continue;
      }
      const effectiveSurface = surf.parsed.a < 1 ? compositeOver(surf.parsed, baseBg) : surf.parsed;
      const tintedBg = compositeOver({ ...tintParsed, a: check.alpha }, effectiveSurface);
      const effectiveFg = fgParsed.a < 1 ? compositeOver(fgParsed, tintedBg) : fgParsed;
      const ratio = contrastRatio(effectiveFg, tintedBg);
      totalChecks++;
      if (ratio < TEXT_MIN_RATIO) {
        failures.push(
          `[${theme.name}] tinted-badge FAIL: ${check.fgToken} (${fgRaw}) on ${check.tintToken}/${Math.round(check.alpha * 100)} over ${surf.label} (${formatRgb(tintedBg)}) = ${ratio.toFixed(2)}:1 (required >= ${TEXT_MIN_RATIO.toFixed(1)}:1)`,
        );
      }
    }
  }

  // Verify Apple LiquidGlass [data-slot="switch"] unchecked & checked tracks meet WCAG 1.4.11 (>= 3.0:1)
  // against --card, --surface, and the #ffffff switch thumb.
  if (theme.name === LIGHT_APPLE_THEME_NAME || theme.name === DARK_APPLE_THEME_NAME) {
    const switchChecks =
      theme.name === LIGHT_APPLE_THEME_NAME
        ? [
            { label: "apple-switch-unchecked", selector: LIGHT_APPLE_SWITCH_UNCHECKED_SELECTOR },
            { label: "apple-switch-checked", selector: LIGHT_APPLE_SWITCH_CHECKED_SELECTOR },
          ]
        : [
            { label: "apple-switch-unchecked", selector: DARK_APPLE_SWITCH_UNCHECKED_SELECTOR },
            { label: "apple-switch-checked", selector: DARK_APPLE_SWITCH_CHECKED_SELECTOR },
          ];
    const thumbRgb = parseColor("#ffffff");
    for (const sw of switchChecks) {
      const swBlock = blocks.get(sw.selector);
      const swRaw = swBlock?.["background-color"] ?? swBlock?.background ?? null;
      const swParsed = parseColor(swRaw);
      if (!swParsed) {
        failures.push(
          `[${theme.name}] Unable to parse ${sw.label} (${sw.selector} background-color=${swRaw})`,
        );
        continue;
      }
      for (const surfaceToken of ["--card", "--surface"]) {
        const surfRaw = resolveToken(theme.tokens, surfaceToken);
        const surfParsed = parseColor(surfRaw);
        if (!surfParsed) {
          failures.push(
            `[${theme.name}] Unable to parse ${surfaceToken} (${surfRaw}) for ${sw.label}`,
          );
          continue;
        }
        const effectiveSurf = surfParsed.a < 1 ? compositeOver(surfParsed, baseBg) : surfParsed;
        const effectiveTrack = swParsed.a < 1 ? compositeOver(swParsed, effectiveSurf) : swParsed;
        const trackVsSurf = contrastRatio(effectiveTrack, effectiveSurf);
        totalChecks++;
        if (trackVsSurf < UI_MIN_RATIO) {
          failures.push(
            `[${theme.name}] ui-control FAIL: ${sw.label} (${swRaw} -> ${formatRgb(effectiveTrack)}) on ${surfaceToken} (${surfRaw} -> ${formatRgb(effectiveSurf)}) = ${trackVsSurf.toFixed(2)}:1 (required >= ${UI_MIN_RATIO.toFixed(1)}:1)`,
          );
        }
        const thumbVsTrack = contrastRatio(thumbRgb, effectiveTrack);
        totalChecks++;
        if (thumbVsTrack < UI_MIN_RATIO) {
          failures.push(
            `[${theme.name}] ui-control FAIL: switch-thumb (#ffffff) on ${sw.label} (${formatRgb(effectiveTrack)} over ${surfaceToken}) = ${thumbVsTrack.toFixed(2)}:1 (required >= ${UI_MIN_RATIO.toFixed(1)}:1)`,
          );
        }
      }
    }
  }

  // Verify rainbow CTA gradient stops maintain >= 4.5:1 with #ffffff text
  const gradRaw = resolveToken(theme.tokens, "--rainbow-cta-grad");
  if (gradRaw) {
    const white = parseColor("#ffffff");
    const stops = [...gradRaw.matchAll(/#[0-9a-fA-F]{3,6}/g)].map((m) => m[0]);
    for (const stop of stops) {
      const stopRgb = parseColor(stop);
      if (!stopRgb) continue;
      const ratio = contrastRatio(white, stopRgb);
      totalChecks++;
      if (ratio < TEXT_MIN_RATIO) {
        failures.push(
          `[${theme.name}] rainbow-cta-grad FAIL: #ffffff on stop ${stop} = ${ratio.toFixed(2)}:1 (required >= ${TEXT_MIN_RATIO.toFixed(1)}:1)`,
        );
      }
    }
  }

  // Verify every stop of --metric-*-gradient meets >= 3.0:1 against --progress-track and --card
  const metricGradientTokens = [
    "--metric-cpu-gradient",
    "--metric-ram-gradient",
    "--metric-disk-gradient",
    "--metric-traffic-gradient",
  ];
  const trackRaw = resolveToken(theme.tokens, "--progress-track");
  const trackParsed = parseColor(trackRaw);
  const cardRawForGrad = resolveToken(theme.tokens, "--card");
  const cardParsedForGrad = parseColor(cardRawForGrad);
  for (const gradToken of metricGradientTokens) {
    const metricGradRaw = resolveToken(theme.tokens, gradToken);
    if (!metricGradRaw) continue;
    if (!trackParsed || !cardParsedForGrad) {
      failures.push(
        `[${theme.name}] Unable to parse --progress-track (${trackRaw}) or --card (${cardRawForGrad}) for ${gradToken}`,
      );
      continue;
    }
    const effectiveTrack =
      trackParsed.a < 1 ? compositeOver(trackParsed, baseBg) : trackParsed;
    const effectiveCard =
      cardParsedForGrad.a < 1 ? compositeOver(cardParsedForGrad, baseBg) : cardParsedForGrad;
    const stops = [...metricGradRaw.matchAll(/#[0-9a-fA-F]{3,6}/g)].map((m) => m[0]);
    if (stops.length === 0) {
      failures.push(`[${theme.name}] No hex color stops found in ${gradToken} (${metricGradRaw})`);
      continue;
    }
    for (const stop of stops) {
      const stopRgb = parseColor(stop);
      if (!stopRgb) continue;
      for (const [surfaceLabel, surfaceRgb] of [
        ["--progress-track", effectiveTrack],
        ["--card", effectiveCard],
      ]) {
        const ratio = contrastRatio(stopRgb, surfaceRgb);
        totalChecks++;
        if (ratio < UI_MIN_RATIO) {
          failures.push(
            `[${theme.name}] metric-gradient FAIL: ${gradToken} stop ${stop} on ${surfaceLabel} (${formatRgb(surfaceRgb)}) = ${ratio.toFixed(2)}:1 (required >= ${UI_MIN_RATIO.toFixed(1)}:1)`,
          );
        }
      }
    }
  }

  // Verify solid meter fill tokens meet >= 3.0:1 against --progress-track across all themes
  const solidMeterFillTokens = [
    "--metric-net-in",
    "--metric-net-out",
    "--metric-conns",
    "--primary",
    "--success",
  ];
  if (!trackParsed) {
    failures.push(`[${theme.name}] Unable to parse --progress-track (${trackRaw}) for solid meter fills`);
  } else {
    const effectiveTrack =
      trackParsed.a < 1 ? compositeOver(trackParsed, baseBg) : trackParsed;
    for (const fillToken of solidMeterFillTokens) {
      const fillRaw = resolveToken(theme.tokens, fillToken);
      const fillParsed = parseColor(fillRaw);
      if (!fillParsed) {
        failures.push(`[${theme.name}] Unable to parse solid meter fill ${fillToken} (${fillRaw})`);
        continue;
      }
      const effectiveFill =
        fillParsed.a < 1 ? compositeOver(fillParsed, effectiveTrack) : fillParsed;
      const ratio = contrastRatio(effectiveFill, effectiveTrack);
      totalChecks++;
      if (ratio < UI_MIN_RATIO) {
        failures.push(
          `[${theme.name}] meter-fill FAIL: ${fillToken} (${fillRaw} -> ${formatRgb(effectiveFill)}) on --progress-track (${formatRgb(effectiveTrack)}) = ${ratio.toFixed(2)}:1 (required >= ${UI_MIN_RATIO.toFixed(1)}:1)`,
        );
      }
    }
  }
}

// Forbid opacity-reduced text-muted-foreground/<opacity> modifiers across web/src/
const MUTED_OPACITY_RE = /\btext-muted-foreground\/(?:[0-9]{1,3}|\[[^\]]+\])/g;
// Forbid standalone utility opacity classes (opacity-50..95 or fractional opacity-[...]) on text-bearing elements.
// Variant-prefixed modifiers (disabled:opacity-*, data-[disabled]:opacity-*, hover:opacity-*, etc.) are excluded by the negative lookbehind.
const STANDALONE_OPACITY_RE =
  /(?<![:\w-])opacity-(?:50|55|60|65|70|75|80|85|90|95|\[(?:0?\.\d+)\])(?![\w/-])/g;
const SVG_PRIMITIVE_TAGS = new Set([
  "svg",
  "path",
  "circle",
  "rect",
  "line",
  "polyline",
  "polygon",
  "ellipse",
  "g",
  "defs",
  "use",
]);
// Forbid pairing solid bg-error or bg-destructive with text-white (use text-on-error / text-destructive-foreground)
const ERROR_BG_CLASS_RE = /(?<![\w-])(?:bg-error|bg-destructive)(?![\w/-])/;
const TEXT_WHITE_CLASS_RE = /(?<![\w-])text-white(?![\w/-])/;
const CONTROL_BORDER_OVERRIDE_TAG_RE = /<(SearchInput|SelectTrigger)\b[^>]*>/g;
const FORBIDDEN_CONTROL_BORDER_RE = /(?<![:\w-])border-(?:transparent|border)(?![\w/-])/;
const PROGRESS_OPEN_TAG_START_RE = /<Progress\b/g;
const FORBIDDEN_PROGRESS_TRACK_BG_RE =
  /(?<![:\w-])bg-(?:surface-container|surface-dim|surface|muted|card|background|popover|accent|secondary)(?![\w/-])/;

function extractOpeningTag(content, tagStart) {
  let braceDepth = 0;
  let quote = null;
  for (let i = tagStart + 1; i < content.length; i++) {
    const ch = content[i];
    if (quote) {
      if (ch === "\\" && i + 1 < content.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "{") {
      braceDepth++;
    } else if (ch === "}" && braceDepth > 0) {
      braceDepth--;
    } else if (ch === ">" && braceDepth === 0 && content[i - 1] !== "=") {
      return content.slice(tagStart, i + 1);
    }
  }
  return content.slice(tagStart, Math.min(content.length, tagStart + 600));
}
const CLASS_LIST_RE =
  /className\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*`([^`]*)`\s*\})|`([^`]*)`|(?:^|[^\w])"([^"\r\n]*)"|(?:^|[^\w])'([^'\r\n]*)'/gm;
const SOURCE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".css", ".html"]);

function isExemptOpacityElement(content, matchIndex, classList) {
  // Exempt decorative pointer-events-none overlays and opacity-0/hover transition pairs
  if (/\bpointer-events-none\b/.test(classList)) return true;
  if (
    /\btransition-opacity\b/.test(classList) &&
    /(?:^|[\s:])opacity-0(?![\w/-])|(?:hover|focus|focus-visible|group-hover):opacity-100(?![\w/-])/.test(
      classList,
    )
  ) {
    return true;
  }

  // Locate enclosing JSX opening tag around matchIndex
  const lookbackStart = Math.max(0, matchIndex - 800);
  const before = content.slice(lookbackStart, matchIndex);
  const openTagOffset = before.lastIndexOf("<");
  if (openTagOffset === -1) return false;

  const tagStart = lookbackStart + openTagOffset;
  const tagNameMatch = content.slice(tagStart).match(/^<([A-Za-z][A-Za-z0-9_.-]*)\b/);
  if (!tagNameMatch) return false;
  const tagName = tagNameMatch[1];

  // Scan forward to end of opening tag (ignoring => arrow functions)
  const lookaheadEnd = Math.min(content.length, matchIndex + 400);
  let tagEnd = lookaheadEnd;
  let braceDepth = 0;
  for (let i = tagStart + 1; i < lookaheadEnd; i++) {
    const ch = content[i];
    if (ch === "{") braceDepth++;
    else if (ch === "}" && braceDepth > 0) braceDepth--;
    else if (ch === ">" && braceDepth === 0 && content[i - 1] !== "=") {
      tagEnd = i + 1;
      break;
    }
  }
  const openingTag = content.slice(tagStart, tagEnd);

  // Exempt SVG primitives and decorative aria-hidden elements
  if (SVG_PRIMITIVE_TAGS.has(tagName)) return true;
  if (/aria-hidden\s*=\s*(?:"true"|'true'|\{\s*true\s*\})/.test(openingTag)) return true;

  // Exempt self-closing decorative icon components (e.g. <Search className="size-4 opacity-60" />)
  if (/^[A-Z]/.test(tagName) && /\/\s*>$/.test(openingTag)) return true;

  return false;
}

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (SOURCE_EXTS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

const sourceFiles = walkFiles(srcDir);
for (const filePath of sourceFiles) {
  const relPath = path.relative(path.resolve(__dirname, ".."), filePath);
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);
  totalChecks++;
  for (let idx = 0; idx < lines.length; idx++) {
    for (const match of lines[idx].matchAll(MUTED_OPACITY_RE)) {
      failures.push(
        `[muted-opacity] FAIL: ${relPath}:${idx + 1} uses forbidden opacity modifier "${match[0]}" (use full-opacity text-muted-foreground or text-text-muted)`,
      );
    }
  }
  if (path.extname(filePath) !== ".css") {
    totalChecks++;
    const reportedErrorBadgeLines = new Set();
    const reportedTextOpacityLines = new Set();
    const isReactBits = relPath.replace(/\\/g, "/").startsWith("src/components/ui/react-bits/");
    const isTestFile = /\.test\.[tj]sx?$/.test(relPath);
    for (const match of content.matchAll(CLASS_LIST_RE)) {
      const classList = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[6] ?? "";
      if (ERROR_BG_CLASS_RE.test(classList) && TEXT_WHITE_CLASS_RE.test(classList)) {
        const lineNum = content.slice(0, match.index).split(/\r?\n/).length;
        if (!reportedErrorBadgeLines.has(lineNum)) {
          reportedErrorBadgeLines.add(lineNum);
          failures.push(
            `[error-badge-ink] FAIL: ${relPath}:${lineNum} pairs bg-error/bg-destructive with text-white (use text-on-error or text-destructive-foreground)`,
          );
        }
      }
      if (!isReactBits && !isTestFile) {
        for (const opMatch of classList.matchAll(STANDALONE_OPACITY_RE)) {
          if (isExemptOpacityElement(content, match.index, classList)) continue;
          const lineNum = content.slice(0, match.index).split(/\r?\n/).length;
          if (!reportedTextOpacityLines.has(lineNum)) {
            reportedTextOpacityLines.add(lineNum);
            failures.push(
              `[text-opacity] FAIL: ${relPath}:${lineNum} uses standalone opacity class "${opMatch[0]}" on a text-bearing element (use full-opacity semantic tokens or typography hierarchy instead)`,
            );
          }
        }
      }
    }
    if (!isTestFile) {
      totalChecks++;
      for (const tagMatch of content.matchAll(CONTROL_BORDER_OVERRIDE_TAG_RE)) {
        const tagText = tagMatch[0];
        const componentName = tagMatch[1];
        const badBorder = tagText.match(FORBIDDEN_CONTROL_BORDER_RE);
        if (badBorder) {
          const lineNum = content.slice(0, tagMatch.index).split(/\r?\n/).length;
          failures.push(
            `[control-border] FAIL: ${relPath}:${lineNum} overrides <${componentName}> border with "${badBorder[0]}" (inherit border-input for WCAG 2.2 SC 1.4.11 >= 3:1 contrast)`,
          );
        }
      }
      totalChecks++;
      for (const progMatch of content.matchAll(PROGRESS_OPEN_TAG_START_RE)) {
        const tagText = extractOpeningTag(content, progMatch.index);
        const badTrackBg = tagText.match(FORBIDDEN_PROGRESS_TRACK_BG_RE);
        if (badTrackBg) {
          const lineNum = content.slice(0, progMatch.index).split(/\r?\n/).length;
          failures.push(
            `[progress-track] FAIL: ${relPath}:${lineNum} overrides <Progress> track background with "${badTrackBg[0]}" (inherit bg-progress-track for WCAG 2.2 SC 1.4.11 >= 3:1 contrast)`,
          );
        }
      }
    }
  }
}

if (failures.length > 0) {
  console.error(`[check-contrast] FAILED (${failures.length} of ${totalChecks} checks below WCAG 2.2 AA):`);
  for (const line of failures) {
    console.error(`  - ${line}`);
  }
  process.exit(1);
}

console.log(
  `[check-contrast] PASS: ${totalChecks} contrast & opacity checks across ${themes.length} themes and ${sourceFiles.length} source files meet WCAG 2.2 AA (text >= ${TEXT_MIN_RATIO}:1, UI controls >= ${UI_MIN_RATIO}:1).`,
);
