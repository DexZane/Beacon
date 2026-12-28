import * as React from "react";
import { XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  captureFocusOpener,
  restoreFocusToOpener,
} from "@/utils/dialogFocus";

interface DialogFocusContextValue {
  openerRef: React.MutableRefObject<HTMLElement | null>;
  restoredRef: React.MutableRefObject<boolean>;
  hasTriggerRef: React.MutableRefObject<boolean>;
  restoreOnClose: (event: Event) => void;
}

const DialogFocusContext = React.createContext<DialogFocusContextValue | null>(
  null,
);

function Dialog({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  const openerRef = React.useRef<HTMLElement | null>(null);
  const restoredRef = React.useRef(false);
  const hasTriggerRef = React.useRef(false);
  const wasOpenRef = React.useRef(false);
  const isOpen = open ?? defaultOpen ?? false;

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
    if (!target) return;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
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
      if (!target) return;
      event.preventDefault();
      restoredRef.current = true;
      restoreFocusToOpener(target, { force: true });
      // Fallback in case background inert/aria-hidden is cleared on the next frame
      scheduleSafeRestore(target);
    },
    [scheduleSafeRestore],
  );

  React.useEffect(() => {
    if (open === false && !restoredRef.current && openerRef.current && !hasTriggerRef.current) {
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

  // Keep reference to isOpen to satisfy lint/TS when needed
  void isOpen;

  return (
    <DialogFocusContext.Provider value={focusCtx}>
      <DialogPrimitive.Root
        data-slot="dialog"
        open={open}
        defaultOpen={defaultOpen}
        onOpenChange={handleOpenChange}
        {...props}
      />
    </DialogFocusContext.Provider>
  );
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  const focusCtx = React.useContext(DialogFocusContext);
  React.useEffect(() => {
    if (!focusCtx) return;
    focusCtx.hasTriggerRef.current = true;
    return () => {
      focusCtx.hasTriggerRef.current = false;
    };
  }, [focusCtx]);

  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/30 backdrop-blur-xs data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
        className,
      )}
      {...props}
    />
  );
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
}) {
  const { documentLang, tForLocale } = useI18n();
  const focusCtx = React.useContext(DialogFocusContext);
  const closeLang =
    props.lang === "zh-CN" || props.lang === "en-US" ? props.lang : documentLang;
  const closeLabel = tForLocale(closeLang, "common.close");

  const handleCloseAutoFocus = (event: Event) => {
    onCloseAutoFocus?.(event);
    focusCtx?.restoreOnClose(event);
  };

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        onCloseAutoFocus={handleCloseAutoFocus}
        className={cn(
          "fixed left-1/2 top-1/2 z-50 flex max-h-[92dvh] w-[calc(100%-1.5rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[22px] border border-border bg-[var(--md-sys-color-surface-container-high)] shadow-xl outline-none duration-200 data-[state=open]:animate-beacon-enter sm:w-[calc(100%-2rem)] sm:rounded-[28px]",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            className="absolute right-3.5 top-3.5 rounded-full p-2 text-muted-foreground transition-colors hover:bg-surface-container hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:right-4 sm:top-4 sm:p-1.5"
            aria-label={closeLabel}
          >
            <XIcon className="h-4 w-4" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex flex-col gap-1 border-b border-border px-4 py-3.5 pr-11 sm:px-5 sm:py-4 sm:pr-10",
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-3.5 sm:pb-3.5",
        className,
      )}
      {...props}
    />
  );
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-sm font-semibold text-foreground", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-xs text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
