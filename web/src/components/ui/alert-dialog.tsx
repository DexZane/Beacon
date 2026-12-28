import * as React from "react";
import { type VariantProps } from "class-variance-authority";
import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import { buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  captureFocusOpener,
  restoreFocusToOpener,
} from "@/utils/dialogFocus";

interface AlertDialogFocusContextValue {
  openerRef: React.MutableRefObject<HTMLElement | null>;
  restoredRef: React.MutableRefObject<boolean>;
  hasTriggerRef: React.MutableRefObject<boolean>;
  restoreOnClose: (event: Event) => void;
}

const AlertDialogFocusContext =
  React.createContext<AlertDialogFocusContextValue | null>(null);

function AlertDialog({
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Root>) {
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

  const focusCtx = React.useMemo<AlertDialogFocusContextValue>(
    () => ({
      openerRef,
      restoredRef,
      hasTriggerRef,
      restoreOnClose,
    }),
    [restoreOnClose],
  );

  return (
    <AlertDialogFocusContext.Provider value={focusCtx}>
      <AlertDialogPrimitive.Root
        data-slot="alert-dialog"
        open={open}
        defaultOpen={defaultOpen}
        onOpenChange={handleOpenChange}
        {...props}
      />
    </AlertDialogFocusContext.Provider>
  );
}

function AlertDialogTrigger({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Trigger>) {
  const focusCtx = React.useContext(AlertDialogFocusContext);
  React.useEffect(() => {
    if (!focusCtx) return;
    focusCtx.hasTriggerRef.current = true;
    return () => {
      focusCtx.hasTriggerRef.current = false;
    };
  }, [focusCtx]);

  return (
    <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
  );
}

function AlertDialogPortal({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Portal>) {
  return (
    <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
  );
}

function AlertDialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
  return (
    <AlertDialogPrimitive.Overlay
      data-slot="alert-dialog-overlay"
      className={cn("fixed inset-0 z-50 bg-black/35 backdrop-blur-xs", className)}
      {...props}
    />
  );
}

function AlertDialogContent({
  className,
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content>) {
  const focusCtx = React.useContext(AlertDialogFocusContext);
  const handleCloseAutoFocus = (event: Event) => {
    onCloseAutoFocus?.(event);
    focusCtx?.restoreOnClose(event);
  };

  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        onCloseAutoFocus={handleCloseAutoFocus}
        className={cn(
          "fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-card p-5 shadow-xl outline-none animate-beacon-enter",
          className,
        )}
        {...props}
      />
    </AlertDialogPortal>
  );
}

function AlertDialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn("flex flex-col gap-1.5 text-left", className)}
      {...props}
    />
  );
}

function AlertDialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn("mt-5 flex items-center justify-end gap-2", className)}
      {...props}
    />
  );
}

function AlertDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={cn("text-base font-semibold text-foreground", className)}
      {...props}
    />
  );
}

function AlertDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn("text-xs leading-relaxed text-muted-foreground", className)}
      {...props}
    />
  );
}

function AlertDialogAction({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Action> & {
  variant?: VariantProps<typeof buttonVariants>["variant"];
}) {
  return (
    <AlertDialogPrimitive.Action
      className={cn(buttonVariants({ variant, size: "sm" }), className)}
      {...props}
    />
  );
}

function AlertDialogCancel({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Cancel>) {
  return (
    <AlertDialogPrimitive.Cancel
      className={cn(buttonVariants({ variant: "outline", size: "sm" }), className)}
      {...props}
    />
  );
}

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void | Promise<void>;
}

function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "确认执行",
  cancelLabel = "取消",
  destructive = false,
  onConfirm,
}: ConfirmDialogProps) {
  const [acknowledged, setAcknowledged] = React.useState(false);
  const checkboxId = React.useId();

  React.useEffect(() => {
    setAcknowledged(false);
  }, [open]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setAcknowledged(false);
    }
    onOpenChange(nextOpen);
  };

  return (
    <AlertDialog open={open} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {destructive && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-border bg-surface/60 px-3 py-2.5">
            <Checkbox
              id={checkboxId}
              checked={acknowledged}
              onCheckedChange={(checked) => setAcknowledged(checked === true)}
              className="mt-0.5"
            />
            <Label
              htmlFor={checkboxId}
              className="cursor-pointer text-xs leading-snug font-medium text-foreground"
            >
              我已了解此操作的影响，确认执行「{confirmLabel}」
            </Label>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{cancelLabel}</AlertDialogCancel>
          {destructive ? (
            <AlertDialogAction
              variant="destructive"
              disabled={!acknowledged}
              onClick={() => {
                if (!acknowledged) return;
                setAcknowledged(false);
                void onConfirm();
              }}
            >
              {confirmLabel}
            </AlertDialogAction>
          ) : (
            <AlertDialogAction onClick={() => void onConfirm()}>
              {confirmLabel}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
  ConfirmDialog,
};
