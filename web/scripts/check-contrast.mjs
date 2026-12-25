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
            for (const m of body.matchAll(/(--[a-zA-Z0-9_-]+|background-color)\s*:\s*([^;]+);/g)) {
              props[m[1].trim()] = m[2].trim();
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
];

// Normal text pairs checked across all themes: WCAG 2.2 SC 1.4.3 (>= 4.5:1)
const textPairs = [
  ["--fg", "--bg"],
  ["--fg", "--card"],
  ["--fg", "--surface"],
  ["--fg", "--surface-container"],
  ["--muted-fg", "--bg"],
  ["--muted-fg", "--card"],
  ["--text-secondary", "--bg"],
  ["--text-secondary", "--card"],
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
const tintedBadgeChecks = tintedBadgeTokens.flatMap((token) =>
  tintedBadgeAlphas.map((alpha) => ({
    fgToken: token,
    tintToken: token,
    alpha,
    surfaces: tintedBadgeSurfaces,
  })),
);

const DARK_APPLE_THEME_NAME = 'apple-dark (html.dark[data-design="apple"])';
const DARK_APPLE_ZEBRA_SELECTOR =
  'html.dark[data-design="apple"] [data-slot="table-body"] [data-slot="table-row"]:nth-child(even)';

// Additional surface-container text pairs for recalibrated Rainbow and Apple themes
const themeExtraTextPairs = {
  'rainbow-light (html[data-palette="rainbow"])': [
    ["--text-muted", "--surface-container"],
    ["--success", "--surface-container"],
    ["--warning", "--surface-container"],
    ["--error", "--surface-container"],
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
};

// Non-text UI control / icon pairs: WCAG 2.2 SC 1.4.11 (>= 3.0:1)
const uiControlPairs = [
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
}

// Forbid opacity-reduced text-muted-foreground/<opacity> modifiers across web/src/
const MUTED_OPACITY_RE = /\btext-muted-foreground\/(?:[0-9]{1,3}|\[[^\]]+\])/g;
const SOURCE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".css", ".html"]);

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
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  totalChecks++;
  for (let idx = 0; idx < lines.length; idx++) {
    for (const match of lines[idx].matchAll(MUTED_OPACITY_RE)) {
      failures.push(
        `[muted-opacity] FAIL: ${relPath}:${idx + 1} uses forbidden opacity modifier "${match[0]}" (use full-opacity text-muted-foreground or text-text-muted)`,
      );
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
