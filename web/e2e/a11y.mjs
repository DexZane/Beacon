#!/usr/bin/env node
/**
 * Beacon Admin Console Accessibility E2E Suite (Playwright + axe-core).
 *
 * Verifies WCAG 2.2 Level A form & button labeling across admin routes:
 *  - /admin/fleet
 *  - /admin/system (including Branding / BrandStyleCard)
 *  - /admin/probes
 *  - /admin/enroll (including TagMultiSelect keyboard & nested-interactive checks)
 *  - /admin/audit
 *  - /admin/alerting (including IncidentsCard)
 *
 * Usage:
 *   BEACON_URL=http://127.0.0.1:18080 node e2e/a11y.mjs
 *   CAPTURE_SCREENSHOTS=1 BEACON_URL=http://127.0.0.1:18080 node e2e/a11y.mjs
 */
import fs from "node:fs";
import { chromium } from "playwright-core";
import AxeBuilder from "@axe-core/playwright";

const BASE_URL = (process.env.BEACON_URL || "http://127.0.0.1:18080").replace(/\/+$/, "");
const CAPTURE_SCREENSHOTS = process.env.CAPTURE_SCREENSHOTS === "1";

const ADMIN_ROUTES = [
  "/admin",
  "/admin/fleet",
  "/admin/system",
  "/admin/security",
  "/admin/probes",
  "/admin/enroll",
  "/admin/audit",
  "/admin/alerting",
];

const REQUIRED_RULES = ["button-name", "label", "label-content-name-mismatch", "nested-interactive"];

function resolveChromePath() {
  if (process.env.PLAYWRIGHT_CHROME_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROME_PATH)) {
    return process.env.PLAYWRIGHT_CHROME_PATH;
  }
  for (const candidate of [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

async function waitForAdminReady(page) {
  await page.waitForSelector("#root", { state: "attached", timeout: 15000 });
  await page.waitForFunction(
    () => {
      const root = document.querySelector("#root");
      if (!root) return false;
      const text = (root.textContent || "").trim();
      return text.length > 20;
    },
    { timeout: 15000 },
  );
  // Allow lazy-loaded cards and Framer Motion transitions to settle.
  await page.waitForTimeout(700);
}

async function runAxeAudit(page, label) {
  const results = await new AxeBuilder({ page })
    .withRules(REQUIRED_RULES)
    .analyze();

  const violations = results.violations || [];
  if (violations.length > 0) {
    console.error(`[e2e-a11y] FAIL on ${label}: ${violations.length} rule violation(s)`);
    for (const v of violations) {
      console.error(`  Rule: ${v.id} (${v.impact}) - ${v.help}`);
      for (const node of v.nodes) {
        console.error(`    Target: ${JSON.stringify(node.target)}`);
        console.error(`    HTML: ${node.html}`);
        console.error(`    Summary: ${node.failureSummary}`);
      }
    }
    return violations;
  }
  console.log(`[e2e-a11y] PASS axe (${REQUIRED_RULES.join(", ")}) on ${label}`);
  return [];
}

async function verifyTableHeadersHaveScope(page, label) {
  const { total, missing } = await page.evaluate(() => {
    const validScopes = new Set(["col", "row", "colgroup", "rowgroup"]);
    const ths = Array.from(document.querySelectorAll("th"));
    const bad = [];
    for (const th of ths) {
      const scope = th.getAttribute("scope");
      if (!scope || !validScopes.has(scope)) {
        bad.push({
          text: (th.textContent || "").trim().slice(0, 40),
          scope,
        });
      }
    }
    return { total: ths.length, missing: bad };
  });

  if (missing.length > 0) {
    throw new Error(
      `[e2e-a11y] ${label}: ${missing.length}/${total} <th> element(s) missing valid scope: ${JSON.stringify(missing)}`,
    );
  }
  if (total > 0) {
    console.log(`[e2e-a11y] PASS table header scope on ${label} (${total}/${total} <th> have valid scope)`);
  }
}

async function verifyPublicTableSemantics(page) {
  await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
  await waitForAdminReady(page);

  // Switch to high-density table mode on /.
  const tableModeBtn = page.locator('button[aria-label="高密度分组表格视图"]');
  await tableModeBtn.waitFor({ state: "visible", timeout: 10000 });
  await tableModeBtn.click();
  await page.waitForTimeout(300);

  const table = page.locator('table[data-slot="table"]').first();
  await table.waitFor({ state: "visible", timeout: 10000 });

  // Verify axe-core rules on / in table density mode.
  const violations = await runAxeAudit(page, "/ (table density mode)");
  if (violations.length > 0) {
    throw new Error(`axe violations found on / (table density mode): ${violations.map((v) => v.id).join(", ")}`);
  }

  // Verify visually hidden accessible table caption.
  const captionText = await table.locator("caption").first().textContent();
  if (!captionText || captionText.trim().length === 0) {
    throw new Error("Expected public node table on / to have a non-empty <caption> accessible name");
  }
  console.log(`[e2e-a11y] PASS public table accessible caption: "${captionText.trim()}"`);

  // Verify every <th> on / has scope="col".
  await verifyTableHeadersHaveScope(page, "/ (table density mode)");

  if (CAPTURE_SCREENSHOTS) {
    await page.screenshot({ path: "/tmp/a11y-public-table.png", fullPage: false });
  }

  // Verify all five sortable column headers expose aria-sort transitions and hide decorative arrows.
  const sortableHeaders = table.locator("thead th[aria-sort]");
  const sortableCount = await sortableHeaders.count();
  if (sortableCount !== 5) {
    throw new Error(`Expected 5 sortable <th> headers with aria-sort on /, found ${sortableCount}`);
  }

  const initialStates = await sortableHeaders.evaluateAll((els) =>
    els.map((el) => ({
      label: (el.textContent || "").trim(),
      ariaSort: el.getAttribute("aria-sort"),
      scope: el.getAttribute("scope"),
    })),
  );
  for (const h of initialStates) {
    if (h.scope !== "col") {
      throw new Error(`Expected sortable header "${h.label}" to have scope="col", got ${JSON.stringify(h.scope)}`);
    }
    if (h.ariaSort !== "none") {
      throw new Error(`Expected initial aria-sort="none" on "${h.label}", got ${JSON.stringify(h.ariaSort)}`);
    }
  }

  for (let i = 0; i < sortableCount; i++) {
    const th = sortableHeaders.nth(i);
    const btn = th.locator('button[type="button"]').first();
    const label = ((await btn.textContent()) || "").trim();

    // First click -> descending, all other sortable headers remain "none".
    await btn.click();
    await page.waitForTimeout(150);

    const statesAfterClick = await sortableHeaders.evaluateAll((els) =>
      els.map((el) => el.getAttribute("aria-sort")),
    );
    if (statesAfterClick[i] !== "descending") {
      throw new Error(
        `Expected header #${i} ("${label}") aria-sort="descending" after click, got ${JSON.stringify(statesAfterClick[i])}`,
      );
    }
    const descendingCount = statesAfterClick.filter((s) => s === "descending").length;
    if (descendingCount !== 1) {
      throw new Error(
        `Expected exactly 1 header with aria-sort="descending" after clicking "${label}", got ${JSON.stringify(statesAfterClick)}`,
      );
    }

    // Verify visual arrow glyph is hidden from assistive technology via aria-hidden="true".
    const arrowHidden = await th.evaluate((el) => {
      const hiddenSpans = Array.from(el.querySelectorAll('[aria-hidden="true"]'));
      return hiddenSpans.some((s) => (s.textContent || "").includes("↓"));
    });
    if (!arrowHidden) {
      throw new Error(`Expected visual "↓" sort glyph on "${label}" to be wrapped in aria-hidden="true"`);
    }

    if (CAPTURE_SCREENSHOTS && i === 0) {
      await page.screenshot({ path: "/tmp/a11y-public-table-sorted.png", fullPage: false });
    }

    // Second click -> returns to "none".
    await btn.click();
    await page.waitForTimeout(150);
    const stateAfterReset = await th.getAttribute("aria-sort");
    if (stateAfterReset !== "none") {
      throw new Error(
        `Expected header #${i} ("${label}") aria-sort="none" after second click, got ${JSON.stringify(stateAfterReset)}`,
      );
    }
  }

  console.log(
    `[e2e-a11y] PASS public table aria-sort transitions: verified ${sortableCount}/5 sortable headers (none -> descending -> none, arrow aria-hidden="true")`,
  );
}

async function verifyTagMultiSelect(page) {
  await page.goto(`${BASE_URL}/admin/enroll`, { waitUntil: "domcontentloaded" });
  await waitForAdminReady(page);

  // Locate the TagMultiSelect trigger button inside the enroll view.
  const trigger = page.locator('button[aria-haspopup="dialog"]').first();
  await trigger.waitFor({ state: "visible", timeout: 10000 });
  await trigger.click();

  // Select a preset tag option inside the popover.
  const option = page.locator('[role="option"]').first();
  await option.waitFor({ state: "visible", timeout: 5000 });
  await option.click();

  // Close popover with Escape so focus returns cleanly and chip is visible.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);

  // Verify zero nested interactive elements in the entire document.
  const nestedCount = await page.evaluate(() => {
    const selectors = [
      "button button",
      'button [role="button"]',
      '[role="button"] button',
      "a button",
      "button a",
    ];
    return document.querySelectorAll(selectors.join(", ")).length;
  });
  if (nestedCount > 0) {
    throw new Error(`Expected 0 nested interactive elements on /admin/enroll, found ${nestedCount}`);
  }

  // Locate the remove button on the selected tag chip and remove it via keyboard Enter.
  const removeBtn = page.locator('button[aria-label^="移除标签 "]').first();
  await removeBtn.waitFor({ state: "visible", timeout: 5000 });
  const removeLabel = await removeBtn.getAttribute("aria-label");

  // Confirm the remove button is NOT inside any other button.
  const isNestedInButton = await removeBtn.evaluate((el) => Boolean(el.parentElement?.closest("button")));
  if (isNestedInButton) {
    throw new Error(`Tag remove button (${removeLabel}) is nested inside another <button>`);
  }

  await removeBtn.focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);

  const remaining = await page.locator(`button[aria-label="${removeLabel}"]`).count();
  if (remaining !== 0) {
    throw new Error(`Expected tag (${removeLabel}) to be removed via Enter key, still present`);
  }

  // Re-run axe with TagMultiSelect populated as well.
  await trigger.click();
  await page.locator('[role="option"]').first().click();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  const violations = await runAxeAudit(page, "/admin/enroll (with selected tag chip)");
  if (violations.length > 0) {
    throw new Error("axe violations found on /admin/enroll with selected tag chip");
  }

  console.log(`[e2e-a11y] PASS TagMultiSelect: 0 nested interactive elements & Enter-key removal (${removeLabel})`);
}

async function assertFieldInvalidWithAlert(page, inputLocator, label) {
  const ariaInvalid = await inputLocator.getAttribute("aria-invalid");
  if (ariaInvalid !== "true") {
    throw new Error(`Expected ${label} aria-invalid="true", got ${JSON.stringify(ariaInvalid)}`);
  }
  const describedBy = await inputLocator.getAttribute("aria-describedby");
  if (!describedBy) {
    throw new Error(`Expected ${label} to have aria-describedby referencing an alert`);
  }
  const ids = describedBy.split(/\s+/).filter(Boolean);
  for (const id of ids) {
    const el = page.locator(`[id="${id}"]`);
    if ((await el.count()) > 0 && (await el.isVisible())) {
      const role = await el.getAttribute("role");
      const text = ((await el.textContent()) || "").trim();
      if (role === "alert" && text.length > 0) {
        return text;
      }
    }
  }
  throw new Error(`${label} aria-describedby (${describedBy}) did not reference a visible role="alert" element`);
}

async function verifySecurityFormsAccessibility(page) {
  await page.goto(`${BASE_URL}/admin/security`, { waitUntil: "domcontentloaded" });
  await waitForAdminReady(page);

  // 1. Verify persistent visible <label htmlFor> for all visible inputs on /admin/security.
  const currentPwd = page.locator("#security-current-password");
  const newPwd = page.locator("#security-new-password");
  const passkeyName = page.locator("#passkey-device-name");
  const tokenName = page.locator("#api-token-name");
  const tokenDays = page.locator("#api-token-expires-days");

  for (const [id, input, sampleValue] of [
    ["security-current-password", currentPwd, "sample"],
    ["security-new-password", newPwd, "sample"],
    ["passkey-device-name", passkeyName, "sample"],
    ["api-token-name", tokenName, "sample"],
    ["api-token-expires-days", tokenDays, "30"],
  ]) {
    await input.waitFor({ state: "visible", timeout: 10000 });
    const labelEl = page.locator(`label[for="${id}"]`);
    if (!(await labelEl.isVisible())) {
      throw new Error(`Expected visible <label for="${id}"> on /admin/security`);
    }
    await input.fill(sampleValue);
    if (!(await labelEl.isVisible())) {
      throw new Error(`Expected <label for="${id}"> to remain visible after typing`);
    }
    await input.fill("");
  }

  // 2. SecurityView password form inline validation + focus management + error clear on edit.
  await page.getByRole("button", { name: "更新管理员密码" }).click();
  await page.waitForTimeout(150);
  await assertFieldInvalidWithAlert(page, currentPwd, "#security-current-password");
  await assertFieldInvalidWithAlert(page, newPwd, "#security-new-password");
  const activeIdAfterPwd = await page.evaluate(() => document.activeElement?.id || "");
  if (activeIdAfterPwd !== "security-current-password") {
    throw new Error(`Expected focus to move to #security-current-password, got ${JSON.stringify(activeIdAfterPwd)}`);
  }

  if (CAPTURE_SCREENSHOTS) {
    await page.screenshot({ path: "/tmp/a11y-security-desktop-errors.png", fullPage: false });
  }

  await currentPwd.fill("old-secret");
  await page.waitForTimeout(100);
  if ((await currentPwd.getAttribute("aria-invalid")) === "true") {
    throw new Error("Expected #security-current-password aria-invalid to clear on edit");
  }
  await newPwd.fill("new-secret-123");
  await page.waitForTimeout(100);
  if ((await newPwd.getAttribute("aria-invalid")) === "true") {
    throw new Error("Expected #security-new-password aria-invalid to clear on edit");
  }

  // 3. ApiTokensCard: fieldset/legend scope validation + inline field errors + focus management.
  const scopeFieldset = page.locator("fieldset").filter({ has: page.locator("legend", { hasText: "只读作用域" }) }).first();
  await scopeFieldset.waitFor({ state: "visible", timeout: 10000 });
  // Uncheck default checked scopes (nodes:read, metrics:read)
  for (const scopeId of ["api-token-scope-nodes:read", "api-token-scope-metrics:read"]) {
    const cb = page.locator(`[id="${scopeId}"]`);
    if ((await cb.getAttribute("data-state")) === "checked" || (await cb.getAttribute("aria-checked")) === "true") {
      await cb.click();
    }
  }
  await tokenDays.fill("-2");
  await page.getByRole("button", { name: "创建只读令牌" }).click();
  await page.waitForTimeout(150);

  await assertFieldInvalidWithAlert(page, tokenName, "#api-token-name");
  await assertFieldInvalidWithAlert(page, tokenDays, "#api-token-expires-days");
  await assertFieldInvalidWithAlert(page, scopeFieldset, "ApiTokensCard scopes <fieldset>");
  const activeIdAfterToken = await page.evaluate(() => document.activeElement?.id || "");
  if (activeIdAfterToken !== "api-token-name") {
    throw new Error(`Expected focus to move to #api-token-name, got ${JSON.stringify(activeIdAfterToken)}`);
  }

  // Re-run axe-core with inline errors visible.
  const errViolations = await runAxeAudit(page, "/admin/security (with validation errors)");
  if (errViolations.length > 0) {
    throw new Error(`axe violations found on /admin/security with validation errors: ${errViolations.map((v) => v.id).join(", ")}`);
  }

  // 4. Server error alert & StepUpAuthModal verification via mocked API responses.
  await page.route("**/api/v1/auth/password", async (route) => {
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: { code: "INVALID_PASSWORD", message: "当前管理员密码不正确" } }),
    });
  });
  await page.getByRole("button", { name: "更新管理员密码" }).click();
  await page.waitForTimeout(250);
  const pwdServerAlert = page.locator("#security-password-server-error");
  await pwdServerAlert.waitFor({ state: "visible", timeout: 5000 });
  if ((await pwdServerAlert.getAttribute("role")) !== "alert") {
    throw new Error("Expected #security-password-server-error to have role='alert'");
  }
  await page.unroute("**/api/v1/auth/password");

  // 5. TOTP setup: InputOTP wrapped in FormField propagates aria-invalid & aria-describedby.
  await page.route("**/api/v1/auth/totp/setup*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          secret: "JBSWY3DPEHPK3PXP",
          otpauth_uri: "otpauth://totp/Beacon:admin?secret=JBSWY3DPEHPK3PXP&issuer=Beacon",
          issuer: "Beacon",
          account: "admin",
        },
      }),
    });
  });
  const enableTotpBtn = page.getByRole("button", { name: "启用两步验证" });
  if ((await enableTotpBtn.count()) > 0 && (await enableTotpBtn.isVisible())) {
    await enableTotpBtn.click();
    const totpOtpInput = page.locator("#totp-confirm-code");
    await totpOtpInput.waitFor({ state: "visible", timeout: 5000 });
    await page.getByRole("button", { name: "确认启用" }).click();
    await page.waitForTimeout(150);
    await assertFieldInvalidWithAlert(page, totpOtpInput, "#totp-confirm-code");
    const totpViolations = await runAxeAudit(page, "/admin/security (TOTP setup OTP error)");
    if (totpViolations.length > 0) {
      throw new Error(`axe violations found in TOTP setup form: ${totpViolations.map((v) => v.id).join(", ")}`);
    }
    await page.getByRole("button", { name: "取消" }).click();
  }
  await page.unroute("**/api/v1/auth/totp/setup*");

  // 6. Trigger StepUpAuthModal by returning STEP_UP_REQUIRED on password change.
  await page.route("**/api/v1/auth/password", async (route) => {
    await route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error: {
          code: "STEP_UP_REQUIRED",
          message: "修改管理员密码需要二次安全验证",
        },
      }),
    });
  });
  await page.route("**/api/v1/auth/step-up", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: { code: "UNAUTHORIZED", message: "管理员密码验证失败" } }),
      });
      return;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: "更新管理员密码" }).click();
  const stepUpPwd = page.locator("#stepup-password");
  await stepUpPwd.waitFor({ state: "visible", timeout: 5000 });
  const stepUpTotp = page.locator("#stepup-totp");
  await stepUpTotp.waitFor({ state: "visible", timeout: 5000 });

  // Submit empty StepUpAuthModal password -> inline role="alert" + focus.
  await page.getByRole("button", { name: "验证并继续" }).click();
  await page.waitForTimeout(150);
  await assertFieldInvalidWithAlert(page, stepUpPwd, "#stepup-password (empty)");

  // Submit invalid password -> server <Alert variant="destructive"> linked via aria-describedby.
  await stepUpPwd.fill("wrong-password");
  await page.getByRole("button", { name: "验证并继续" }).click();
  await page.waitForTimeout(250);
  const stepUpAlertText = await assertFieldInvalidWithAlert(page, stepUpPwd, "#stepup-password (server error)");
  if (!stepUpAlertText.includes("管理员密码验证失败")) {
    throw new Error(`Expected StepUpAuthModal server alert text, got ${JSON.stringify(stepUpAlertText)}`);
  }

  if (CAPTURE_SCREENSHOTS) {
    await page.screenshot({ path: "/tmp/a11y-stepup-modal-error.png", fullPage: false });
  }

  await page.getByRole("button", { name: "取消" }).click();
  await page.unroute("**/api/v1/auth/password");
  await page.unroute("**/api/v1/auth/step-up");

  console.log(
    "[e2e-a11y] PASS /admin/security & StepUpAuthModal: persistent labels, inline role='alert' errors, fieldset/legend scopes, focus management & destructive server Alerts OK",
  );
}

