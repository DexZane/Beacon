import * as React from "react";
import {
  captureFocusOpener,
  restoreFocusToOpener,
} from "@/utils/dialogFocus";

export interface DialogFocusContextValue {
  openerRef: React.MutableRefObject<HTMLElement | null>;
  restoredRef: React.MutableRefObject<boolean>;
  hasTriggerRef: React.MutableRefObject<boolean>;
  restoreOnClose: (event: Event) => void;
}

interface UseDialogFocusRestoreOptions {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Shared focus-restoration hook for Radix Dialog and AlertDialog primitives.
 * Captures the persistent opener (resolving ephemeral dropdown menu items to
 * their trigger button) and restores focus safely on close or unmount without
 * calling `event.preventDefault()` when the opener is disconnected.
 */
export function useDialogFocusRestore({
  open,
  defaultOpen,
  onOpenChange,
}: UseDialogFocusRestoreOptions): {
  focusCtx: DialogFocusContextValue;
  handleOpenChange: (nextOpen: boolean) => void;
} {
  const openerRef = React.useRef<HTMLElement | null>(null);
  const restoredRef = React.useRef(false);
  const hasTriggerRef = React.useRef(false);
  const wasOpenRef = React.useRef(false);

  if (open !== undefined) {
    if (open && !wasOpenRef.current) {
      openerRef.current = captureFocusOpener();
      restoredRef.current = false;
    }
    wasOpenRef.current = open;
  } else if (defaultOpen && !wasOpenRef.current) {
    openerRef.current = captureFocusOpener();
    restoredRef.current = false;
    wasOpenRef.current = true;
  }

  const scheduleSafeRestore = React.useCallback((target: HTMLElement | null) => {
    if (!target || !target.isConnected) return;
    if (
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function"
    ) {
      window.requestAnimationFrame(() => {
        restoreFocusToOpener(target);
      });
    } else {
      restoreFocusToOpener(target);
    }
  }, []);

  const restoreOnClose = React.useCallback(
    (event: Event) => {
      if (event.defaultPrevented) {
        restoredRef.current = true;
        return;
      }
      if (hasTriggerRef.current) {
        restoredRef.current = true;
        return;
      }
      const target = openerRef.current;
      if (!target || !target.isConnected) return;
      event.preventDefault();
      restoredRef.current = true;
      restoreFocusToOpener(target, { force: true });
      // Fallback in case background inert/aria-hidden is cleared on the next frame
      scheduleSafeRestore(target);
    },
    [scheduleSafeRestore],
  );

  React.useEffect(() => {
    if (
      open === false &&
      !restoredRef.current &&
      openerRef.current &&
      !hasTriggerRef.current
    ) {
      const target = openerRef.current;
      restoredRef.current = true;
      scheduleSafeRestore(target);
    }
  }, [open, scheduleSafeRestore]);

  React.useEffect(() => {
    return () => {
      if (wasOpenRef.current && !restoredRef.current && openerRef.current) {
        const target = openerRef.current;
        restoredRef.current = true;
        scheduleSafeRestore(target);
      }
    };
  }, [scheduleSafeRestore]);

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean) => {
      if (open === undefined) {
        if (nextOpen && !wasOpenRef.current) {
          openerRef.current = captureFocusOpener();
          restoredRef.current = false;
        }
        wasOpenRef.current = nextOpen;
      }
      onOpenChange?.(nextOpen);
    },
    [onOpenChange, open],
  );

  const focusCtx = React.useMemo<DialogFocusContextValue>(
    () => ({
      openerRef,
      restoredRef,
      hasTriggerRef,
      restoreOnClose,
    }),
    [restoreOnClose],
  );

  return { focusCtx, handleOpenChange };
}
