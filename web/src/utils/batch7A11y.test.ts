import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  captureFocusOpener,
  restoreFocusToOpener,
  shouldRestoreFocusToOpener,
  type DocumentFocusLike,
  type FocusElementLike,
} from "./dialogFocus.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(__dirname, "..");
const webDir = path.resolve(webSrcDir, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(webSrcDir, relPath), "utf8");
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

function makeFakeElement(connected = true): FocusElementLike & {
  focusedWith: Array<FocusOptions | undefined>;
} {
  const el = {
    isConnected: connected,
    focusedWith: [] as Array<FocusOptions | undefined>,
    focus(options?: FocusOptions) {
      el.focusedWith.push(options);
    },
  };
  return el;
}

test("dialogFocus: captureFocusOpener captures interactive elements and ignores body/documentElement", () => {
  const body = makeFakeElement(true);
  const html = makeFakeElement(true);
  const triggerBtn = makeFakeElement(true);

  assert.equal(
    captureFocusOpener({ activeElement: body, body, documentElement: html }),
    null,
  );
  assert.equal(
    captureFocusOpener({ activeElement: html, body, documentElement: html }),
    null,
  );
  assert.equal(
    captureFocusOpener({ activeElement: null, body, documentElement: html }),
    null,
  );
  assert.equal(
    captureFocusOpener({ activeElement: triggerBtn, body, documentElement: html }),
    triggerBtn as unknown as HTMLElement,
  );
});

test("dialogFocus: restoreFocusToOpener restores connected opener when focus dropped to body, and respects intentional focus moves", () => {
  const body = makeFakeElement(true);
  const html = makeFakeElement(true);
  const opener = makeFakeElement(true);
  const otherControl = makeFakeElement(true);

  // Focus dropped to body after modal unmount -> should restore
  const docBody: DocumentFocusLike = { activeElement: body, body, documentElement: html };
  assert.equal(shouldRestoreFocusToOpener(opener, { doc: docBody }), true);
  assert.equal(restoreFocusToOpener(opener, { doc: docBody }), true);
  assert.deepEqual(opener.focusedWith, [{ preventScroll: true }]);

  // Caller intentionally moved focus to another control -> do not steal focus
  const docOther: DocumentFocusLike = { activeElement: otherControl, body, documentElement: html };
  assert.equal(shouldRestoreFocusToOpener(opener, { doc: docOther }), false);
  assert.equal(restoreFocusToOpener(opener, { doc: docOther }), false);
  assert.equal(opener.focusedWith.length, 1);

  // Forced restore (during onCloseAutoFocus while focus is still inside closing dialog) -> restores
  assert.equal(shouldRestoreFocusToOpener(opener, { doc: docOther, force: true }), true);
  assert.equal(restoreFocusToOpener(opener, { doc: docOther, force: true }), true);
  assert.equal(opener.focusedWith.length, 2);

  // Disconnected opener -> safely skipped
  const detached = makeFakeElement(false);
  assert.equal(shouldRestoreFocusToOpener(detached, { doc: docBody }), false);
  assert.equal(restoreFocusToOpener(detached, { doc: docBody }), false);
  assert.equal(detached.focusedWith.length, 0);
});

test("regression: Dialog and AlertDialog restore focus on close and unmount while respecting event.defaultPrevented", () => {
  for (const relPath of ["components/ui/dialog.tsx", "components/ui/alert-dialog.tsx"]) {
    const src = readSrc(relPath);
    assert.match(src, /captureFocusOpener/, `${relPath} must capture focus opener on open`);
    assert.match(src, /restoreFocusToOpener/, `${relPath} must restore focus to opener`);
    assert.match(src, /onCloseAutoFocus/, `${relPath} must wire onCloseAutoFocus`);
    assert.match(
      src,
      /if\s*\(event\.defaultPrevented\)/,
      `${relPath} must respect caller event.defaultPrevented in onCloseAutoFocus`,
    );
    assert.match(
      src,
      /requestAnimationFrame/,
      `${relPath} must schedule safe focus restoration via requestAnimationFrame on close/unmount`,
    );
  }
});

test("regression: clear and remove buttons hand off keyboard focus before unmounting", () => {
  const searchInputSrc = readSrc("components/ui/search-input.tsx");
  assert.match(
    searchInputSrc,
    /inputRef\.current\?\.focus\(\)/,
    "SearchInput clear button must return focus to sibling input",
  );

  const fleetSrc = readSrc("views/FleetView.tsx");
  assert.match(
    fleetSrc,
    /searchInputRef\.current\?\.focus\(\)/,
    "FleetView filter reset must return focus to search input",
  );
  assert.match(
    fleetSrc,
    /selectAllCheckboxRef\.current\?\.isConnected/,
    "FleetView clear-selection must return focus to select-all checkbox (or search input fallback)",
  );

  const tagSelectSrc = readSrc("components/TagMultiSelect.tsx");
  assert.match(
    tagSelectSrc,
    /handleRemoveChip/,
    "TagMultiSelect chip remove must use focus handoff handler",
  );
  assert.match(
    tagSelectSrc,
    /handleClearAll/,
    "TagMultiSelect clear-all must use focus handoff handler",
  );
  assert.match(
    tagSelectSrc,
    /commandInputRef\.current\?\.isConnected/,
    "TagMultiSelect clear-all must return focus to CommandInput or trigger",
  );

  const groupTagsSrc = readSrc("components/node-edit/NodeGroupTagsSection.tsx");
  assert.match(
    groupTagsSrc,
    /handleRemoveCustomTag/,
    "NodeGroupTagsSection custom tag removal must use focus handoff handler",
  );
  assert.match(
    groupTagsSrc,
    /customTagInputRef\.current\?\.focus\(\)/,
    "NodeGroupTagsSection must fall back to custom tag input when last custom tag is removed",
  );
});

