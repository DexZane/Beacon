import type { HTMLAttributes, ReactNode } from "react";
import { Slot } from "radix-ui";
import { useI18n, type Locale } from "../../i18n";

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

export function hasCjkText(value: string | null | undefined): boolean {
  return Boolean(value && CJK_RE.test(value));
}

export function getInlineLang(
  value: string | null | undefined,
  documentLang: Locale,
): Locale | undefined {
  if (documentLang === "en-US" && hasCjkText(value)) {
    return "zh-CN";
  }
  return undefined;
}

export interface LangRegionProps extends HTMLAttributes<HTMLDivElement> {
  lang: Locale;
  asChild?: boolean;
  children?: ReactNode;
}

/**
 * Marks a UI subtree with a `lang` attribute whenever its language differs from
 * the active `documentLang` (WCAG 2.2 SC 3.1.2 / Technique H58).
 * Use `asChild` on portaled Radix/Vaul content elements so `lang` is applied
 * directly to the portaled DOM node.
 */
export function LangRegion({
  lang,
  asChild = false,
  children,
  ...rest
}: LangRegionProps) {
  const { documentLang } = useI18n();
  const effectiveLang = lang !== documentLang ? lang : undefined;
  const Comp = asChild ? Slot.Root : "div";

  return (
    <Comp lang={effectiveLang} {...rest}>
      {children}
    </Comp>
  );
}