async function verifySystemValidationError(page) {
  await page.goto(`${BASE_URL}/admin/system`, { waitUntil: "domcontentloaded" });
  await waitForAdminReady(page);

  const siteInput = page.getByLabel("站点名称");
  await siteInput.waitFor({ state: "visible", timeout: 10000 });

  await siteInput.fill("");
  await page.getByRole("button", { name: "保存名称" }).click();
  await page.waitForTimeout(250);

  const ariaInvalid = await siteInput.getAttribute("aria-invalid");
  if (ariaInvalid !== "true") {
    throw new Error(`Expected Site name input aria-invalid="true", got ${JSON.stringify(ariaInvalid)}`);
  }

  const describedBy = await siteInput.getAttribute("aria-describedby");
  if (!describedBy) {
    throw new Error("Expected Site name input to have aria-describedby referencing error text");
  }

  const errorIds = describedBy.split(/\s+/).filter(Boolean);
  let visibleErrorText = "";
  for (const id of errorIds) {
    const errEl = page.locator(`[id="${id}"]`);
    if ((await errEl.count()) > 0 && (await errEl.isVisible())) {
      const role = await errEl.getAttribute("role");
      const text = (await errEl.textContent())?.trim() || "";
      if (role === "alert" && text.length > 0) {
        visibleErrorText = text;
        break;
      }
    }
  }
  if (!visibleErrorText) {
    throw new Error(`aria-describedby (${describedBy}) did not reference a visible role="alert" error element`);
  }

  console.log(
    `[e2e-a11y] PASS form validation association: aria-invalid="true", aria-describedby="${describedBy}", error="${visibleErrorText}"`,
  );
}

async function assertMinTargetSize(locator, label, minPx = 24) {
  const count = await locator.count();
  if (count === 0) {
    throw new Error(`Expected at least one button in ${label}, found 0`);
  }
  for (let i = 0; i < count; i++) {
    const btn = locator.nth(i);
    const box = await btn.boundingBox();
    const name = (await btn.getAttribute("aria-label")) || `#${i}`;
    if (!box || box.width < minPx - 0.5 || box.height < minPx - 0.5) {
      throw new Error(
        `Button "${name}" in ${label} has target size ${box ? `${box.width.toFixed(1)}x${box.height.toFixed(1)}` : "null"} (< ${minPx}x${minPx}px)`,
      );
    }
  }
}

async function verifyWorldMapViewportControls(page) {
  await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
  await waitForAdminReady(page);

  const toolbar = page.getByRole("toolbar", { name: /地图视野导航工具栏|Map viewport navigation/ });
  await toolbar.waitFor({ state: "visible", timeout: 10000 });
  await assertMinTargetSize(toolbar.locator("button"), "WorldMapCard toolbar", 24);

  const zoomInBtn = toolbar.getByRole("button", { name: /放大地图|Zoom in map/ });
  const zoomOutBtn = toolbar.getByRole("button", { name: /缩小地图|Zoom out map/ });
  const panLeftBtn = toolbar.getByRole("button", { name: /向左平移地图|Pan map left/ });
  const panUpBtn = toolbar.getByRole("button", { name: /向上平移地图|Pan map up/ });
  const panDownBtn = toolbar.getByRole("button", { name: /向下平移地图|Pan map down/ });
  const panRightBtn = toolbar.getByRole("button", { name: /向右平移地图|Pan map right/ });
  const resetBtn = toolbar.getByRole("button", { name: /重置地图视野|Reset map view/ });

  // At scale === 1, pan, zoom-out, and reset buttons must be disabled.
  for (const [name, btn] of [
    ["zoomOut", zoomOutBtn],
    ["panLeft", panLeftBtn],
    ["panUp", panUpBtn],
    ["panDown", panDownBtn],
    ["panRight", panRightBtn],
    ["reset", resetBtn],
  ]) {
    if (!(await btn.isDisabled())) {
      throw new Error(`Expected WorldMapCard ${name} button to be disabled at scale 1`);
    }
  }

  const mapSvg = page.locator('svg[role="group"][tabindex="0"]').first();
  await mapSvg.waitFor({ state: "visible", timeout: 10000 });
  const worldGroup = mapSvg.locator("g[transform]").first();
  const initialTransform = await worldGroup.getAttribute("transform");

  // Single-pointer zoom-in + pan-right + pan-down.
  await zoomInBtn.click();
  await page.waitForTimeout(150);
  const zoomedTransform = await worldGroup.getAttribute("transform");
  if (!zoomedTransform || zoomedTransform === initialTransform) {
    throw new Error(`Expected WorldMapCard transform to change after zoom-in, got ${zoomedTransform}`);
  }
  if (await panRightBtn.isDisabled()) {
    throw new Error("Expected WorldMapCard panRight button to be enabled after zooming in");
  }

  await panRightBtn.click();
  await page.waitForTimeout(150);
  const pannedTransform = await worldGroup.getAttribute("transform");
  if (!pannedTransform || pannedTransform === zoomedTransform) {
    throw new Error(`Expected WorldMapCard transform to change after pan-right, got ${pannedTransform}`);
  }

  if (CAPTURE_SCREENSHOTS) {
    await page.screenshot({ path: "/tmp/a11y-world-map-toolbar.png", fullPage: false });
  }

  // Verify polite live region updated after control activation.
  const mapCard = mapSvg.locator("xpath=..");
  const liveText = ((await mapCard.locator('[role="status"][aria-live="polite"]').textContent()) || "").trim();
  if (!liveText) {
    throw new Error("Expected WorldMapCard aria-live='polite' status region to announce viewport change");
  }

  // Reset via toolbar button.
  await resetBtn.click();
  await page.waitForTimeout(150);
  if (!(await panRightBtn.isDisabled())) {
    throw new Error("Expected WorldMapCard panRight button to be disabled after reset");
  }

  // Keyboard navigation on focused SVG (+, ArrowRight, -, 0).
  await mapSvg.focus();
  await page.keyboard.press("+");
  await page.waitForTimeout(120);
  const kbZoomedTransform = await worldGroup.getAttribute("transform");
  if (!kbZoomedTransform || kbZoomedTransform === initialTransform) {
    throw new Error(`Expected WorldMapCard '+' key to zoom map, got ${kbZoomedTransform}`);
  }

  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(120);
  const kbPannedTransform = await worldGroup.getAttribute("transform");
  if (!kbPannedTransform || kbPannedTransform === kbZoomedTransform) {
    throw new Error(`Expected WorldMapCard ArrowRight key to pan map, got ${kbPannedTransform}`);
  }

  await page.keyboard.press("0");
  await page.waitForTimeout(120);
  const kbResetTransform = await worldGroup.getAttribute("transform");
  if (kbResetTransform !== "translate(0, 0) scale(1)") {
    throw new Error(`Expected WorldMapCard '0' key to reset map, got ${kbResetTransform}`);
  }

  // Verify focused cluster marker still responds to Enter/Escape without SVG keydown interference.
  const clusterMarker = mapSvg.locator('g[role="button"][tabindex="0"]').first();
  if ((await clusterMarker.count()) > 0) {
    await clusterMarker.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(100);
    const afterClusterArrow = await worldGroup.getAttribute("transform");
    if (afterClusterArrow !== "translate(0, 0) scale(1)") {
      throw new Error("Expected ArrowRight on focused cluster marker not to pan the map");
    }
  }

  console.log("[e2e-a11y] PASS WorldMapCard: 2D toolbar (>=24px), single-pointer & keyboard zoom/pan/reset, aria-live OK");
}

async function verifyAreaChartViewportControls(page) {
  await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
  await waitForAdminReady(page);

  // Click the first visible node row/card button to open NodeDetailDrawer which renders AreaChart.
  const firstNodeTrigger = page
    .locator("table tbody tr button:visible, [data-slot='card'] button:visible")
    .filter({ hasText: /tokyo|frankfurt|singapore|virginia|sydney|london|东京|法兰克福|新加坡|节点/i })
    .first();
  if ((await firstNodeTrigger.count()) > 0) {
    await firstNodeTrigger.click();
  } else {
    // Fallback: click first visible table row in fleet view.
    await page.locator("table tbody tr:visible").first().click();
  }

  const toolbar = page.getByRole("toolbar", { name: /图表视野导航工具栏|Chart viewport navigation/ }).first();
  await toolbar.waitFor({ state: "visible", timeout: 15000 });
  await assertMinTargetSize(toolbar.locator("button"), "AreaChart toolbar", 24);

  const zoomInBtn = toolbar.getByRole("button", { name: /放大时间范围|Zoom in time range/ });
  const zoomOutBtn = toolbar.getByRole("button", { name: /缩小时间范围|Zoom out time range/ });
  const panEarlierBtn = toolbar.getByRole("button", { name: /向更早时间平移|Pan earlier in time/ });
  const panLaterBtn = toolbar.getByRole("button", { name: /向更晚时间平移|Pan later in time/ });
  const resetBtn = toolbar.getByRole("button", { name: /重置时间范围|Reset time range/ });

  // Initially not zoomed: zoomOut, panEarlier, panLater, reset must be disabled.
  for (const [name, btn] of [
    ["zoomOut", zoomOutBtn],
    ["panEarlier", panEarlierBtn],
    ["panLater", panLaterBtn],
    ["reset", resetBtn],
  ]) {
    if (!(await btn.isDisabled())) {
      throw new Error(`Expected AreaChart ${name} button to be disabled initially`);
    }
  }

  // Click zoom-in -> enables pan & reset buttons and updates zoom percentage.
  await zoomInBtn.click();
  await page.waitForTimeout(200);
  if (await resetBtn.isDisabled()) {
    throw new Error("Expected AreaChart reset button to be enabled after zoom-in");
  }
  if (await panEarlierBtn.isDisabled()) {
    throw new Error("Expected AreaChart panEarlier button to be enabled after zoom-in");
  }

  await panEarlierBtn.click();
  await page.waitForTimeout(150);
  if (await panLaterBtn.isDisabled()) {
    throw new Error("Expected AreaChart panLater button to be enabled after panning earlier");
  }

  if (CAPTURE_SCREENSHOTS) {
    await page.screenshot({ path: "/tmp/a11y-area-chart-toolbar.png", fullPage: false });
  }

  // Verify polite live region updated.
  const chartHost = toolbar.locator("xpath=../..");
  const liveText = ((await chartHost.locator('[role="status"][aria-live="polite"]').textContent()) || "").trim();
  if (!liveText) {
    throw new Error("Expected AreaChart aria-live='polite' status region to announce range change");
  }

  // Reset via button.
  await resetBtn.click();
  await page.waitForTimeout(150);
  if (!(await resetBtn.isDisabled())) {
    throw new Error("Expected AreaChart reset button to be disabled after reset");
  }

  // Keyboard zoom/pan/reset on focused chart wrapper.
  const chartWrapper = chartHost.locator('[tabindex="0"][aria-roledescription]').first();
  await chartWrapper.focus();
  await page.keyboard.press("+");
  await page.waitForTimeout(150);
  if (await resetBtn.isDisabled()) {
    throw new Error("Expected AreaChart '+' key to zoom in");
  }
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(150);
  await page.keyboard.press("0");
  await page.waitForTimeout(150);
  if (!(await resetBtn.isDisabled())) {
    throw new Error("Expected AreaChart '0' key to reset zoom");
  }

  const drawerViolations = await runAxeAudit(page, "NodeDetailDrawer (AreaChart toolbar)");
  if (drawerViolations.length > 0) {
    throw new Error("axe violations found in NodeDetailDrawer with AreaChart toolbar");
  }

  console.log("[e2e-a11y] PASS AreaChart: 1D toolbar (>=24px), single-pointer & keyboard zoom/pan/reset, aria-live OK");
}

async function verifyBorderBeamReducedMotion(browser) {
  const reducedContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  try {
    const page = await reducedContext.newPage();

    // Ensure at least one firing alert event exists so OverviewView mounts BorderBeam deterministically.
    await page.route("**/api/v1/alerts/events*", async (route) => {
      const response = await route.fetch();
      let envelope = { ok: true, data: [] };
      try {
        const json = await response.json();
        if (json && typeof json === "object" && Array.isArray(json.data)) {
          envelope = json;
        }
      } catch {
        envelope = { ok: true, data: [] };
      }
      if (!envelope.data.some((ev) => ev && ev.status === "firing")) {
        envelope = {
          ...envelope,
          ok: true,
          data: [
            {
              id: "a11y-reduced-motion-firing-event",
              rule_id: "a11y-rule",
              rule_name: "High CPU",
              node_id: "demo-node-1",
              node_name: "demo-node-1",
              status: "firing",
              value: 96.4,
              message: "CPU usage exceeded threshold",
              started_at: Math.floor(Date.now() / 1000) - 60,
              resolved_at: 0,
            },
            ...envelope.data,
          ],
        };
      }
      await route.fulfill({
        response,
        contentType: "application/json",
        body: JSON.stringify(envelope),
      });
    });

    // Start on /admin/fleet and navigate to /admin (OverviewView with active alert KPI card).
    await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const beams = page.locator("[data-border-beam]");
    await beams.first().waitFor({ state: "attached", timeout: 10000 });

    const count = await beams.count();
    if (count === 0) {
      throw new Error("Expected at least one BorderBeam element on /admin");
    }

    const inspectBeams = async () =>
      page.evaluate(() => {
        const beamEls = Array.from(document.querySelectorAll("[data-border-beam]"));
        const beamMeta = beamEls.map((el) => ({
          mode: el.getAttribute("data-border-beam"),
          ariaHidden: el.getAttribute("aria-hidden"),
          childCount: el.children.length,
        }));

        const offsetValues = [];
        for (const el of document.querySelectorAll("*")) {
          const inlineOffset = el.style?.offsetDistance || "";
          const computed = window.getComputedStyle(el);
          const computedOffsetPath = computed.offsetPath || "";
          const computedOffsetDistance = computed.offsetDistance || "";
          if (
            inlineOffset !== "" ||
            (computedOffsetPath && computedOffsetPath !== "none")
          ) {
            offsetValues.push({
              tag: el.tagName,
              inlineOffset,
              computedOffsetPath,
              computedOffsetDistance,
            });
          }
        }
        return { beamMeta, offsetValues };
      });

    const firstSample = await inspectBeams();
    await page.waitForTimeout(1000);
    const secondSample = await inspectBeams();

    for (const beam of firstSample.beamMeta) {
      if (beam.ariaHidden !== "true") {
        throw new Error(
          `Expected BorderBeam wrapper aria-hidden="true", got ${JSON.stringify(beam.ariaHidden)}`,
        );
      }
      if (beam.mode !== "static") {
        throw new Error(
          `Expected BorderBeam data-border-beam="static" under reduced motion, got ${JSON.stringify(beam.mode)}`,
        );
      }
      if (beam.childCount !== 0) {
        throw new Error(
          `Expected static BorderBeam fallback to skip animated motion.div children, found ${beam.childCount}`,
        );
      }
    }

    if (
      firstSample.offsetValues.length > 0 ||
      secondSample.offsetValues.length > 0
    ) {
      const changed =
        JSON.stringify(firstSample.offsetValues) !==
        JSON.stringify(secondSample.offsetValues);
      throw new Error(
        `Expected no active offsetDistance/offsetPath elements under reduced motion (changed=${changed}): ${JSON.stringify(secondSample.offsetValues)}`,
      );
    }

    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({
        path: "/tmp/a11y-overview-reduced-motion.png",
        fullPage: false,
      });
    }

    console.log(
      `[e2e-a11y] PASS BorderBeam reduced-motion: ${count} static fallback(s), aria-hidden="true", 0 animated offsetDistance elements`,
    );
  } finally {
    await reducedContext.close();
  }
}

async function verifyStatusIndicatorsAndMapPins(browser) {
  // 1. Desktop public table (1280x800)
  const desktopCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await desktopCtx.newPage();
    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const tableModeBtn = page.locator('button[aria-label="高密度分组表格视图"]');
    await tableModeBtn.waitFor({ state: "visible", timeout: 10000 });
    await tableModeBtn.click();
    await page.waitForTimeout(300);

    const desktopCheck = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('table[data-slot="table"] tbody tr')).filter(
        (tr) => !tr.querySelector("td[colspan]"),
      );
      const statusRegex = /^(在线|波动|维护|离线|Online|Degraded|Maintenance|Offline)$/;
      const issues = [];
      for (const row of rows) {
        if (row.querySelector("span.h-2.w-2.rounded-full")) {
          issues.push("Found bare color-only h-2 w-2 dot in desktop row");
        }
        const badge = row.querySelector('[data-slot="badge"]');
        const mark = badge?.querySelector('[data-static="true"] svg');
        const label = badge?.textContent?.trim() || "";
        if (!badge || !mark || !statusRegex.test(label)) {
          issues.push(`Desktop row missing static StatusMark badge + label (got "${label}")`);
        }
      }
      return { rowCount: rows.length, issues };
    });

    if (desktopCheck.rowCount === 0 || desktopCheck.issues.length > 0) {
      throw new Error(
        `Desktop public table status check failed (rows=${desktopCheck.rowCount}): ${desktopCheck.issues.join("; ")}`,
      );
    }
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-public-table-badges.png", fullPage: false });
    }
    console.log(`[e2e-a11y] PASS desktop public table: ${desktopCheck.rowCount}/${desktopCheck.rowCount} rows have static StatusMark + visible text`);

    // 2. Admin WorldMapCard geometric pins & legend + WS pill (1280x800)
    await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const expandMapBtn = page.locator('button[title="展开全宽地图"]');
    if ((await expandMapBtn.count()) > 0 && (await expandMapBtn.first().isVisible())) {
      await expandMapBtn.first().click();
      await page.waitForTimeout(300);
    }

    const mapCheck = await page.evaluate(() => {
      const legendOnline = Boolean(document.querySelector('[data-map-legend="online"] svg circle'));
      const legendPartial = Boolean(document.querySelector('[data-map-legend="partial"] svg polygon'));
      const legendOffline = Boolean(
        document.querySelector('[data-map-legend="offline"] svg rect') &&
          document.querySelector('[data-map-legend="offline"] svg path'),
      );
      const pins = Array.from(document.querySelectorAll('svg[role="group"] g[role="button"]'));
      const shapes = new Set();
      const issues = [];
      for (const pin of pins) {
        const label = (pin.getAttribute("aria-label") || "").trim();
        if (!label) issues.push("Cluster pin missing aria-label");
        const shapeEl = pin.querySelector("[data-cluster-shape]");
        if (!shapeEl) {
          issues.push(`Cluster pin "${label}" missing data-cluster-shape`);
        } else {
          shapes.add(shapeEl.getAttribute("data-cluster-shape"));
        }
      }
      return {
        legendOk: legendOnline && legendPartial && legendOffline,
        pinCount: pins.length,
        shapes: Array.from(shapes),
        issues,
      };
    });

    if (!mapCheck.legendOk || mapCheck.pinCount === 0 || mapCheck.issues.length > 0) {
      throw new Error(`WorldMapCard geometric pin check failed: ${JSON.stringify(mapCheck)}`);
    }
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-world-map-pins.png", fullPage: false });
    }
    console.log(
      `[e2e-a11y] PASS WorldMapCard: ${mapCheck.pinCount} geometric pins (${mapCheck.shapes.join(", ")}) matching legend`,
    );

    // Verify Admin WS pill with NodeDetailDrawer open at 1280x800
    await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);
    await page.locator("table tbody tr:visible").first().click();
    await page.waitForTimeout(400);

    const wsDrawerCheck = await page.evaluate(() => {
      const pill = document.querySelector('[role="status"][data-ws-status]');
      if (!pill) return { ok: false, reason: "Missing [role=status][data-ws-status]" };
      const svg = pill.querySelector("svg");
      const text = (pill.textContent || "").trim();
      const labelSpan = pill.querySelector("span.sr-only");
      const display = labelSpan ? window.getComputedStyle(labelSpan).display : null;
      return {
        ok: Boolean(svg) && text.length > 0 && display !== "none",
        text,
        display,
      };
    });
    if (!wsDrawerCheck.ok) {
      throw new Error(`Admin WS pill check with drawer at 1280x800 failed: ${JSON.stringify(wsDrawerCheck)}`);
    }
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-admin-drawer-ws.png", fullPage: false });
    }
    console.log(`[e2e-a11y] PASS admin WS pill (1280x800 docked drawer): text="${wsDrawerCheck.text}", display="${wsDrawerCheck.display}"`);
  } finally {
    await desktopCtx.close();
  }

  // 3. Narrow tablet admin WS pill (900x768)
  const tabletCtx = await browser.newContext({ viewport: { width: 900, height: 768 } });
  try {
    const page = await tabletCtx.newPage();
    await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const wsTabletCheck = await page.evaluate(() => {
      const pill = document.querySelector('[role="status"][data-ws-status]');
      if (!pill) return { ok: false, reason: "Missing [role=status][data-ws-status]" };
      const svg = pill.querySelector("svg");
      const text = (pill.textContent || "").trim();
      const labelSpan = pill.querySelector("span.sr-only");
      const display = labelSpan ? window.getComputedStyle(labelSpan).display : null;
      return {
        ok: Boolean(svg) && text.length > 0 && display !== "none",
        text,
        display,
      };
    });
    if (!wsTabletCheck.ok) {
      throw new Error(`Admin WS pill check at 900x768 failed: ${JSON.stringify(wsTabletCheck)}`);
    }
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-admin-narrow-ws.png", fullPage: false });
    }
    console.log(`[e2e-a11y] PASS admin WS pill (900x768): text="${wsTabletCheck.text}", display="${wsTabletCheck.display}"`);
  } finally {
    await tabletCtx.close();
  }

  // 4. Mobile public header & compact list (390x844)
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await mobileCtx.newPage();
    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const tableModeBtn = page.locator('button[aria-label="高密度分组表格视图"]');
    await tableModeBtn.waitFor({ state: "visible", timeout: 10000 });
    await tableModeBtn.click();
    await page.waitForTimeout(300);

    const mobileCheck = await page.evaluate(() => {
      const header = document.querySelector("header");
      const headerStatus = header?.querySelector('[role="status"][data-static="true"]');
      const headerSvg = headerStatus?.querySelector("svg");
      const headerText = (headerStatus?.textContent || "").trim();
      const bareHeaderDot = Boolean(header?.querySelector("span.h-2.w-2.rounded-full"));

      const statusRegex = /^(在线|波动|维护|离线|Online|Degraded|Maintenance|Offline)$/;
      const rowBadges = Array.from(document.querySelectorAll('main button [data-slot="badge"]'));
      const bareRowDots = document.querySelectorAll("main button span.h-2.w-2.rounded-full").length;
      const validBadges = rowBadges.filter((badge) => {
        const hasSvg = Boolean(badge.querySelector('[data-static="true"] svg'));
        const txt = (badge.textContent || "").trim();
        return hasSvg && statusRegex.test(txt);
      }).length;

      return {
        headerOk: Boolean(headerStatus && headerSvg && headerText.length > 0 && !bareHeaderDot),
        headerText,
        bareRowDots,
        rowBadgesCount: rowBadges.length,
        validBadges,
      };
    });

    if (
      !mobileCheck.headerOk ||
      mobileCheck.bareRowDots > 0 ||
      mobileCheck.rowBadgesCount === 0 ||
      mobileCheck.validBadges !== mobileCheck.rowBadgesCount
    ) {
      throw new Error(`Mobile public status check failed: ${JSON.stringify(mobileCheck)}`);
    }
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-public-mobile-list.png", fullPage: false });
    }
    console.log(
      `[e2e-a11y] PASS mobile public view (390x844): header="${mobileCheck.headerText}", ${mobileCheck.validBadges} mobile row badges, 0 bare dots`,
    );
  } finally {
    await mobileCtx.close();
  }
}

