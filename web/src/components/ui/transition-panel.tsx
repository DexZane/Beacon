import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type TransitionPanelProps = {
  children: ReactNode[];
  className?: string;
  transition?: unknown;
  activeIndex: number;
  variants?: unknown;
};

export function TransitionPanel({
  children,
  className,
  activeIndex,
}: TransitionPanelProps) {
  return (
    <div className={cn("relative", className)}>
      <div key={activeIndex} className="animate-beacon-enter">
        {children[activeIndex]}
      </div>
    </div>
  );
}
