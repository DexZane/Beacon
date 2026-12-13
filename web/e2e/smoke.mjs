#!/usr/bin/env node
/**
 * Beacon SPA build & bundle smoke test (zero external browser dependencies).
 * Verifies:
 *  1. web/dist/index.html exists and mounts #root.
 *  2. Every referenced script / stylesheet asset in dist/index.html exists and is non-empty.
 *  3. Core vendor/app chunks contain no empty outputs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, "..", "dist");
const indexPath = path.join(distDir, "index.html");

function fail(msg) {
  console.error(`[e2e-smoke] FAIL: ${msg}`);
  process.exit(1);
}

if (!fs.existsSync(indexPath)) {
  fail(`Missing build output: ${indexPath} (run "npm run build" first)`);
}

const html = fs.readFileSync(indexPath, "utf8");
if (!html.includes('id="root"')) {
  fail('dist/index.html does not contain id="root" mount element');
}

const assetRefs = new Set();
for (const m of html.matchAll(/(?:src|href)="(\/[^"?#]+)"/g)) {
  assetRefs.add(m[1]);
}

if (assetRefs.size === 0) {
  fail("dist/index.html references zero local assets");
}

let jsCount = 0;
let cssCount = 0;
for (const ref of assetRefs) {
  const fullPath = path.join(distDir, ref.replace(/^\//, ""));
  if (!fs.existsSync(fullPath)) {
    fail(`Referenced asset missing on disk: ${ref}`);
  }
  const stat = fs.statSync(fullPath);
  if (stat.size === 0) {
    fail(`Referenced asset is empty (0 bytes): ${ref}`);
  }
  if (ref.endsWith(".js")) jsCount++;
  if (ref.endsWith(".css")) cssCount++;
}

if (jsCount === 0) fail("No JavaScript entry bundle referenced in dist/index.html");
if (cssCount === 0) fail("No CSS stylesheet bundle referenced in dist/index.html");

const assetsDir = path.join(distDir, "assets");
if (!fs.existsSync(assetsDir)) {
  fail("dist/assets directory is missing");
}
const assetFiles = fs.readdirSync(assetsDir);
let cssBundleText = "";
for (const f of assetFiles) {
  const full = path.join(assetsDir, f);
  const st = fs.statSync(full);
  if (st.isFile() && st.size === 0) {
    fail(`Empty asset chunk detected: assets/${f}`);
  }
  if (f.endsWith(".css")) {
    cssBundleText += fs.readFileSync(full, "utf8");
  }
}

for (const [label, pattern] of [
  ["data-design=apple", /data-design=["']?apple["']?/],
  ["data-palette=rainbow", /data-palette=["']?rainbow["']?/],
  ["data-font=allo", /data-font=["']?allo["']?/],
  ["--metric-cpu", /--metric-cpu/],
  ["Times New Roman", /Times New Roman/],
  [".font-mono-num", /\.font-mono-num\b/],
  [".beacon-scroll", /\.beacon-scroll\b/],
  ["JetBrains Mono", /JetBrains Mono/],
]) {
  if (!pattern.test(cssBundleText)) {
    fail(`Compiled CSS bundle is missing expected design token: ${label}`);
  }
}

if (!html.includes('id="beacon-pwa-splash"')) {
  fail('dist/index.html does not contain id="beacon-pwa-splash" standalone launch shell');
}

for (const splashAsset of ["splash.mp4", "splash-poster.jpg"]) {
  const splashPath = path.join(distDir, splashAsset);
  if (!fs.existsSync(splashPath) || fs.statSync(splashPath).size === 0) {
    fail(`Missing or empty launch splash media asset in dist: ${splashAsset}`);
  }
}

const fontsDir = path.join(distDir, "fonts");
const fontFiles = fs.existsSync(fontsDir) ? fs.readdirSync(fontsDir) : [];
const hasAlloFont =
  assetFiles.some((f) => /AlloVariable.*\.woff2$/i.test(f)) ||
  fontFiles.some((f) => /AlloVariable.*\.woff2$/i.test(f) && fs.statSync(path.join(fontsDir, f)).size > 0);
if (!hasAlloFont) {
  fail("Compiled assets missing bundled AlloVariable*.woff2 webfont in dist/assets or dist/fonts");
}

const lazyChunks = assetFiles.filter((f) => f.endsWith(".js") && !f.startsWith("vendor-") && !f.startsWith("index-"));
if (lazyChunks.length < 4) {
  fail(`Expected lazy-loaded route chunks (>=4), found ${lazyChunks.length}`);
}

console.log(
  `[e2e-smoke] PASS: dist/index.html verified (${jsCount} JS entry, ${cssCount} CSS entry, ${lazyChunks.length} lazy chunks, ${assetFiles.length} total assets, 2 palettes + AlloVariable font + video launch splash + LiquidGlass CSS tokens OK).`,
);
