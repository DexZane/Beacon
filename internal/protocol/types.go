package protocol

// ErrorCode 对齐 web/src/types/contract.ts 与 beacon.md §5.1
type ErrorCode string

const (
	ErrInvalidArgument ErrorCode = "INVALID_ARGUMENT"
	ErrUnauthorized    ErrorCode = "UNAUTHORIZED"
	ErrForbidden       ErrorCode = "FORBIDDEN"
	ErrNotFound        ErrorCode = "NOT_FOUND"
	ErrConflict        ErrorCode = "CONFLICT"
	ErrTooManyRequests ErrorCode = "TOO_MANY_REQUESTS"
	ErrNotInitialized  ErrorCode = "NOT_INITIALIZED"
	ErrInternal        ErrorCode = "INTERNAL_ERROR"
)

type ApiError struct {
	Code    ErrorCode `json:"code"`
	Message string    `json:"message"`
	Field   string    `json:"field,omitempty"`
}

type ApiResponse[T any] struct {
	OK    bool      `json:"ok"`
	Data  T         `json:"data"`
	Error *ApiError `json:"error"`
}

type SiteLink struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

type IncidentItem struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Body       string `json:"body"`
	Status     string `json:"status"`   // investigating | identified | monitoring | resolved
	Severity   string `json:"severity"` // info | warning | critical
	CreatedAt  int64  `json:"created_at"`
	UpdatedAt  int64  `json:"updated_at"`
	ResolvedAt int64  `json:"resolved_at"`
}

type RemoteBackupConfig struct {
	Enabled   bool   `json:"enabled"`
	Provider  string `json:"provider"` // webdav | s3
	Endpoint  string `json:"endpoint"`
	Bucket    string `json:"bucket,omitempty"`
	Region    string `json:"region,omitempty"`
	Prefix    string `json:"prefix,omitempty"`
	Username  string `json:"username,omitempty"` // WebDAV username or S3 AccessKeyID
	Secret    string `json:"secret,omitempty"`   // Write-only: WebDAV password or S3 SecretAccessKey
	HasSecret bool   `json:"has_secret"`
}

type SiteSettings struct {
	SiteName               string     `json:"site_name"`
	Description            string     `json:"description"`
	PublicViewMode         string     `json:"public_view_mode"` // minimal | spatial | <external theme id>
	DefaultPalette         string     `json:"default_palette,omitempty"` // swiss | rainbow
	MaskIPOnPublic         bool       `json:"mask_ip_on_public"`
	MaskBillingOnPublic    bool       `json:"mask_billing_on_public"`
	MaskConnsOnPublic      bool       `json:"mask_conns_on_public"`
	ReportIntervalMs       int        `json:"report_interval_ms"`
	LogoURL                string     `json:"logo_url"`
	PrimaryColor           string     `json:"primary_color"`
	CustomCSS              string     `json:"custom_css"`
	Announcement           string     `json:"announcement,omitempty"`
	AnnouncementTone       string     `json:"announcement_tone,omitempty"` // info | warning | danger
	CustomLinks            []SiteLink `json:"custom_links,omitempty"`
	AlertRepeatIntervalSec int        `json:"alert_repeat_interval_sec,omitempty"`
	AlertQuietHours        string     `json:"alert_quiet_hours,omitempty"` // e.g. "23:00-07:00"
	BackupEnabled          bool       `json:"backup_enabled,omitempty"`
	BackupIntervalHours    int        `json:"backup_interval_hours,omitempty"`
	BackupRetainCount      int        `json:"backup_retain_count,omitempty"`
	DigestEnabled          bool       `json:"digest_enabled,omitempty"`
	DigestSchedule         string     `json:"digest_schedule,omitempty"` // weekly | monthly
	DigestWeekday          int        `json:"digest_weekday,omitempty"`  // 0=Sun..6=Sat (for weekly), or 1-28 (for monthly)
	DigestHour             int        `json:"digest_hour,omitempty"`     // 0-23
	DigestChannelIDs       []string   `json:"digest_channel_ids,omitempty"`
	BgType                 string     `json:"bg_type"`            // none | image | video
	BgURL                  string     `json:"bg_url"`             // 公开页背景资源 URL
	BgPosterURL            string     `json:"bg_poster_url"`      // 视频背景封面/降级图 URL
	BgBlur                 int        `json:"bg_blur"`            // 背景模糊半径 (0-24 px)
	BgOverlayOpacity       int        `json:"bg_overlay_opacity"` // 背景遮罩透明度 (0-90 %)
	MascotEnabled          bool       `json:"mascot_enabled"`
	MascotName             string     `json:"mascot_name"`
	MascotNormalURL        string     `json:"mascot_normal_url"`
	MascotWarningURL       string     `json:"mascot_warning_url"`
	MascotOfflineURL       string     `json:"mascot_offline_url"`
	MascotNightURL         string     `json:"mascot_night_url"`
	MascotGreeting         string     `json:"mascot_greeting,omitempty"`
}

