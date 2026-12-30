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

test("dialogFocus: captureFocusOpener resolves single-level dropdown items via aria-labelledby and aria-controls fallback", () => {
  const body = makeFakeElement(true);
  const html = makeFakeElement(true);
  const triggerBtn = makeFakeElement(true);

  // Case 1: aria-labelledby -> trigger id
  const menuByLabel = {
    getAttribute(name: string) {
      if (name === "aria-labelledby") return "palette-menu-trigger";
      return null;
    },
  };
  const menuItem = {
    ...makeFakeElement(true),
    closest(selector: string) {
      return selector.includes('[role="menu"]') ? menuByLabel : null;
    },
  };

  const docByLabel: DocumentFocusLike = {
    activeElement: menuItem,
    body,
    documentElement: html,
    getElementById(id: string) {
      return id === "palette-menu-trigger" ? triggerBtn : null;
    },
  };
  assert.equal(
    captureFocusOpener(docByLabel),
    triggerBtn as unknown as HTMLElement,
  );

  // Case 2: fallback via aria-controls when aria-labelledby is absent
  const menuByControls = {
    getAttribute(name: string) {
      if (name === "id") return "node-actions-menu";
      return null;
    },
  };
  const menuItemControls = {
    ...makeFakeElement(true),
    closest(selector: string) {
      return selector.includes('[data-slot="dropdown-menu-content"]')
        ? menuByControls
        : null;
    },
  };
  const docByControls: DocumentFocusLike = {
    activeElement: menuItemControls,
    body,
    documentElement: html,
    getElementById() {
      return null;
    },
    querySelector(selector: string) {
      return selector.includes("node-actions-menu") ? triggerBtn : null;
    },
  };
  assert.equal(
    captureFocusOpener(docByControls),
    triggerBtn as unknown as HTMLElement,
  );
});

test("dialogFocus: captureFocusOpener walks nested submenus and safely handles disconnected openers and cycles", () => {
  const body = makeFakeElement(true);
  const html = makeFakeElement(true);
  const rootTrigger = makeFakeElement(true);

  const rootMenu = {
    getAttribute(name: string) {
      return name === "aria-labelledby" ? "root-trigger" : null;
    },
  };
  const subTrigger = {
    ...makeFakeElement(true),
    closest(selector: string) {
      return selector.includes('[role="menu"]') ? rootMenu : null;
    },
  };
  const subMenu = {
    getAttribute(name: string) {
      return name === "aria-labelledby" ? "sub-trigger" : null;
    },
  };
  const subMenuItem = {
    ...makeFakeElement(true),
    closest(selector: string) {
      return selector.includes('[role="menu"]') ? subMenu : null;
    },
  };

  const docNested: DocumentFocusLike = {
    activeElement: subMenuItem,
    body,
    documentElement: html,
    getElementById(id: string) {
      if (id === "sub-trigger") return subTrigger;
      if (id === "root-trigger") return rootTrigger;
      return null;
    },
  };
  assert.equal(
    captureFocusOpener(docNested),
    rootTrigger as unknown as HTMLElement,
  );

  // Disconnected direct opener or disconnected resolved trigger -> returns null
  const detachedDirect = makeFakeElement(false);
  assert.equal(
    captureFocusOpener({ activeElement: detachedDirect, body, documentElement: html }),
    null,
  );

  const detachedTrigger = makeFakeElement(false);
  const docDetachedTrigger: DocumentFocusLike = {
    activeElement: subMenuItem,
    body,
    documentElement: html,
    getElementById(id: string) {
      if (id === "sub-trigger") return subTrigger;
      if (id === "root-trigger") return detachedTrigger;
      return null;
    },
  };
  assert.equal(captureFocusOpener(docDetachedTrigger), null);

  // Cyclic menu references terminate safely and return null
  const cyclicMenu = {
    getAttribute(name: string) {
      return name === "aria-labelledby" ? "cyclic-item" : null;
    },
  };
  const cyclicItem = {
    ...makeFakeElement(true),
    closest() {
      return cyclicMenu;
    },
  };
  assert.equal(
    captureFocusOpener({
      activeElement: cyclicItem,
      body,
      documentElement: html,
      getElementById(id: string) {
        return id === "cyclic-item" ? cyclicItem : null;
      },
    }),
    null,
  );
});

