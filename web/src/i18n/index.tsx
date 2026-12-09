import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type Locale = "zh-CN" | "en-US";

const STORAGE_KEY = "beacon_locale";

const DICT: Record<Locale, Record<string, string>> = {
  "zh-CN": {
    "nav.group.observe": "观测",
    "nav.group.respond": "响应",
    "nav.group.config": "配置",
    "nav.overview": "全局大盘",
    "nav.overview.short": "大盘",
    "nav.fleet": "基础设施",
    "nav.fleet.short": "节点",
    "nav.probes": "网络探测",
    "nav.probes.short": "探测",
    "nav.alerting": "告警中心",
    "nav.alerting.short": "告警",
    "nav.enroll": "接入节点",
    "nav.enroll.short": "接入",
    "nav.security": "凭证与安全",
    "nav.security.short": "安全",
    "nav.audit": "操作审计",
    "nav.audit.short": "审计",
    "nav.system": "系统设置",
    "nav.system.short": "设置",
    "nav.more": "更多",
    "topbar.console": "观测台",
    "topbar.search": "搜索节点名称、IP 或标签…",
    "topbar.ws.ok": "实时连接",
    "topbar.ws.reconnecting": "重连中",
    "topbar.publicPage": "查看公开状态页",
    "topbar.enroll": "接入节点",
    "topbar.logout": "退出登录",
    "public.console": "控制台",
    "public.allHealthy": "所有系统运行正常",
    "public.online": "在线",
    "public.sync": "同步",
    "public.waiting": "等待探针上报",
    "public.recentEvents": "近期事件通告",
    "public.noEvents": "近期暂无告警或故障中断记录",
    "public.status.online": "在线",
    "public.status.grace": "波动",
    "public.status.muted": "维护",
    "public.status.offline": "离线",
  },
  "en-US": {
    "nav.group.observe": "Observe",
    "nav.group.respond": "Respond",
    "nav.group.config": "Configure",
    "nav.overview": "Overview",
    "nav.overview.short": "Home",
    "nav.fleet": "Fleet",
    "nav.fleet.short": "Nodes",
    "nav.probes": "Probes",
    "nav.probes.short": "Probes",
    "nav.alerting": "Alerting",
    "nav.alerting.short": "Alerts",
    "nav.enroll": "Enroll Node",
    "nav.enroll.short": "Enroll",
    "nav.security": "Security",
    "nav.security.short": "Sec",
    "nav.audit": "Audit Logs",
    "nav.audit.short": "Audit",
    "nav.system": "Settings",
    "nav.system.short": "Sys",
    "nav.more": "More",
    "topbar.console": "Console",
    "topbar.search": "Search nodes, IP or tags…",
    "topbar.ws.ok": "Live",
    "topbar.ws.reconnecting": "Reconnecting",
    "topbar.publicPage": "Public Status Page",
    "topbar.enroll": "Add Node",
    "topbar.logout": "Sign Out",
    "public.console": "Console",
    "public.allHealthy": "All Systems Operational",
    "public.online": "Online",
    "public.sync": "Synced",
    "public.waiting": "Waiting for telemetry",
    "public.recentEvents": "Recent Events",
    "public.noEvents": "No recent alerts or outages",
    "public.status.online": "Online",
    "public.status.grace": "Degraded",
    "public.status.muted": "Maintenance",
    "public.status.offline": "Offline",
  },
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (l: Locale) => void;
  toggleLocale: () => void;
  t: (key: string, fallback?: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: "zh-CN",
  setLocale: () => {},
  toggleLocale: () => {},
  t: (key, fallback) => DICT["zh-CN"][key] ?? fallback ?? key,
});

function detectInitialLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "zh-CN" || saved === "en-US") return saved;
  } catch {
    // ignore
  }
  return "zh-CN";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, locale);
      document.documentElement.lang = locale;
    } catch {
      // ignore
    }
  }, [locale]);

  const setLocale = (l: Locale) => setLocaleState(l);
  const toggleLocale = () => setLocaleState((prev) => (prev === "zh-CN" ? "en-US" : "zh-CN"));
  const t = (key: string, fallback?: string) => DICT[locale][key] ?? DICT["zh-CN"][key] ?? fallback ?? key;

  return (
    <I18nContext.Provider value={{ locale, setLocale, toggleLocale, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