type UptimeDayBucket struct {
	Date    string  `json:"date"`    // YYYY-MM-DD (UTC)
	Pct     float64 `json:"pct"`     // 0-100, -1 means no data
	Samples int     `json:"samples"`
}

type NodeUptimeSummary struct {
	NodeID    string            `json:"node_id"`
	Uptime7d  float64           `json:"uptime_7d"`
	Uptime30d float64           `json:"uptime_30d"`
	Days      []UptimeDayBucket `json:"days"`
}

type BackupSnapshotItem struct {
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	CreatedAt int64  `json:"created_at"`
}

type ThemeInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	Author      string `json:"author"`
	Description string `json:"description"`
	Entry       string `json:"entry"`
	Builtin     bool   `json:"builtin"`
}

type BootstrapPayload struct {
	Initialized    bool         `json:"initialized"`
	Authenticated  bool         `json:"authenticated"`
	Username       string       `json:"username,omitempty"`
	Site           SiteSettings `json:"site"`
	Version        string       `json:"version"`
	DemoMode       bool         `json:"demo_mode,omitempty"`
	PasskeyEnabled bool         `json:"passkey_enabled,omitempty"`
}

type SetupRequest struct {
	Username       string `json:"username"`
	Password       string `json:"password"`
	SiteName       string `json:"site_name"`
	Description    string `json:"description"`
	PublicViewMode string `json:"public_view_mode"`
}

type NICStat struct {
	Name    string `json:"name"`
	RxBps   int64  `json:"rx_bps"`
	TxBps   int64  `json:"tx_bps"`
	TotalRx int64  `json:"total_rx"`
	TotalTx int64  `json:"total_tx"`
}

type DiskStat struct {
	Mount  string  `json:"mount"`
	Device string  `json:"device,omitempty"`
	FS     string  `json:"fs,omitempty"`
	Total  int64   `json:"total"`
	Used   int64   `json:"used"`
	Pct    float64 `json:"pct"`
}

type ExtMetric struct {
	Value float64 `json:"value"`
	Unit  string  `json:"unit,omitempty"`
	Label string  `json:"label,omitempty"`
	Group string  `json:"group,omitempty"`
}

type GPUStat struct {
	Index       int     `json:"index"`
	Name        string  `json:"name"`
	UUID        string  `json:"uuid,omitempty"`
	TempC       float64 `json:"temp_c"`
	UtilPct     float64 `json:"util_pct"`
	MemUsedMB   int64   `json:"mem_used_mb"`
	MemTotalMB  int64   `json:"mem_total_mb"`
	PowerW      float64 `json:"power_w,omitempty"`
	PowerLimitW float64 `json:"power_limit_w,omitempty"`
	TopProc     string  `json:"top_proc,omitempty"`
}

