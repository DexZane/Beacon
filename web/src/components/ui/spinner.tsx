import { useI18n } from "@/i18n"
import { cn } from "@/lib/utils"
import { Loader2Icon } from "lucide-react"

function Spinner({
  className,
  lang,
  role,
  "aria-label": ariaLabel,
  "aria-hidden": ariaHidden,
  ...props
}: React.ComponentProps<"svg">) {
  const { documentLang, tForLocale } = useI18n()
  const isDecorative = ariaHidden === true || ariaHidden === "true"
  const effectiveLang =
    lang === "zh-CN" || lang === "en-US" ? lang : documentLang
  const resolvedRole = isDecorative ? role : (role ?? "status")
  const resolvedAriaLabel = isDecorative
    ? ariaLabel
    : (ariaLabel ?? tForLocale(effectiveLang, "common.loadingStatus"))

  return (
    <Loader2Icon
      lang={lang}
      role={resolvedRole}
      aria-label={resolvedAriaLabel}
      aria-hidden={ariaHidden}
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  )
}

export { Spinner }
