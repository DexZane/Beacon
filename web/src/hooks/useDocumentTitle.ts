import { useEffect } from "react";
import type { Domain, SurfaceMode } from "../components/ConsoleLayout";
import { useI18n } from "../i18n";
import {
  resolveDocumentLang,
  resolveDocumentTitle,
  resolveRouteLangKey,
} from "../utils/documentTitle";

export interface UseDocumentTitleOptions {
  surface: SurfaceMode;
  domain: Domain;
  initialized: boolean;
  authenticated: boolean;
  siteName?: string;
}

export function useDocumentTitle({
  surface,
  domain,
  initialized,
  authenticated,
  siteName,
}: UseDocumentTitleOptions): void {
  const { locale, setDocumentLang, tForLocale } = useI18n();

  useEffect(() => {
    const routeKey = resolveRouteLangKey({
      surface,
      domain,
      initialized,
      authenticated,
    });
    const resolvedLang = resolveDocumentLang(locale, routeKey);
    document.documentElement.lang = resolvedLang;
    setDocumentLang(resolvedLang);
    document.title = resolveDocumentTitle({
      surface,
      domain,
      initialized,
      authenticated,
      siteName,
      t: (key, fallback) => tForLocale(resolvedLang, key, fallback),
    });
  }, [surface, domain, initialized, authenticated, siteName, locale, setDocumentLang, tForLocale]);
}