type NetConnStat struct {
	TCPTotal       int `json:"tcp_total"`
	TCPEstablished int `json:"tcp_established"`
	TCPTimeWait    int `json:"tcp_time_wait"`
	TCPListen      int `json:"tcp_listen"`
	TCPCloseWait   int `json:"tcp_close_wait"`
	TCPSyn         int `json:"tcp_syn"`
	TCPOther       int `json:"tcp_other"`
	TCPv4          int `json:"tcp_v4"`
	TCPv6          int `json:"tcp_v6"`
	UDPTotal       int `json:"udp_total"`
	UDPActive      int `json:"udp_active"`
	UDPv4          int `json:"udp_v4"`
	UDPv6          int `json:"udp_v6"`
	ConntrackUsed  int `json:"conntrack_used,omitempty"`
	ConntrackMax   int `json:"conntrack_max,omitempty"`
}

type LiveSnapshot struct {
	TS          int64                `json:"ts"`
	CPU         float64              `json:"cpu"`
	RAMUsed     int64                `json:"ram_used"`
	DiskUsed    int64                `json:"disk_used"`
	NetInBps    int64                `json:"net_in_bps"`
	NetOutBps   int64                `json:"net_out_bps"`
	NetTotalIn  int64                `json:"net_total_in"`
	NetTotalOut int64                `json:"net_total_out"`
	Load1       float64              `json:"load1"`
	Uptime      int64                `json:"uptime"`
	TCPConns    int                  `json:"tcp_conns,omitempty"`
	UDPConns    int                  `json:"udp_conns,omitempty"`
	NetConns    *NetConnStat         `json:"net_conns,omitempty"`
	NICs        []NICStat            `json:"nics,omitempty"`
	Disks       []DiskStat           `json:"disks,omitempty"`
	GPUs        []GPUStat            `json:"gpus,omitempty"`
	Ext         map[string]ExtMetric `json:"ext,omitempty"`
}

const (
	CapabilityTelemetryBackfill = "telemetry.backfill"
	MaxTelemetryBackfillPoints  = 256
)

// TelemetryBackfillPoint carries strictly the 12 persisted scalar fields stored in metric_points.
type TelemetryBackfillPoint struct {
	TS          int64   `json:"ts"`
	CPU         float64 `json:"cpu"`
	RAMUsed     int64   `json:"ram_used"`
	DiskUsed    int64   `json:"disk_used"`
	NetInBps    int64   `json:"net_in_bps"`
	NetOutBps   int64   `json:"net_out_bps"`
	NetTotalIn  int64   `json:"net_total_in"`
	NetTotalOut int64   `json:"net_total_out"`
	Load1       float64 `json:"load1"`
	Uptime      int64   `json:"uptime"`
	TCPConns    int     `json:"tcp_conns,omitempty"`
	UDPConns    int     `json:"udp_conns,omitempty"`
}

// BackfillPoint projects a full LiveSnapshot down to the 12 persisted scalar fields,
// copying TCPEstablished and UDPActive from NetConns when present.
func (s LiveSnapshot) BackfillPoint() TelemetryBackfillPoint {
	tcpConns := s.TCPConns
	udpConns := s.UDPConns
	if s.NetConns != nil {
		tcpConns = s.NetConns.TCPEstablished
		udpConns = s.NetConns.UDPActive
	}
	return TelemetryBackfillPoint{
		TS:          s.TS,
		CPU:         s.CPU,
		RAMUsed:     s.RAMUsed,
		DiskUsed:    s.DiskUsed,
		NetInBps:    s.NetInBps,
		NetOutBps:   s.NetOutBps,
		NetTotalIn:  s.NetTotalIn,
		NetTotalOut: s.NetTotalOut,
		Load1:       s.Load1,
		Uptime:      s.Uptime,
		TCPConns:    tcpConns,
		UDPConns:    udpConns,
	}
}

