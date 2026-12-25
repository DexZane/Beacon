// Beacon 前后端强类型统一契约
// 与 Go 后端 internal/protocol/types.go 严格对齐字段名、单位（Unix 秒 / 字节 / 毫秒）与状态枚举。

export interface ApiError {
  code:
    | "INVALID_ARGUMENT"
    | "UNAUTHORIZED"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "TOO_MANY_REQUESTS"
    | "NOT_INITIALIZED"
    | "STEP_UP_REQUIRED"
    | "CSRF_TOKEN_REQUIRED"
    | "INTERNAL_ERROR";
  message: string;
  field?: string;
}

export interface ApiResponse<T> {
  ok: boolean;
  data: T | null;
  error: ApiError | null;
}

export type PublicViewMode = string;
export type NodeStatus = "online" | "grace" | "offline" | "muted";
export type TrafficLimitType = "sum" | "max" | "min" | "up" | "down";
export type ProbeKind = "icmp" | "tcp" | "http" | "tls" | "dns" | "ws";
export type ProbeIPFamily = "auto" | "ipv4" | "ipv6";
export type AlertOperator = "gt" | "gte" | "lt" | "lte";
export type ChannelKind =
  | "telegram"
  | "webhook"
  | "email"
  | "bark"
  | "feishu"
  | "dingtalk"
  | "wecom"
  | "serverchan";
export type BuiltinAlertMetric =
  | "offline"
  | "cpu"
  | "ram"
  | "disk"
  | "traffic_pct"
  | "bandwidth_pct"
  | "ping_loss"
  | "ping_ms"
  | "expire_days"
  | "cert_days"
  | "tcp_conns"
  | "udp_conns"
  | "conntrack_pct"
  | "tcp_time_wait";
export type AlertMetric = BuiltinAlertMetric | `ext:${string}`;

export interface SiteLink {
  label: string;
  url: string;
}

export interface IncidentItem {
  id: string;
  title: string;
  body: string;
  status: "investigating" | "identified" | "monitoring" | "resolved";
  severity: "info" | "warning" | "critical";
  created_at: number;
  updated_at: number;
  resolved_at: number;
}

export interface RemoteBackupConfig {
  enabled: boolean;
  provider: "webdav" | "s3";
  endpoint: string;
  bucket?: string;
  region?: string;
  prefix?: string;
  username?: string;
  secret?: string;
  has_secret: boolean;
}

export interface SiteSettings {
  site_name: string;
  description: string;
  public_view_mode: PublicViewMode;
  default_palette?: "rainbow" | "";
  mask_ip_on_public: boolean;
  mask_billing_on_public: boolean;
  mask_conns_on_public?: boolean;
  report_interval_ms: number;
  logo_url?: string;
  primary_color?: string;
  custom_css?: string;
  announcement?: string;
  announcement_tone?: "info" | "warning" | "danger" | "";
  custom_links?: SiteLink[];
  alert_repeat_interval_sec?: number;
  alert_quiet_hours?: string;
  backup_enabled?: boolean;
  backup_interval_hours?: number;
  backup_retain_count?: number;
  digest_enabled?: boolean;
  digest_schedule?: "weekly" | "monthly" | "";
  digest_weekday?: number;
  digest_hour?: number;
  digest_channel_ids?: string[];
  bg_type?: "none" | "image" | "video" | "";
  bg_url?: string;
  bg_poster_url?: string;
  bg_blur?: number;
  bg_overlay_opacity?: number;
  mascot_enabled?: boolean;
  mascot_name?: string;
  mascot_normal_url?: string;
  mascot_warning_url?: string;
  mascot_offline_url?: string;
  mascot_night_url?: string;
  mascot_greeting?: string;
}

export interface UptimeDayBucket {
  date: string;
  pct: number;
  samples: number;
}

export interface NodeUptimeSummary {
  node_id: string;
  uptime_7d: number;
  uptime_30d: number;
  days: UptimeDayBucket[];
}

export interface BackupSnapshotItem {
  name: string;
  size: number;
  created_at: number;
}

export interface ThemeInfo {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  entry: string;
  builtin: boolean;
}

export interface BootstrapPayload {
  initialized: boolean;
  authenticated: boolean;
  username?: string;
  site: SiteSettings;
  version: string;
  demo_mode?: boolean;
  passkey_enabled?: boolean;
}

export interface SetupRequest {
  username: string;
  password: string;
  site_name: string;
  description?: string;
  public_view_mode: PublicViewMode;
}

export interface SetupResult {
  initialized: boolean;
  authenticated: boolean;
  username: string;
  enroll_token: string;
  site: SiteSettings;
  csrf_token?: string;
}

export interface NICStat {
  name: string;
  rx_bps: number;
  tx_bps: number;
  total_rx: number;
  total_tx: number;
}

export interface DiskStat {
  mount: string;
  device?: string;
  fs?: string;
  total: number;
  used: number;
  pct: number;
}

