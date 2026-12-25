import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(webSrcDir, relPath), "utf8");
}

test("regression: blur-fade.tsx is removed and no view imports BlurFade or wraps node cards in motion.div", () => {
  const blurFadePath = path.join(webSrcDir, "components/ui/blur-fade.tsx");
  assert.equal(
    fs.existsSync(blurFadePath),
    false,
    "web/src/components/ui/blur-fade.tsx must be deleted once all call sites stop importing it",
  );

  for (const relPath of [
    "components/MinimalPublicView.tsx",
    "views/ProbesView.tsx",
    "components/SpatialPublicView.tsx",
  ]) {
    const src = readSrc(relPath);
    assert.doesNotMatch(
      src,
      /blur-fade|BlurFade/,
      `${relPath} must not import or use BlurFade`,
    );
    assert.doesNotMatch(
      src,
      /\bmotion\.div\b/,
      `${relPath} must not wrap repeated node cards in motion.div`,
    );
    assert.doesNotMatch(
      src,
      /\buseInView\b|\bIntersectionObserver\b/,
      `${relPath} must not allocate per-card IntersectionObserver instances`,
    );
    assert.doesNotMatch(
      src,
      /\buseReducedMotion\b/,
      `${relPath} must rely on CSS prefers-reduced-motion instead of per-card matchMedia hooks`,
    );
    assert.doesNotMatch(
      src,
      /blur\s*\(/,
      `${relPath} must not animate CSS filter: blur(...) on repeated node cards`,
    );
    assert.match(
      src,
      /idx\s*<\s*12/,
      `${relPath} must cap .animate-beacon-enter to the initial visible batch (idx < 12)`,
    );
    assert.match(
      src,
      /animate-beacon-enter/,
      `${relPath} must apply .animate-beacon-enter to the initial visible batch`,
    );
    assert.match(
      src,
      /Math\.min\(idx\s*\*\s*\d+,\s*240\)/,
      `${relPath} must cap animationDelay at 240ms`,
    );
  }
});

test("regression: ProbesView stabilizes card keys to row.node_id and keeps cards mounted on probe switch", () => {
  const probesSrc = readSrc("views/ProbesView.tsx");

  assert.doesNotMatch(
    probesSrc,
    /key=\{\s*`\$\{activeProbe\.id\}-\$\{row\.node_id\}`\s*\}/,
    "ProbesView must not key matrix cards by activeProbe.id (causes full remount on probe switch)",
  );
  assert.match(
    probesSrc,
    /key=\{row\.node_id\}/,
    "ProbesView must key matrix cards by row.node_id so probe switches update cards in place",
  );
  assert.match(
    probesSrc,
    /matrixLoading\s*&&\s*matrixRows\.length\s*===\s*0/,
    "ProbesView must only replace the grid with LatticeLoader when matrixRows is empty so probe switches preserve DOM nodes",
  );
});

test("regression: SpatialPublicNodeCard preserves h-full wrapper sizing", () => {
  const spatialSrc = readSrc("components/SpatialPublicView.tsx");
  assert.match(
    spatialSrc,
    /className=\{`h-full\$\{animateEntrance \? " animate-beacon-enter" : ""\}`\}/,
    "SpatialPublicNodeCard must preserve h-full sizing on its card wrapper",
  );
});

test("regression: .animate-beacon-enter only animates opacity and transform and respects prefers-reduced-motion", () => {
  const css = readSrc("index.css");

  const keyframeMatch = css.match(/@keyframes\s+beacon-enter\s*\{[\s\S]*?\n\}/);
  assert.ok(keyframeMatch, "index.css must define @keyframes beacon-enter");
  assert.match(keyframeMatch[0], /\bopacity\b/);
  assert.match(keyframeMatch[0], /\btransform\b/);
  assert.doesNotMatch(
    keyframeMatch[0],
    /\bfilter\b/,
    "@keyframes beacon-enter must be compositor-only (no filter animations)",
  );

  const reducedMotionMatch = css.match(
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.animate-beacon-enter[\s\S]*?animation:\s*none\s*!important;/,
  );
  assert.ok(
    reducedMotionMatch,
    "index.css must disable .animate-beacon-enter under @media (prefers-reduced-motion: reduce)",
  );
});
