import * as React from "react"
import { Search, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { Input } from "@/components/ui/input"

export interface SearchInputProps
  extends Omit<React.ComponentProps<typeof Input>, "value" | "onChange"> {
  value: string
  onValueChange: (value: string) => void
  clearLabel?: string
  containerClassName?: string
  iconClassName?: string
  clearButtonClassName?: string
}

function SearchInput({
  value,
  onValueChange,
  clearLabel = "清空搜索",
  containerClassName,
  iconClassName,
  clearButtonClassName,
  className,
  type = "text",
  ref,
  ...props
}: SearchInputProps) {
  const inputRef = React.useRef<HTMLInputElement | null>(null)

  const assignInputRef = React.useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node
      if (typeof ref === "function") {
        ref(node)
      } else if (ref && typeof ref === "object") {
        ;(ref as React.MutableRefObject<HTMLInputElement | null>).current = node
      }
    },
    [ref],
  )

  return (
    <div data-slot="search-input" className={cn("relative", containerClassName)}>
      <Search
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground",
          iconClassName,
        )}
      />
      <Input
        ref={assignInputRef}
        type={type}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        className={cn("pl-8 pr-8", className)}
        {...props}
      />
      {value && (
        <button
          type="button"
          onClick={() => {
            onValueChange("")
            inputRef.current?.focus()
          }}
          aria-label={clearLabel}
          className={cn(
            "absolute top-1/2 right-1.5 inline-flex min-h-6 min-w-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50",
            clearButtonClassName,
          )}
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

export { SearchInput }
