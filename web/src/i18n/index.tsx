import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export type Locale = "zh-CN" | "en-US";

const STORAGE_KEY = "beacon_locale";

const DICT: Record<Locale, Record<string, string>> = {
  "zh-CN": {
    "nav.group.monitor": "监控",
    "nav.group.manage": "管理",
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
    "sidebar.aria.desktop": "控制台侧边导航",
    "sidebar.aria.tablet": "平板端侧边导航",
    "sidebar.navAria": "控制台导航",
    "sidebar.collapse": "收起侧边栏 (⌘B)",
    "sidebar.expand": "展开侧边栏 (⌘B)",
    "sidebar.checkUpdate": "检查服务端更新",
    "sidebar.checkUpdate.short": "检查更新",
    "sidebar.updateAvailable": "新版",
    "sidebar.publicStatus": "查看公开状态页",
    "sidebar.publicStatus.short": "公开页",
    "sidebar.logout": "退出登录",
    "sidebar.logout.short": "退出",
    "sidebar.autoCollapsedHint": "详情分栏已打开，已自动窄化侧栏",
    "topbar.console": "观测台",
    "topbar.search": "搜索节点名称、IP 或标签…",
    "topbar.ws.ok": "实时连接",
    "topbar.ws.reconnecting": "重连中",
    "topbar.ws.disconnectedBanner": "实时推送通道已断开，正在尝试自动重连…",
    "topbar.ws.reload": "立即刷新",
    "topbar.publicPage": "查看公开状态页",
    "topbar.enroll": "接入节点",
    "topbar.logout": "退出登录",
    "overview.title": "基础设施总览",
    "overview.liveSub": "实时遥测数据流 · 秒级状态同步",
    "overview.compare": "节点对比",
    "overview.kpi.online": "在线节点",
    "overview.kpi.allOnline": "全网在线",
    "overview.kpi.load": "平均资源水位",
    "overview.kpi.ramAvg": "内存均值",
    "overview.kpi.throughput": "全网聚合吞吐",
    "overview.kpi.billing": "资产价值与到期",
    "overview.kpi.viewDetail": "查看明细 →",
    "overview.snapshot": "节点实时快照",
    "overview.manageAll": "管理全部节点 →",
    "overview.recentEvents": "最近事件流",
    "overview.allEvents": "全部事件 →",
    "overview.noEvents": "暂无近期告警事件",
    "public.console": "控制台",
    "public.allHealthy": "所有系统运行正常",
    "public.online": "在线",
    "public.sync": "同步",
    "public.waiting": "等待探针上报",
    "public.recentEvents": "近期事件通告",
    "public.noEvents": "近期暂无告警或故障中断记录",
    "public.cpu": "CPU",
    "public.ram": "内存",
    "public.disk": "磁盘",
    "public.monthlyTraffic": "月度流量",
    "public.unlimited": "不限",
    "public.quota": "配额",
    "public.uptime": "在线",
    "public.status.online": "在线",
    "public.status.grace": "波动",
    "public.status.muted": "维护",
    "public.status.offline": "离线",
    "public.footerTagline": "实时状态监测 · 多节点观测",
    "public.tableCaption": "公开节点状态列表",
    "chart.defaultTitle": "时序趋势图",
    "chart.noData": "暂无采样数据",
    "chart.table.show": "查看数据表格",
    "chart.table.hide": "收起数据表格",
    "chart.table.time": "时间",
    "chart.table.samples": "条采样",
    "chart.table.caption": "图表采样数据明细表",
    "map.title": "全球节点地理分布图",
    "map.pauseAnimation": "暂停地图脉冲动画",
    "map.resumeAnimation": "恢复地图脉冲动画",
    "map.reducedMotionActive": "已跟随系统设置关闭地图脉冲动画",
    "a11y.skipToMain": "跳至主内容",
    "landmark.topBanner": "顶部通告",
    "landmark.demoBanner": "演示模式提示",
    "landmark.connectionStatus": "实时连接状态",
    "title.public": "服务状态",
    "title.login": "管理员登录",
    "title.setup": "首次初始化",
    "title.domain.overview": "全局大盘",
    "title.domain.fleet": "基础设施",
    "title.domain.probes": "网络探测",
    "title.domain.alerting": "告警中心",
    "title.domain.enroll": "接入节点",
    "title.domain.security": "凭证与安全",
    "title.domain.audit": "操作审计",
    "title.domain.system": "系统设置",
    "statusMark.pending": "待处理",
    "statusMark.running": "进行中",
    "statusMark.done": "已完成",
    "statusMark.failed": "失败",
    "statusMark.cancelled": "已取消",
    "lattice.working": "处理中",
    "lattice.done": "完成，用时",
    "lattice.error": "失败，用时",
    "lattice.inProgressSuffix": "，进行中",
    "lattice.unit.seconds": "秒",
    "lattice.unit.minutes": "分",
  },
  "en-US": {
    "nav.group.monitor": "Monitor",
    "nav.group.manage": "Manage",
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
    "sidebar.aria.desktop": "Console sidebar navigation",
    "sidebar.aria.tablet": "Tablet sidebar navigation",
    "sidebar.navAria": "Console navigation",
    "sidebar.collapse": "Collapse sidebar (⌘B)",
    "sidebar.expand": "Expand sidebar (⌘B)",
    "sidebar.checkUpdate": "Check server updates",
    "sidebar.checkUpdate.short": "Updates",
    "sidebar.updateAvailable": "New",
    "sidebar.publicStatus": "Public Status Page",
    "sidebar.publicStatus.short": "Status",
    "sidebar.logout": "Sign Out",
    "sidebar.logout.short": "Exit",
    "sidebar.autoCollapsedHint": "Auto-collapsed while inspector is docked",
    "topbar.console": "Console",
    "topbar.search": "Search nodes, IP or tags…",
    "topbar.ws.ok": "Live",
    "topbar.ws.reconnecting": "Reconnecting",
    "topbar.ws.disconnectedBanner": "Realtime stream disconnected. Attempting to reconnect…",
    "topbar.ws.reload": "Reload",
    "topbar.publicPage": "Public Status Page",
    "topbar.enroll": "Add Node",
    "topbar.logout": "Sign Out",
    "overview.title": "Infrastructure Overview",
    "overview.liveSub": "Realtime telemetry stream · Sub-second sync",
    "overview.compare": "Compare",
    "overview.kpi.online": "Online Nodes",
    "overview.kpi.allOnline": "All Online",
    "overview.kpi.load": "Average Load",
    "overview.kpi.ramAvg": "Avg RAM",
    "overview.kpi.throughput": "Aggregate Throughput",
    "overview.kpi.billing": "Assets & Renewals",
    "overview.kpi.viewDetail": "Details →",
    "overview.snapshot": "Node Live Snapshot",
    "overview.manageAll": "Manage Fleet →",
    "overview.recentEvents": "Recent Events",
    "overview.allEvents": "All Events →",
    "overview.noEvents": "No recent alert events",
    "public.console": "Console",
    "public.allHealthy": "All Systems Operational",
    "public.online": "Online",
    "public.sync": "Synced",
    "public.waiting": "Waiting for telemetry",
    "public.recentEvents": "Recent Events",
    "public.noEvents": "No recent alerts or outages",
    "public.cpu": "CPU",
    "public.ram": "RAM",
    "public.disk": "Disk",
    "public.monthlyTraffic": "Monthly Traffic",
    "public.unlimited": "Unlimited",
    "public.quota": "Quota",
    "public.uptime": "Up",
    "public.status.online": "Online",
    "public.status.grace": "Degraded",
    "public.status.muted": "Maintenance",
    "public.status.offline": "Offline",
    "public.footerTagline": "Realtime Status · Multi-Node Observability",
    "public.tableCaption": "Public node status table",
    "chart.defaultTitle": "Time-series chart",
    "chart.noData": "No sample data",
    "chart.table.show": "Show data table",
    "chart.table.hide": "Hide data table",
    "chart.table.time": "Time",
    "chart.table.samples": "samples",
    "chart.table.caption": "Chart time-series data table",
    "map.title": "Global node geographic distribution map",
    "map.pauseAnimation": "Pause map pulse animations",
    "map.resumeAnimation": "Resume map pulse animations",
    "map.reducedMotionActive": "Map pulse animations disabled by system reduced-motion preference",
    "a11y.skipToMain": "Skip to main content",
    "landmark.topBanner": "Top notice",
    "landmark.demoBanner": "Demo mode notice",
    "landmark.connectionStatus": "Realtime connection status",
    "title.public": "Service Status",
    "title.login": "Admin Sign In",
    "title.setup": "Setup Wizard",
    "title.domain.overview": "Overview",
    "title.domain.fleet": "Fleet",
    "title.domain.probes": "Probes",
    "title.domain.alerting": "Alerting",
    "title.domain.enroll": "Enroll Node",
    "title.domain.security": "Security",
    "title.domain.audit": "Audit Logs",
    "title.domain.system": "Settings",
    "statusMark.pending": "Pending",
    "statusMark.running": "In progress",
    "statusMark.done": "Completed",
    "statusMark.failed": "Failed",
    "statusMark.cancelled": "Cancelled",
    "lattice.working": "Processing",
    "lattice.done": "Completed in",
    "lattice.error": "Failed in",
    "lattice.inProgressSuffix": ", in progress",
    "lattice.unit.seconds": "seconds",
    "lattice.unit.minutes": "minutes",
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
