import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { transform } from "esbuild";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(__dirname, "..");
const webDir = path.resolve(webSrcDir, "..");

type SlidingNumberProps = {
  value: number;
  padStart?: boolean;
  decimalSeparator?: string;
  decimalPlaces?: number;
};

let cachedSlidingNumber: ComponentType<SlidingNumberProps> | null = null;

async function loadSlidingNumber(): Promise<ComponentType<SlidingNumberProps>> {
  if (cachedSlidingNumber) return cachedSlidingNumber;

  const sourcePath = path.join(webSrcDir, "components/ui/sliding-number.tsx");
  const source = fs.readFileSync(sourcePath, "utf8");
  const { code } = await transform(source, {
    loader: "tsx",
    jsx: "automatic",
    format: "esm",
    target: "es2022",
  });

  const rewritten = code
    .replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve("react/jsx-runtime")))
    .replaceAll("'react/jsx-runtime'", JSON.stringify(import.meta.resolve("react/jsx-runtime")))
    .replaceAll('"react"', JSON.stringify(import.meta.resolve("react")))
    .replaceAll("'react'", JSON.stringify(import.meta.resolve("react")))
    .replaceAll('"motion/react"', JSON.stringify(import.meta.resolve("motion/react")))
    .replaceAll("'motion/react'", JSON.stringify(import.meta.resolve("motion/react")));

  const dataUrl = `data:text/javascript;base64,${Buffer.from(rewritten, "utf8").toString("base64")}`;
  const mod = (await import(dataUrl)) as { SlidingNumber: ComponentType<SlidingNumberProps> };
  cachedSlidingNumber = mod.SlidingNumber;
  return mod.SlidingNumber;
}

/**
 * Extracts the visible active digit (transform: translateY(0%) or translateY(0px) / none)
 * from each Digit column rendered by SlidingNumber.
 */
function extractDisplayedDigits(html: string): string[] {
  const columns = html.split('<div class="relative inline-block w-[1ch]').slice(1);
  return columns.map((col) => {
    // Active digit has y = "0%" -> motion renders translateY(0%) or transform:none
    const spans = Array.from(
      col.matchAll(/<span[^>]*style="([^"]*)"[^>]*>(\d)<\/span>/g),
    );
    const active = spans.find(
      ([, style]) =>
        style.includes("translateY(0%)") ||
        style.includes("translateY(0)") ||
        style.includes("transform:none"),
    );
    assert.ok(active, `Expected an active digit at 0% in column: ${col}`);
    return active[2];
  });
}

test("SlidingNumber renders positive integers and positions digits with percentage transforms", async () => {
  const SlidingNumber = await loadSlidingNumber();

  const html0 = renderToStaticMarkup(createElement(SlidingNumber, { value: 0 }));
  assert.deepEqual(extractDisplayedDigits(html0), ["0"]);
  assert.match(html0, /translateY\(100%\)/);
  assert.match(html0, /translateY\(-100%\)/);

  const html42 = renderToStaticMarkup(createElement(SlidingNumber, { value: 42 }));
  assert.deepEqual(extractDisplayedDigits(html42), ["4", "2"]);
  assert.ok(!html42.includes(">-<"), "Positive number must not render a negative sign");
});

test("SlidingNumber renders negative sign and absolute digit columns", async () => {
  const SlidingNumber = await loadSlidingNumber();

  const htmlNeg = renderToStaticMarkup(createElement(SlidingNumber, { value: -7 }));
  assert.match(htmlNeg, /^<div class="flex items-center">-<div /);
  assert.deepEqual(extractDisplayedDigits(htmlNeg), ["7"]);

  const htmlNegDecimal = renderToStaticMarkup(
    createElement(SlidingNumber, { value: -12.3, decimalPlaces: 1 }),
  );
  assert.match(htmlNegDecimal, /^<div class="flex items-center">-<div /);
  assert.deepEqual(extractDisplayedDigits(htmlNegDecimal), ["1", "2", "3"]);
  assert.ok(htmlNegDecimal.includes("<span>.</span>"));
});