test("regression: BrandStyleCard and FleetBatchToolbar provide inline validation, BackupExportCard has live status, and zero window.confirm() calls remain", () => {
  const brandSrc = readSrc("components/BrandStyleCard.tsx");
  assert.match(brandSrc, /<form[\s\S]*?noValidate/, "BrandStyleCard form must use noValidate");
  assert.match(brandSrc, /<FormField/, "BrandStyleCard must use FormField for inline field errors");
  assert.doesNotMatch(
    brandSrc,
    /toast\.warning\(/,
    "BrandStyleCard must not rely on toast.warning for form validation",
  );
  assert.match(
    brandSrc,
    /scrollIntoView\(/,
    "BrandStyleCard must scroll to and focus the first invalid field on submit",
  );

  const fleetSrc = readSrc("views/FleetView.tsx");
  assert.match(
    fleetSrc,
    /setBatchResetDayError\(/,
    "FleetView must set inline batchResetDayError instead of toast-only warning",
  );
  assert.match(
    fleetSrc,
    /setBatchFormError\(/,
    "FleetView must set inline batchFormError instead of toast-only warning",
  );

  const batchToolbarSrc = readSrc("components/FleetBatchToolbar.tsx");
  assert.match(
    batchToolbarSrc,
    /role="alert"/,
    "FleetBatchToolbar must render inline role=alert validation feedback",
  );
  assert.match(
    batchToolbarSrc,
    /aria-invalid=/,
    "FleetBatchToolbar inputs must expose aria-invalid on validation errors",
  );
  assert.match(
    batchToolbarSrc,
    /aria-describedby=/,
    "FleetBatchToolbar inputs must expose aria-describedby on validation errors",
  );

  const backupSrc = readSrc("components/BackupExportCard.tsx");
  assert.match(
    backupSrc,
    /role="alert"/,
    "BackupExportCard must wrap import error messages in role=alert",
  );
  assert.match(
    backupSrc,
    /role="status"\s+aria-live="polite"\s+aria-atomic="true"/,
    "BackupExportCard must wrap import completion summaries in polite status live region",
  );
  assert.match(
    backupSrc,
    /handleConfirmUploadRestore/,
    "BackupExportCard must use ConfirmDialog for upload restore confirmation",
  );

  const nodeEditSrc = readSrc("components/NodeEditModal.tsx");
  assert.match(
    nodeEditSrc,
    /<ConfirmDialog/,
    "NodeEditModal must use ConfirmDialog for node migration confirmation",
  );

  // Enforce zero window.confirm() calls anywhere in web/src/
  const allSrcFiles = walkSourceFiles(webSrcDir);
  for (const file of allSrcFiles) {
    const content = fs.readFileSync(file, "utf8");
    const rel = path.relative(webSrcDir, file);
    assert.doesNotMatch(
      content,
      /\bwindow\.confirm\s*\(/,
      `${rel} must not use window.confirm(); use ConfirmDialog instead`,
    );
  }
});

test("regression: WCAG 1.4.11 --input token mapping and Apple switch contrast enforcement", () => {
  const css = readSrc("index.css");
  assert.match(
    css,
    /--color-input:\s*var\(--input\);/,
    "index.css @theme must map --color-input to dedicated --input token",
  );
  const inputTokenDefs = css.match(/^\s*--input:\s*[^;]+;/gm) ?? [];
  assert.equal(
    inputTokenDefs.length,
    6,
    "index.css must define dedicated --input token in all 6 theme blocks",
  );

  const contrastScript = fs.readFileSync(
    path.join(webDir, "scripts", "check-contrast.mjs"),
    "utf8",
  );
  assert.match(
    contrastScript,
    /\["--input",\s*"--card"\]/,
    "check-contrast.mjs must verify --input against --card",
  );
  assert.match(
    contrastScript,
    /\["--input",\s*"--surface"\]/,
    "check-contrast.mjs must verify --input against --surface",
  );
  assert.match(
    contrastScript,
    /apple-switch-unchecked/,
    "check-contrast.mjs must verify Apple switch unchecked track contrast",
  );
  assert.match(
    contrastScript,
    /apple-switch-checked/,
    "check-contrast.mjs must verify Apple switch checked track contrast",
  );
});
