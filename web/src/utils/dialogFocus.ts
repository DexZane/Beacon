export interface FocusElementLike {
  isConnected: boolean;
  focus: (options?: FocusOptions) => void;
}

export interface DocumentFocusLike {
  activeElement: unknown;
  body: unknown;
  documentElement: unknown;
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

function isFocusableElement(value: unknown): value is FocusElementLike {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<FocusElementLike>;
  return (
    typeof candidate.focus === "function" &&
    typeof candidate.isConnected === "boolean"
  );
}

/**
 * Captures the currently focused element before a dialog opens, ignoring
 * `document.body`, `document.documentElement`, and non-HTMLElement targets.
 */
export function captureFocusOpener(
  doc: DocumentFocusLike | null | undefined = typeof document !== "undefined"
    ? document
    : null,
): HTMLElement | null {
  if (!doc) return null;
  const active = doc.activeElement;
  if (!active || active === doc.body || active === doc.documentElement) {
    return null;
  }
  if (typeof HTMLElement !== "undefined") {
    return active instanceof HTMLElement ? active : null;
  }
  return isFocusableElement(active) ? (active as unknown as HTMLElement) : null;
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