async function verifyMenuRadioAndAccessibleNames(browser) {
  // 1. Mobile "/" appearance menu at 390x844: axe aria-required-children + ArrowDown roving focus + role=menuitemradio + aria-checked
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await mobileCtx.newPage();
    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const appearanceBtn = page.getByRole("button", { name: "外观与语言" });
    await appearanceBtn.waitFor({ state: "visible", timeout: 10000 });
    await appearanceBtn.click();
    await page.waitForTimeout(250);

    const menu = page.locator('[role="menu"]').first();
    await menu.waitFor({ state: "visible", timeout: 5000 });

    const mobileMenuAxe = await new AxeBuilder({ page })
      .withRules(["aria-required-children", "aria-required-parent", "aria-roles"])
      .analyze();
    if ((mobileMenuAxe.violations || []).length > 0) {
      throw new Error(
        `Mobile appearance menu axe violations: ${mobileMenuAxe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.failureSummary).join(" | ")}`).join("; ")}`,
      );
    }

    // Verify ArrowDown reaches every menuitemradio entry with aria-checked
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(150);

    const radioInfo = await page.evaluate(() => {
      const menuEl = document.querySelector('[role="menu"]');
      const radios = Array.from(menuEl?.querySelectorAll('[role="menuitemradio"]') || []);
      const rawButtons = Array.from(menuEl?.querySelectorAll("button") || []);
      const active = document.activeElement;
      return {
        rawButtonCount: rawButtons.length,
        radios: radios.map((el) => ({
          text: (el.textContent || "").trim(),
          ariaChecked: el.getAttribute("aria-checked"),
          isFocused: el === active,
        })),
      };
    });

    if (radioInfo.rawButtonCount !== 0) {
      throw new Error(`Expected 0 raw <button> elements inside mobile role="menu", found ${radioInfo.rawButtonCount}`);
    }
    if (radioInfo.radios.length === 0) {
      throw new Error("Expected at least 1 role='menuitemradio' inside mobile appearance menu");
    }
    if (!radioInfo.radios.some((r) => r.ariaChecked === "true")) {
      throw new Error(`Expected an active aria-checked="true" radio item in mobile menu, got ${JSON.stringify(radioInfo.radios)}`);
    }
    if (!radioInfo.radios.some((r) => r.isFocused)) {
      throw new Error(`Expected ArrowDown to focus a palette role="menuitemradio" in mobile menu, got ${JSON.stringify(radioInfo.radios)}`);
    }

    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-mobile-appearance-menu.png", fullPage: false });
    }
    console.log(
      `[e2e-a11y] PASS mobile appearance menu (390x844): 0 aria-required-children violations, ${radioInfo.radios.length} menuitemradio(s), ArrowDown focus OK`,
    );

    // 2. Mobile NodeDetailDrawer actions button at 390x844: explicit DOM text accessible name ("操作") via CDP AXTree
    const nodesResp = await page.request.get(`${BASE_URL}/api/v1/nodes`);
    const nodesJson = await nodesResp.json();
    const firstNodeId = nodesJson?.data?.[0]?.id;
    if (!firstNodeId) {
      throw new Error(`Expected at least one node from /api/v1/nodes, got ${JSON.stringify(nodesJson)}`);
    }

    await page.goto(`${BASE_URL}/admin?node=${encodeURIComponent(firstNodeId)}`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);
    await page.waitForTimeout(500);

    const mobileActionsBtn = page.locator('button[title="更多节点操作"]').first();
    await mobileActionsBtn.waitFor({ state: "visible", timeout: 10000 });
    const cdpMobile = await mobileCtx.newCDPSession(page);
    const mobileAx = await cdpMobile.send("Accessibility.getFullAXTree");
    const mobileActionNode = (mobileAx.nodes || []).find(
      (n) =>
        n.role?.value === "button" &&
        n.name?.value === "操作" &&
        Array.isArray(n.name?.sources) &&
        n.name.sources.some((s) => s.type === "contents" && s.value?.value === "操作"),
    );
    if (!mobileActionNode) {
      const fallbackText = await mobileActionsBtn.innerText().catch(() => "");
      const textContent = await mobileActionsBtn.textContent();
      throw new Error(
        `Expected mobile NodeDetailDrawer actions button to have CDP AX name "操作" from DOM contents (innerText=${JSON.stringify(fallbackText)}, textContent=${JSON.stringify(textContent)})`,
      );
    }
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-mobile-node-drawer.png", fullPage: false });
    }
    console.log('[e2e-a11y] PASS mobile NodeDetailDrawer (390x844): actions button AX name "操作" from DOM contents');
  } finally {
    await mobileCtx.close();
  }

  // 3. Desktop "/" PaletteSwitcher + "/admin" WorldMapCard label-in-name (zh-CN & en-US) + NodeDetailDrawer at 1440x900
  const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await desktopCtx.newPage();
    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const paletteTrigger = page.locator('button[aria-label*="切换配色方案"]').first();
    await paletteTrigger.waitFor({ state: "visible", timeout: 10000 });
    await paletteTrigger.click();
    await page.waitForTimeout(250);

    const desktopRadios = await page.locator('[role="menu"] [role="menuitemradio"]').evaluateAll((els) =>
      els.map((el) => ({
        text: (el.textContent || "").trim(),
        ariaChecked: el.getAttribute("aria-checked"),
      })),
    );
    if (desktopRadios.length === 0 || !desktopRadios.some((r) => r.ariaChecked === "true")) {
      throw new Error(`Expected desktop PaletteSwitcher to expose menuitemradio with aria-checked="true", got ${JSON.stringify(desktopRadios)}`);
    }
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-desktop-palette-switcher.png", fullPage: false });
    }
    await page.keyboard.press("Escape");
    console.log(`[e2e-a11y] PASS desktop PaletteSwitcher (1440x900): ${desktopRadios.length} menuitemradio(s), aria-checked="true" OK`);

    // WorldMapCard on /admin: verify label-content-name-mismatch & visible badge prefix in zh-CN and en-US
    await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    for (const localeLabel of ["zh-CN", "en-US"]) {
      if (localeLabel === "en-US") {
        await page.evaluate(() => {
          window.localStorage.setItem("beacon_locale", "en-US");
        });
        await page.reload({ waitUntil: "domcontentloaded" });
        await waitForAdminReady(page);
      }

      const docLang = await page.evaluate(() => document.documentElement.lang);
      if (docLang !== localeLabel) {
        throw new Error(`Expected document.documentElement.lang to be "${localeLabel}", got "${docLang}"`);
      }

      const pin = page.locator('svg[role="group"] g[role="button"][tabindex="0"]').first();
      await pin.waitFor({ state: "visible", timeout: 10000 });
      await pin.focus();
      await page.waitForTimeout(200);

      const pinCheck = await pin.evaluate((el) => {
        const ariaLabel = (el.getAttribute("aria-label") || "").trim();
        const visibleTexts = Array.from(el.querySelectorAll("text"))
          .filter((t) => !t.closest('[aria-hidden="true"]'))
          .map((t) => (t.textContent || "").trim())
          .filter(Boolean);
        return { ariaLabel, visibleTexts };
      });
      if (pinCheck.visibleTexts.length === 0) {
        throw new Error(`Expected active WorldMapCard pin (${localeLabel}) to render visible badge text`);
      }
      if (!pinCheck.ariaLabel.startsWith(pinCheck.visibleTexts[0])) {
        throw new Error(
          `Expected WorldMapCard pin (${localeLabel}) aria-label "${pinCheck.ariaLabel}" to start with visible badge "${pinCheck.visibleTexts[0]}"`,
        );
      }
      if (localeLabel === "en-US" && !pinCheck.ariaLabel.includes("nodes online")) {
        throw new Error(`Expected en-US WorldMapCard pin aria-label to include "nodes online", got "${pinCheck.ariaLabel}"`);
      }

      const mapAxe = await new AxeBuilder({ page })
        .withRules(["label-content-name-mismatch"])
        .analyze();
      if ((mapAxe.violations || []).length > 0) {
        throw new Error(
          `WorldMapCard (${localeLabel}) label-content-name-mismatch violations: ${mapAxe.violations.map((v) => v.nodes.map((n) => n.failureSummary).join(" | ")).join("; ")}`,
        );
      }

      if (CAPTURE_SCREENSHOTS && localeLabel === "zh-CN") {
        await page.screenshot({ path: "/tmp/a11y-world-map-active-pin.png", fullPage: false });
      }
      console.log(
        `[e2e-a11y] PASS WorldMapCard (${localeLabel}): 0 label-content-name-mismatch violations, aria-label="${pinCheck.ariaLabel}"`,
      );
    }

    await page.evaluate(() => {
      window.localStorage.setItem("beacon_locale", "zh-CN");
    });

    // Desktop NodeDetailDrawer actions button at 1440x900
    await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);
    await page.locator("table tbody tr:visible").first().click();
    await page.waitForTimeout(400);

    const desktopActionsBtn = page.locator('button[title="更多节点操作"]').first();
    await desktopActionsBtn.waitFor({ state: "visible", timeout: 10000 });
    const cdpDesktop = await desktopCtx.newCDPSession(page);
    const desktopAx = await cdpDesktop.send("Accessibility.getFullAXTree");
    const desktopActionNode = (desktopAx.nodes || []).find(
      (n) =>
        n.role?.value === "button" &&
        n.name?.value === "操作" &&
        Array.isArray(n.name?.sources) &&
        n.name.sources.some((s) => s.type === "contents" && s.value?.value === "操作"),
    );
    if (!desktopActionNode) {
      throw new Error('Expected desktop NodeDetailDrawer actions button to have CDP AX name "操作" from DOM contents');
    }
    console.log('[e2e-a11y] PASS desktop NodeDetailDrawer (1440x900): actions button AX name "操作" from DOM contents');
  } finally {
    await desktopCtx.close();
  }
}

async function assertTabsContentFocusRing(page, label, rootLocator = page) {
  const activeTab = rootLocator.locator('[role="tab"][aria-selected="true"]:visible').first();
  await activeTab.waitFor({ state: "visible", timeout: 10000 });
  await activeTab.focus();

  let info = null;
  for (let step = 0; step < 6; step++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(100);
    info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || !(el instanceof HTMLElement)) return null;
      const style = window.getComputedStyle(el);
      return {
        role: el.getAttribute("role"),
        slot: el.getAttribute("data-slot"),
        focusVisible: el.matches(":focus-visible"),
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        boxShadow: style.boxShadow,
      };
    });
    if (info && info.role === "tabpanel") break;
  }

  if (!info || info.role !== "tabpanel") {
    throw new Error(
      `Expected Tab from active tab on ${label} to land on [role="tabpanel"], got ${JSON.stringify(info)}`,
    );
  }
  if (!info.focusVisible) {
    throw new Error(`Expected [role="tabpanel"] on ${label} to match :focus-visible`);
  }
  if (!info.outlineStyle || info.outlineStyle === "none") {
    throw new Error(
      `Expected [role="tabpanel"] on ${label} to have non-none outlineStyle, got ${JSON.stringify(info)}`,
    );
  }
  if (!info.boxShadow || info.boxShadow === "none") {
    throw new Error(
      `Expected [role="tabpanel"] on ${label} to have non-none boxShadow focus ring, got ${JSON.stringify(info)}`,
    );
  }
  console.log(
    `[e2e-a11y] PASS TabsContent focus-visible on ${label} (outline=${info.outlineWidth} ${info.outlineStyle}, boxShadow present)`,
  );
}

async function verifyOverlayFocusAndTabsAccessibility(browser) {
  // 1. Modal NodeDetailDrawer focus restoration on / (1280x800)
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);

      const trigger = page
        .locator('main button:visible')
        .filter({ hasText: /tokyo|frankfurt|singapore|virginia|sydney|london|东京|法兰克福|新加坡|节点/i })
        .first();
      await trigger.waitFor({ state: "visible", timeout: 10000 });
      await trigger.evaluate((el) => {
        window.__expectedTrigger = el;
      });
      await trigger.focus();
      await page.keyboard.press("Enter");

      const sheet = page.locator('[data-slot="sheet-content"][role="dialog"]').first();
      await sheet.waitFor({ state: "visible", timeout: 10000 });
      await page.waitForTimeout(200);

      const focusInsideSheet = await page.evaluate(() => {
        const s = document.querySelector('[data-slot="sheet-content"][role="dialog"]');
        return Boolean(s && s.contains(document.activeElement));
      });
      if (!focusInsideSheet) {
        throw new Error("Expected modal NodeDetailDrawer on / to move focus inside SheetContent");
      }

      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden", timeout: 10000 });
      await page.waitForTimeout(200);

      const restoredPublic = await page.evaluate(() => ({
        matches: document.activeElement === window.__expectedTrigger,
        tag: document.activeElement?.tagName || "",
      }));
      if (!restoredPublic.matches) {
        throw new Error(
          `Expected Escape on / modal NodeDetailDrawer to restore focus to triggering button, got ${JSON.stringify(restoredPublic)}`,
        );
      }
      console.log("[e2e-a11y] PASS modal NodeDetailDrawer on / (1280x800): Escape restores focus to trigger");
    } finally {
      await ctx.close();
    }
  }

  // 2. Modal NodeDetailDrawer focus restoration on /admin/fleet (1024x800)
  {
    const ctx = await browser.newContext({ viewport: { width: 1024, height: 800 } });
    try {
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);

      const trigger = page
        .locator("table tbody tr button:visible")
        .filter({ hasText: /tokyo|frankfurt|singapore|virginia|sydney|london|东京|法兰克福|新加坡|节点/i })
        .first();
      await trigger.waitFor({ state: "visible", timeout: 10000 });
      await trigger.evaluate((el) => {
        window.__expectedTrigger = el;
      });
      await trigger.focus();
      await page.keyboard.press("Enter");

      const sheet = page.locator('[data-slot="sheet-content"][role="dialog"]').first();
      await sheet.waitFor({ state: "visible", timeout: 10000 });
      await page.waitForTimeout(200);

      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden", timeout: 10000 });
      await page.waitForTimeout(200);

      const restoredFleetModal = await page.evaluate(() => ({
        matches: document.activeElement === window.__expectedTrigger,
        tag: document.activeElement?.tagName || "",
      }));
      if (!restoredFleetModal.matches) {
        throw new Error(
          `Expected Escape on /admin/fleet (1024x800) modal NodeDetailDrawer to restore focus to trigger, got ${JSON.stringify(restoredFleetModal)}`,
        );
      }
      console.log("[e2e-a11y] PASS modal NodeDetailDrawer on /admin/fleet (1024x800): Escape restores focus to trigger");
    } finally {
      await ctx.close();
    }
  }

  // 3. Docked NodeDetailDrawer on /admin/fleet & /admin (1280x800) + nested overlay Escape + TabsContent
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await ctx.newPage();

      // 3a. /admin/fleet docked focus + nested overlays + TabsContent
      await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);

      const fleetTrigger = page
        .locator("table tbody tr button:visible")
        .filter({ hasText: /tokyo|frankfurt|singapore|virginia|sydney|london|东京|法兰克福|新加坡|节点/i })
        .first();
      await fleetTrigger.waitFor({ state: "visible", timeout: 10000 });
      await fleetTrigger.evaluate((el) => {
        window.__expectedTrigger = el;
      });
      await fleetTrigger.focus();
      await page.keyboard.press("Enter");

      const aside = page.locator('aside[aria-label^="节点详情："]').first();
      await aside.waitFor({ state: "visible", timeout: 10000 });
      await page.waitForTimeout(200);

      const assertDockedAsideFocusVisible = async (label) => {
        const check = await page.evaluate(() => {
          const el = document.querySelector('aside[aria-label^="节点详情："]');
          if (!el) return { found: false };
          const style = getComputedStyle(el);
          return {
            found: true,
            tabIndex: el.getAttribute("tabindex"),
            isActive: document.activeElement === el,
            containsActive: el.contains(document.activeElement),
            matchesFocusVisible: el.matches(":focus-visible"),
            outlineStyle: style.outlineStyle,
            outlineWidth: style.outlineWidth,
            boxShadow: style.boxShadow,
            ariaLabel: el.getAttribute("aria-label") || "",
          };
        });
        if (
          !check.found ||
          check.tabIndex !== "-1" ||
          !check.isActive ||
          !check.matchesFocusVisible ||
          check.outlineStyle === "none" ||
          !check.boxShadow ||
          check.boxShadow === "none"
        ) {
          throw new Error(
            `Expected docked <aside> (${label}) to match :focus-visible with visible inset outline & ring boxShadow, got ${JSON.stringify(check)}`,
          );
        }
        return check;
      };

      const initialFleetAside = await assertDockedAsideFocusVisible("/admin/fleet open");

      // Alt+ArrowRight switches node while keeping focus & focus-visible indicator on docked <aside>
      await page.keyboard.press("Alt+ArrowRight");
      await page.waitForTimeout(200);
      const switchedFleetAside = await assertDockedAsideFocusVisible("/admin/fleet Alt+ArrowRight");
      if (switchedFleetAside.ariaLabel === initialFleetAside.ariaLabel) {
        throw new Error(
          `Expected Alt+ArrowRight on docked <aside> to switch node from "${initialFleetAside.ariaLabel}", got "${switchedFleetAside.ariaLabel}"`,
        );
      }

      // Check TabsContent focus-visible ring inside NodeDetailDrawer
      await assertTabsContentFocusRing(page, "NodeDetailDrawer (docked)", aside);

      // Nested DropdownMenu Escape should close menu only and keep <aside> open
      const actionsBtn = aside.locator('button[title="更多节点操作"]').first();
      await actionsBtn.click();
      const menu = page.locator('[role="menu"][data-state="open"]').first();
      await menu.waitFor({ state: "visible", timeout: 5000 });
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden", timeout: 5000 });
      await page.waitForTimeout(150);
      if (!(await aside.isVisible())) {
        throw new Error("Expected Escape inside DropdownMenu to keep docked <aside> open");
      }

      // Nested ConfirmDialog Escape should close dialog only and keep <aside> open
      await actionsBtn.click();
      await menu.waitFor({ state: "visible", timeout: 5000 });
      await menu.getByRole("menuitem", { name: "移除节点" }).click();
      const alertDialog = page.locator('[role="alertdialog"][data-state="open"]').first();
      await alertDialog.waitFor({ state: "visible", timeout: 5000 });
      await page.keyboard.press("Escape");
      await alertDialog.waitFor({ state: "hidden", timeout: 5000 });
      await page.waitForTimeout(150);
      if (!(await aside.isVisible())) {
        throw new Error("Expected Escape inside ConfirmDialog to keep docked <aside> open");
      }

      // Nested NodeTerminalModal Escape should close modal only and keep <aside> open
      const terminalBtn = aside.getByRole("button", { name: "终端" }).first();
      if ((await terminalBtn.count()) > 0 && (await terminalBtn.isVisible())) {
        await terminalBtn.click();
        const termDialog = page.locator('[role="dialog"][data-state="open"]').first();
        await termDialog.waitFor({ state: "visible", timeout: 5000 });
        await page.keyboard.press("Escape");
        await termDialog.waitFor({ state: "hidden", timeout: 5000 });
        await page.waitForTimeout(150);
        if (!(await aside.isVisible())) {
          throw new Error("Expected Escape inside NodeTerminalModal to keep docked <aside> open");
        }
      }

      if (CAPTURE_SCREENSHOTS) {
        await page.screenshot({ path: "/tmp/a11y-docked-drawer.png", fullPage: false });
      }

      // Now Escape closes docked <aside> and returns focus to the triggering row button
      await page.keyboard.press("Escape");
      await aside.waitFor({ state: "hidden", timeout: 10000 });
      await page.waitForTimeout(200);

      const restoredDockedFleet = await page.evaluate(() => ({
        matches: document.activeElement === window.__expectedTrigger,
        tag: document.activeElement?.tagName || "",
      }));
      if (!restoredDockedFleet.matches) {
        throw new Error(
          `Expected Escape on docked /admin/fleet <aside> to restore focus to trigger, got ${JSON.stringify(restoredDockedFleet)}`,
        );
      }
      console.log(
        "[e2e-a11y] PASS docked NodeDetailDrawer on /admin/fleet (1280x800): focus in, nested Escape guards, Escape close & focus return OK",
      );

      // 3b. /admin docked focus + Escape return
      await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      const overviewTrigger = page
        .locator("table tbody tr button:visible")
        .filter({ hasText: /tokyo|frankfurt|singapore|virginia|sydney|london|hk|sg|us|jp|de|东京|法兰克福|新加坡|香港/i })
        .first();
      await overviewTrigger.waitFor({ state: "visible", timeout: 10000 });
      await overviewTrigger.evaluate((el) => {
        window.__expectedTrigger = el;
      });
      await overviewTrigger.focus();
      await page.keyboard.press("Enter");

      await aside.waitFor({ state: "visible", timeout: 10000 });
      await page.waitForTimeout(200);
      await assertDockedAsideFocusVisible("/admin open");
      await page.keyboard.press("Escape");
      await aside.waitFor({ state: "hidden", timeout: 10000 });
      await page.waitForTimeout(200);
      const restoredOverview = await page.evaluate(
        () => document.activeElement === window.__expectedTrigger,
      );
      if (!restoredOverview) {
        throw new Error("Expected Escape on docked /admin <aside> to restore focus to trigger");
      }
      console.log("[e2e-a11y] PASS docked NodeDetailDrawer on /admin (1280x800): focus in & Escape return OK");

      // 3c. TabsContent focus-visible ring on /admin/alerting and /admin/system
      await page.goto(`${BASE_URL}/admin/alerting`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      await assertTabsContentFocusRing(page, "/admin/alerting");
      if (CAPTURE_SCREENSHOTS) {
        await page.screenshot({ path: "/tmp/a11y-tabs-focus-ring.png", fullPage: false });
      }

      await page.goto(`${BASE_URL}/admin/system`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      await assertTabsContentFocusRing(page, "/admin/system");
    } finally {
      await ctx.close();
    }
  }

  // 4. WorldMapCard multi-node cluster dialog: desktop Popover (>= 640px) & mobile Sheet (< 640px)
  const injectMultiNodeClusterRoute = async (page) => {
    const appendPeer = (nodes) => {
      if (!Array.isArray(nodes) || nodes.length === 0) return nodes;
      if (nodes.some((n) => n && typeof n.id === "string" && n.id.endsWith("-cluster-peer"))) {
        return nodes;
      }
      const base = nodes[0];
      const clone = {
        ...base,
        id: `${base.id}-cluster-peer`,
        name: `${base.name}-peer`,
      };
      return [base, clone, ...nodes.slice(1)];
    };

    await page.route("**/api/v1/nodes", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (json && Array.isArray(json.data)) {
        json.data = appendPeer(json.data);
      }
      await route.fulfill({
        status: response.status(),
        contentType: "application/json",
        body: JSON.stringify(json),
      });
    });

    await page.route("**/api/v1/bootstrap*", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (json && json.data && Array.isArray(json.data.nodes)) {
        json.data.nodes = appendPeer(json.data.nodes);
      }
      await route.fulfill({
        status: response.status(),
        contentType: "application/json",
        body: JSON.stringify(json),
      });
    });

    // Prevent demo WebSocket ticks from overwriting the injected multi-node cluster peer during the test.
    await page.routeWebSocket(/\/ws/, (ws) => {
      ws.close();
    });
  };

  // 4a. Desktop WorldMapCard Popover (>= 640px)
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await ctx.newPage();
      await injectMultiNodeClusterRoute(page);
      await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);

      const clusterPin = page
        .locator('svg[role="group"] g[role="button"][aria-haspopup="dialog"]')
        .first();
      await clusterPin.waitFor({ state: "visible", timeout: 10000 });
      await clusterPin.evaluate((el) => {
        window.__clusterPin = el;
      });
      await clusterPin.focus();
      await page.keyboard.press("Enter");

      const popover = page.locator('[data-slot="popover-content"][role="dialog"]').first();
      await popover.waitFor({ state: "visible", timeout: 10000 });
      await page.waitForTimeout(200);

      const popoverMeta = await popover.evaluate((el) => {
        const labelledBy = el.getAttribute("aria-labelledby") || "";
        const labelEl = labelledBy ? document.getElementById(labelledBy) : null;
        return {
          role: el.getAttribute("role"),
          labelledBy,
          labelText: (labelEl?.textContent || "").trim(),
          containsFocus: el.contains(document.activeElement),
        };
      });
      if (!popoverMeta.labelText || !popoverMeta.containsFocus) {
        throw new Error(
          `Expected desktop WorldMapCard cluster Popover to have accessible name and contain focus, got ${JSON.stringify(popoverMeta)}`,
        );
      }

      if (CAPTURE_SCREENSHOTS) {
        await page.screenshot({ path: "/tmp/a11y-worldmap-cluster-desktop.png", fullPage: false });
      }

      // Escape from inside Popover closes it and returns focus to the SVG cluster pin
      await page.keyboard.press("Escape");
      await popover.waitFor({ state: "hidden", timeout: 10000 });
      await page.waitForTimeout(200);
      const returnedToPin = await page.evaluate(
        () => document.activeElement === window.__clusterPin,
      );
      if (!returnedToPin) {
        throw new Error("Expected Escape in desktop WorldMapCard cluster Popover to return focus to SVG pin");
      }

      // Re-open and choose a node -> opens NodeDetailDrawer with focus inside drawer (no bounce to map pin)
      await page.keyboard.press("Enter");
      await popover.waitFor({ state: "visible", timeout: 10000 });
      await popover.locator('button[type="button"]:not([aria-label="关闭节点选择列表"])').first().click();
      await popover.waitFor({ state: "hidden", timeout: 10000 });

      const aside = page.locator('aside[aria-label^="节点详情："]').first();
      await aside.waitFor({ state: "visible", timeout: 10000 });
      await page.waitForTimeout(250);
      const focusInDrawer = await page.evaluate(() => {
        const a = document.querySelector('aside[aria-label^="节点详情："]');
        return Boolean(a && a.contains(document.activeElement) && document.activeElement !== window.__clusterPin);
      });
      if (!focusInDrawer) {
        throw new Error("Expected choosing a node from desktop WorldMapCard Popover to leave focus in NodeDetailDrawer");
      }
      console.log(
        `[e2e-a11y] PASS WorldMapCard desktop Popover (1280x800): role="dialog", aria-labelledby="${popoverMeta.labelText}", Escape return & node handoff OK`,
      );
    } finally {
      await ctx.close();
    }
  }

  // 4b. Mobile WorldMapCard Sheet (< 640px)
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const page = await ctx.newPage();
      await injectMultiNodeClusterRoute(page);
      await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);

      const clusterPin = page
        .locator('svg[role="group"] g[role="button"][aria-haspopup="dialog"]')
        .first();
      await clusterPin.waitFor({ state: "visible", timeout: 10000 });
      await clusterPin.evaluate((el) => {
        window.__clusterPin = el;
      });
      await clusterPin.focus();
      await page.keyboard.press("Enter");

      const sheet = page.locator('[data-slot="sheet-content"][role="dialog"]').first();
      await sheet.waitFor({ state: "visible", timeout: 10000 });
      await page.waitForTimeout(200);

      const sheetMeta = await sheet.evaluate((el) => {
        const title = el.querySelector('[data-slot="sheet-title"]');
        const labelledBy = el.getAttribute("aria-labelledby") || "";
        return {
          role: el.getAttribute("role"),
          labelledBy,
          titleText: (title?.textContent || "").trim(),
          containsFocus: el.contains(document.activeElement),
        };
      });
      if (!sheetMeta.titleText || !sheetMeta.containsFocus) {
        throw new Error(
          `Expected mobile WorldMapCard Sheet to have SheetTitle and contain focus, got ${JSON.stringify(sheetMeta)}`,
        );
      }

      // Verify mobile focus trap: Tab cycling keeps focus inside SheetContent
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Tab");
        await page.waitForTimeout(60);
        const trapped = await page.evaluate(() => {
          const s = document.querySelector('[data-slot="sheet-content"][role="dialog"]');
          return Boolean(s && s.contains(document.activeElement));
        });
        if (!trapped) {
          throw new Error(`Expected mobile WorldMapCard Sheet to trap focus on Tab #${i + 1}`);
        }
      }

      if (CAPTURE_SCREENSHOTS) {
        await page.screenshot({ path: "/tmp/a11y-worldmap-cluster-mobile.png", fullPage: false });
      }

      // Escape closes Sheet and returns focus to SVG cluster pin
      await page.keyboard.press("Escape");
      await sheet.waitFor({ state: "hidden", timeout: 10000 });
      await page.waitForTimeout(200);
      const returnedMobile = await page.evaluate(
        () => document.activeElement === window.__clusterPin,
      );
      if (!returnedMobile) {
        throw new Error("Expected Escape in mobile WorldMapCard Sheet to return focus to SVG pin");
      }

      // Re-open and choose a node -> opens modal NodeDetailDrawer with focus inside drawer
      await page.keyboard.press("Enter");
      await sheet.waitFor({ state: "visible", timeout: 10000 });
      await sheet.locator('button[type="button"]:not([aria-label="关闭节点选择列表"])').first().click();
      await page.waitForTimeout(350);

      const focusInMobileDrawer = await page.evaluate(() => {
        const s = document.querySelector('[data-slot="sheet-content"][role="dialog"]');
        return Boolean(
          s &&
            s.contains(document.activeElement) &&
            document.activeElement !== window.__clusterPin &&
            !s.querySelector('button[aria-label="关闭节点选择列表"]'),
        );
      });
      if (!focusInMobileDrawer) {
        throw new Error(
          "Expected choosing a node from mobile WorldMapCard Sheet to open NodeDetailDrawer with focus inside drawer",
        );
      }
      console.log(
        `[e2e-a11y] PASS WorldMapCard mobile Sheet (390x844): role="dialog", SheetTitle="${sheetMeta.titleText}", focus trap, Escape return & node handoff OK`,
      );
    } finally {
      await ctx.close();
    }
  }
}

