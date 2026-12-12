import * as React from "react"
import { cn } from "@/lib/utils"
import { Progress as ProgressPrimitive } from "radix-ui"

export type ProgressVariant = "default" | "cpu" | "ram" | "disk" | "traffic"

function resolveIndicatorClass(variant: ProgressVariant, value: number): string {
  if (variant === "default") return "bg-primary"
  if (value >= 88) {
    return "bg-error"
  }
  if (value >= 75) {
    return "bg-warning"
  }
  switch (variant) {
    case "cpu":
      return "bg-metric-cpu"
    case "ram":
      return "bg-metric-ram"
    case "disk":
      return "bg-metric-disk"
    case "traffic":
      return "bg-metric-traffic"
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
        "relative h-2 w-full overflow-hidden rounded-full bg-surface-container",
        className
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        data-variant={variant}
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
