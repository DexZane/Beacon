import * as React from "react";
import { createContext, useContext, useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";

export type DisclosureContextType = {
  open: boolean;
  toggle: () => void;
};

const DisclosureContext = createContext<DisclosureContextType | undefined>(
  undefined,
);

export type DisclosureProviderProps = {
  children: React.ReactNode;
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  variants?: unknown;
};

function DisclosureProvider({
  children,
  open: openProp,
  onOpenChange,
}: DisclosureProviderProps) {
  const [internalOpenValue, setInternalOpenValue] = useState<boolean>(openProp);

  useEffect(() => {
    setInternalOpenValue(openProp);
  }, [openProp]);

  const toggle = () => {
    const newOpen = !internalOpenValue;
    setInternalOpenValue(newOpen);
    if (onOpenChange) {
      onOpenChange(newOpen);
    }
  };

  return (
    <DisclosureContext.Provider
      value={{
        open: internalOpenValue,
        toggle,
      }}
    >
      {children}
    </DisclosureContext.Provider>
  );
}

function useDisclosure() {
  const context = useContext(DisclosureContext);
  if (!context) {
    throw new Error("useDisclosure must be used within a DisclosureProvider");
  }
  return context;
}

export type DisclosureProps = {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: React.ReactNode;
  className?: string;
  variants?: unknown;
  transition?: unknown;
};

export function Disclosure({
  open: openProp = false,
  onOpenChange,
  children,
  className,
}: DisclosureProps) {
  const items = React.Children.toArray(children);
  return (
    <div className={className}>
      <DisclosureProvider open={openProp} onOpenChange={onOpenChange}>
        {items[0]}
        {items[1]}
      </DisclosureProvider>
    </div>
  );
}

export function DisclosureTrigger({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const { toggle, open } = useDisclosure();

  return (
    <>
      {React.Children.map(children, (child) => {
        if (!React.isValidElement(child)) return child;
        const typedChild = child as React.ReactElement<{
          className?: string;
          [key: string]: unknown;
        }>;
        return React.cloneElement(typedChild, {
          onClick: toggle,
          role: "button",
          "aria-expanded": open,
          tabIndex: 0,
          onKeyDown: (e: { key: string; preventDefault: () => void }) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              toggle();
            }
          },
          ...typedChild.props,
          className: cn(className, typedChild.props.className),
        });
      })}
    </>
  );
}

export function DisclosureContent({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const { open } = useDisclosure();
  const uniqueId = useId();

  return (
    <div
      id={uniqueId}
      aria-hidden={!open}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-240 ease-[cubic-bezier(0.22,1,0.36,1)]",
        open ? "grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0",
        className,
      )}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

export default {
  Disclosure,
  DisclosureProvider,
  DisclosureTrigger,
  DisclosureContent,
};