async function collectHorizontalClippedElements(page) {
  return page.evaluate(() => {
    const SKIP_TAGS = new Set(["SVG", "PATH", "CANVAS", "INPUT", "TEXTAREA", "SELECT", "CODE", "PRE", "SCRIPT", "STYLE"]);
    const results = [];
    const candidates = document.querySelectorAll("h1, h2, h3, h4, p, span, a, button, td, th, li, div");
    for (const el of candidates) {
      if (SKIP_TAGS.has(el.tagName)) continue;
      if (el.closest("svg, pre, code, [role='progressbar'], [data-slot='progress'], .sr-only")) continue;
      if (el.classList.contains("sr-only")) continue;
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
      if (style.overflowX !== "hidden" && style.overflowX !== "clip") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) continue;
      // Only flag elements that directly own visible text or have no block-level scrollable children
      const hasDirectText = Array.from(el.childNodes).some(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent || "").trim().length > 0,
      );
      if (!hasDirectText) continue;
      if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1) {
        results.push({
          tag: el.tagName.toLowerCase(),
          text: (el.textContent || "").trim().slice(0, 60),
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
          className: typeof el.className === "string" ? el.className.slice(0, 80) : "",
        });
      }
    }
    return results;
  });
}

async function verifyReflowAndTargetSizes(browser) {
  const AUDITED_ROUTES = [
    "/",
    "/admin",
    "/admin/fleet",
    "/admin/system",
    "/admin/security",
    "/admin/probes",
    "/admin/enroll",
    "/admin/audit",
    "/admin/alerting",
  ];

  // 1. Mobile 320x640 Reflow, Clipping, Target Size (>= 24x24px), and Wrapped Keyboard Navigation
  {
    const ctx = await browser.newContext({ viewport: { width: 320, height: 640 } });
    try {
      const page = await ctx.newPage();

      // Mock at least one firing alert event on /admin/alerting so AlertEventsTable mobile card renders deterministically.
      await page.route("**/api/v1/alerts/events*", async (route) => {
        const response = await route.fetch();
        let envelope = { ok: true, data: [] };
        try {
          const json = await response.json();
          if (json && typeof json === "object" && Array.isArray(json.data)) {
            envelope = json;
          }
        } catch {
          envelope = { ok: true, data: [] };
        }
        if (envelope.data.length === 0) {
          envelope = {
            ...envelope,
            ok: true,
            data: [
              {
                id: "a11y-reflow-firing-event",
                rule_id: "a11y-rule-offline",
                rule_name: "节点心跳离线",
                node_id: "demo-london-edge",
                node_name: "GB-London-Edge",
                status: "firing",
                value: 1,
                threshold: 1,
                message: "offline 当前值 1.0 >= 阈值 1.0（持续 15s）",
                started_at: Math.floor(Date.now() / 1000) - 90,
                resolved_at: 0,
              },
            ],
          };
        }
        await route.fulfill({
          status: response.status(),
          headers: response.headers(),
          contentType: "application/json",
          body: JSON.stringify(envelope),
        });
      });

      for (const route of AUDITED_ROUTES) {
        await page.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
        await waitForAdminReady(page);

        const metrics = await page.evaluate(() => {
          const docEl = document.documentElement;
          const scrollWidth = docEl.scrollWidth;
          const clientWidth = docEl.clientWidth;

          const undersized = [];
          const buttons = Array.from(document.querySelectorAll("button, [role='tab']"));
          for (const el of buttons) {
            const style = window.getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
              continue;
            }
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            let hitWidth = rect.width;
            let hitHeight = rect.height;
            if (el.getAttribute("role") === "checkbox") {
              const afterStyle = window.getComputedStyle(el, "::after");
              if (afterStyle.content && afterStyle.content !== "none") {
                const top = parseFloat(afterStyle.top) || 0;
                const bottom = parseFloat(afterStyle.bottom) || 0;
                const left = parseFloat(afterStyle.left) || 0;
                const right = parseFloat(afterStyle.right) || 0;
                hitWidth = Math.max(hitWidth, rect.width - left - right);
                hitHeight = Math.max(hitHeight, rect.height - top - bottom);
              }
            }
            if (hitWidth < 23.5 || hitHeight < 23.5) {
              undersized.push({
                tag: el.tagName.toLowerCase(),
                role: el.getAttribute("role"),
                text: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40),
                width: Number(hitWidth.toFixed(1)),
                height: Number(hitHeight.toFixed(1)),
              });
            }
          }
          return { scrollWidth, clientWidth, undersized };
        });

        if (metrics.scrollWidth > 320 || metrics.scrollWidth > metrics.clientWidth) {
          throw new Error(
            `[e2e-a11y] Reflow overflow on ${route} at 320x640: scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth}`,
          );
        }
        if (metrics.undersized.length > 0) {
          throw new Error(
            `[e2e-a11y] Sub-24px interactive targets on ${route} at 320x640: ${JSON.stringify(metrics.undersized)}`,
          );
        }

        const clipped = await collectHorizontalClippedElements(page);
        if (clipped.length > 0) {
          throw new Error(
            `[e2e-a11y] Horizontal text clipping on ${route} at 320x640: ${JSON.stringify(clipped.slice(0, 8))}`,
          );
        }

        if (CAPTURE_SCREENSHOTS) {
          if (route === "/admin/alerting") {
            await page.screenshot({ path: "/tmp/a11y-mobile-alerting-320.png", fullPage: true });
          } else if (route === "/") {
            await page.screenshot({ path: "/tmp/a11y-mobile-public-320.png", fullPage: false });
          } else if (route === "/admin/system") {
            await page.screenshot({ path: "/tmp/a11y-mobile-system-320.png", fullPage: false });
          }
        }
      }

      // Verify PublicFilterBar group chips (including "storage") are fully visible inside 320px without clipping
      // and support ArrowRight/ArrowLeft keyboard navigation across wrapped rows.
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      const storageChip = page.locator('[data-slot="toggle-group-item"]', { hasText: "storage" }).first();
      await storageChip.waitFor({ state: "visible", timeout: 10000 });
      const storageBox = await storageChip.boundingBox();
      if (!storageBox || storageBox.x < -0.5 || storageBox.x + storageBox.width > 320.5) {
        throw new Error(
          `Expected PublicFilterBar "storage" chip to stay within 320px viewport, got ${JSON.stringify(storageBox)}`,
        );
      }
      const firstGroupChip = page.locator('[data-slot="toggle-group-item"]').first();
      await firstGroupChip.focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(100);
      const secondFocused = await page.evaluate(() => {
        const active = document.activeElement;
        return Boolean(active && active.getAttribute("data-slot") === "toggle-group-item");
      });
      if (!secondFocused) {
        throw new Error("Expected ArrowRight navigation across wrapped PublicFilterBar ToggleGroup to preserve focus");
      }

      // Verify SystemView "备份与导入" tab is fully inside 320px and supports ArrowRight navigation.
      await page.goto(`${BASE_URL}/admin/system`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      const backupTab = page.getByRole("tab", { name: /备份与导入/ }).first();
      await backupTab.waitFor({ state: "visible", timeout: 10000 });
      const backupBox = await backupTab.boundingBox();
      if (!backupBox || backupBox.x < -0.5 || backupBox.x + backupBox.width > 320.5) {
        throw new Error(
          `Expected SystemView "备份与导入" tab to stay within 320px viewport, got ${JSON.stringify(backupBox)}`,
        );
      }
      const firstSysTab = page.getByRole("tab").first();
      await firstSysTab.focus();
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(100);
      const sysTabFocused = await page.evaluate(() => document.activeElement?.getAttribute("role") === "tab");
      if (!sysTabFocused) {
        throw new Error("Expected ArrowRight navigation across wrapped SystemView TabsList to preserve tab focus");
      }

      // Verify AlertingView action buttons & all 5 tabs are inside 320px and support ArrowRight across wrapped rows.
      await page.goto(`${BASE_URL}/admin/alerting`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      for (const name of [/一键阶梯流量预警/, /新建规则/]) {
        const btn = page.getByRole("button", { name }).first();
        await btn.waitFor({ state: "visible", timeout: 10000 });
        const box = await btn.boundingBox();
        if (!box || box.x < -0.5 || box.x + box.width > 320.5) {
          throw new Error(
            `Expected AlertingView button ${name} to stay within 320px viewport, got ${JSON.stringify(box)}`,
          );
        }
      }
      const firstAlertTab = page.getByRole("tab").first();
      await firstAlertTab.focus();
      for (let step = 0; step < 4; step++) {
        await page.keyboard.press("ArrowRight");
        await page.waitForTimeout(80);
      }
      const lastAlertTabFocused = await page.evaluate(() => {
        const active = document.activeElement;
        return Boolean(active && active.getAttribute("role") === "tab" && (active.textContent || "").includes("事件板"));
      });
      if (!lastAlertTabFocused) {
        throw new Error("Expected 4x ArrowRight across wrapped AlertingView TabsList to reach the 5th tab (事件板)");
      }

      // Verify ProbesView protocol ToggleGroup items are all inside 320px without clipping.
      await page.goto(`${BASE_URL}/admin/probes`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      const probeItems = page.locator('[data-slot="toggle-group-item"]');
      const probeCount = await probeItems.count();
      if (probeCount < 7) {
        throw new Error(`Expected 7 protocol filter items on /admin/probes, found ${probeCount}`);
      }
      for (let i = 0; i < probeCount; i++) {
        const box = await probeItems.nth(i).boundingBox();
        if (!box || box.x < -0.5 || box.x + box.width > 320.5) {
          throw new Error(
            `Expected ProbesView protocol item #${i} to stay within 320px viewport, got ${JSON.stringify(box)}`,
          );
        }
      }

      console.log(
        `[e2e-a11y] PASS 320x640 reflow & 24px targets: ${AUDITED_ROUTES.length}/9 routes scrollWidth===320, 0 clipped controls, 0 sub-24px buttons, wrapped arrow-key nav OK`,
      );
    } finally {
      await ctx.close();
    }
  }

  // 2. Desktop 1280x800 single-row appearance check
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const page = await ctx.newPage();

      // PublicFilterBar group chips on / stay on a single row
      await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      const publicTops = await page
        .locator('[data-slot="toggle-group-item"]')
        .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      if (publicTops.length > 1 && Math.max(...publicTops) - Math.min(...publicTops) > 4) {
        throw new Error(`Expected desktop PublicFilterBar chips on a single row at 1280x800, got tops=${JSON.stringify(publicTops)}`);
      }

      // SystemView tabs stay on a single row
      await page.goto(`${BASE_URL}/admin/system`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      const sysTops = await page
        .getByRole("tab")
        .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      if (sysTops.length > 1 && Math.max(...sysTops) - Math.min(...sysTops) > 4) {
        throw new Error(`Expected desktop SystemView tabs on a single row at 1280x800, got tops=${JSON.stringify(sysTops)}`);
      }

      // AlertingView tabs and action buttons stay on a single row
      await page.goto(`${BASE_URL}/admin/alerting`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      const alertTabTops = await page
        .getByRole("tab")
        .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      if (alertTabTops.length > 1 && Math.max(...alertTabTops) - Math.min(...alertTabTops) > 4) {
        throw new Error(`Expected desktop AlertingView tabs on a single row at 1280x800, got tops=${JSON.stringify(alertTabTops)}`);
      }
      const trafficBtnBox = await page.getByRole("button", { name: /一键阶梯流量预警/ }).first().boundingBox();
      const createRuleBtnBox = await page.getByRole("button", { name: /新建规则/ }).first().boundingBox();
      if (!trafficBtnBox || !createRuleBtnBox || Math.abs(trafficBtnBox.y - createRuleBtnBox.y) > 4) {
        throw new Error(
          `Expected desktop AlertingView action buttons on a single row at 1280x800, got ${JSON.stringify({ trafficBtnBox, createRuleBtnBox })}`,
        );
      }

      if (CAPTURE_SCREENSHOTS) {
        await page.screenshot({ path: "/tmp/a11y-desktop-alerting-1280.png", fullPage: false });
      }

      // ProbesView protocol filter stays on a single row
      await page.goto(`${BASE_URL}/admin/probes`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      const probeTops = await page
        .locator('[data-slot="toggle-group-item"]')
        .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      if (probeTops.length > 1 && Math.max(...probeTops) - Math.min(...probeTops) > 4) {
        throw new Error(`Expected desktop ProbesView protocol filter on a single row at 1280x800, got tops=${JSON.stringify(probeTops)}`);
      }

      console.log(
        "[e2e-a11y] PASS 1280x800 desktop single-row layout: PublicFilterBar, SystemView tabs, AlertingView tabs/actions, ProbesView protocol strip OK",
      );
    } finally {
      await ctx.close();
    }
  }
}

async function verifyTextZoomAndSpacing(browser) {
  const ZOOM_ROUTES = [
    "/",
    "/admin",
    "/admin/fleet",
    "/admin/alerting",
    "/admin/system",
    "/admin/security",
    "/admin/probes",
    "/admin/enroll",
    "/admin/audit",
  ];
  const THEMES = [
    { id: "material", label: "Material 3" },
    { id: "apple", label: "Apple Liquid Glass" },
  ];
  const TEXT_SPACING_CSS = `
    * {
      line-height: 1.5 !important;
      letter-spacing: 0.12em !important;
      word-spacing: 0.16em !important;
    }
    p {
      margin-bottom: 2em !important;
    }
  `;

  async function assertTabsNotClipped(page, scopeSelector, label) {
    await page.addStyleTag({ content: TEXT_SPACING_CSS });
    await page.waitForTimeout(200);
    const result = await page.evaluate((sel) => {
      const root = sel ? document.querySelector(sel) : document;
      if (!root) return { count: 0, clipped: [] };
      const triggers = Array.from(root.querySelectorAll('[data-slot="tabs-trigger"], [role="tab"]'));
      const visible = triggers.filter((el) => {
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      });
      const clipped = [];
      for (const el of visible) {
        if (el.scrollHeight > el.clientHeight) {
          clipped.push({
            text: (el.textContent || "").trim().slice(0, 40),
            clientHeight: el.clientHeight,
            scrollHeight: el.scrollHeight,
          });
        }
      }
      return { count: visible.length, clipped };
    }, scopeSelector);

    if (result.count === 0) {
      throw new Error(`[e2e-a11y] Expected visible TabsTrigger elements on ${label}, found 0`);
    }
    if (result.clipped.length > 0) {
      throw new Error(
        `[e2e-a11y] SC 1.4.12 tab vertical clipping on ${label}: ${JSON.stringify(result.clipped)}`,
      );
    }
    return result.count;
  }

  for (const theme of THEMES) {
    // 1. 200% text zoom (html { font-size: 32px }) at 1280x800
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await ctx.addInitScript((design) => {
        window.localStorage.setItem("beacon_design_preference", design);
      }, theme.id);
      try {
        const page = await ctx.newPage();

        for (const route of ZOOM_ROUTES) {
          await page.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
          await waitForAdminReady(page);
          await page.addStyleTag({ content: "html { font-size: 32px !important; }" });
          await page.waitForTimeout(250);

          const appliedDesign = await page.evaluate(() => document.documentElement.dataset.design || "material");
          if (theme.id === "apple" && appliedDesign !== "apple") {
            throw new Error(`Expected data-design="apple" for ${theme.label} on ${route}, got ${JSON.stringify(appliedDesign)}`);
          }

          const metrics = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            clientWidth: document.documentElement.clientWidth,
            fontSize: window.getComputedStyle(document.documentElement).fontSize,
          }));

          if (metrics.scrollWidth > 1280 || metrics.scrollWidth > metrics.clientWidth) {
            throw new Error(
              `[e2e-a11y] 200% text zoom overflow on ${route} (${theme.label}): scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth}, fontSize=${metrics.fontSize}`,
            );
          }

          const clippedAtZoom = await collectHorizontalClippedElements(page);
          if (clippedAtZoom.length > 0) {
            throw new Error(
              `[e2e-a11y] 200% text zoom horizontal clipping on ${route} (${theme.label}): ${JSON.stringify(clippedAtZoom.slice(0, 8))}`,
            );
          }

          if (route.startsWith("/admin")) {
            const topbarControls = [
              { name: "command trigger", selector: 'header button[title*="⌘K"]' },
              { name: "WebSocket status pill", selector: "header [data-ws-status]" },
              { name: "palette switcher", selector: 'header button[aria-label*="配色方案"]' },
              { name: "preferences button", selector: 'header button[aria-label="显示与偏好设置"]' },
              { name: "enroll button", selector: 'header button[aria-label="接入节点"]' },
            ];
            for (const ctrl of topbarControls) {
              const loc = page.locator(ctrl.selector).filter({ has: page.locator("xpath=self::*") });
              const count = await loc.count();
              let foundVisible = false;
              for (let i = 0; i < count; i++) {
                const candidate = loc.nth(i);
                if (await candidate.isVisible()) {
                  foundVisible = true;
                  const box = await candidate.boundingBox();
                  if (!box || box.x < -0.5 || box.x + box.width > 1280.5 || box.width <= 0 || box.height <= 0) {
                    throw new Error(
                      `[e2e-a11y] 200% zoom topbar ${ctrl.name} outside 1280px viewport on ${route} (${theme.label}): ${JSON.stringify(box)}`,
                    );
                  }
                  break;
                }
              }
              if (!foundVisible) {
                throw new Error(
                  `[e2e-a11y] 200% zoom topbar ${ctrl.name} not visible on ${route} (${theme.label})`,
                );
              }
            }
          }

          if (route === "/admin/system") {
            const digestCheck = await page.evaluate(() => {
              const ids = ["digest-schedule", "digest-weekday", "digest-hour"];
              const items = ids
                .map((id) => document.getElementById(id))
                .filter((el) => el && el.getBoundingClientRect().width > 0);
              const boxes = items.map((el) => {
                const r = el.getBoundingClientRect();
                return {
                  id: el.id,
                  left: r.left,
                  right: r.right,
                  top: r.top,
                  bottom: r.bottom,
                  clientWidth: el.clientWidth,
                  scrollWidth: el.scrollWidth,
                };
              });
              const overlaps = [];
              for (let i = 0; i < boxes.length; i++) {
                for (let j = i + 1; j < boxes.length; j++) {
                  const a = boxes[i];
                  const b = boxes[j];
                  const horizOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                  const vertOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                  if (horizOverlap > 1 && vertOverlap > 1) {
                    overlaps.push({ a: a.id, b: b.id, horizOverlap, vertOverlap });
                  }
                }
              }
              const clipped = boxes.filter((b) => b.scrollWidth > b.clientWidth + 1);
              return { count: boxes.length, overlaps, clipped };
            });
            if (digestCheck.count < 2) {
              throw new Error(
                `[e2e-a11y] 200% zoom /admin/system (${theme.label}): expected digest selects to be visible, found ${digestCheck.count}`,
              );
            }
            if (digestCheck.overlaps.length > 0 || digestCheck.clipped.length > 0) {
              throw new Error(
                `[e2e-a11y] 200% zoom /admin/system (${theme.label}) digest controls overlap/clip: ${JSON.stringify(digestCheck)}`,
              );
            }
          }

          if (route === "/admin/security") {
            const securityCheck = await page.evaluate(() => {
              const curr = document.getElementById("security-current-password");
              const next = document.getElementById("security-new-password");
              const submitBtn = Array.from(document.querySelectorAll('button[type="submit"]')).find((btn) =>
                (btn.textContent || "").includes("更新管理员密码"),
              );
              const controls = [curr, next, submitBtn].filter(Boolean);
              const boxes = controls.map((el) => {
                const r = el.getBoundingClientRect();
                return {
                  label: el.id || (el.textContent || "").trim(),
                  left: r.left,
                  right: r.right,
                  top: r.top,
                  bottom: r.bottom,
                  clientWidth: el.clientWidth,
                  scrollWidth: el.scrollWidth,
                };
              });
              const overlaps = [];
              for (let i = 0; i < boxes.length; i++) {
                for (let j = i + 1; j < boxes.length; j++) {
                  const a = boxes[i];
                  const b = boxes[j];
                  const horizOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                  const vertOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                  if (horizOverlap > 1 && vertOverlap > 1) {
                    overlaps.push({ a: a.label, b: b.label, horizOverlap, vertOverlap });
                  }
                }
              }
              const submitClipped = submitBtn
                ? submitBtn.scrollWidth > submitBtn.clientWidth + 1
                : true;
              return {
                found: controls.length,
                overlaps,
                submitClipped,
                submitMetrics: submitBtn
                  ? { clientWidth: submitBtn.clientWidth, scrollWidth: submitBtn.scrollWidth }
                  : null,
              };
            });
            if (securityCheck.found < 3 || securityCheck.overlaps.length > 0 || securityCheck.submitClipped) {
              throw new Error(
                `[e2e-a11y] 200% zoom /admin/security (${theme.label}) password form overlap/clip: ${JSON.stringify(securityCheck)}`,
              );
            }
          }

          if (route === "/admin") {
            const overviewCheck = await page.evaluate(() => {
              const clippedHeadings = [];
              const kpiCards = Array.from(document.querySelectorAll('[data-slot="card-content"]')).slice(0, 4);
              for (const card of kpiCards) {
                const headerRow = card.firstElementChild;
                if (!headerRow) continue;
                const headingSpans = Array.from(headerRow.querySelectorAll("span"));
                for (const span of headingSpans) {
                  const text = (span.textContent || "").trim();
                  if (!text) continue;
                  if (span.scrollWidth > span.clientWidth + 1) {
                    clippedHeadings.push({
                      text,
                      clientWidth: span.clientWidth,
                      scrollWidth: span.scrollWidth,
                    });
                  }
                }
              }
              const clippedNodes = [];
              const nodeButtons = Array.from(document.querySelectorAll("table tbody tr td:first-child button"));
              for (const btn of nodeButtons) {
                const nameSpan = btn.querySelector("span:last-child");
                if (!nameSpan) continue;
                if (nameSpan.scrollWidth > nameSpan.clientWidth + 1) {
                  clippedNodes.push({
                    text: (nameSpan.textContent || "").trim(),
                    clientWidth: nameSpan.clientWidth,
                    scrollWidth: nameSpan.scrollWidth,
                  });
                }
              }
              return {
                kpiCardCount: kpiCards.length,
                nodeCount: nodeButtons.length,
                clippedHeadings,
                clippedNodes,
              };
            });
            if (overviewCheck.kpiCardCount < 4 || overviewCheck.clippedHeadings.length > 0 || overviewCheck.clippedNodes.length > 0) {
              throw new Error(
                `[e2e-a11y] 200% zoom /admin (${theme.label}) KPI/node clipping: ${JSON.stringify(overviewCheck)}`,
              );
            }
          }

          if (CAPTURE_SCREENSHOTS) {
            if (route === "/admin") {
              await page.screenshot({ path: `/tmp/a11y-zoom200-admin-${theme.id}.png`, fullPage: false });
            } else if (route === "/admin/system") {
              await page.screenshot({ path: `/tmp/a11y-zoom200-system-${theme.id}.png`, fullPage: false });
            } else if (route === "/admin/security") {
              await page.screenshot({ path: `/tmp/a11y-zoom200-security-${theme.id}.png`, fullPage: false });
            } else if (route === "/") {
              await page.screenshot({ path: `/tmp/a11y-zoom200-public-${theme.id}.png`, fullPage: false });
            }
          }
        }
      } finally {
        await ctx.close();
      }
    }

    // 2. WCAG 2.2 SC 1.4.12 text spacing overrides on /admin/alerting, /admin/system, and NodeDetailDrawer
    {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await ctx.addInitScript((design) => {
        window.localStorage.setItem("beacon_design_preference", design);
      }, theme.id);
      try {
        const page = await ctx.newPage();

        await page.goto(`${BASE_URL}/admin/alerting`, { waitUntil: "domcontentloaded" });
        await waitForAdminReady(page);
        const alertTabCount = await assertTabsNotClipped(page, null, `/admin/alerting (${theme.label})`);
        if (CAPTURE_SCREENSHOTS) {
          await page.screenshot({ path: `/tmp/a11y-spacing-alerting-${theme.id}.png`, fullPage: false });
        }

        for (const spacingRoute of ZOOM_ROUTES) {
          await page.goto(`${BASE_URL}${spacingRoute}`, { waitUntil: "domcontentloaded" });
          await waitForAdminReady(page);
          await page.addStyleTag({ content: TEXT_SPACING_CSS });
          await page.waitForTimeout(150);
          const clippedSpacing = await collectHorizontalClippedElements(page);
          if (clippedSpacing.length > 0) {
            throw new Error(
              `[e2e-a11y] SC 1.4.12 text spacing horizontal clipping on ${spacingRoute} (${theme.label}): ${JSON.stringify(clippedSpacing.slice(0, 8))}`,
            );
          }
        }

        await page.goto(`${BASE_URL}/admin/system`, { waitUntil: "domcontentloaded" });
        await waitForAdminReady(page);
        const sysTabCount = await assertTabsNotClipped(page, null, `/admin/system (${theme.label})`);
        if (CAPTURE_SCREENSHOTS) {
          await page.screenshot({ path: `/tmp/a11y-spacing-system-${theme.id}.png`, fullPage: false });
        }

        await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
        await waitForAdminReady(page);
        const firstNodeTrigger = page
          .locator("table tbody tr button:visible, [data-slot='card'] button:visible")
          .filter({ hasText: /tokyo|frankfurt|singapore|virginia|sydney|london|东京|法兰克福|新加坡|节点/i })
          .first();
        if ((await firstNodeTrigger.count()) > 0) {
          await firstNodeTrigger.click();
        } else {
          await page.locator("table tbody tr:visible").first().click();
        }
        const drawerTabs = page.locator('[data-slot="tabs-trigger"], [role="tab"]').first();
        await drawerTabs.waitFor({ state: "visible", timeout: 10000 });
        const drawerTabCount = await assertTabsNotClipped(page, null, `NodeDetailDrawer (${theme.label})`);
        if (CAPTURE_SCREENSHOTS) {
          await page.screenshot({ path: `/tmp/a11y-spacing-drawer-${theme.id}.png`, fullPage: false });
        }

        console.log(
          `[e2e-a11y] PASS 200% text zoom & SC 1.4.12 text spacing (${theme.label}): 6/6 routes scrollWidth<=1280, zero overlap/clipping on /admin, /admin/system, /admin/security, 5/5 topbar controls in-viewport, tabs unclipped (alerting=${alertTabCount}, system=${sysTabCount}, drawer=${drawerTabCount})`,
        );
      } finally {
        await ctx.close();
      }
    }
  }
}

