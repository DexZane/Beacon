import * as React from "react";
import { cn } from "@/lib/utils";

export interface ScrollableOutputProps
  extends Omit<React.ComponentProps<"pre">, "aria-label" | "tabIndex"> {
  "aria-label": string;
  tabIndex?: number;
}

export function ScrollableOutput({
  className,
  role = "region",
  tabIndex = 0,
  ...props
}: ScrollableOutputProps) {
  return (
    <pre
      data-slot="scrollable-output"
      role={role}
      tabIndex={tabIndex}
      className={cn(
        "overflow-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        className,
      )}
      {...props}
    />
  );
}