// ToLiveSnapshot converts a scalar backfill point into a scalar-only LiveSnapshot
// for backwards-compatible telemetry.report fallback on older servers.
func (p TelemetryBackfillPoint) ToLiveSnapshot() LiveSnapshot {
	return LiveSnapshot{
		TS:          p.TS,
		CPU:         p.CPU,
		RAMUsed:     p.RAMUsed,
		DiskUsed:    p.DiskUsed,
		NetInBps:    p.NetInBps,
		NetOutBps:   p.NetOutBps,
		NetTotalIn:  p.NetTotalIn,
		NetTotalOut: p.NetTotalOut,
		Load1:       p.Load1,
		Uptime:      p.Uptime,
		TCPConns:    p.TCPConns,
		UDPConns:    p.UDPConns,
	}
}

type NodeItem struct {
	ID               string       `json:"id"`
	Name             string       `json:"name"`
	Group            string       `json:"group"`
	Tags             []string     `json:"tags"`
	Region           string       `json:"region"`
	OS               string       `json:"os"`
	Arch             string       `json:"arch"`
	CPUCores         int          `json:"cpu_cores"`
	MemTotal         int64        `json:"mem_total"`
	DiskTotal        int64        `json:"disk_total"`
	IPv4             string       `json:"ipv4,omitempty"`
	IPv6             string       `json:"ipv6,omitempty"`
	ASN              string       `json:"asn,omitempty"`
	ISP              string       `json:"isp,omitempty"`
	GeoCity          string       `json:"geo_city,omitempty"`
	GeoLat           float64      `json:"geo_lat,omitempty"`
	GeoLon           float64      `json:"geo_lon,omitempty"`
	TrafficLimit     int64        `json:"traffic_limit"`
	TrafficLimitType string       `json:"traffic_limit_type"` // sum | max | min | up | down
	TrafficResetDay  int          `json:"traffic_reset_day"`
	BandwidthMbps    int          `json:"bandwidth_mbps,omitempty"`
	QuotaUsed        int64        `json:"quota_used"`
	QuotaPct         float64      `json:"quota_pct"`
	PeriodIn         int64        `json:"period_in"`
	PeriodOut        int64        `json:"period_out"`
	BillingCycle     int          `json:"billing_cycle,omitempty"`
	Price            float64      `json:"price,omitempty"`
	Currency         string       `json:"currency,omitempty"`
	ExpiredAt        int64        `json:"expired_at,omitempty"`
	AutoRenew        bool         `json:"auto_renew,omitempty"`
	Provider         string       `json:"provider,omitempty"`
	Remark           string       `json:"remark,omitempty"`
	SortOrder        int          `json:"sort_order,omitempty"`
	Status           string       `json:"status"` // online | grace | offline | muted
	ConfigVersion    int          `json:"config_version"`
	SyncedVersion    int          `json:"synced_version"`
	MutedUntil       int64        `json:"muted_until"`
	LastSeenAt       int64        `json:"last_seen_at"`
	AgentVersion     string       `json:"agent_version,omitempty"`
	Live             LiveSnapshot `json:"live"`
}

type MetricPoint struct {
	TS        int64   `json:"ts"`
	CPU       float64 `json:"cpu"`
	RAMPct    float64 `json:"ram_pct"`
	DiskPct   float64 `json:"disk_pct"`
	NetInBps  int64   `json:"net_in_bps"`
	NetOutBps int64   `json:"net_out_bps"`
	Load1     float64 `json:"load1"`
	TCPConns  int     `json:"tcp_conns,omitempty"`
	UDPConns  int     `json:"udp_conns,omitempty"`
}

type NodeMetricsSummary struct {
	CPUAvg       float64 `json:"cpu_avg"`
	RAMPctAvg    float64 `json:"ram_pct_avg"`
	NetInBpsAvg  float64 `json:"net_in_bps_avg"`
	NetOutBpsAvg float64 `json:"net_out_bps_avg"`
}

type SelectorRule struct {
	Groups []string `json:"groups"`
	Tags   []string `json:"tags"`
}