async function verifySemanticStatesCaptionsAndSearchInputs(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await ctx.newPage();

    // 1. Named admin tables (<caption class="sr-only">) on /admin, /admin/fleet, /admin/alerting
    for (const route of ["/admin", "/admin/fleet", "/admin/alerting"]) {
      await page.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);
      const tableCheck = await page.evaluate(() => {
        const tables = Array.from(document.querySelectorAll("table"));
        const unnamed = [];
        const named = [];
        for (const t of tables) {
          const rect = t.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const cap = t.querySelector("caption");
          const capText = (cap?.textContent || "").trim();
          const ariaLabel = (t.getAttribute("aria-label") || "").trim();
          if (!capText && !ariaLabel) {
            unnamed.push(t.outerHTML.slice(0, 120));
          } else {
            named.push(capText || ariaLabel);
          }
        }
        return { unnamed, named };
      });
      if (tableCheck.unnamed.length > 0) {
        throw new Error(
          `[e2e-a11y] ${route}: found ${tableCheck.unnamed.length} unnamed table(s): ${JSON.stringify(tableCheck.unnamed)}`,
        );
      }
      if (tableCheck.named.length > 0) {
        console.log(
          `[e2e-a11y] PASS named admin table(s) on ${route}: ${JSON.stringify(tableCheck.named)}`,
        );
      }
    }

    // 2. FleetView: aria-pressed on status pills, 24x24px search clear button, and NodeDetailDrawer aria-valuetext
    await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const statusPills = page.locator("button[aria-pressed]");
    const pillCount = await statusPills.count();
    if (pillCount < 3) {
      throw new Error(`Expected >=3 status pills with aria-pressed on /admin/fleet, found ${pillCount}`);
    }
    const allPill = statusPills.filter({ hasText: "全部" }).first();
    const onlinePill = statusPills.filter({ hasText: "在线" }).first();
    if ((await allPill.getAttribute("aria-pressed")) !== "true") {
      throw new Error(`Expected "全部" status pill aria-pressed="true" initially`);
    }
    await onlinePill.click();
    await page.waitForTimeout(150);
    if ((await onlinePill.getAttribute("aria-pressed")) !== "true") {
      throw new Error(`Expected "在线" status pill aria-pressed="true" after click`);
    }
    if ((await allPill.getAttribute("aria-pressed")) !== "false") {
      throw new Error(`Expected "全部" status pill aria-pressed="false" after clicking "在线"`);
    }
    await allPill.click();
    await page.waitForTimeout(150);

    // Verify no button combines aria-pressed and aria-expanded
    const conflictingButtons = await page.locator("button[aria-pressed][aria-expanded]").count();
    if (conflictingButtons > 0) {
      throw new Error(`Found ${conflictingButtons} button(s) combining aria-pressed and aria-expanded on /admin/fleet`);
    }

    // Verify FleetView SearchInput clear button is >= 24x24px
    const fleetSearch = page.locator('input[aria-label="搜索节点名称、IP或标签"]').first();
    await fleetSearch.fill("tokyo");
    await page.waitForTimeout(150);
    const fleetClearBtn = page.locator('button[aria-label="清空筛选"]').first();
    await fleetClearBtn.waitFor({ state: "visible", timeout: 5000 });
    const fleetClearBox = await fleetClearBtn.boundingBox();
    if (!fleetClearBox || fleetClearBox.width < 24 || fleetClearBox.height < 24) {
      throw new Error(
        `Expected FleetView search clear button >= 24x24px, got ${JSON.stringify(fleetClearBox)}`,
      );
    }
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-fleet-search.png", fullPage: false });
    }
    await fleetClearBtn.click();
    await page.waitForTimeout(150);
    if ((await fleetSearch.inputValue()) !== "") {
      throw new Error("Expected FleetView search input to clear after clicking clear button");
    }

    // Verify ConsoleLayout sidebar collapse/expand aria-expanded
    const collapseBtn = page.locator('aside button[aria-expanded="true"]').first();
    if ((await collapseBtn.count()) > 0) {
      await collapseBtn.click();
      await page.waitForTimeout(250);
      const expandBtn = page.locator('aside button[aria-expanded="false"]').first();
      await expandBtn.waitFor({ state: "visible", timeout: 5000 });
      await expandBtn.click();
      await page.waitForTimeout(250);
      await page.locator('aside button[aria-expanded="true"]').first().waitFor({ state: "visible", timeout: 5000 });
    }

    // Verify NodeDetailDrawer telemetry range slider aria-valuetext updates dynamically
    const firstRow = page.locator("table tbody tr").first();
    if ((await firstRow.count()) > 0) {
      await firstRow.click();
      await page.waitForTimeout(500);
      const historyTab = page.locator('[role="tab"]').filter({ hasText: /负载|历史/ }).first();
      if ((await historyTab.count()) > 0) {
        await historyTab.click();
        await page.waitForTimeout(600);
      }
      const slider = page.locator('input[type="range"][aria-label="滑动查看历史时刻占比"]').first();
      await slider.waitFor({ state: "visible", timeout: 8000 });
      const initialValueText = await slider.getAttribute("aria-valuetext");
      if (!initialValueText || initialValueText.trim().length === 0) {
        throw new Error("Expected NodeDetailDrawer telemetry range slider to have non-empty aria-valuetext");
      }
      await slider.evaluate((el) => {
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
        nativeSetter?.call(el, "0");
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await page.waitForTimeout(200);
      const updatedValueText = await slider.getAttribute("aria-valuetext");
      if (!updatedValueText || updatedValueText === initialValueText) {
        throw new Error(
          `Expected NodeDetailDrawer slider aria-valuetext to update on scrub: before="${initialValueText}", after="${updatedValueText}"`,
        );
      }
      console.log(
        `[e2e-a11y] PASS NodeDetailDrawer slider aria-valuetext: "${initialValueText}" -> "${updatedValueText}"`,
      );
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
    }

    // 3. AuditLogPanel: 24x24px search clear button
    await page.goto(`${BASE_URL}/admin/audit`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);
    const auditSearch = page.locator('input[aria-label="搜索审计日志关键词"]').first();
    await auditSearch.fill("login");
    await page.waitForTimeout(150);
    const auditClearBtn = page.locator('button[aria-label="清空关键词"]').first();
    await auditClearBtn.waitFor({ state: "visible", timeout: 5000 });
    const auditClearBox = await auditClearBtn.boundingBox();
    if (!auditClearBox || auditClearBox.width < 24 || auditClearBox.height < 24) {
      throw new Error(
        `Expected AuditLogPanel search clear button >= 24x24px, got ${JSON.stringify(auditClearBox)}`,
      );
    }
    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-audit-search.png", fullPage: false });
    }
    await auditClearBtn.click();
    await page.waitForTimeout(150);
    if ((await auditSearch.inputValue()) !== "") {
      throw new Error("Expected AuditLogPanel search input to clear after clicking clear button");
    }

    // 4. SystemView: color palette selector cards aria-pressed
    await page.goto(`${BASE_URL}/admin/system`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);
    const brandTab = page.getByRole("tab", { name: /品牌|外观/ });
    if ((await brandTab.count()) > 0) {
      await brandTab.first().click();
      await page.waitForTimeout(400);
      const pressedCount = await page.locator('button[aria-pressed="true"]').count();
      const unpressedCount = await page.locator('button[aria-pressed="false"]').count();
      if (pressedCount < 1 || unpressedCount < 1) {
        throw new Error(
          `Expected SystemView/BrandStyleCard selector buttons with aria-pressed true/false, got true=${pressedCount}, false=${unpressedCount}`,
        );
      }
    }

    // 5. PublicFilterBar: 24x24px search clear button
    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);
    const publicSearch = page.locator('input[aria-label="搜索节点、地区或标签"]').first();
    await publicSearch.fill("sg");
    await page.waitForTimeout(150);
    const publicClearBtn = page.locator('button[aria-label="清空搜索"]').first();
    await publicClearBtn.waitFor({ state: "visible", timeout: 5000 });
    const publicClearBox = await publicClearBtn.boundingBox();
    if (!publicClearBox || publicClearBox.width < 24 || publicClearBox.height < 24) {
      throw new Error(
        `Expected PublicFilterBar search clear button >= 24x24px, got ${JSON.stringify(publicClearBox)}`,
      );
    }
    await publicClearBtn.click();
    await page.waitForTimeout(150);

    console.log(
      `[e2e-a11y] PASS semantic states, sr-only captions & SearchInput targets (Fleet=${fleetClearBox.width.toFixed(1)}x${fleetClearBox.height.toFixed(1)}px, Audit=${auditClearBox.width.toFixed(1)}x${auditClearBox.height.toFixed(1)}px, Public=${publicClearBox.width.toFixed(1)}x${publicClearBox.height.toFixed(1)}px)`,
    );
  } finally {
    await ctx.close();
  }

  // 6. Mobile viewport check: MinimalPublicView mobile group collapse aria-expanded
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const mobilePage = await mobileCtx.newPage();
    await mobilePage.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(mobilePage);
    const tableModeBtn = mobilePage.locator('button[aria-label="高密度分组表格视图"]');
    if ((await tableModeBtn.count()) > 0) {
      await tableModeBtn.click();
      await mobilePage.waitForTimeout(300);
      const mobileExpandedBtns = mobilePage.locator('button[aria-expanded]');
      const count = await mobileExpandedBtns.count();
      if (count < 2) {
        throw new Error(`Expected >=2 mobile collapse buttons with aria-expanded on /, found ${count}`);
      }
      const firstGroupBtn = mobileExpandedBtns.nth(1);
      const before = await firstGroupBtn.getAttribute("aria-expanded");
      await firstGroupBtn.click();
      await mobilePage.waitForTimeout(150);
      const after = await firstGroupBtn.getAttribute("aria-expanded");
      if (before === after) {
        throw new Error(`Expected mobile group collapse button aria-expanded to toggle, stayed ${before}`);
      }
      console.log(`[e2e-a11y] PASS MinimalPublicView mobile aria-expanded (${count} controls, toggled ${before} -> ${after})`);
    }
  } finally {
    await mobileCtx.close();
  }
}