export interface ExtMetric {
  value: number;
  unit?: string;
  label?: string;
  group?: string;
}

export interface GPUStat {
  index: number;
  name: string;
  uuid?: string;
  temp_c: number;
  util_pct: number;
  mem_used_mb: number;
  mem_total_mb: number;
  power_w?: number;
  power_limit_w?: number;
  top_proc?: string;
}

export interface NetConnStat {
  tcp_total: number;
  tcp_established: number;
  tcp_time_wait: number;
  tcp_listen: number;
  tcp_close_wait: number;
  tcp_syn: number;
  tcp_other: number;
  tcp_v4: number;
  tcp_v6: number;
  udp_total: number;
  udp_active: number;
  udp_v4: number;
  udp_v6: number;
  conntrack_used?: number;
  conntrack_max?: number;
}

export interface LiveSnapshot {
  ts: number; // Unix 秒
  cpu: number; // 0-100
  ram_used: number; // 字节
  disk_used: number; // 字节
  net_in_bps: number; // 字节/秒
  net_out_bps: number; // 字节/秒
  net_total_in: number; // 字节
  net_total_out: number; // 字节
  load1: number;
  uptime: number; // 秒
  tcp_conns?: number;
  udp_conns?: number;
  net_conns?: NetConnStat;
  nics?: NICStat[];
  disks?: DiskStat[];
  gpus?: GPUStat[];
  ext?: Record<string, ExtMetric>;
}

export interface NodeItem {
  id: string;
  name: string;
  group: string;
  tags: string[];
  region: string;
  os: string;
  arch: string;
  cpu_cores: number;
  mem_total: number; // 字节
  disk_total: number; // 字节
  ipv4?: string;
  ipv6?: string;
  asn?: string;
  isp?: string;
  geo_city?: string;
  geo_lat?: number;
  geo_lon?: number;
  traffic_limit: number; // 字节，0 表示不限
  traffic_limit_type: TrafficLimitType;
  traffic_reset_day: number; // 1-28
  bandwidth_mbps?: number; // Mbps，0 表示不限
  quota_used: number; // 后端按月度账本与配额口径计算的已用字节
  quota_pct: number; // 0-100+
  period_in?: number; // 当前月度周期累计下行字节
  period_out?: number; // 当前月度周期累计上行字节
  billing_cycle?: number;
  price?: number;
  currency?: string;
  expired_at?: number; // Unix 秒
  auto_renew?: boolean;
  provider?: string;
  remark?: string;
  sort_order?: number;
  status: NodeStatus;
  agent_version?: string;
  config_version: number;
  synced_version: number;
  muted_until: number; // Unix 秒，0 表示未静默
  last_seen_at: number; // Unix 秒
  live: LiveSnapshot;
}

export interface NodePatch {
  name?: string;
  group?: string;
  tags?: string[];
  region?: string;
  geo_city?: string;
  geo_lat?: number;
  geo_lon?: number;
  traffic_limit?: number;
  traffic_limit_type?: TrafficLimitType;
  traffic_reset_day?: number;
  bandwidth_mbps?: number;
  traffic_used?: number;
  traffic_in_used?: number;
  traffic_out_used?: number;
  billing_cycle?: number;
  price?: number;
  currency?: string;
  expired_at?: number;
  auto_renew?: boolean;
  provider?: string;
  remark?: string;
  sort_order?: number;
  muted_until?: number;
}

export interface MetricPoint {
  ts: number; // Unix 秒
  cpu: number;
  ram_pct: number;
  disk_pct: number;
  net_in_bps: number;
  net_out_bps: number;
  load1: number;
  tcp_conns?: number;
  udp_conns?: number;
}

export interface NodeMetricsSummary {
  cpu_avg: number;
  ram_pct_avg: number;
  net_in_bps_avg: number;
  net_out_bps_avg: number;
}

export interface SelectorRule {
  groups: string[];
  tags: string[];
}

export interface ProbeTask {
  id: string;
  name: string;
  kind: ProbeKind;
  target: string;
  ip_family?: ProbeIPFamily;
  interval_sec: number;
  timeout_ms: number;
  selector: SelectorRule;
  enabled: boolean;
  created_at: number;
}

export interface ProbeSeriesPoint {
  ts: number;
  latency_ms: number; // -1 表示超时丢包
}

export interface ProbeSeries {
  task_id: string;
  name: string;
  kind: ProbeKind;
  avg_ms: number;
  loss_pct: number;
  cert_days_left?: number;
  points: ProbeSeriesPoint[];
}

export interface ProbeMatrixItem {
  node_id: string;
  node_name: string;
  group: string;
  status: NodeStatus;
  avg_ms: number;
  p95_ms?: number;
  p99_ms?: number;
  jitter_ms?: number;
  loss_pct: number;
  sample_count: number;
  cert_days_left?: number;
  points?: ProbeSeriesPoint[];
}

export interface ReleaseAsset {
  name: string;
  url: string;
  sha256?: string;
}