test("regression: Dialog and AlertDialog share useDialogFocusRestore and guard restoreOnClose on target.isConnected", () => {
  for (const relPath of ["components/ui/dialog.tsx", "components/ui/alert-dialog.tsx"]) {
    const src = readSrc(relPath);
    assert.match(
      src,
      /useDialogFocusRestore/,
      `${relPath} must use the shared useDialogFocusRestore hook`,
    );
    assert.match(src, /onCloseAutoFocus/, `${relPath} must wire onCloseAutoFocus`);
  }

  const hookSrc = readSrc("components/ui/use-dialog-focus-restore.ts");
  assert.match(hookSrc, /captureFocusOpener/, "useDialogFocusRestore must capture focus opener on open");
  assert.match(hookSrc, /restoreFocusToOpener/, "useDialogFocusRestore must restore focus to opener");
  assert.match(
    hookSrc,
    /if\s*\(event\.defaultPrevented\)/,
    "useDialogFocusRestore must respect caller event.defaultPrevented in restoreOnClose",
  );
  assert.match(
    hookSrc,
    /if\s*\(!target\s*\|\|\s*!target\.isConnected\)\s*return;/,
    "useDialogFocusRestore must guard restoreOnClose so event.preventDefault() is not called for disconnected openers",
  );
  assert.match(
    hookSrc,
    /requestAnimationFrame/,
    "useDialogFocusRestore must schedule safe focus restoration via requestAnimationFrame on close/unmount",
  );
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

test("regression: CardTitle defaults to h2 with as prop, nested security/system cards use h3, and ErrorBoundary renders pageLevel main + h1", () => {
  const cardSrc = readSrc("components/ui/card.tsx");
  assert.match(
    cardSrc,
    /type\s+CardTitleElement\s*=\s*"h1"\s*\|\s*"h2"\s*\|\s*"h3"\s*\|\s*"h4"\s*\|\s*"h5"\s*\|\s*"h6"\s*\|\s*"div"/,
    "CardTitle must type its as prop across h1-h6 and div",
  );
  assert.match(
    cardSrc,
    /function\s+CardTitle\(\{\s*as:\s*Comp\s*=\s*"h2"/,
    "CardTitle must default to rendering an h2 element",
  );
  assert.match(
    cardSrc,
    /<Comp[\s\S]*?data-slot="card-title"[\s\S]*?leading-none font-semibold/,
    "CardTitle must preserve data-slot='card-title' and existing typography classes",
  );

  const nestedCards = [
    "components/PasskeySecurityCard.tsx",
    "components/TotpSecurityCard.tsx",
    "components/ActiveSessionsCard.tsx",
    "components/ApiTokensCard.tsx",
    "components/DigestReportCard.tsx",
    "components/BrandStyleCard.tsx",
    "components/BackupExportCard.tsx",
  ];
  for (const relPath of nestedCards) {
    const src = readSrc(relPath);
    assert.match(src, /<h3\b/, `${relPath} must render its nested card heading as h3`);
    assert.doesNotMatch(src, /<h2\b/, `${relPath} must not render nested h2 headings under parent h2 sections`);
  }

  const ebSrc = readSrc("components/ErrorBoundary.tsx");
  assert.match(ebSrc, /pageLevel\?:\s*boolean/, "ErrorBoundary must support optional pageLevel prop");
  assert.match(
    ebSrc,
    /const\s+isPageLevel\s*=\s*this\.props\.pageLevel\s*!==\s*false/,
    "ErrorBoundary pageLevel must default to true for non-compact mode",
  );
  assert.match(
    ebSrc,
    /const\s+Wrapper\s*=\s*isPageLevel\s*\?\s*"main"\s*:\s*"div"/,
    "ErrorBoundary must wrap page-level fallback in <main>",
  );
  assert.match(
    ebSrc,
    /const\s+Heading\s*=\s*isPageLevel\s*\?\s*"h1"\s*:\s*"h2"/,
    "ErrorBoundary must render page-level title as <h1>",
  );
  assert.match(
    ebSrc,
    /<Wrapper[\s\S]*?<div[\s\S]*?role="alert"[\s\S]*?<Heading/,
    "ErrorBoundary must keep role='alert' on the inner error container inside Wrapper",
  );
});

test("regression: root toasts and ErrorBoundary are localized with lang='zh-CN' fallback and language-aware sonner helper", () => {
  const i18nSrc = readSrc("i18n/index.tsx");
  assert.match(i18nSrc, /export const I18nContext/, "i18n/index.tsx must export I18nContext");

  const requiredKeys = [
    "toast.designStyleSwitched",
    "toast.designAuto",
    "toast.designMaterial",
    "toast.paletteSwitched",
    "toast.fontSwitched",
    "toast.defaultPaletteSaved",
    "toast.defaultPaletteFailed",
    "toast.nodeMuted",
    "toast.nodeUnmuted",
    "toast.nodeSaved",
    "toast.nodeSaveFailed",
    "toast.nodeRenewed",
    "toast.nodeRenewFailed",
    "toast.assetsImported",
    "toast.nodeRemoved",
    "toast.nodeRemoveFailed",
    "toast.logoutDone",
    "toast.detailDocked",
    "toast.detailFloating",
    "errorBoundary.compactTitle",
    "errorBoundary.compactTitleWithLabel",
    "errorBoundary.compactRetry",
    "errorBoundary.pageTitle",
    "errorBoundary.pageTitleWithLabel",
    "errorBoundary.pageDescription",
    "errorBoundary.retry",
    "errorBoundary.reload",
  ];
  for (const key of requiredKeys) {
    const matches = i18nSrc.match(new RegExp(`"${key.replace(/\./g, "\\.")}":`, "g")) ?? [];
    assert.equal(matches.length, 2, `i18n/index.tsx must define both zh-CN and en-US entries for ${key}`);
  }

  const appSrc = readSrc("App.tsx");
  assert.doesNotMatch(appSrc, /from "sonner"/, "App.tsx must import toast from @/components/ui/sonner");
  assert.match(appSrc, /import\s*\{\s*Toaster,\s*toast\s*\}\s*from\s*"@\/components\/ui\/sonner"/);
  assert.match(appSrc, /tToast\("toast\.designStyleSwitched"\)/, "App.tsx must localize design style toast");
  assert.match(appSrc, /tToast\("toast\.paletteSwitched"\)/, "App.tsx must localize palette toast");
  assert.match(appSrc, /tToast\("toast\.fontSwitched"\)/, "App.tsx must localize font toast");
  assert.match(appSrc, /tToast\("toast\.defaultPaletteSaved"\)/, "App.tsx must localize default palette toast");
  assert.match(appSrc, /tToast\("toast\.logoutDone"\)/, "App.tsx must localize logout toast");
  assert.match(appSrc, /tToast\("toast\.detailDocked"\)/, "App.tsx must localize detail dock toggle toast");

  const ebSrc = readSrc("components/ErrorBoundary.tsx");
  assert.match(ebSrc, /static contextType = I18nContext/, "ErrorBoundary must consume I18nContext");
  assert.match(ebSrc, /langAttr:\s*"zh-CN"/, "ErrorBoundary must tag Chinese fallback with lang='zh-CN' when context is unavailable");
  assert.match(ebSrc, /if\s*\(!ctx\s*\|\|\s*!ctx\.hasProvider\)/, "ErrorBoundary must detect missing I18nProvider");

  const sonnerSrc = readSrc("components/ui/sonner.tsx");
  assert.match(
    sonnerSrc,
    /import\s*\{\s*getInlineLang\s*\}\s*from\s*"@\/components\/ui\/lang-region"/,
    "sonner.tsx must reuse getInlineLang from lang-region.tsx",
  );
  assert.match(
    sonnerSrc,
    /<span lang=\{inlineLang\}>\{message\}<\/span>/,
    "sonner.tsx must wrap CJK toast messages in <span lang='zh-CN'> on en-US routes",
  );
  const toasterBlock = sonnerSrc.slice(sonnerSrc.indexOf("const Toaster ="));
  assert.doesNotMatch(
    toasterBlock,
    /\blang=/,
    "Toaster container must not set a blanket lang attribute",
  );
});

test("regression: SystemView server update card uses polite role=status and assertive role=alert live regions with controls outside", () => {
  const sysSrc = readSrc("views/SystemView.tsx");
  assert.match(
    sysSrc,
    /import\s*\{\s*Alert,\s*AlertDescription\s*\}\s*from\s*"@\/components\/ui\/alert"/,
    "SystemView must reuse Alert and AlertDescription",
  );

  const updateSectionStart = sysSrc.indexOf("服务端版本与更新");
  const updateSectionEnd = sysSrc.indexOf("</section>", updateSectionStart);
  assert.ok(updateSectionStart > 0 && updateSectionEnd > updateSectionStart);
  const updateCard = sysSrc.slice(updateSectionStart, updateSectionEnd);

  assert.match(
    updateCard,
    /<Alert[\s\S]*?role="status"[\s\S]*?sr-only/,
    "SystemView update card must keep polite Alert role=status mounted with sr-only when idle",
  );
  assert.match(
    updateCard,
    /<Alert[\s\S]*?variant="destructive"[\s\S]*?role="alert"[\s\S]*?自动升级失败/,
    "SystemView upgrade error must render in destructive Alert with role=alert",
  );

  // Verify Release 详情 link and copyable command block sit outside the Alert live regions
  const statusAlertStart = updateCard.indexOf('role="status"');
  const statusAlertEnd = updateCard.indexOf("</Alert>", statusAlertStart);
  const statusAlertBody = updateCard.slice(statusAlertStart, statusAlertEnd);
  assert.doesNotMatch(statusAlertBody, /Release 详情/, "Release 详情 link must stay outside role=status live region");
  assert.doesNotMatch(statusAlertBody, /serverUpgradeCmd/, "Manual upgrade command must stay outside role=status live region");

  const errorAlertStart = updateCard.indexOf('role="alert"');
  const errorAlertEnd = updateCard.indexOf("</Alert>", errorAlertStart);
  const errorAlertBody = updateCard.slice(errorAlertStart, errorAlertEnd);
  assert.doesNotMatch(errorAlertBody, /serverUpgradeCmd/, "Manual upgrade command copy block must stay outside role=alert live region");
  assert.doesNotMatch(errorAlertBody, /copiedUpgradeCmd/, "Copy button state must stay outside role=alert live region");

  // Decorative icons in update card must have aria-hidden="true"
  assert.match(updateCard, /<RefreshCw[\s\S]*?aria-hidden="true"/, "RefreshCw in update card must set aria-hidden='true'");
  assert.match(updateCard, /<ExternalLink\s+aria-hidden="true"/, "ExternalLink in update card must set aria-hidden='true'");
  assert.match(updateCard, /<Check\s+aria-hidden="true"/, "Check icon in update card must set aria-hidden='true'");
  assert.match(updateCard, /<Copy\s+aria-hidden="true"/, "Copy icon in update card must set aria-hidden='true'");
});

test("regression: PasskeySecurityCard, ActiveSessionsCard, IncidentsCard, and BrandStyleCard gate deletes behind destructive ConfirmDialog", () => {
  const cases = [
    {
      file: "components/PasskeySecurityCard.tsx",
      directCallRe: /onClick=\{\(\)\s*=>\s*(?:void\s+)?handleDelete\(/,
      pendingSetterRe: /setPendingDelete\(pk\)/,
      itemDetailRe: /pendingDelete\.name/,
      confirmHandlerRe: /onConfirm=\{handleConfirmDelete\}/,
    },
    {
      file: "components/ActiveSessionsCard.tsx",
      directCallRe: /onClick=\{\(\)\s*=>\s*(?:void\s+)?handleRevoke\(/,
      pendingSetterRe: /setPendingRevoke\(\{\s*session:\s*sess,\s*clientLabel:\s*client\.label\s*\}\)/,
      itemDetailRe: /pendingRevoke\.clientLabel[\s\S]*?pendingRevoke\.session\.ip/,
      confirmHandlerRe: /onConfirm=\{handleConfirmRevoke\}/,
    },
    {
      file: "components/IncidentsCard.tsx",
      directCallRe: /onClick=\{\(\)\s*=>\s*(?:void\s+)?handleDelete\(/,
      pendingSetterRe: /setPendingDelete\(item\)/,
      itemDetailRe: /pendingDelete\.title/,
      confirmHandlerRe: /onConfirm=\{handleConfirmDelete\}/,
    },
    {
      file: "components/BrandStyleCard.tsx",
      directCallRe: /onClick=\{\(\)\s*=>\s*(?:void\s+)?handleDeleteAsset\(/,
      pendingSetterRe: /setPendingDeleteAsset\(asset\)/,
      itemDetailRe: /pendingDeleteAsset\.filename/,
      confirmHandlerRe: /onConfirm=\{handleConfirmDeleteAsset\}/,
    },
  ];

  for (const c of cases) {
    const src = readSrc(c.file);
    assert.match(
      src,
      /import\s*\{\s*ConfirmDialog\s*\}\s*from\s*"@\/components\/ui\/alert-dialog"/,
      `${c.file} must import ConfirmDialog`,
    );
    assert.doesNotMatch(
      src,
      c.directCallRe,
      `${c.file} must not invoke destructive delete/revoke handler directly on button click`,
    );
    assert.match(src, c.pendingSetterRe, `${c.file} must store pending target on click`);
    assert.match(src, /<ConfirmDialog[\s\S]*?destructive/, `${c.file} must render destructive ConfirmDialog`);
    assert.match(src, c.itemDetailRe, `${c.file} ConfirmDialog must name the specific target item`);
    assert.match(src, c.confirmHandlerRe, `${c.file} ConfirmDialog must wire its confirm handler`);
  }
});
