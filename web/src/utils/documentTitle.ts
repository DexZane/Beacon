export type DocumentTitleDomain =
  | "overview"
  | "fleet"
  | "probes"
  | "alerting"
  | "enroll"
  | "security"
  | "audit"
  | "system";

export type DocumentTitleSurface = "console" | "public";

export type SupportedLocale = "zh-CN" | "en-US";

export type RouteLangKey =
  | "public"
  | "overview"
  | "fleet"
  | "probes"
  | "alerting"
  | "enroll"
  | "security"
  | "audit"
  | "system"
  | "login"
  | "setup";

export const ROUTE_SUPPORTED_LOCALES: Record<RouteLangKey, readonly SupportedLocale[]> = {
  public: ["zh-CN", "en-US"],
  overview: ["zh-CN", "en-US"],
  fleet: ["zh-CN"],
  probes: ["zh-CN"],
  alerting: ["zh-CN"],
  enroll: ["zh-CN"],
  security: ["zh-CN"],
  audit: ["zh-CN"],
  system: ["zh-CN"],
  login: ["zh-CN"],
  setup: ["zh-CN"],
};

export interface ResolveRouteParams {
  surface: DocumentTitleSurface;
  domain: DocumentTitleDomain;
  initialized: boolean;
  authenticated: boolean;
}

export interface ResolveDocumentTitleParams extends ResolveRouteParams {
  siteName?: string;
  t: (key: string, fallback?: string) => string;
}

export function resolveRouteLangKey(params: ResolveRouteParams): RouteLangKey {
  if (!params.initialized) {
    return "setup";
  }
  if (params.surface === "public") {
    return "public";
  }
  if (!params.authenticated) {
    return "login";
  }
  return params.domain;
}

export function resolveDocumentLang(
  preferredLocale: SupportedLocale,
  routeKey: RouteLangKey,
): SupportedLocale {
  const supported = ROUTE_SUPPORTED_LOCALES[routeKey];
  if (supported && supported.includes(preferredLocale)) {
    return preferredLocale;
  }
  return "zh-CN";
}

export function resolveRouteTitleKey(params: ResolveRouteParams): string {
  const routeKey = resolveRouteLangKey(params);
  if (routeKey === "setup" || routeKey === "public" || routeKey === "login") {
    return `title.${routeKey}`;
  }
  return `title.domain.${routeKey}`;
}

export function resolveDocumentTitle({
  surface,
  domain,
  initialized,
  authenticated,
  siteName,
  t,
}: ResolveDocumentTitleParams): string {
  const routeKey = resolveRouteTitleKey({
    surface,
    domain,
    initialized,
    authenticated,
  });
  const routeLabel = t(routeKey);
  const resolvedSite = siteName?.trim() || "Beacon";
  if (!routeLabel || routeLabel === resolvedSite) {
    return resolvedSite;
  }
  return `${routeLabel} · ${resolvedSite}`;
}
