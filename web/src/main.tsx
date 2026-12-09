import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "motion/react";
import { I18nProvider } from "./i18n";
import "./index.css";
import App from "./App";

// 首次渲染前同步恢复持久化暗色主题，避免刷新闪白
try {
  const savedTheme = window.localStorage.getItem("beacon_theme");
  const preferDark =
    savedTheme === "dark" ||
    (!savedTheme && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", preferDark);
} catch {
  // ignore storage access errors
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <MotionConfig
        reducedMotion="user"
        transition={{ type: "spring", stiffness: 320, damping: 30, mass: 0.9 }}
      >
        <App />
      </MotionConfig>
    </I18nProvider>
  </StrictMode>,
);

if (
  "serviceWorker" in navigator &&
  (import.meta as unknown as { env?: { PROD?: boolean } }).env?.PROD
) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // ignore service worker registration errors
    });
  });
}
