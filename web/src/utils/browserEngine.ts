export type BrowserEngine = "blink" | "webkit" | "gecko" | "unknown";
export type BrowserBrand = "chrome" | "edge" | "safari" | "firefox" | "other";
export type DesignSystem = "material" | "apple";
export type DesignPreference = "auto" | DesignSystem;

export interface BrowserEngineInfo {
  engine: BrowserEngine;
  browser: BrowserBrand;
  recommendedDesign: DesignSystem;
  label: string;
}

/**
 * 读取浏览器内核与品牌（仅基于客户端特征，无服务端依赖）：
 * - Blink 内核 (Chrome / Edge / Chromium 系) -> Material Design 3 ("material")
 * - WebKit 内核 (Safari) -> Apple Liquid Glass ("apple")
 */
export function detectBrowserEngine(): BrowserEngineInfo {
  if (typeof navigator === "undefined") {
    return {
      engine: "unknown",
      browser: "other",
      recommendedDesign: "material",
      label: "Default",
    };
  }

  const ua = navigator.userAgent || "";
  const vendor = navigator.vendor || "";

  // 1. Edge (Chromium / Blink)
  if (/Edg\/|EdgA\/|EdgiOS\//i.test(ua)) {
    return {
      engine: "blink",
      browser: "edge",
      recommendedDesign: "material",
      label: "Edge (Blink)",
    };
  }

  // 2. Chrome / Chromium (Blink; CriOS on iOS still reports Chrome token)
  if (/Chrome\/|CriOS\/|Chromium\//i.test(ua) && !/OPR\/|Opera/i.test(ua)) {
    return {
      engine: "blink",
      browser: "chrome",
      recommendedDesign: "material",
      label: "Chrome (Blink)",
    };
  }

  // 3. Safari (WebKit)
  const isSafariUA =
    /Safari\//i.test(ua) &&
    !/Chrome\/|CriOS\/|Chromium\/|Edg\/|EdgA\/|EdgiOS\/|Firefox\/|FxiOS\/|OPR\//i.test(
      ua,
    );
  const isAppleWebKit =
    /Apple Computer/i.test(vendor) ||
    (/AppleWebKit\//i.test(ua) && !/Chrome|Chromium|Edg|Firefox/i.test(ua));

  if (isSafariUA || isAppleWebKit) {
    return {
      engine: "webkit",
      browser: "safari",
      recommendedDesign: "apple",
      label: "Safari (WebKit)",
    };
  }

  // 4. Firefox (Gecko)
  if (/Firefox\/|FxiOS\//i.test(ua)) {
    return {
      engine: "gecko",
      browser: "firefox",
      recommendedDesign: "material",
      label: "Firefox (Gecko)",
    };
  }

  return {
    engine: "unknown",
    browser: "other",
    recommendedDesign: "material",
    label: "Other",
  };
}

export function resolveDesignSystem(
  preference: DesignPreference,
  detected: BrowserEngineInfo = detectBrowserEngine(),
): DesignSystem {
  if (preference === "material" || preference === "apple") {
    return preference;
  }
  return detected.recommendedDesign;
}