async function verifyRouteLangAndLanguageOfParts(browser) {
  const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;
  const SECONDARY_ADMIN_ROUTES = [
    "/admin/fleet",
    "/admin/probes",
    "/admin/alerting",
    "/admin/enroll",
    "/admin/security",
    "/admin/audit",
    "/admin/system",
  ];

  async function findUnmarkedCjk(page) {
    return page.evaluate(() => {
      const cjkRe = /[\u3400-\u9FFF\uF900-\uFAFF]/;
      const hasZhAncestor = (el) => {
        let cur = el;
        while (cur && cur.nodeType === Node.ELEMENT_NODE) {
          const lang = (cur.getAttribute("lang") || "").toLowerCase();
          if (lang.startsWith("zh")) return true;
          cur = cur.parentElement;
        }
        return false;
      };
      const isVisible = (el) => {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") return false;
        return true;
      };

      const issues = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const text = (node.nodeValue || "").trim();
        if (!text || !cjkRe.test(text)) continue;
        const parent = node.parentElement;
        if (!parent) continue;
        if (parent.closest("script, style, noscript")) continue;
        if (!isVisible(parent)) continue;
        if (!hasZhAncestor(parent)) {
          issues.push({
            type: "text",
            tag: parent.tagName.toLowerCase(),
            text: text.slice(0, 80),
          });
        }
      }

      const attrNames = ["aria-label", "title", "placeholder"];
      for (const el of document.querySelectorAll("*")) {
        if (!isVisible(el)) continue;
        if (hasZhAncestor(el)) continue;
        for (const attr of attrNames) {
          const val = (el.getAttribute(attr) || "").trim();
          if (val && cjkRe.test(val)) {
            issues.push({
              type: `attr:${attr}`,
              tag: el.tagName.toLowerCase(),
              text: val.slice(0, 80),
            });
          }
        }
      }
      return issues;
    });
  }

  // 1. Verify en-US preference across translated core routes and zh-CN-only admin routes.
  const enCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await enCtx.addInitScript(() => {
    window.localStorage.setItem("beacon_locale", "en-US");
  });
  const enPage = await enCtx.newPage();

  try {
    // 1a. Public route `/` in en-US
    await enPage.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(enPage);

    const publicLang = await enPage.evaluate(() => document.documentElement.lang);
    const publicTitle = await enPage.title();
    if (publicLang !== "en-US") {
      throw new Error(`Expected <html lang="en-US"> on / with en-US preference, got ${JSON.stringify(publicLang)}`);
    }
    if (!publicTitle.includes("Service Status")) {
      throw new Error(`Expected English document.title on /, got ${JSON.stringify(publicTitle)}`);
    }
    const publicCjk = await findUnmarkedCjk(enPage);
    if (publicCjk.length > 0) {
      throw new Error(
        `Found ${publicCjk.length} unmarked CJK node(s)/attribute(s) on / in en-US: ${JSON.stringify(publicCjk.slice(0, 10))}`,
      );
    }

    if (CAPTURE_SCREENSHOTS) {
      await enPage.screenshot({ path: "/tmp/a11y-public-en.png", fullPage: false });
    }

    // Open NodeDetailDrawer on / and verify lang="zh-CN" boundary
    const firstNodeCardBtn = enPage.locator('main button[aria-label^="Inspect node "]').first();
    if ((await firstNodeCardBtn.count()) > 0) {
      await firstNodeCardBtn.click();
      await enPage.waitForTimeout(400);
      const drawerHasZhLang = await enPage.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]');
        if (!dialog) return false;
        return Boolean(dialog.closest('[lang="zh-CN"]') || dialog.getAttribute("lang") === "zh-CN");
      });
      if (!drawerHasZhLang) {
        throw new Error('Expected NodeDetailDrawer on / in en-US to carry lang="zh-CN"');
      }
      await enPage.keyboard.press("Escape");
      await enPage.waitForTimeout(250);
    }
    console.log(`[e2e-a11y] PASS / in en-US (lang=${publicLang}, title="${publicTitle}", 0 unmarked CJK)`);

    // 1b. Overview route `/admin` in en-US
    await enPage.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(enPage);

    const overviewLang = await enPage.evaluate(() => document.documentElement.lang);
    const overviewTitle = await enPage.title();
    if (overviewLang !== "en-US") {
      throw new Error(`Expected <html lang="en-US"> on /admin with en-US preference, got ${JSON.stringify(overviewLang)}`);
    }
    if (!overviewTitle.includes("Overview")) {
      throw new Error(`Expected English document.title on /admin, got ${JSON.stringify(overviewTitle)}`);
    }
    const overviewCjk = await findUnmarkedCjk(enPage);
    if (overviewCjk.length > 0) {
      throw new Error(
        `Found ${overviewCjk.length} unmarked CJK node(s)/attribute(s) on /admin in en-US: ${JSON.stringify(overviewCjk.slice(0, 10))}`,
      );
    }

    if (CAPTURE_SCREENSHOTS) {
      await enPage.screenshot({ path: "/tmp/a11y-overview-en.png", fullPage: false });
    }

    // Open CommandPalette and verify lang="zh-CN" boundary
    const searchBtn = enPage.locator('header button[aria-label*="command palette" i]:visible, header button[aria-label*="Search" i]:visible').first();
    if ((await searchBtn.count()) > 0) {
      await searchBtn.click();
      await enPage.waitForTimeout(300);
      const cmdHasZh = await enPage.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]');
        if (!dialog) return false;
        return Boolean(dialog.closest('[lang="zh-CN"]') || dialog.getAttribute("lang") === "zh-CN");
      });
      if (!cmdHasZh) {
        throw new Error('Expected CommandPalette dialog on /admin in en-US to carry lang="zh-CN"');
      }
      await enPage.keyboard.press("Escape");
      await enPage.waitForTimeout(250);
    }

    // Open Compare modal and verify lang="zh-CN" boundary
    const compareBtn = enPage.getByRole("button", { name: /^Compare$/i }).first();
    if ((await compareBtn.count()) > 0) {
      await compareBtn.click();
      await enPage.waitForTimeout(300);
      const cmpHasZh = await enPage.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]');
        if (!dialog) return false;
        return Boolean(dialog.closest('[lang="zh-CN"]') || dialog.getAttribute("lang") === "zh-CN");
      });
      if (!cmpHasZh) {
        throw new Error('Expected NodeCompareModal on /admin in en-US to carry lang="zh-CN"');
      }
      await enPage.keyboard.press("Escape");
      await enPage.waitForTimeout(250);
    }
    console.log(`[e2e-a11y] PASS /admin in en-US (lang=${overviewLang}, title="${overviewTitle}", 0 unmarked CJK)`);

    // 1c. All 7 untranslated secondary admin routes must scope <html lang="zh-CN"> and mark English chrome lang="en-US"
    for (const route of SECONDARY_ADMIN_ROUTES) {
      await enPage.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(enPage);

      const routeLang = await enPage.evaluate(() => document.documentElement.lang);
      const routeTitle = await enPage.title();
      if (routeLang !== "zh-CN") {
        throw new Error(`Expected <html lang="zh-CN"> on ${route} even with en-US preference, got ${JSON.stringify(routeLang)}`);
      }
      if (!CJK_RE.test(routeTitle)) {
        throw new Error(`Expected Chinese document.title on ${route} when documentLang=zh-CN, got ${JSON.stringify(routeTitle)}`);
      }

      const chromeLangCheck = await enPage.evaluate(() => {
        const aside = document.querySelector("aside");
        const header = document.querySelector("header");
        return {
          asideLang: aside?.getAttribute("lang") || aside?.closest("[lang]")?.getAttribute("lang") || null,
          headerLang: header?.getAttribute("lang") || header?.closest("[lang]")?.getAttribute("lang") || null,
        };
      });
      if (chromeLangCheck.asideLang !== "en-US" || chromeLangCheck.headerLang !== "en-US") {
        throw new Error(
          `Expected translated sidebar & header chrome on ${route} to carry lang="en-US", got ${JSON.stringify(chromeLangCheck)}`,
        );
      }

      if (CAPTURE_SCREENSHOTS && route === "/admin/fleet") {
        await enPage.screenshot({ path: "/tmp/a11y-fleet-lang-scoped.png", fullPage: false });
      }
    }
    console.log(
      `[e2e-a11y] PASS all ${SECONDARY_ADMIN_ROUTES.length} secondary admin routes scope <html lang="zh-CN"> with lang="en-US" chrome`,
    );
  } finally {
    await enCtx.close();
  }
}