test("SlidingNumber supports padStart for single-digit integers", async () => {
  const SlidingNumber = await loadSlidingNumber();

  const paddedSingle = renderToStaticMarkup(
    createElement(SlidingNumber, { value: 5, padStart: true }),
  );
  assert.deepEqual(extractDisplayedDigits(paddedSingle), ["0", "5"]);

  const paddedDouble = renderToStaticMarkup(
    createElement(SlidingNumber, { value: 12, padStart: true }),
  );
  assert.deepEqual(extractDisplayedDigits(paddedDouble), ["1", "2"]);
});

test("SlidingNumber formats fixed decimalPlaces and custom decimalSeparator", async () => {
  const SlidingNumber = await loadSlidingNumber();

  const fixedOne = renderToStaticMarkup(
    createElement(SlidingNumber, { value: 5, decimalPlaces: 1 }),
  );
  assert.deepEqual(extractDisplayedDigits(fixedOne), ["5", "0"]);
  assert.ok(fixedOne.includes("<span>.</span>"));

  const fixedTwo = renderToStaticMarkup(
    createElement(SlidingNumber, {
      value: 181.5,
      decimalPlaces: 2,
      decimalSeparator: ",",
    }),
  );
  assert.deepEqual(extractDisplayedDigits(fixedTwo), ["1", "8", "1", "5", "0"]);
  assert.ok(fixedTwo.includes("<span>,</span>"));
});

test("SlidingNumber registers zero ResizeObserver instances during render", async () => {
  const SlidingNumber = await loadSlidingNumber();

  let resizeObserverCount = 0;
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: class SpyResizeObserver {
      constructor() {
        resizeObserverCount += 1;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });

  try {
    renderToStaticMarkup(createElement(SlidingNumber, { value: 12 }));
    renderToStaticMarkup(createElement(SlidingNumber, { value: 36.9, decimalPlaces: 1 }));
    renderToStaticMarkup(createElement(SlidingNumber, { value: 49.7, decimalPlaces: 1 }));
    renderToStaticMarkup(createElement(SlidingNumber, { value: 18180, decimalPlaces: 2 }));
    renderToStaticMarkup(createElement(SlidingNumber, { value: -4.5, padStart: true, decimalPlaces: 1 }));
    assert.equal(resizeObserverCount, 0, "SlidingNumber must not instantiate any ResizeObserver");
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, "ResizeObserver", prevDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  }
});

test("regression: SlidingNumber, OverviewView throughput, index.css, and package.json stay free of observer and remount overhead", () => {
  const slidingSrc = fs.readFileSync(
    path.join(webSrcDir, "components/ui/sliding-number.tsx"),
    "utf8",
  );
  const overviewSrc = fs.readFileSync(
    path.join(webSrcDir, "views/OverviewView.tsx"),
    "utf8",
  );
  const cssSrc = fs.readFileSync(path.join(webSrcDir, "index.css"), "utf8");
  const pkgJson = JSON.parse(
    fs.readFileSync(path.join(webDir, "package.json"), "utf8"),
  ) as { dependencies?: Record<string, string> };

  // SlidingNumber invariants
  assert.doesNotMatch(slidingSrc, /react-use-measure|useMeasure/);
  assert.doesNotMatch(slidingSrc, /\buseId\b|\blayoutId\b|\bmotionValue\b/);
  assert.match(slidingSrc, /useSpring\(valueRoundedToPlace,\s*TRANSITION\)/);
  assert.match(slidingSrc, /`\$\{memo \* 100\}%`/);
  assert.equal(
    (slidingSrc.match(/useReducedMotion\(\)/g) ?? []).length,
    1,
    "useReducedMotion() must be hoisted once into SlidingNumber",
  );

  // OverviewView throughput invariants
  assert.doesNotMatch(overviewSrc, /key=\{metrics\.totalInBps\}/);
  assert.doesNotMatch(overviewSrc, /key=\{metrics\.totalOutBps\}/);
  assert.doesNotMatch(overviewSrc, /animate-value-tick/);
  assert.match(overviewSrc, /typeof el\.animate === "function"/);
  assert.match(overviewSrc, /useReducedMotion\(\)/);

  // index.css and package.json cleanup
  assert.doesNotMatch(cssSrc, /beacon-value-tick|animate-value-tick/);
  assert.equal(
    pkgJson.dependencies?.["react-use-measure"],
    undefined,
    "react-use-measure must be removed from web/package.json",
  );
});
