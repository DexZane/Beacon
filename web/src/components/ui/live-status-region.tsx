import * as React from "react";
import { cn } from "@/lib/utils";

export interface LiveStatusRegionProps extends React.ComponentProps<"div"> {
  /** Concise status message announced politely to assistive technologies. */
  message?: string | null;
  /**
   * Monotonic announcement key so repeated identical messages still produce a
   * DOM mutation inside the persistently mounted live region.
   */
  announcementKey?: number | string;
  /** Render visually hidden (`sr-only`) while remaining accessible to screen readers. */
  visuallyHidden?: boolean;
}

export function LiveStatusRegion({
  message,
  announcementKey,
  visuallyHidden = false,
  className,
  children,
  ...props
}: LiveStatusRegionProps) {
  const hasMessage = typeof message === "string" && message.length > 0;

  return (
    <div
      data-slot="live-status-region"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={cn(visuallyHidden && "sr-only", className)}
      {...props}
    >
      {children ?? (hasMessage ? <span key={announcementKey}>{message}</span> : null)}
    </div>
  );
}