type ProbeTask struct {
	ID          string       `json:"id"`
	Name        string       `json:"name"`
	Kind        string       `json:"kind"` // icmp | tcp | http
	Target      string       `json:"target"`
	IPFamily    string       `json:"ip_family,omitempty"` // auto | ipv4 | ipv6
	IntervalSec int          `json:"interval_sec"`
	TimeoutMs   int          `json:"timeout_ms"`
	Selector    SelectorRule `json:"selector"`
	Enabled     bool         `json:"enabled"`
	CreatedAt   int64        `json:"created_at"`
}

type ProbeSeriesPoint struct {
	TS        int64   `json:"ts"`
	LatencyMs float64 `json:"latency_ms"` // -1 表示超时丢包
}

type ProbeSeries struct {
	TaskID       string             `json:"task_id"`
	Name         string             `json:"name"`
	Kind         string             `json:"kind"`
	AvgMs        float64            `json:"avg_ms"`
	LossPct      float64            `json:"loss_pct"`
	CertDaysLeft *int               `json:"cert_days_left,omitempty"`
	Points       []ProbeSeriesPoint `json:"points"`
}

type ProbeMatrixItem struct {
	NodeID       string             `json:"node_id"`
	NodeName     string             `json:"node_name"`
	Group        string             `json:"group"`
	Status       string             `json:"status"`
	AvgMs        float64            `json:"avg_ms"`
	P95Ms        float64            `json:"p95_ms"`
	P99Ms        float64            `json:"p99_ms"`
	JitterMs     float64            `json:"jitter_ms"`
	LossPct      float64            `json:"loss_pct"`
	SampleCount  int                `json:"sample_count"`
	CertDaysLeft *int               `json:"cert_days_left,omitempty"`
	Points       []ProbeSeriesPoint `json:"points"`
}

type AlertRule struct {
	ID             string       `json:"id"`
	Name           string       `json:"name"`
	Metric         string       `json:"metric"`   // offline | cpu | ram | disk | traffic_pct | ping_loss | ping_ms | expire_days | ext:<key>
	Operator       string       `json:"operator"` // gt | gte | lt | lte
	Threshold      float64      `json:"threshold"`
	DurationSec    int          `json:"duration_sec"`
	Selector       SelectorRule `json:"selector"`
	ChannelIDs     []string     `json:"channel_ids"`
	ProbeTaskID    string       `json:"probe_task_id,omitempty"`
	NotifyRecovery bool         `json:"notify_recovery"`
	Enabled        bool         `json:"enabled"`
}

type AlertEvent struct {
	ID         string  `json:"id"`
	RuleID     string  `json:"rule_id"`
	RuleName   string  `json:"rule_name"`
	NodeID     string  `json:"node_id"`
	NodeName   string  `json:"node_name"`
	Status     string  `json:"status"` // firing | resolved
	Value      float64 `json:"value"`
	Message    string  `json:"message"`
	StartedAt  int64   `json:"started_at"`
	ResolvedAt int64   `json:"resolved_at"`
}

type ChannelConfig struct {
	// Webhook
	WebhookURL    string `json:"webhook_url,omitempty"`
	WebhookSecret string `json:"webhook_secret,omitempty"`
	// Telegram
	BotToken string `json:"bot_token,omitempty"`
	ChatID   string `json:"chat_id,omitempty"`
	// Email (SMTP)
	SMTPHost string `json:"smtp_host,omitempty"`
	SMTPPort int    `json:"smtp_port,omitempty"`
	SMTPUser string `json:"smtp_user,omitempty"`
	SMTPPass string `json:"smtp_pass,omitempty"`
	FromAddr string `json:"from_addr,omitempty"`
	ToAddr   string `json:"to_addr,omitempty"`
}

type NotificationChannel struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Kind       string `json:"kind"` // telegram | webhook | email
	TargetHint string `json:"target_hint"`
	Enabled    bool   `json:"enabled"`
}

