import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";

interface BlurFadeProps {
  children: ReactNode;
  className?: string;
  duration?: number;
  delay?: number;
  offset?: number;
  direction?: "up" | "down" | "left" | "right";
  inView?: boolean;
  blur?: string;
}

export function BlurFade({
  children,
  className,
  duration = 0.24,
  delay = 0,
  offset = 6,
  direction = "down",
}: BlurFadeProps) {
  const x =
    direction === "left" ? offset : direction === "right" ? -offset : 0;
  const y =
    direction === "up" ? offset : direction === "down" ? -offset : 0;

  return (
    <div
      className={cn("beacon-blur-fade", className)}
      style={
        {
          "--bf-x": `${x}px`,
          "--bf-y": `${y}px`,
          "--bf-duration": `${Math.round(duration * 1000)}ms`,
          "--bf-delay": `${Math.round(delay * 1000)}ms`,
        } as CSSProperties
      }
    >
      {children}
    </div>
  );
}