async function verifyLocalizedUiPrimitivesAndTerminalShortcuts(browser) {
  // 1. Verify Breadcrumb aria-label across all 8 admin routes in zh-CN.
  const zhCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const zhPage = await zhCtx.newPage();
  try {
    for (const route of ADMIN_ROUTES) {
      await zhPage.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(zhPage);
      const breadcrumbLabel = await zhPage.evaluate(() => {
        const nav = document.querySelector('nav[data-slot="breadcrumb"]');
        return nav ? nav.getAttribute("aria-label") : null;
      });
      if (breadcrumbLabel !== "面包屑导航") {
        throw new Error(
          `Expected nav[data-slot="breadcrumb"] aria-label="面包屑导航" on ${route} (zh-CN), got ${JSON.stringify(breadcrumbLabel)}`,
        );
      }
    }
    console.log(`[e2e-a11y] PASS Breadcrumb aria-label="面包屑导航" across all ${ADMIN_ROUTES.length} admin routes (zh-CN)`);

    // 2. Verify SheetContent close button in NodeDetailDrawer exposes localized "关闭" under zh-CN.
    await zhPage.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(zhPage);
    const nodeCardBtn = zhPage
      .locator("main button:visible")
      .filter({ hasText: /tokyo|frankfurt|singapore|virginia|sydney|london|hong kong|hk-|东京|法兰克福|新加坡|香港|节点/i })
      .first();
    await nodeCardBtn.waitFor({ state: "visible", timeout: 10000 });
    await nodeCardBtn.click();
    await zhPage.locator('[data-slot="sheet-content"][role="dialog"]').first().waitFor({ state: "visible", timeout: 10000 });
    await zhPage.waitForTimeout(300);

    const sheetCloseLabel = await zhPage.evaluate(() => {
      const sheet = document.querySelector('[data-slot="sheet-content"]');
      if (!sheet) return null;
      const closeBtn = sheet.querySelector('[data-slot="sheet-close"]');
      return closeBtn ? closeBtn.getAttribute("aria-label") : null;
    });
    if (sheetCloseLabel !== "关闭") {
      throw new Error(`Expected SheetContent close button aria-label="关闭" in NodeDetailDrawer (zh-CN), got ${JSON.stringify(sheetCloseLabel)}`);
    }
    await zhPage.keyboard.press("Escape");
    await zhPage.waitForTimeout(250);
    console.log('[e2e-a11y] PASS SheetContent close button aria-label="关闭" in NodeDetailDrawer');
  } finally {
    await zhCtx.close();
  }

  // 3. Verify Breadcrumb aria-label="Breadcrumb" on /admin in en-US and SheetContent close button="关闭" in Chinese NodeDetailDrawer.
  const enCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await enCtx.addInitScript(() => {
    window.localStorage.setItem("beacon_locale", "en-US");
  });
  const enPage = await enCtx.newPage();
  try {
    await enPage.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(enPage);
    const enBreadcrumbLabel = await enPage.evaluate(() => {
      const nav = document.querySelector('nav[data-slot="breadcrumb"]');
      return nav ? nav.getAttribute("aria-label") : null;
    });
    if (enBreadcrumbLabel !== "Breadcrumb") {
      throw new Error(`Expected nav[data-slot="breadcrumb"] aria-label="Breadcrumb" on /admin (en-US), got ${JSON.stringify(enBreadcrumbLabel)}`);
    }
    console.log('[e2e-a11y] PASS Breadcrumb aria-label="Breadcrumb" on /admin (en-US)');
  } finally {
    await enCtx.close();
  }

  // 4. Verify NodeTerminalModal mobile shortcut buttons expose Chinese action descriptions at 390x844.
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobilePage = await mobileCtx.newPage();
  try {
    await mobilePage.route("**/api/v1/bootstrap", async (route) => {
      const resp = await route.fetch();
      const payload = await resp.json();
      if (payload && payload.data) {
        payload.data.demo_mode = false;
        payload.data.authenticated = true;
      }
      await route.fulfill({ response: resp, json: payload });
    });
    await mobilePage.route("**/api/v1/public/nodes", async (route) => {
      const resp = await route.fetch();
      const payload = await resp.json();
      if (payload && Array.isArray(payload.data)) {
        for (const n of payload.data) {
          if (n && typeof n === "object") {
            n.status = "online";
          }
        }
      }
      await route.fulfill({ response: resp, json: payload });
    });
    await mobilePage.route("**/api/v1/nodes", async (route) => {
      const resp = await route.fetch();
      const payload = await resp.json();
      if (payload && Array.isArray(payload.data)) {
        for (const n of payload.data) {
          if (n && typeof n === "object") {
            n.status = "online";
          }
        }
      }
      await route.fulfill({ response: resp, json: payload });
    });
    await mobilePage.routeWebSocket("**/ws/stream*", (ws) => {
      ws.close();
    });
    await mobilePage.route("**/api/v1/nodes/*/terminal/ticket", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            ticket: "mock-ticket",
            node_id: "mock-node",
            expires_at: Math.floor(Date.now() / 1000) + 60,
            expires_in_sec: 60,
          },
        }),
      });
    });

    await mobilePage.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(mobilePage);

    const firstRowBtn = mobilePage
      .locator("main button:visible")
      .filter({ hasText: /HK-CN2-GIA-01|tokyo|singapore|香港|东京|新加坡/i })
      .first();
    await firstRowBtn.waitFor({ state: "visible", timeout: 10000 });
    await firstRowBtn.click();
    await mobilePage.locator('[data-slot="sheet-content"][role="dialog"]').first().waitFor({ state: "visible", timeout: 10000 });
    await mobilePage.waitForTimeout(300);

    // On mobile NodeDetailDrawer, "终端" is a direct button for online/muted nodes when !readOnly.
    // Some demo nodes may briefly be in grace/offline state right after boot, so advance to the next node if needed.
    const termBtn = mobilePage.locator('[data-slot="sheet-content"] button').filter({ hasText: /^终端$|远程终端/ }).first();
    for (let attempt = 0; attempt < 6; attempt++) {
      if ((await termBtn.count()) > 0 && (await termBtn.isVisible())) break;
      const nextNodeBtn = mobilePage.locator('[data-slot="sheet-content"] button[aria-label^="下一节点"]').first();
      if ((await nextNodeBtn.count()) === 0) break;
      await nextNodeBtn.click();
      await mobilePage.waitForTimeout(250);
    }
    await termBtn.waitFor({ state: "visible", timeout: 5000 });
    await termBtn.click();
    await mobilePage.waitForTimeout(450);

    const shortcutLabels = await mobilePage.evaluate(() => {
      const expectedTexts = new Set(["Ctrl+C", "Tab", "Esc", "↑", "↓", "|"]);
      const buttons = Array.from(document.querySelectorAll('[role="dialog"] button'));
      const found = {};
      for (const btn of buttons) {
        const text = (btn.textContent || "").trim();
        if (expectedTexts.has(text)) {
          found[text] = btn.getAttribute("aria-label");
        }
      }
      return found;
    });

    const expected = {
      "↑": "上一条历史命令",
      "↓": "下一条历史命令",
      "|": "插入管道符",
      "Ctrl+C": "Ctrl+C 中断当前进程",
      "Tab": "发送 Tab 补全",
      "Esc": "发送 Esc",
    };
    for (const [sym, want] of Object.entries(expected)) {
      if (shortcutLabels[sym] !== want) {
        throw new Error(
          `Expected NodeTerminalModal mobile shortcut "${sym}" aria-label=${JSON.stringify(want)}, got ${JSON.stringify(shortcutLabels[sym])} (all: ${JSON.stringify(shortcutLabels)})`,
        );
      }
    }
    console.log(`[e2e-a11y] PASS NodeTerminalModal mobile shortcuts expose Chinese aria-labels: ${JSON.stringify(shortcutLabels)}`);
    const terminalViolations = await runAxeAudit(mobilePage, "NodeTerminalModal (mobile)");
    if (terminalViolations.length > 0) {
      throw new Error(
        `axe violations found on mobile NodeTerminalModal: ${terminalViolations.map((v) => v.id).join(", ")}`,
      );
    }
    await mobilePage.keyboard.press("Escape");
    await mobilePage.waitForTimeout(200);
  } finally {
    await mobileCtx.close();
  }
}

async function verifyDisclosurePrimitiveAccessibility(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  try {
    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const nodeCardBtn = page
      .locator("main button:visible")
      .filter({ hasText: /tokyo|frankfurt|singapore|virginia|sydney|london|hong kong|hk-|东京|法兰克福|新加坡|香港|节点/i })
      .first();
    await nodeCardBtn.waitFor({ state: "visible", timeout: 10000 });
    await nodeCardBtn.click();
    await page.locator('[data-slot="sheet-content"][role="dialog"]').first().waitFor({ state: "visible", timeout: 10000 });
    await page.waitForTimeout(450);

    const checkTrigger = async (locator, name) => {
      await locator.waitFor({ state: "visible", timeout: 10000 });
      const initialAttrs = await locator.evaluate((el) => ({
        tagName: el.tagName.toLowerCase(),
        role: el.getAttribute("role"),
        tabIndex: el.getAttribute("tabindex"),
        ariaExpanded: el.getAttribute("aria-expanded"),
        ariaControls: el.getAttribute("aria-controls"),
      }));

      if (initialAttrs.tagName !== "button") {
        throw new Error(`Expected ${name} trigger to be a native <button>, got <${initialAttrs.tagName}>`);
      }
      if (initialAttrs.role !== null) {
        throw new Error(`Expected ${name} native <button> not to have redundant role attribute, got role=${JSON.stringify(initialAttrs.role)}`);
      }
      if (initialAttrs.tabIndex !== null) {
        throw new Error(`Expected ${name} native <button> not to have redundant tabindex attribute, got tabindex=${JSON.stringify(initialAttrs.tabIndex)}`);
      }
      if (initialAttrs.ariaExpanded !== "false") {
        throw new Error(`Expected ${name} trigger initial aria-expanded="false", got ${JSON.stringify(initialAttrs.ariaExpanded)}`);
      }

      // Toggle open via keyboard Enter
      await locator.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);

      const expandedState = await locator.evaluate((el) => {
        const controlsId = el.getAttribute("aria-controls");
        const panel = controlsId ? document.getElementById(controlsId) : null;
        return {
          ariaExpanded: el.getAttribute("aria-expanded"),
          controlsId,
          panelFound: Boolean(panel),
          panelSlot: panel?.getAttribute("data-slot") || null,
        };
      });
      if (expandedState.ariaExpanded !== "true") {
        throw new Error(`Expected ${name} aria-expanded="true" after Enter, got ${JSON.stringify(expandedState.ariaExpanded)}`);
      }
      if (!expandedState.controlsId || expandedState.controlsId.trim().length === 0) {
        throw new Error(`Expected ${name} trigger to have non-empty aria-controls when expanded, got ${JSON.stringify(expandedState.controlsId)}`);
      }
      if (!expandedState.panelFound) {
        throw new Error(`Expected ${name} expanded panel with id=${JSON.stringify(expandedState.controlsId)} to exist in DOM`);
      }

      if (CAPTURE_SCREENSHOTS && name === "AreaChart") {
        await page.screenshot({ path: "/tmp/a11y-disclosure-expanded.png", fullPage: false });
      }

      // Toggle closed via keyboard Space
      await locator.focus();
      await page.keyboard.press("Space");
      await page.waitForTimeout(300);

      const collapsedExpanded = await locator.getAttribute("aria-expanded");
      if (collapsedExpanded !== "false") {
        throw new Error(`Expected ${name} aria-expanded="false" after Space, got ${JSON.stringify(collapsedExpanded)}`);
      }
      console.log(`[e2e-a11y] PASS Disclosure (${name}): aria-controls=${expandedState.controlsId} matches panel id, clean native button, Enter/Space toggle works`);
    };

    // 1. AreaChart disclosure trigger inside NodeDetailDrawer
    const areaChartTrigger = page.locator('[data-slot="sheet-content"] button[data-slot="disclosure-trigger"]').filter({ hasText: /数据表|table|样本|samples/i }).first();
    await checkTrigger(areaChartTrigger, "AreaChart");

    // 2. NodeDetailDrawer extended metrics disclosure trigger (if node has ext metrics)
    const extTrigger = page.locator('[data-slot="sheet-content"] button[data-slot="disclosure-trigger"]').filter({ hasText: /扩展采集指标/ }).first();
    if ((await extTrigger.count()) > 0) {
      await extTrigger.scrollIntoViewIfNeeded();
      await checkTrigger(extTrigger, "NodeDetailDrawer extMetrics");
    }
  } finally {
    await ctx.close();
  }
}

async function verifyMobileMoreDrawerAccessibility(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  try {
    await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const moreBtn = page.locator('nav[aria-label="移动端主导航"] button').filter({ hasText: "更多" }).first();
    await moreBtn.waitFor({ state: "visible", timeout: 10000 });

    const beforeAttrs = await moreBtn.evaluate((el) => ({
      ariaHaspopup: el.getAttribute("aria-haspopup"),
      ariaExpanded: el.getAttribute("aria-expanded"),
      ariaControls: el.getAttribute("aria-controls"),
    }));
    if (beforeAttrs.ariaHaspopup !== "dialog") {
      throw new Error(`Expected mobile More trigger aria-haspopup="dialog", got ${JSON.stringify(beforeAttrs.ariaHaspopup)}`);
    }
    if (beforeAttrs.ariaExpanded !== "false") {
      throw new Error(`Expected mobile More trigger initial aria-expanded="false", got ${JSON.stringify(beforeAttrs.ariaExpanded)}`);
    }

    // Open More drawer
    await moreBtn.click();
    await page.waitForTimeout(400);

    const openCheck = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const active = document.activeElement;
      const closeBtn = dialog?.querySelector('[data-slot="drawer-close"]');
      const closeRect = closeBtn ? closeBtn.getBoundingClientRect() : null;
      return {
        dialogVisible: Boolean(dialog),
        focusInsideDialog: Boolean(dialog && active && dialog.contains(active)),
        activeTag: active?.tagName?.toLowerCase() || null,
        closeLabel: closeBtn?.getAttribute("aria-label") || null,
        closeWidth: closeRect ? Math.round(closeRect.width) : 0,
        closeHeight: closeRect ? Math.round(closeRect.height) : 0,
      };
    });
    const expandedAfterOpen = await moreBtn.getAttribute("aria-expanded");
    if (!openCheck.dialogVisible) {
      throw new Error("Expected mobile More drawer [role=\"dialog\"] to be visible after clicking More");
    }
    if (expandedAfterOpen !== "true") {
      throw new Error(`Expected mobile More trigger aria-expanded="true" when open, got ${JSON.stringify(expandedAfterOpen)}`);
    }
    if (!openCheck.focusInsideDialog) {
      throw new Error(`Expected focus to move inside mobile More drawer [role="dialog"], activeElement=${JSON.stringify(openCheck.activeTag)}`);
    }
    if (openCheck.closeLabel !== "关闭") {
      throw new Error(`Expected mobile More drawer close button aria-label="关闭", got ${JSON.stringify(openCheck.closeLabel)}`);
    }
    if (openCheck.closeWidth < 36 || openCheck.closeHeight < 36) {
      throw new Error(`Expected mobile More drawer close button to be at least 36x36px, got ${openCheck.closeWidth}x${openCheck.closeHeight}`);
    }

    if (CAPTURE_SCREENSHOTS) {
      await page.screenshot({ path: "/tmp/a11y-mobile-more-drawer.png", fullPage: false });
    }

    // Dismiss via single-pointer close button click
    const closeBtn = page.locator('[role="dialog"] [data-slot="drawer-close"]').first();
    await closeBtn.click();
    await page.locator('[role="dialog"]').waitFor({ state: "detached", timeout: 5000 });

    const expandedAfterClose = await moreBtn.getAttribute("aria-expanded");
    if (expandedAfterClose !== "false") {
      throw new Error(`Expected mobile More drawer aria-expanded="false" after clicking close button, got ${JSON.stringify(expandedAfterClose)}`);
    }

    // Re-open and dismiss with Escape -> verify focus returns to More button
    await moreBtn.click();
    await page.locator('[role="dialog"]').waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    await page.locator('[role="dialog"]').waitFor({ state: "detached", timeout: 5000 });
    await page.waitForTimeout(100);

    const focusReturned = await moreBtn.evaluate((el) => document.activeElement === el);
    if (!focusReturned) {
      const activeDesc = await page.evaluate(() => ({
        tag: document.activeElement?.tagName?.toLowerCase() || null,
        text: (document.activeElement?.textContent || "").trim().slice(0, 40),
      }));
      throw new Error(`Expected Escape on mobile More drawer to restore focus to More button, got ${JSON.stringify(activeDesc)}`);
    }

    console.log('[e2e-a11y] PASS mobile More drawer (390x844): aria-haspopup/aria-expanded, focus inside dialog, close button dismissal, and Escape focus restoration');
  } finally {
    await ctx.close();
  }
}

async function verifyTotpPasteAndSpinnerAccessibility(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  try {
    await page.route("**/api/v1/bootstrap", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            initialized: true,
            authenticated: false,
            demo_mode: false,
            passkey_enabled: false,
            site: { site_name: "Beacon" },
          },
        }),
      });
    });

    await page.route("**/api/v1/auth/login", async (route) => {
      await new Promise((r) => setTimeout(r, 350));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            username: "admin",
            authenticated: false,
            requires_totp: true,
          },
        }),
      });
    });

    await page.goto(`${BASE_URL}/admin`, { waitUntil: "domcontentloaded" });
    await page.locator("#beacon-password").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#beacon-password").fill("test-password-123");

    const submitBtn = page.locator('form button[type="submit"]').first();
    await submitBtn.click();

    // While login request is in flight, verify Spinner exposes localized zh-CN aria-label="加载中"
    const spinner = page.locator('svg[role="status"]').first();
    await spinner.waitFor({ state: "visible", timeout: 5000 });
    const spinnerLabel = await spinner.getAttribute("aria-label");
    if (spinnerLabel !== "加载中") {
      throw new Error(`Expected visible Spinner aria-label="加载中" under zh-CN, got ${JSON.stringify(spinnerLabel)}`);
    }
    console.log('[e2e-a11y] PASS Spinner exposes localized aria-label="加载中" under zh-CN');

    // Wait for TOTP step input#beacon-totp
    const totpInput = page.locator("input#beacon-totp");
    await totpInput.waitFor({ state: "visible", timeout: 10000 });

    const testCases = ["123 456", "123-456", " 123456 ", "１２３ ４５６"];
    for (const rawPaste of testCases) {
      await totpInput.focus();
      await totpInput.fill("");
      await totpInput.evaluate((el, text) => {
        const dt = new DataTransfer();
        dt.setData("text/plain", text);
        const evt = new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        });
        el.dispatchEvent(evt);
      }, rawPaste);
      await page.waitForTimeout(100);
      const val = await totpInput.inputValue();
      if (val !== "123456") {
        throw new Error(`Expected pasting ${JSON.stringify(rawPaste)} into input#beacon-totp to yield "123456", got ${JSON.stringify(val)}`);
      }
    }
    console.log(`[e2e-a11y] PASS InputOTP formatted paste on input#beacon-totp: all ${testCases.length} variants yielded "123456"`);
  } finally {
    await ctx.close();
  }
}

async function verifyContrastUptimeBarsAndChartSwatches(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  try {
    // 1. Verify FleetView status filter pill counts render at full opacity (opacity === 1)
    await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);
    const pillOpacityCheck = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button[aria-pressed]'));
      const issues = [];
      let checked = 0;
      for (const btn of buttons) {
        const spans = Array.from(btn.querySelectorAll("span"));
        for (const sp of spans) {
          const text = (sp.textContent || "").trim();
          if (/^\d+$/.test(text)) {
            checked++;
            const op = parseFloat(getComputedStyle(sp).opacity || "1");
            if (op < 0.99) {
              issues.push({ text, opacity: op, className: sp.className });
            }
          }
        }
      }
      return { checked, issues };
    });
    if (pillOpacityCheck.checked === 0) {
      throw new Error("Expected at least one numeric status filter pill count on /admin/fleet");
    }
    if (pillOpacityCheck.issues.length > 0) {
      throw new Error(
        `FleetView pill count(s) have reduced opacity: ${JSON.stringify(pillOpacityCheck.issues)}`,
      );
    }
    console.log(
      `[e2e-a11y] PASS FleetView pill counts full opacity (${pillOpacityCheck.checked} checked)`,
    );

    // 2. Verify PublicUptimeBar stepped heights, localized status key, and no-data border contrast across 6 themes
    await page.route("**/api/v1/nodes/uptime*", async (route) => {
      const resp = await route.fetch();
      let payload;
      try {
        payload = await resp.json();
      } catch {
        payload = {};
      }
      const makeDays = () => {
        const out = [];
        for (let i = 0; i < 30; i++) {
          const date = `2026-11-${String(i + 1).padStart(2, "0")}`;
          const pct = i < 5 ? -1 : i < 10 ? 92.4 : i < 16 ? 97.2 : 99.95;
          out.push({ date, pct });
        }
        return out;
      };
      const days = makeDays();
      const map = payload && typeof payload === "object" ? { ...payload } : {};
      const keys = Object.keys(map);
      if (keys.length === 0) {
        map["node-1"] = { uptime_30d: 98.42, days };
      } else {
        for (const k of keys) {
          map[k] = { uptime_30d: 98.42, days };
        }
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(map),
      });
    });

    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const slider = page.locator('[role="slider"]').first();
    if ((await slider.count()) > 0) {
      await slider.waitFor({ state: "visible", timeout: 10000 });
      const barMetrics = await page.evaluate(() => {
        const firstSlider = document.querySelector('[role="slider"]');
        if (!firstSlider) return null;
        const states = {};
        for (const state of ["operational", "degraded", "outage", "nodata"]) {
          const el = firstSlider.querySelector(`[data-uptime-state="${state}"]`);
          if (el) {
            const rect = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            states[state] = {
              height: rect.height,
              borderTopWidth: parseFloat(cs.borderTopWidth || "0"),
              borderColor: cs.borderTopColor,
              bg: cs.backgroundColor,
            };
          }
        }
        const keyEl = firstSlider.parentElement?.querySelector('[data-slot="uptime-status-key"]');
        return {
          states,
          hasStatusKey: Boolean(keyEl && (keyEl.textContent || "").trim().length > 0),
        };
      });
      if (!barMetrics || !barMetrics.hasStatusKey) {
        throw new Error("Expected PublicUptimeBar to render [data-slot='uptime-status-key']");
      }
      const { operational, degraded, outage, nodata } = barMetrics.states;
      if (operational && degraded && outage && nodata) {
        if (!(operational.height > degraded.height && degraded.height > outage.height)) {
          throw new Error(
            `Expected stepped uptime bar heights (operational > degraded > outage), got ${JSON.stringify(barMetrics.states)}`,
          );
        }
        if (nodata.borderTopWidth < 1) {
          throw new Error(`Expected nodata uptime slot to have a visible border, got ${JSON.stringify(nodata)}`);
        }
      }
      console.log(
        `[e2e-a11y] PASS PublicUptimeBar stepped states & status key: ${JSON.stringify(barMetrics.states)}`,
      );
    }

    // 3. Verify NodeDetailDrawer & NodeCompareModal render SeriesLineSwatch inline SVGs
    await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);
    const compareBtn = page.getByRole("button", { name: /节点对比|对比/ }).first();
    if ((await compareBtn.count()) > 0 && (await compareBtn.isVisible())) {
      await compareBtn.click();
      await page.waitForTimeout(500);
      const swatchInfo = await page.evaluate(() => {
        const swatches = Array.from(document.querySelectorAll('[data-slot="series-line-swatch"]'));
        return swatches.map((s) => ({
          ariaHidden: s.getAttribute("aria-hidden"),
          dash: s.getAttribute("data-dash"),
        }));
      });
      if (swatchInfo.length < 2) {
        throw new Error(`Expected >= 2 SeriesLineSwatch SVGs in NodeCompareModal, found ${swatchInfo.length}`);
      }
      const distinctDashes = new Set(swatchInfo.map((s) => s.dash));
      if (distinctDashes.size < 2) {
        throw new Error(
          `Expected distinct dash patterns in NodeCompareModal swatches, got ${JSON.stringify(swatchInfo)}`,
        );
      }
      if (swatchInfo.some((s) => s.ariaHidden !== "true")) {
        throw new Error(`Expected all SeriesLineSwatch SVGs to have aria-hidden="true"`);
      }
      console.log(
        `[e2e-a11y] PASS NodeCompareModal SeriesLineSwatch (${swatchInfo.length} swatches, ${distinctDashes.size} distinct patterns)`,
      );
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
    }
  } finally {
    await ctx.close();
  }
}

