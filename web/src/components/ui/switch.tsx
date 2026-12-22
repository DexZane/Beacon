"use client"

import * as React from "react"
import { cn } from "@/lib/utils"
import { Switch as SwitchPrimitive } from "radix-ui"
import type { AccessibleLabelProps } from "@/components/ui/form-field"

type SwitchProps = Omit<
  React.ComponentProps<typeof SwitchPrimitive.Root>,
  "id" | "aria-label" | "aria-labelledby"
> & {
  size?: "sm" | "default"
} & AccessibleLabelProps

function Switch({
  className,
  size = "default",
  ...props
}: SwitchProps) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 cursor-pointer items-center rounded-full border-2 transition-[background-color,border-color,box-shadow] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[size=default]:h-6 data-[size=default]:w-10 data-[size=sm]:h-4.5 data-[size=sm]:w-8 data-[state=checked]:border-transparent data-[state=checked]:bg-primary data-[state=unchecked]:border-[var(--md-sys-color-outline)] data-[state=unchecked]:bg-[var(--md-sys-color-surface-container-highest)]",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none flex items-center justify-center rounded-full ring-0 transition-[translate,transform,scale,width,height,background-color] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]",
          "group-data-[size=default]/switch:data-[state=unchecked]:size-3 group-data-[size=default]/switch:data-[state=unchecked]:translate-x-1",
          "group-data-[size=default]/switch:data-[state=checked]:size-4.5 group-data-[size=default]/switch:data-[state=checked]:translate-x-4",
          "group-data-[size=sm]/switch:data-[state=unchecked]:size-2.5 group-data-[size=sm]/switch:data-[state=unchecked]:translate-x-0.5",
          "group-data-[size=sm]/switch:data-[state=checked]:size-3.5 group-data-[size=sm]/switch:data-[state=checked]:translate-x-3",
          "group-active/switch:scale-110 data-[state=checked]:bg-on-primary data-[state=unchecked]:bg-[var(--md-sys-color-outline)]"
        )}
      >
        <svg
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
          className="m3-switch-check size-2.5 scale-75 text-primary opacity-0 transition-[opacity,transform,scale] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[state=checked]/switch:scale-100 group-data-[state=checked]/switch:opacity-100 group-data-[size=sm]/switch:size-2"
        >
          <path
            d="M2.5 6.2L4.8 8.5L9.5 3.6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </SwitchPrimitive.Thumb>
    </SwitchPrimitive.Root>
  )
}

export { Switch }