type AuditLogItem struct {
	ID         int64  `json:"id"`
	Actor      string `json:"actor"`
	Action     string `json:"action"`
	TargetType string `json:"target_type"`
	TargetID   string `json:"target_id"`
	Summary    string `json:"summary"`
	CreatedAt  int64  `json:"created_at"`
}

type AuditLogPage struct {
	Items      []AuditLogItem `json:"items"`
	NextCursor int64          `json:"next_cursor"`
	HasMore    bool           `json:"has_more"`
}

type TimelineItem struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"` // alert | audit
	Title    string `json:"title"`
	Detail   string `json:"detail"`
	Severity string `json:"severity"` // info | warn | danger | ok
	TS       int64  `json:"ts"`
}

// ---------- M7 事件 Hook 与只读 API Token ----------

type EventHook struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	URL       string   `json:"url"`
	Events    []string `json:"events"`
	HasSecret bool     `json:"has_secret"`
	Enabled   bool     `json:"enabled"`
	CreatedAt int64    `json:"created_at"`
	UpdatedAt int64    `json:"updated_at"`
}

type HookDelivery struct {
	ID         string `json:"id"`
	HookID     string `json:"hook_id"`
	Event      string `json:"event"`
	StatusCode int    `json:"status_code"`
	Success    bool   `json:"success"`
	Attempts   int    `json:"attempts"`
	Error      string `json:"error,omitempty"`
	DurationMs int64  `json:"duration_ms"`
	CreatedAt  int64  `json:"created_at"`
}

type APIToken struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Prefix     string   `json:"prefix"`
	Scopes     []string `json:"scopes"`
	ExpiresAt  int64    `json:"expires_at"`
	LastUsedAt int64    `json:"last_used_at"`
	Revoked    bool     `json:"revoked"`
	CreatedAt  int64    `json:"created_at"`
}

type APITokenCreateResponse struct {
	Token    APIToken `json:"token"`
	RawToken string   `json:"raw_token"`
}

// ---------- /ws/agent 协议 ----------

type AgentProbeSpec struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Target      string `json:"target"`
	IPFamily    string `json:"ip_family,omitempty"`
	IntervalSec int    `json:"interval_sec"`
	TimeoutMs   int    `json:"timeout_ms"`
}

type AgentHello struct {
	Type        string   `json:"type"` // "agent.hello"
	NodeToken   string   `json:"node_token,omitempty"`
	EnrollToken string   `json:"enroll_token,omitempty"`
	Name        string   `json:"name"`
	Group       string   `json:"group"`
	Tags        []string `json:"tags"`
	Region      string   `json:"region"`
	OS          string   `json:"os"`
	Arch        string   `json:"arch"`
	CPUCores    int      `json:"cpu_cores"`
	MemTotal    int64    `json:"mem_total"`
	DiskTotal   int64    `json:"disk_total"`
	IPv4        string   `json:"ipv4,omitempty"`
	IPv6        string   `json:"ipv6,omitempty"`
	ASN         string   `json:"asn,omitempty"`
	ISP         string   `json:"isp,omitempty"`
	GeoCity     string   `json:"geo_city,omitempty"`
	GeoLat      float64  `json:"geo_lat,omitempty"`
	GeoLon      float64  `json:"geo_lon,omitempty"`
	Version     string   `json:"version"`
}

type AgentPTYMessage struct {
	Type      string `json:"type"` // pty.open | pty.in | pty.out | pty.resize | pty.close
	SessionID string `json:"session_id"`
	Data      string `json:"data,omitempty"`
	Cols      int    `json:"cols,omitempty"`
	Rows      int    `json:"rows,omitempty"`
	Error     string `json:"error,omitempty"`
}

type AgentWelcome struct {
	Type         string   `json:"type"` // "agent.welcome"
	NodeID       string   `json:"node_id"`
	NodeToken    string   `json:"node_token,omitempty"` // 首次自注册时下发持久节点密钥
	Capabilities []string `json:"capabilities,omitempty"`
}

