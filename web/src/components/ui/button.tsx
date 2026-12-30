import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"
import { Slot } from "radix-ui"
import { M3RippleLayer, useM3Ripple } from "@/components/ui/m3-ripple"
import type { AccessibleLabelProps } from "@/components/ui/form-field"

const buttonVariants = cva(
  "relative isolate inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center gap-2 overflow-hidden rounded-full text-sm font-medium transition-[color,background-color,border-color,box-shadow,transform] duration-200 active:scale-[0.98] ease-[var(--md-sys-motion-easing-standard)] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/92",
        tonal:
          "bg-secondary-container text-on-secondary-container hover:bg-secondary-container/85",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
        outline:
          "border border-border bg-transparent hover:bg-surface hover:text-foreground dark:border-input dark:hover:bg-input/50",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:
          "hover:bg-surface hover:text-foreground dark:hover:bg-accent/50",
        link: "text-primary underline-offset-4 hover:underline",
        chip: "border border-border bg-surface text-muted-foreground hover:border-primary/50 hover:text-primary",
      },
      size: {
        default: "min-h-9 px-4 py-2 whitespace-normal text-center leading-tight has-[>svg]:px-3",
        xs: "min-h-6 gap-1 rounded-full px-2.5 py-1 text-xs whitespace-normal text-center leading-tight has-[>svg]:px-2 [&_svg:not([class*='size-'])]:size-3",
        sm: "min-h-8 gap-1.5 rounded-full px-3.5 py-1.5 whitespace-normal text-center leading-tight has-[>svg]:px-3",
        lg: "min-h-10 rounded-full px-6 py-2 whitespace-normal text-center leading-tight has-[>svg]:px-4",
        icon: "size-9 rounded-full whitespace-nowrap",
        "icon-xs": "size-6 rounded-full whitespace-nowrap [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8 rounded-full whitespace-nowrap",
        "icon-lg": "size-10 rounded-full whitespace-nowrap",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

type StandardButtonSize = "default" | "xs" | "sm" | "lg" | null | undefined

type BaseButtonProps = Omit<
  React.ComponentProps<"button">,
  "id" | "aria-label" | "aria-labelledby"
> &
  Omit<VariantProps<typeof buttonVariants>, "size"> & {
    asChild?: boolean
  }

type ButtonProps =
  | (BaseButtonProps & {
      size?: StandardButtonSize
      id?: string
      "aria-label"?: string
      "aria-labelledby"?: string
    })
  | (BaseButtonProps & {
      size?: VariantProps<typeof buttonVariants>["size"]
    } & AccessibleLabelProps)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  onPointerDown,
  children,
  ...props
}: ButtonProps) {
  const { waves, triggerRipple } = useM3Ripple()

  if (asChild) {
    return (
      <Slot.Root
        data-slot="button"
        data-variant={variant}
        data-size={size}
        className={cn(buttonVariants({ variant, size, className }))}
        onPointerDown={onPointerDown}
        {...props}
      >
        {children}
      </Slot.Root>
    )
  }

  return (
    <button
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(
        "m3-state-layer",
        buttonVariants({ variant, size, className })
      )}
      onPointerDown={(e) => {
        if (variant !== "link") triggerRipple(e)
        onPointerDown?.(e)
      }}
      {...props}
    >
      {variant !== "link" && <M3RippleLayer waves={waves} />}
      {children}
    </button>
  )
}

export { Button, buttonVariants }
