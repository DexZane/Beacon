import assert from "node:assert/strict";
import test from "node:test";
import {
  COLOR_PALETTES,
  DEFAULT_COLOR_PALETTE,
  getColorPaletteMeta,
  isValidColorPalette,
  loadSavedColorPalette,
} from "./colorPalette.ts";

test("colorPalette validation and metadata helpers", () => {
  assert.equal(isValidColorPalette("rainbow"), true);
  assert.equal(isValidColorPalette("unknown"), false);
  assert.equal(isValidColorPalette(null), false);

  const meta = getColorPaletteMeta("rainbow");
  assert.equal(meta.id, DEFAULT_COLOR_PALETTE);
  assert.equal(meta.swatches.length, 6);
  assert.equal(COLOR_PALETTES.length, 1);
  assert.equal(loadSavedColorPalette(), "rainbow");
});