async function verifyDropdownMenuDialogFocusRestore(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await ctx.newPage();

    // 1. Header PaletteSwitcher dropdown -> ThemeStudioModal -> Escape returns focus to trigger on cold & cached opens
    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const paletteTrigger = page.locator('header button[aria-label*="配色方案"]').first();
    await paletteTrigger.waitFor({ state: "visible", timeout: 10000 });
    const triggerId = await paletteTrigger.getAttribute("id");

    for (let attempt = 1; attempt <= 2; attempt++) {
      await paletteTrigger.focus();
      await paletteTrigger.click();
      const studioItem = page.locator('[role="menuitem"]').filter({ hasText: /主题工作台|Theme Studio/ }).first();
      await studioItem.waitFor({ state: "visible", timeout: 5000 });
      await studioItem.focus();
      await page.keyboard.press("Enter");

      const dialog = page.locator('[role="dialog"]').first();
      await dialog.waitFor({ state: "visible", timeout: 10000 });
      await page.waitForTimeout(150);

      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 5000 });
      await page.waitForTimeout(150);

      const activeInfo = await page.evaluate(() => ({
        tag: document.activeElement?.tagName || "",
        id: document.activeElement?.id || "",
        ariaLabel: document.activeElement?.getAttribute("aria-label") || "",
      }));
      if (activeInfo.tag === "BODY" || (triggerId && activeInfo.id !== triggerId)) {
        throw new Error(
          `[e2e-a11y] PaletteSwitcher -> ThemeStudioModal attempt #${attempt} dropped focus: expected trigger id="${triggerId}", got ${JSON.stringify(activeInfo)}`,
        );
      }
    }

    // 2. FleetNodeRow action dropdown -> NodeEditModal -> Escape returns focus to row menu trigger on cold & cached opens
    await page.goto(`${BASE_URL}/admin/fleet`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const rowMenuTrigger = page.locator('table tbody tr button[aria-haspopup="menu"]').first();
    if ((await rowMenuTrigger.count()) > 0 && (await rowMenuTrigger.isVisible())) {
      const rowTriggerId = await rowMenuTrigger.getAttribute("id");
      for (let attempt = 1; attempt <= 2; attempt++) {
        await rowMenuTrigger.focus();
        await rowMenuTrigger.click();
        const editItem = page.locator('[role="menuitem"]').filter({ hasText: /编辑|Edit/ }).first();
        await editItem.waitFor({ state: "visible", timeout: 5000 });
        await editItem.focus();
        await page.keyboard.press("Enter");

        const dialog = page.locator('[role="dialog"]').first();
        await dialog.waitFor({ state: "visible", timeout: 10000 });
        await page.waitForTimeout(150);

        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden", timeout: 5000 });
        await page.waitForTimeout(150);

        const activeInfo = await page.evaluate(() => ({
          tag: document.activeElement?.tagName || "",
          id: document.activeElement?.id || "",
        }));
        if (activeInfo.tag === "BODY" || (rowTriggerId && activeInfo.id !== rowTriggerId)) {
          throw new Error(
            `[e2e-a11y] FleetNodeRow -> NodeEditModal attempt #${attempt} dropped focus: expected trigger id="${rowTriggerId}", got ${JSON.stringify(activeInfo)}`,
          );
        }
      }
    }

    console.log(
      "[e2e-a11y] PASS dropdown-menu -> dialog focus restoration (cold & cached opens on PaletteSwitcher and FleetNodeRow)",
    );
  } finally {
    await ctx.close();
  }
}

async function verifyBecaMascotAccessibility(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => {
    window.localStorage.setItem("beacon.mascot.collapsed", "0");
  });
  try {
    const page = await ctx.newPage();
    // Close WS stream and mock a firing alert so attention-node pills render deterministically
    await page.routeWebSocket("**/ws/stream*", (ws) => ws.close());
    await page.route("**/api/v1/public/bootstrap*", async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (json?.data?.site) {
        json.data.site.mascot_enabled = true;
      }
      const firstNode = json?.data?.nodes?.[0];
      if (firstNode) {
        json.data.alert_events = [
          {
            id: "a11y-mascot-firing",
            rule_id: "a11y-rule-cpu",
            rule_name: "CPU 高负载",
            node_id: firstNode.id,
            node_name: firstNode.name,
            status: "firing",
            value: 95,
            threshold: 90,
            message: "CPU 95% >= 90%",
            started_at: Math.floor(Date.now() / 1000) - 60,
            resolved_at: 0,
          },
        ];
      }
      await route.fulfill({
        status: response.status(),
        headers: response.headers(),
        contentType: "application/json",
        body: JSON.stringify(json),
      });
    });

    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const aside = page.locator("aside[aria-label]").last();
    await aside.waitFor({ state: "visible", timeout: 10000 });

    const mascotTrigger = aside.locator("button[aria-expanded]").first();
    await mascotTrigger.waitFor({ state: "visible", timeout: 5000 });

    const initialControls = await mascotTrigger.getAttribute("aria-controls");
    if (initialControls !== null) {
      throw new Error(`[e2e-a11y] BecaMascot trigger should omit aria-controls when closed, got ${initialControls}`);
    }

    const collapseBtn = aside.locator('button[aria-label*="收起"], button[aria-label*="Collapse"]').first();
    const collapseExpandedAttr = await collapseBtn.getAttribute("aria-expanded");
    if (collapseExpandedAttr !== null) {
      throw new Error(`[e2e-a11y] BecaMascot collapse button should not have aria-expanded, got ${collapseExpandedAttr}`);
    }

    // Open bubble and verify aria-controls + pill target height >= 24px
    await mascotTrigger.click();
    const bubbleControlsId = await mascotTrigger.getAttribute("aria-controls");
    if (!bubbleControlsId) {
      throw new Error("[e2e-a11y] BecaMascot trigger missing aria-controls when bubble is open");
    }
    const bubble = page.locator(`[id="${bubbleControlsId}"]`);
    await bubble.waitFor({ state: "visible", timeout: 3000 });

    const pillHeights = await bubble.evaluate((el) => {
      const pills = Array.from(el.querySelectorAll("button")).filter(
        (b) => !(b.getAttribute("aria-label") || "").includes("关闭") && !(b.getAttribute("aria-label") || "").includes("Close"),
      );
      return pills.map((p) => ({
        text: (p.textContent || "").trim(),
        height: Number(p.getBoundingClientRect().height.toFixed(2)),
      }));
    });
    if (pillHeights.length === 0) {
      throw new Error("[e2e-a11y] BecaMascot expected at least 1 attention-node pill button");
    }
    const undersizedPills = pillHeights.filter((p) => p.height < 23.5);
    if (undersizedPills.length > 0) {
      throw new Error(`[e2e-a11y] BecaMascot attention-node pills below 24px height: ${JSON.stringify(undersizedPills)}`);
    }

    // Escape closes bubble and restores focus to mascot trigger
    await page.keyboard.press("Escape");
    await bubble.waitFor({ state: "hidden", timeout: 3000 });
    const afterEscapeFocus = await page.evaluate(() => ({
      tag: document.activeElement?.tagName || "",
      expanded: document.activeElement?.getAttribute("aria-expanded"),
    }));
    if (afterEscapeFocus.tag === "BODY" || afterEscapeFocus.expanded !== "false") {
      throw new Error(`[e2e-a11y] BecaMascot Escape did not restore focus to trigger: ${JSON.stringify(afterEscapeFocus)}`);
    }

    // Re-open and close via close button -> focus restores to mascot trigger
    await mascotTrigger.click();
    await bubble.waitFor({ state: "visible", timeout: 3000 });
    const closeBtn = bubble.locator('button[aria-label="关闭气泡"], button[aria-label="Close bubble"]').first();
    await closeBtn.click();
    await bubble.waitFor({ state: "hidden", timeout: 3000 });
    const afterCloseFocus = await page.evaluate(() => ({
      tag: document.activeElement?.tagName || "",
      expanded: document.activeElement?.getAttribute("aria-expanded"),
    }));
    if (afterCloseFocus.tag === "BODY" || afterCloseFocus.expanded !== "false") {
      throw new Error(`[e2e-a11y] BecaMascot close button did not restore focus to trigger: ${JSON.stringify(afterCloseFocus)}`);
    }

    // Collapse -> focus moves to expand button (which has no aria-expanded)
    await collapseBtn.click({ force: true });
    await page.waitForTimeout(100);
    const afterCollapseFocus = await page.evaluate(() => ({
      tag: document.activeElement?.tagName || "",
      title: document.activeElement?.getAttribute("title") || "",
      expanded: document.activeElement?.getAttribute("aria-expanded"),
    }));
    if (afterCollapseFocus.tag !== "BUTTON" || afterCollapseFocus.expanded !== null) {
      throw new Error(`[e2e-a11y] BecaMascot collapse did not move focus to expand button cleanly: ${JSON.stringify(afterCollapseFocus)}`);
    }

    // Expand -> focus restores to mascot trigger
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    const afterExpandFocus = await page.evaluate(() => ({
      tag: document.activeElement?.tagName || "",
      expanded: document.activeElement?.getAttribute("aria-expanded"),
    }));
    if (afterExpandFocus.tag !== "BUTTON" || afterExpandFocus.expanded !== "false") {
      throw new Error(`[e2e-a11y] BecaMascot expand did not restore focus to mascot trigger: ${JSON.stringify(afterExpandFocus)}`);
    }

    console.log(
      `[e2e-a11y] PASS BecaMascot keyboard focus restoration, Escape close, ARIA controls, and >=24px pill height (${JSON.stringify(pillHeights)})`,
    );
  } finally {
    await ctx.close();
  }
}

async function verifyBackupSnapshotsAccessibility(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await ctx.newPage();
    const mockSnapshots = [
      { name: "beacon-2026-12-30-0300.json", size: 24576, created_at: Math.floor(Date.now() / 1000) - 86400 },
      { name: "beacon-2026-12-31-0300.json", size: 26112, created_at: Math.floor(Date.now() / 1000) - 3600 },
    ];
    await page.route("**/api/v1/system/backups", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, data: mockSnapshots }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto(`${BASE_URL}/admin/system`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);

    const backupTab = page.getByRole("tab", { name: /备份|迁移/ }).first();
    await backupTab.waitFor({ state: "visible", timeout: 5000 });
    await backupTab.click();

    const snapshotList = page.locator('ul[aria-labelledby="backup-saved-snapshots-heading"]');
    await snapshotList.waitFor({ state: "visible", timeout: 5000 });

    const check = await snapshotList.evaluate((ul) => {
      const headingId = ul.getAttribute("aria-labelledby");
      const headingEl = headingId ? document.getElementById(headingId) : null;
      const items = Array.from(ul.querySelectorAll(":scope > li"));
      const rows = items.map((li) => {
        const btn = li.querySelector("button");
        const link = li.querySelector("a");
        return {
          btnText: (btn?.textContent || "").trim(),
          btnAriaLabel: btn?.getAttribute("aria-label") || null,
          btnHeight: btn ? Number(btn.getBoundingClientRect().height.toFixed(1)) : 0,
          linkText: (link?.textContent || "").trim(),
          linkAriaLabel: link?.getAttribute("aria-label") || null,
          linkHeight: link ? Number(link.getBoundingClientRect().height.toFixed(1)) : 0,
        };
      });
      return {
        headingText: (headingEl?.textContent || "").trim(),
        rowCount: items.length,
        rows,
      };
    });

    if (check.rowCount !== 2 || !check.headingText.includes("2")) {
      throw new Error(`[e2e-a11y] BackupExportCard expected 2 semantic <li> rows, got: ${JSON.stringify(check)}`);
    }
    const seenLabels = new Set();
    for (let i = 0; i < mockSnapshots.length; i++) {
      const snap = mockSnapshots[i];
      const row = check.rows[i];
      if (!row.btnAriaLabel || !row.btnAriaLabel.includes(row.btnText) || !row.btnAriaLabel.includes(snap.name)) {
        throw new Error(`[e2e-a11y] BackupExportCard restore button aria-label invalid: ${JSON.stringify(row)}`);
      }
      if (!row.linkAriaLabel || !row.linkAriaLabel.includes(row.linkText) || !row.linkAriaLabel.includes(snap.name)) {
        throw new Error(`[e2e-a11y] BackupExportCard download link aria-label invalid: ${JSON.stringify(row)}`);
      }
      if (row.btnHeight < 23.5 || row.linkHeight < 23.5) {
        throw new Error(`[e2e-a11y] BackupExportCard snapshot controls below 24px height: ${JSON.stringify(row)}`);
      }
      if (seenLabels.has(row.btnAriaLabel) || seenLabels.has(row.linkAriaLabel)) {
        throw new Error(`[e2e-a11y] BackupExportCard duplicate aria-label across snapshot rows: ${JSON.stringify(check.rows)}`);
      }
      seenLabels.add(row.btnAriaLabel);
      seenLabels.add(row.linkAriaLabel);
    }

    const axeResults = await new AxeBuilder({ page })
      .include('ul[aria-labelledby="backup-saved-snapshots-heading"]')
      .withRules(["button-name", "link-name", "label-content-name-mismatch"])
      .analyze();
    if (axeResults.violations.length > 0) {
      throw new Error(
        `[e2e-a11y] BackupExportCard snapshot list axe violations: ${JSON.stringify(axeResults.violations.map((v) => v.id))}`,
      );
    }

    console.log("[e2e-a11y] PASS BackupExportCard semantic <ul>/<li> list, unique snapshot-scoped aria-labels, >=24px target height, and 0 axe violations");
  } finally {
    await ctx.close();
  }
}

async function main() {
  const executablePath = resolveChromePath();
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });

  const failures = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    for (const route of ADMIN_ROUTES) {
      await page.goto(`${BASE_URL}${route}`, { waitUntil: "domcontentloaded" });
      await waitForAdminReady(page);

      const violations = await runAxeAudit(page, route);
      if (violations.length > 0) {
        failures.push(`${route}: ${violations.map((v) => v.id).join(", ")}`);
      }
      await verifyTableHeadersHaveScope(page, route);

      if (CAPTURE_SCREENSHOTS) {
        if (route === "/admin/fleet") {
          await page.screenshot({ path: "/tmp/a11y-fleet.png", fullPage: false });
        } else if (route === "/admin/system") {
          await page.screenshot({ path: "/tmp/a11y-system.png", fullPage: false });
        } else if (route === "/admin/enroll") {
          await page.screenshot({ path: "/tmp/a11y-enroll.png", fullPage: false });
        }
      }
    }

    // Check BrandStyleCard tab on /admin/system if tabbed
    await page.goto(`${BASE_URL}/admin/system`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);
    const brandTab = page.getByRole("tab", { name: /品牌|外观/ });
    if ((await brandTab.count()) > 0) {
      await brandTab.first().click();
      await page.waitForTimeout(500);
      const brandViolations = await runAxeAudit(page, "/admin/system (BrandStyleCard tab)");
      if (brandViolations.length > 0) {
        failures.push(`/admin/system (BrandStyleCard): ${brandViolations.map((v) => v.id).join(", ")}`);
      }
    }

    // Check IncidentsCard tab on /admin/alerting if tabbed
    await page.goto(`${BASE_URL}/admin/alerting`, { waitUntil: "domcontentloaded" });
    await waitForAdminReady(page);
    const incidentsTab = page.getByRole("tab", { name: /事件|故障|公告/ });
    if ((await incidentsTab.count()) > 0) {
      await incidentsTab.first().click();
      await page.waitForTimeout(500);
      const incViolations = await runAxeAudit(page, "/admin/alerting (IncidentsCard tab)");
      if (incViolations.length > 0) {
        failures.push(`/admin/alerting (IncidentsCard): ${incViolations.map((v) => v.id).join(", ")}`);
      }
    }

    await verifyPublicTableSemantics(page);
    await verifyTagMultiSelect(page);
    await verifySystemValidationError(page);
    await verifySecurityFormsAccessibility(page);
    await verifyWorldMapViewportControls(page);
    await verifyAreaChartViewportControls(page);
    await verifyBorderBeamReducedMotion(browser);
    await verifyStatusIndicatorsAndMapPins(browser);
    await verifyMenuRadioAndAccessibleNames(browser);
    await verifyOverlayFocusAndTabsAccessibility(browser);
    await verifyReflowAndTargetSizes(browser);
    await verifyTextZoomAndSpacing(browser);
    await verifySemanticStatesCaptionsAndSearchInputs(browser);
    await verifyRouteLangAndLanguageOfParts(browser);
    await verifyLocalizedUiPrimitivesAndTerminalShortcuts(browser);
    await verifyDisclosurePrimitiveAccessibility(browser);
    await verifyMobileMoreDrawerAccessibility(browser);
    await verifyTotpPasteAndSpinnerAccessibility(browser);
    await verifyContrastUptimeBarsAndChartSwatches(browser);
    await verifyDropdownMenuDialogFocusRestore(browser);
    await verifyBecaMascotAccessibility(browser);
    await verifyBackupSnapshotsAccessibility(browser);
  } finally {
    await browser.close();
  }

  if (failures.length > 0) {
    console.error(`[e2e-a11y] FAILED with ${failures.length} route failure(s):\n  - ${failures.join("\n  - ")}`);
    process.exit(1);
  }

  console.log("[e2e-a11y] ALL CHECKS PASSED (0 button-name, 0 label, 0 nested-interactive violations).");
}

main().catch((err) => {
  console.error("[e2e-a11y] ERROR:", err);
  process.exit(1);
});
