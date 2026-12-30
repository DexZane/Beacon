export interface FocusElementLike {
  isConnected: boolean;
  focus: (options?: FocusOptions) => void;
  closest?: (selector: string) => ElementLike | null;
  getAttribute?: (name: string) => string | null;
}

export interface ElementLike {
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => ElementLike | null;
  parentElement?: ElementLike | null;
}

export interface DocumentFocusLike {
  activeElement: unknown;
  body: unknown;
  documentElement: unknown;
  getElementById?: (id: string) => unknown;
  querySelector?: (selector: string) => unknown;
}

export interface RestoreFocusOptions {
  /**
   * When true (e.g. inside Radix `onCloseAutoFocus` before the dialog content
   * has unmounted), restore focus even if `activeElement` is not currently
   * `document.body`.
   */
  force?: boolean;
  doc?: DocumentFocusLike | null;
}

const MENU_CONTAINER_SELECTOR =
  '[role="menu"], [data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]';
const MAX_MENU_TRAVERSAL_DEPTH = 8;

function isFocusableElement(value: unknown): value is FocusElementLike {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<FocusElementLike>;
  return (
    typeof candidate.focus === "function" &&
    typeof candidate.isConnected === "boolean"
  );
}

function isValidOpenerCandidate(
  value: unknown,
  doc: DocumentFocusLike,
): value is FocusElementLike {
  if (!value || value === doc.body || value === doc.documentElement) {
    return false;
  }
  if (typeof HTMLElement !== "undefined") {
    return value instanceof HTMLElement && value.isConnected;
  }
  return isFocusableElement(value) && value.isConnected;
}

function escapeAttributeValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function findMenuTrigger(
  menu: ElementLike,
  doc: DocumentFocusLike,
): unknown {
  const labelledBy = menu.getAttribute?.("aria-labelledby")?.trim();
  if (labelledBy && typeof doc.getElementById === "function") {
    for (const id of labelledBy.split(/\s+/)) {
      if (!id) continue;
      const trigger = doc.getElementById(id);
      if (trigger) return trigger;
    }
  }

  const menuId = menu.getAttribute?.("id")?.trim();
  if (menuId && typeof doc.querySelector === "function") {
    const escaped = escapeAttributeValue(menuId);
    const byControls =
      doc.querySelector(`[aria-controls~="${escaped}"]`) ??
      doc.querySelector(`[aria-controls="${escaped}"]`);
    if (byControls) return byControls;
  }

  return null;
}

function resolvePersistentOpener(
  active: FocusElementLike,
  doc: DocumentFocusLike,
): FocusElementLike | null {
  let current: unknown = active;
  const visitedMenus = new Set<ElementLike>();

  for (let depth = 0; depth < MAX_MENU_TRAVERSAL_DEPTH; depth++) {
    if (!isValidOpenerCandidate(current, doc)) {
      return null;
    }
    const menu = current.closest?.(MENU_CONTAINER_SELECTOR) ?? null;
    if (!menu) {
      return current;
    }
    if (visitedMenus.has(menu)) {
      return null;
    }
    visitedMenus.add(menu);

    const trigger = findMenuTrigger(menu, doc);
    if (!trigger) {
      return null;
    }
    current = trigger;
  }

  // Exceeded bounded traversal depth while still inside a menu
  if (
    isValidOpenerCandidate(current, doc) &&
    !current.closest?.(MENU_CONTAINER_SELECTOR)
  ) {
    return current;
  }
  return null;
}

/**
 * Captures the currently focused element before a dialog opens, ignoring
 * `document.body`, `document.documentElement`, and non-HTMLElement targets.
 *
 * When focus is currently inside an ephemeral dropdown menu item
 * (`[role="menu"]` / `[data-slot="dropdown-menu-content"]`), resolves the
 * owning persistent trigger button via ARIA (`aria-labelledby` -> `id`, with
 * `aria-controls` fallback), walking upward through nested submenus.
 */
export function captureFocusOpener(
  doc: DocumentFocusLike | null | undefined = typeof document !== "undefined"
    ? document
    : null,
): HTMLElement | null {
  if (!doc) return null;
  const active = doc.activeElement;
  if (!isValidOpenerCandidate(active, doc)) {
    return null;
  }
  const resolved = resolvePersistentOpener(active, doc);
  return resolved ? (resolved as unknown as HTMLElement) : null;
}

/**
 * Returns true if focus should be restored to `opener` without clobbering
 * intentional focus changes to another interactive control.
 */
export function shouldRestoreFocusToOpener(
  opener: FocusElementLike | null | undefined,
  options: RestoreFocusOptions = {},
): boolean {
  if (!opener || !opener.isConnected) return false;
  if (options.force) return true;

  const doc =
    options.doc !== undefined
      ? options.doc
      : typeof document !== "undefined"
        ? document
        : null;
  if (!doc) return true;

  const active = doc.activeElement;
  return (
    active == null ||
    active === doc.body ||
    active === doc.documentElement
  );
}

/**
 * Restores keyboard focus to `opener` when safe to do so.
 * Returns true if `.focus()` was invoked.
 */
export function restoreFocusToOpener(
  opener: FocusElementLike | null | undefined,
  options: RestoreFocusOptions = {},
): boolean {
  if (!shouldRestoreFocusToOpener(opener, options)) {
    return false;
  }
  try {
    opener!.focus({ preventScroll: true });
    return true;
  } catch {
    return false;
  }
}