export interface LatestReleaseInfo {
  version: string;
  published_at?: string;
  html_url?: string;
  assets: Record<string, ReleaseAsset>;
}

export interface AlertRule {
  id: string;
  name: string;
  metric: AlertMetric;
  operator: AlertOperator;
  threshold: number;
  duration_sec: number;
  selector: SelectorRule;
  channel_ids: string[];
  probe_task_id?: string;
  notify_recovery: boolean;
  enabled: boolean;
}

export interface AlertEvent {
  id: string;
  rule_id: string;
  rule_name: string;
  node_id: string;
  node_name: string;
  status: "firing" | "resolved";
  value: number;
  message: string;
  started_at: number;
  resolved_at: number;
}

export interface ChannelConfig {
  webhook_url?: string;
  webhook_secret?: string;
  bot_token?: string;
  chat_id?: string;
  smtp_host?: string;
  smtp_port?: number;
  smtp_user?: string;
  smtp_pass?: string;
  from_addr?: string;
  to_addr?: string;
}

export interface NotificationChannel {
  id: string;
  name: string;
  kind: ChannelKind;
  target_hint: string;
  enabled: boolean;
}

export interface AuditLogItem {
  id: number;
  actor: string;
  action: string;
  target_type: string;
  target_id: string;
  summary: string;
  created_at: number;
}

export interface AuditLogPage {
  items: AuditLogItem[];
  next_cursor: number;
  has_more: boolean;
}

export interface AuditLogQuery {
  limit?: number;
  cursor?: number;
  actor?: string;
  action?: string;
  from?: number;
  to?: number;
}

export interface TimelineItem {
  id: string;
  kind: "alert" | "audit";
  title: string;
  detail: string;
  severity: "info" | "warn" | "danger" | "ok";
  ts: number;
}

export type WsStreamMessage =
  | {
      type: "snapshot";
      ts: number;
      nodes: Array<
        Pick<
          NodeItem,
          | "id"
          | "status"
          | "quota_used"
          | "quota_pct"
          | "period_in"
          | "period_out"
          | "synced_version"
          | "last_seen_at"
          | "live"
        >
      >;
    }
  | { type: "alert"; event: AlertEvent }
  | { type: "audit"; item: AuditLogItem };

export type HookEventType =
  | "node.enroll"
  | "node.offline"
  | "alert.firing"
  | "alert.resolved"
  | "traffic.quota_exceeded"
  | "route.downgrade";

export interface EventHook {
  id: string;
  name: string;
  url: string;
  events: string[];
  has_secret: boolean;
  enabled: boolean;
  created_at: number;
  updated_at: number;
}

export interface HookDelivery {
  id: string;
  hook_id: string;
  event: string;
  status_code: number;
  success: boolean;
  attempts: number;
  error?: string;
  duration_ms: number;
  created_at: number;
}

export type APITokenScope =
  | "nodes:read"
  | "metrics:read"
  | "probes:read"
  | "events:read";

export interface APIToken {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  expires_at: number;
  last_used_at: number;
  revoked: boolean;
  created_at: number;
}

export interface CreateAPITokenResult {
  token: APIToken;
  raw_token: string;
}

export interface PasskeyItem {
  id: string;
  username: string;
  name: string;
  credential_id: string;
  sign_count: number;
  transports?: string;
  created_at: number;
  last_used_at: number;
}

export interface BatchOpsItemResult {
  node_id: string;
  node_name: string;
  status: "ok" | "error" | "offline";
  duration_ms: number;
  output: string;
  error?: string;
}

export interface BatchOpsResponse {
  action: string;
  target?: string;
  total: number;
  success: number;
  results: BatchOpsItemResult[];
}

export interface BackhaulRouteEntry {
  code: string;
  carrier: string;
  city: string;
  target: string;
  route: string;
  grade: "premium" | "standard" | "unknown";
  hops: number;
  raw: string;
  error?: string;
}

export interface BackhaulRoutePayload {
  checked_at: number;
  routes: BackhaulRouteEntry[];
}

export interface BackhaulNodeRecord {
  node_id: string;
  node_name: string;
  region: string;
  group: string;
  status: NodeStatus;
  checked_at: number;
  routes: BackhaulRouteEntry[];
  last_downgraded_at?: number;
  last_downgrade_summary?: string;
}

export interface BackhaulOverviewResponse {
  running: boolean;
  last_checked_at: number;
  items: BackhaulNodeRecord[];
}

export interface ConnPortStat {
  port: number;
  tcp: number;
  udp: number;
  established: number;
  total: number;
}

export interface ConnPeerStat {
  ip: string;
  tcp: number;
  udp: number;
  established: number;
  time_wait: number;
  total: number;
}

export interface ConnDiagPayload {
  checked_at: number;
  scope: string;
  filter: string;
  summary: NetConnStat;
  top_local_ports: ConnPortStat[];
  top_remote_ips: ConnPeerStat[];
}
