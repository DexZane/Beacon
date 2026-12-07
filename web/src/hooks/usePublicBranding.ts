import { useEffect } from "react";
import type { SiteSettings } from "../types/contract";

const STYLE_ELEMENT_ID = "beacon-public-custom-style";
const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function isValidHexColor(value?: string): boolean {
  if (!value) return false;
  return HEX_COLOR_RE.test(value.trim());
}

export function isSafeLogoUrl(value?: string): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    (trimmed.startsWith("/") && !trimmed.startsWith("//"))
  );
}

/**
 * 仅在公开看板视图（MinimalPublicView / SpatialPublicView）挂载时注入自定义主色与 CSS，
 * 卸载（例如切入 /admin 控制台）时立即清理，确保管理后台样式不受影响。
 */
export function usePublicBranding(site: Pick<SiteSettings, "primary_color" | "custom_css">) {
  const primaryColor = site.primary_color?.trim() ?? "";
  const customCss = site.custom_css ?? "";

  useEffect(() => {
    const parts: string[] = [];

    if (isValidHexColor(primaryColor)) {
      parts.push(
        `.beacon-public-root { --primary: ${primaryColor}; --color-primary: ${primaryColor}; --ring: ${primaryColor}; --color-ring: ${primaryColor}; }`,
      );
    }

    const sanitizedCss = customCss.replace(/<\/style/gi, "").trim();
    if (sanitizedCss) {
      parts.push(sanitizedCss);
    }

    const existing = document.getElementById(STYLE_ELEMENT_ID);
    if (parts.length === 0) {
      existing?.remove();
      return;
    }

    const styleEl =
      existing instanceof HTMLStyleElement ? existing : document.createElement("style");
    styleEl.id = STYLE_ELEMENT_ID;
    styleEl.setAttribute("data-beacon-public-style", "true");
    styleEl.textContent = parts.join("\n\n");
    if (!styleEl.parentNode) {
      document.head.appendChild(styleEl);
    }

    return () => {
      styleEl.remove();
    };
  }, [primaryColor, customCss]);
}