func (w AgentWelcome) HasCapability(cap string) bool {
	for _, c := range w.Capabilities {
		if c == cap {
			return true
		}
	}
	return false
}

type ConfigSyncMessage struct {
	Type             string           `json:"type"` // "config.sync"
	ConfigVersion    int              `json:"config_version"`
	ReportIntervalMs int              `json:"report_interval_ms"`
	Probes           []AgentProbeSpec `json:"probes"`
}

type AgentUpgradeMessage struct {
	Type      string `json:"type"` // "agent.upgrade"
	Version   string `json:"version"`
	URL       string `json:"url"`
	SHA256    string `json:"sha256"`
	Signature string `json:"signature,omitempty"`
}

type AgentDiagRequest struct {
	Type       string `json:"type"` // "diag.req"
	ID         string `json:"id"`
	Kind       string `json:"kind"` // dns | tcp | http | traceroute
	Target     string `json:"target"`
	TimeoutSec int    `json:"timeout_sec,omitempty"`
}

type AgentDiagResult struct {
	Type         string `json:"type"` // "diag.res"
	ID           string `json:"id"`
	Kind         string `json:"kind"`
	Target       string `json:"target"`
	OK           bool   `json:"ok"`
	DurationMs   int64  `json:"duration_ms"`
	Output       string `json:"output"`
	CertDaysLeft *int   `json:"cert_days_left,omitempty"`
	Error        string `json:"error,omitempty"`
}

type AgentOpsRequest struct {
	Type       string `json:"type"` // "ops.req"
	ID         string `json:"id"`
	Action     string `json:"action"` // uptime | df | free | top_procs | service_status | service_logs | service_restart
	Target     string `json:"target,omitempty"`
	TimeoutSec int    `json:"timeout_sec,omitempty"`
}

type AgentOpsResult struct {
	Type       string `json:"type"` // "ops.res"
	ID         string `json:"id"`
	Action     string `json:"action"`
	Target     string `json:"target,omitempty"`
	OK         bool   `json:"ok"`
	DurationMs int64  `json:"duration_ms"`
	Output     string `json:"output"`
	Error      string `json:"error,omitempty"`
}

type AgentProbeResult struct {
	TaskID       string  `json:"task_id"`
	TS           int64   `json:"ts"`
	LatencyMs    float64 `json:"latency_ms"` // -1 表示超时丢包
	CertDaysLeft *int    `json:"cert_days_left,omitempty"`
}

type TelemetryReport struct {
	Type          string             `json:"type"` // "telemetry.report"
	SyncedVersion int                `json:"synced_version"`
	Live          LiveSnapshot       `json:"live"`
	ProbeResults  []AgentProbeResult `json:"probe_results,omitempty"`
}

type TelemetryBackfill struct {
	Type          string                   `json:"type"` // "telemetry.backfill"
	SyncedVersion int                      `json:"synced_version"`
	Points        []TelemetryBackfillPoint `json:"points"`
}

// ---------- /ws/stream 协议 ----------

type StreamNodePatch struct {
	ID            string       `json:"id"`
	Status        string       `json:"status"`
	QuotaUsed     int64        `json:"quota_used"`
	QuotaPct      float64      `json:"quota_pct"`
	PeriodIn      int64        `json:"period_in"`
	PeriodOut     int64        `json:"period_out"`
	SyncedVersion int          `json:"synced_version"`
	LastSeenAt    int64        `json:"last_seen_at"`
	Live          LiveSnapshot `json:"live"`
}

type StreamMessage struct {
	Type  string            `json:"type"` // snapshot | alert | audit
	TS    int64             `json:"ts,omitempty"`
	Nodes []StreamNodePatch `json:"nodes"`
	Event *AlertEvent       `json:"event,omitempty"`
	Item  *AuditLogItem     `json:"item,omitempty"`
}
