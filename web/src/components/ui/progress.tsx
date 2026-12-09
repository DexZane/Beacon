import * as React from "react"
import { cn } from "@/lib/utils"
import { Progress as ProgressPrimitive } from "radix-ui"

export type ProgressVariant = "default" | "cpu" | "ram" | "disk" | "traffic"

function resolveIndicatorClass(variant: ProgressVariant, value: number): string {
  if (variant === "default") return "bg-primary"
  if (value >= 85) {
    return variant === "cpu" || variant === "traffic"
      ? "bg-gradient-to-r from-orange-500 to-rose-600"
      : "bg-gradient-to-r from-rose-500 to-red-600"
  }
  if (value >= 70) {
    return "bg-gradient-to-r from-amber-400 to-orange-500"
  }
  switch (variant) {
    case "cpu":
      return value >= 50
        ? "bg-gradient-to-r from-blue-500 to-indigo-500"
        : "bg-gradient-to-r from-sky-500 to-blue-600"
    case "ram":
      return value >= 50
        ? "bg-gradient-to-r from-teal-500 to-cyan-500"
        : "bg-gradient-to-r from-emerald-400 to-teal-500"
    case "disk":
      return value >= 50
        ? "bg-gradient-to-r from-purple-500 to-fuchsia-500"
        : "bg-gradient-to-r from-violet-400 to-purple-500"
    case "traffic":
      return value >= 50
        ? "bg-gradient-to-r from-sky-500 to-indigo-500"
        : "bg-gradient-to-r from-cyan-400 to-sky-500"
  }
}

interface ProgressProps extends React.ComponentProps<typeof ProgressPrimitive.Root> {
  variant?: ProgressVariant
}

function Progress({
  className,
  value,
  variant = "default",
  ...props
}: ProgressProps) {
  const safeVal = Math.max(0, Math.min(100, value || 0))
  const indicatorClass = resolveIndicatorClass(variant, safeVal)

  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      className={cn(
        "relative h-2 w-full overflow-hidden rounded-full bg-[var(--md-sys-color-surface-container-highest)]",
        className
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className={cn(
          "h-full w-full flex-1 rounded-full transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
          indicatorClass
        )}
        style={{ transform: `translateX(-${100 - safeVal}%)` }}
      />
    </ProgressPrimitive.Root>
  )
}

export { Progress }
