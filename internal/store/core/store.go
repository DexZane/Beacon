package core

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"golang.org/x/crypto/bcrypt"
	_ "modernc.org/sqlite"

	"beacon/internal/protocol"
	"beacon/internal/traffic"
)

var (
	ErrAlreadyInitialized = errors.New("system already initialized")
	ErrInvalidCredentials = errors.New("invalid credentials")
)

type ChannelRecord struct {
	protocol.NotificationChannel
	Config protocol.ChannelConfig
}

type Options struct {
	LowMemory bool
}

type cachedSession struct {
	username   string
	expiresAt  int64
	ip         string
	userAgent  string
	lastSeenAt int64
}

const (
	defaultAuthCacheMaxEntries = 1024
	lowMemAuthCacheMaxEntries  = 256
)

type Store struct {
	db             *sql.DB
	dbPath         string
	dataDir        string
	writeMu        sync.Mutex
	backupMu       sync.Mutex
	secretKey      []byte
	initialized    atomic.Bool
	settingsMu          sync.RWMutex
	settingsCache       protocol.SiteSettings
	settingsLoaded      bool
	probesMu            sync.RWMutex
	probesCache         []protocol.ProbeTask
	probesByID          map[string]protocol.ProbeTask
	probesLoaded        bool
	probesCacheGen      uint64
	alertRulesMu          sync.RWMutex
	alertRulesCache       []protocol.AlertRule
	alertRulesLoaded      bool
	alertRulesCacheGen    uint64
	incidentsMu           sync.RWMutex
	incidentsCache        []protocol.IncidentItem
	incidentsLoaded       bool
	incidentsCacheGen     uint64
	passkeysMu            sync.RWMutex
	hasPasskeys           bool
	hasPasskeysLoaded     bool
	hasPasskeysGen        uint64
	sessionsMu            sync.RWMutex
	sessionsCache         map[string]cachedSession
	sessionsCacheMax      int
	sessionsCacheGen      uint64
	apiTokensMu           sync.RWMutex
	apiTokensCache        map[string]protocol.APIToken
	apiTokenHashByID      map[string]string
	apiTokensCacheMax     int
	apiTokensCacheGen     uint64
	listNodesQueries       atomic.Int64
	listProbesQueries      atomic.Int64
	listAlertRulesQueries  atomic.Int64
	listIncidentsQueries   atomic.Int64
	listAlertEventsQueries atomic.Int64
	hasPasskeysQueries     atomic.Int64
	apiTokenReads          atomic.Int64
	hookChangeMu               sync.RWMutex
	hookChangeNextID           uint64
	hookChangeListeners        map[uint64]func(hookID string, removed bool)
	eventHooksVersion          atomic.Uint64
	channelChangeMu            sync.RWMutex
	channelChangeNextID        uint64
	channelChangeListeners     map[uint64]func(channelID string, removed bool)
	incidentsChangeMu          sync.RWMutex
	incidentsChangeNextID      uint64
	incidentsChangeListeners   map[uint64]func()
	alertEventsChangeMu        sync.RWMutex
	alertEventsChangeNextID    uint64
	alertEventsChangeListeners map[uint64]func()
	hookDeliveryInserts map[string]int
	hookDeliveryPrunes  atomic.Int64
	hookDeliveryWrites  atomic.Int64
	sessionReads        atomic.Int64
	sessionWrites       atomic.Int64
	stopCh              chan struct{}
	wg                  sync.WaitGroup
}

func sqliteDSN(dbPath string, lowMemory bool) string {
	cacheKB := -4000
	if lowMemory {
		cacheKB = -1500
	}
	return fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)&_pragma=temp_store(MEMORY)&_pragma=cache_size(%d)", filepath.ToSlash(dbPath), cacheKB)
}

func Open(dbPath string) (*Store, error) {
	return OpenWithOptions(dbPath, Options{})
}

func OpenWithOptions(dbPath string, opts Options) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
		return nil, err
	}
	keyPath := filepath.Join(filepath.Dir(dbPath), "secret.key")
	secretKey, err := loadOrCreateSecretKey(keyPath)
	if err != nil {
		return nil, fmt.Errorf("load secret key: %w", err)
	}
	db, err := sql.Open("sqlite", sqliteDSN(dbPath, opts.LowMemory))
	if err != nil {
		return nil, err
	}
	maxConns := 4
	if opts.LowMemory {
		maxConns = 2
	}
	db.SetMaxOpenConns(maxConns)
	db.SetMaxIdleConns(maxConns)

	authCacheMax := defaultAuthCacheMaxEntries
	if opts.LowMemory {
		authCacheMax = lowMemAuthCacheMaxEntries
	}

	s := &Store{
		db:                     db,
		dbPath:                 dbPath,
		dataDir:                filepath.Dir(dbPath),
		secretKey:              secretKey,
		sessionsCache:          make(map[string]cachedSession),
		sessionsCacheMax:       authCacheMax,
		apiTokensCache:         make(map[string]protocol.APIToken),
		apiTokenHashByID:       make(map[string]string),
		apiTokensCacheMax:      authCacheMax,
		hookChangeListeners:    make(map[uint64]func(hookID string, removed bool)),
		channelChangeListeners: make(map[uint64]func(channelID string, removed bool)),
		hookDeliveryInserts:    make(map[string]int),
		stopCh:                 make(chan struct{}),
	}
	s.eventHooksVersion.Store(1)
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	if err := s.seedDefaults(); err != nil {
		_ = db.Close()
		return nil, err
	}
	s.startMaintenance()
	return s, nil
}

// Ping checks database connectivity for readiness probes.
func (s *Store) Ping() error {
	return s.db.Ping()
}

// DBStats returns the underlying sql.DB connection pool statistics.
func (s *Store) DBStats() sql.DBStats {
	return s.db.Stats()
}

// SessionQueryCounts returns cumulative SELECT reads and UPDATE writes executed
// against the sessions table by session validation and metadata touch methods.
func (s *Store) SessionQueryCounts() (reads, writes int64) {
	return s.sessionReads.Load(), s.sessionWrites.Load()
}

// NodeListQueryCount returns cumulative SELECT queries executed by ListNodes.
func (s *Store) NodeListQueryCount() int64 {
	return s.listNodesQueries.Load()
}

// ProbeListQueryCount returns cumulative SELECT queries executed by ListProbes.
func (s *Store) ProbeListQueryCount() int64 {
	return s.listProbesQueries.Load()
}

// ProbesCacheGen returns the current invalidation generation of the in-memory probes cache.
func (s *Store) ProbesCacheGen() uint64 {
	s.probesMu.RLock()
	gen := s.probesCacheGen
	s.probesMu.RUnlock()
	return gen
}

// AlertRuleListQueryCount returns cumulative SELECT queries executed by ListAlertRules.
func (s *Store) AlertRuleListQueryCount() int64 {
	return s.listAlertRulesQueries.Load()
}

// AlertRulesCacheGen returns the current invalidation generation of the in-memory alert rules cache.
func (s *Store) AlertRulesCacheGen() uint64 {
	s.alertRulesMu.RLock()
	gen := s.alertRulesCacheGen
	s.alertRulesMu.RUnlock()
	return gen
}

// IncidentListQueryCount returns cumulative SELECT queries executed by ListIncidents.
func (s *Store) IncidentListQueryCount() int64 {
	return s.listIncidentsQueries.Load()
}

// IncidentsCacheGen returns the current invalidation generation of the in-memory incidents cache.
func (s *Store) IncidentsCacheGen() uint64 {
	s.incidentsMu.RLock()
	gen := s.incidentsCacheGen
	s.incidentsMu.RUnlock()
	return gen
}

// AlertEventListQueryCount returns cumulative SELECT queries executed by ListAlertEvents.
func (s *Store) AlertEventListQueryCount() int64 {
	return s.listAlertEventsQueries.Load()
}

// OnIncidentsChanged registers a callback invoked after CreateIncident, UpdateIncident,
// or DeleteIncident succeeds. Returns an unsubscribe function.
func (s *Store) OnIncidentsChanged(fn func()) func() {
	if fn == nil {
		return func() {}
	}
	s.incidentsChangeMu.Lock()
	s.incidentsChangeNextID++
	id := s.incidentsChangeNextID
	if s.incidentsChangeListeners == nil {
		s.incidentsChangeListeners = make(map[uint64]func())
	}
	s.incidentsChangeListeners[id] = fn
	s.incidentsChangeMu.Unlock()

	return func() {
		s.incidentsChangeMu.Lock()
		delete(s.incidentsChangeListeners, id)
		s.incidentsChangeMu.Unlock()
	}
}

func (s *Store) notifyIncidentsChanged() {
	s.incidentsChangeMu.RLock()
	listeners := make([]func(), 0, len(s.incidentsChangeListeners))
	for _, fn := range s.incidentsChangeListeners {
		listeners = append(listeners, fn)
	}
	s.incidentsChangeMu.RUnlock()
	for _, fn := range listeners {
		fn()
	}
}

// OnAlertEventsChanged registers a callback invoked after CreateAlertEvent, ResolveAlertEvent,
// BatchPersistAlertEvents, or PruneAlertEvents mutates alert_events. Returns an unsubscribe function.
func (s *Store) OnAlertEventsChanged(fn func()) func() {
	if fn == nil {
		return func() {}
	}
	s.alertEventsChangeMu.Lock()
	s.alertEventsChangeNextID++
	id := s.alertEventsChangeNextID
	if s.alertEventsChangeListeners == nil {
		s.alertEventsChangeListeners = make(map[uint64]func())
	}
	s.alertEventsChangeListeners[id] = fn
	s.alertEventsChangeMu.Unlock()

	return func() {
		s.alertEventsChangeMu.Lock()
		delete(s.alertEventsChangeListeners, id)
		s.alertEventsChangeMu.Unlock()
	}
}

func (s *Store) notifyAlertEventsChanged() {
	s.alertEventsChangeMu.RLock()
	listeners := make([]func(), 0, len(s.alertEventsChangeListeners))
	for _, fn := range s.alertEventsChangeListeners {
		listeners = append(listeners, fn)
	}
	s.alertEventsChangeMu.RUnlock()
	for _, fn := range listeners {
		fn()
	}
}

// HasAnyPasskeysQueryCount returns cumulative SELECT queries executed by HasAnyPasskeys.
func (s *Store) HasAnyPasskeysQueryCount() int64 {
	return s.hasPasskeysQueries.Load()
}

// APITokenQueryCount returns cumulative SELECT queries executed by ValidateAPIToken.
func (s *Store) APITokenQueryCount() int64 {
	return s.apiTokenReads.Load()
}

// resetAuthCaches clears the in-memory session and API token caches.
// Used by white-box tests that mutate SQLite rows directly via s.db.Exec.
func (s *Store) resetAuthCaches() {
	s.sessionsMu.Lock()
	s.sessionsCacheGen++
	clear(s.sessionsCache)
	s.sessionsMu.Unlock()

	s.apiTokensMu.Lock()
	s.apiTokensCacheGen++
	clear(s.apiTokensCache)
	clear(s.apiTokenHashByID)
	s.apiTokensMu.Unlock()
}

// DBSizeBytes returns the total on-disk size of core.db plus its WAL/SHM sidecar files.
func (s *Store) DBSizeBytes() int64 {
	var total int64
	for _, p := range []string{s.dbPath, s.dbPath + "-wal", s.dbPath + "-shm"} {
		if st, err := os.Stat(p); err == nil {
			total += st.Size()
		}
	}
	return total
}

const (
	defaultAuditLogMaxAge    = 90 * 24 * time.Hour
	defaultAuditLogMaxRows   = 50000
	auditLogPruneBatchSize   = 1000
	defaultAlertEventMaxAge  = 90 * 24 * time.Hour
	defaultAlertEventMaxRows = 50000
	alertEventPruneBatchSize = 1000
	maxAlertEventQueryLimit  = 500
	maxAuditLogQueryLimit    = 500
)

func (s *Store) isStopping() bool {
	select {
	case <-s.stopCh:
		return true
	default:
		return false
	}
}

func (s *Store) startMaintenance() {
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		ticker := time.NewTicker(1 * time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				_, _ = s.CleanupExpiredSessions()
				if s.isStopping() {
					return
				}
				_, _ = s.PruneAuditLogs(defaultAuditLogMaxAge, defaultAuditLogMaxRows)
				if s.isStopping() {
					return
				}
				_, _ = s.PruneAlertEvents(defaultAlertEventMaxAge, defaultAlertEventMaxRows)
			case <-s.stopCh:
				return
			}
		}
	}()
}

func (s *Store) DataDir() string {
	return s.dataDir
}

func (s *Store) Close() error {
	close(s.stopCh)
	s.wg.Wait()
	s.writeMu.Lock()
	_, _ = s.db.Exec(`PRAGMA optimize`)
	s.writeMu.Unlock()
	return s.db.Close()
}

// Backup exports a consistent snapshot of core.db to outPath using SQLite VACUUM INTO.
func (s *Store) Backup(outPath string) error {
	if strings.TrimSpace(outPath) == "" {
		return fmt.Errorf("backup output path is required")
	}
	absOut, err := filepath.Abs(outPath)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(absOut), 0o755); err != nil {
		return err
	}
	tmpPath := absOut + ".tmp." + RandomHex(4)
	_ = os.Remove(tmpPath)

	s.backupMu.Lock()
	defer s.backupMu.Unlock()

	_, err = s.db.Exec(`VACUUM INTO ?`, filepath.ToSlash(tmpPath))
	if err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, absOut); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	return nil
}

func (s *Store) migrate() error {
	schema := `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_users (
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  username   TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS enroll_tokens (
  token_hash TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS nodes (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  token_hash         TEXT NOT NULL UNIQUE,
  group_name         TEXT NOT NULL DEFAULT 'default',
  tags_json          TEXT NOT NULL DEFAULT '[]',
  region             TEXT NOT NULL DEFAULT '',
  os                 TEXT NOT NULL DEFAULT '',
  arch               TEXT NOT NULL DEFAULT '',
  cpu_cores          INTEGER NOT NULL DEFAULT 0,
  mem_total          INTEGER NOT NULL DEFAULT 0,
  disk_total         INTEGER NOT NULL DEFAULT 0,
  ipv4               TEXT NOT NULL DEFAULT '',
  ipv6               TEXT NOT NULL DEFAULT '',
  traffic_limit      INTEGER NOT NULL DEFAULT 0,
  traffic_limit_type TEXT NOT NULL DEFAULT 'sum',
  traffic_reset_day  INTEGER NOT NULL DEFAULT 1,
  bandwidth_mbps     INTEGER NOT NULL DEFAULT 0,
  billing_cycle      INTEGER NOT NULL DEFAULT 30,
  price              REAL NOT NULL DEFAULT 0,
  currency           TEXT NOT NULL DEFAULT 'CNY',
  expired_at         INTEGER NOT NULL DEFAULT 0,
  auto_renew         INTEGER NOT NULL DEFAULT 0,
  provider           TEXT NOT NULL DEFAULT '',
  remark             TEXT NOT NULL DEFAULT '',
  sort_order         INTEGER NOT NULL DEFAULT 0,
  config_version     INTEGER NOT NULL DEFAULT 1,
  synced_version     INTEGER NOT NULL DEFAULT 0,
  muted_until        INTEGER NOT NULL DEFAULT 0,
  last_seen_at       INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS node_traffic_ledgers (
  node_id      TEXT PRIMARY KEY,
  period_key   TEXT NOT NULL,
  acc_in       INTEGER NOT NULL DEFAULT 0,
  acc_out      INTEGER NOT NULL DEFAULT 0,
  offset_in    INTEGER NOT NULL DEFAULT 0,
  offset_out   INTEGER NOT NULL DEFAULT 0,
  last_raw_in  INTEGER NOT NULL DEFAULT 0,
  last_raw_out INTEGER NOT NULL DEFAULT 0,
  last_uptime  INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS probe_tasks (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL,
  target           TEXT NOT NULL,
  interval_sec     INTEGER NOT NULL DEFAULT 60,
  timeout_ms       INTEGER NOT NULL DEFAULT 3000,
  selector_json    TEXT NOT NULL DEFAULT '{}',
  enabled          INTEGER NOT NULL DEFAULT 1,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_rules (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  metric           TEXT NOT NULL,
  operator         TEXT NOT NULL DEFAULT 'gte',
  threshold        REAL NOT NULL,
  duration_sec     INTEGER NOT NULL DEFAULT 60,
  selector_json    TEXT NOT NULL DEFAULT '{}',
  channel_ids_json TEXT NOT NULL DEFAULT '[]',
  notify_recovery  INTEGER NOT NULL DEFAULT 1,
  enabled          INTEGER NOT NULL DEFAULT 1,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_events (
  id               TEXT PRIMARY KEY,
  rule_id          TEXT NOT NULL,
  rule_name        TEXT NOT NULL DEFAULT '',
  node_id          TEXT NOT NULL,
  node_name        TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL,
  value            REAL NOT NULL,
  message          TEXT NOT NULL,
  started_at       INTEGER NOT NULL,
  resolved_at      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_alert_events_node_time ON alert_events(node_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_alert_events_started ON alert_events(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_alert_events_status_started ON alert_events(status, started_at ASC);

CREATE TABLE IF NOT EXISTS notification_channels (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL,
  target_hint      TEXT NOT NULL DEFAULT '',
  config_json      TEXT NOT NULL DEFAULT '{}',
  enabled          INTEGER NOT NULL DEFAULT 1,
  created_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  actor            TEXT NOT NULL,
  action           TEXT NOT NULL,
  target_type      TEXT NOT NULL,
  target_id        TEXT NOT NULL,
  summary          TEXT NOT NULL,
  created_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created_id ON audit_logs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action_id ON audit_logs(action COLLATE NOCASE, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor_id ON audit_logs(actor COLLATE NOCASE, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_target ON audit_logs(target_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_target_type_id ON audit_logs(target_type, target_id, id DESC);
DROP INDEX IF EXISTS idx_audit_created;

CREATE TABLE IF NOT EXISTS event_hooks (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  url         TEXT NOT NULL,
  events_json TEXT NOT NULL DEFAULT '[]',
  secret_enc  TEXT NOT NULL DEFAULT '',
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hook_deliveries (
  id          TEXT PRIMARY KEY,
  hook_id     TEXT NOT NULL,
  event       TEXT NOT NULL,
  status_code INTEGER NOT NULL DEFAULT 0,
  success     INTEGER NOT NULL DEFAULT 0,
  attempts    INTEGER NOT NULL DEFAULT 1,
  error       TEXT NOT NULL DEFAULT '',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hook_deliveries_hook_time ON hook_deliveries(hook_id, created_at DESC);

CREATE TABLE IF NOT EXISTS api_tokens (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  prefix       TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  scopes_json  TEXT NOT NULL DEFAULT '[]',
  expires_at   INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER NOT NULL DEFAULT 0,
  revoked      INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);

CREATE TABLE IF NOT EXISTS incidents (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'investigating',
  severity    TEXT NOT NULL DEFAULT 'warning',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  resolved_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_incidents_updated ON incidents(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_active_updated ON incidents(updated_at DESC) WHERE status != 'resolved';
CREATE INDEX IF NOT EXISTS idx_incidents_resolved_updated ON incidents(updated_at DESC) WHERE status = 'resolved';
`
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if _, err := s.db.Exec(schema); err != nil {
		return err
	}
	if err := s.ensureNodeColumnsLocked(); err != nil {
		return err
	}
	if err := s.ensureAlertRuleColumnsLocked(); err != nil {
		return err
	}
	if err := s.ensureProbeTaskColumnsLocked(); err != nil {
		return err
	}
	if err := s.ensureAuthUserColumnsLocked(); err != nil {
		return err
	}
	if err := s.ensureSessionColumnsLocked(); err != nil {
		return err
	}
	if err := s.ensurePasskeyTableLocked(); err != nil {
		return err
	}
	if err := s.ensureEnrollTokenColumnsLocked(); err != nil {
		return err
	}
	return s.ensureTrafficLedgerColumnsLocked()
}

func (s *Store) ensureEnrollTokenColumnsLocked() error {
	rows, err := s.db.Query(`PRAGMA table_info(enroll_tokens)`)
	if err != nil {
		return err
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		existing[name] = true
	}
	if err := rows.Close(); err != nil {
		return err
	}
	migrations := []struct {
		col string
		ddl string
	}{
		{"expires_at", `ALTER TABLE enroll_tokens ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0`},
		{"max_uses", `ALTER TABLE enroll_tokens ADD COLUMN max_uses INTEGER NOT NULL DEFAULT 0`},
		{"use_count", `ALTER TABLE enroll_tokens ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0`},
	}
	for _, m := range migrations {
		if !existing[m.col] {
			if _, err := s.db.Exec(m.ddl); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) ensureNodeColumnsLocked() error {
	rows, err := s.db.Query(`PRAGMA table_info(nodes)`)
	if err != nil {
		return err
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		existing[name] = true
	}
	if err := rows.Close(); err != nil {
		return err
	}

	migrations := []struct {
		col string
		ddl string
	}{
		{"auto_renew", `ALTER TABLE nodes ADD COLUMN auto_renew INTEGER NOT NULL DEFAULT 0`},
		{"provider", `ALTER TABLE nodes ADD COLUMN provider TEXT NOT NULL DEFAULT ''`},
		{"remark", `ALTER TABLE nodes ADD COLUMN remark TEXT NOT NULL DEFAULT ''`},
		{"sort_order", `ALTER TABLE nodes ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`},
		{"agent_version", `ALTER TABLE nodes ADD COLUMN agent_version TEXT NOT NULL DEFAULT ''`},
		{"asn", `ALTER TABLE nodes ADD COLUMN asn TEXT NOT NULL DEFAULT ''`},
		{"isp", `ALTER TABLE nodes ADD COLUMN isp TEXT NOT NULL DEFAULT ''`},
		{"geo_city", `ALTER TABLE nodes ADD COLUMN geo_city TEXT NOT NULL DEFAULT ''`},
		{"geo_lat", `ALTER TABLE nodes ADD COLUMN geo_lat REAL NOT NULL DEFAULT 0`},
		{"geo_lon", `ALTER TABLE nodes ADD COLUMN geo_lon REAL NOT NULL DEFAULT 0`},
		{"bandwidth_mbps", `ALTER TABLE nodes ADD COLUMN bandwidth_mbps INTEGER NOT NULL DEFAULT 0`},
	}
	for _, m := range migrations {
		if !existing[m.col] {
			if _, err := s.db.Exec(m.ddl); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) ensureAlertRuleColumnsLocked() error {
	rows, err := s.db.Query(`PRAGMA table_info(alert_rules)`)
	if err != nil {
		return err
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		existing[name] = true
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if !existing["probe_task_id"] {
		if _, err := s.db.Exec(`ALTER TABLE alert_rules ADD COLUMN probe_task_id TEXT NOT NULL DEFAULT ''`); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) ensureProbeTaskColumnsLocked() error {
	rows, err := s.db.Query(`PRAGMA table_info(probe_tasks)`)
	if err != nil {
		return err
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		existing[name] = true
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if !existing["ip_family"] {
		if _, err := s.db.Exec(`ALTER TABLE probe_tasks ADD COLUMN ip_family TEXT NOT NULL DEFAULT 'auto'`); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) ensureTrafficLedgerColumnsLocked() error {
	rows, err := s.db.Query(`PRAGMA table_info(node_traffic_ledgers)`)
	if err != nil {
		return err
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		existing[name] = true
	}
	if err := rows.Close(); err != nil {
		return err
	}
	migrations := []struct {
		col string
		ddl string
	}{
		{"offset_in", `ALTER TABLE node_traffic_ledgers ADD COLUMN offset_in INTEGER NOT NULL DEFAULT 0`},
		{"offset_out", `ALTER TABLE node_traffic_ledgers ADD COLUMN offset_out INTEGER NOT NULL DEFAULT 0`},
		{"last_uptime", `ALTER TABLE node_traffic_ledgers ADD COLUMN last_uptime INTEGER NOT NULL DEFAULT 0`},
	}
	for _, m := range migrations {
		if !existing[m.col] {
			if _, err := s.db.Exec(m.ddl); err != nil {
				return err
			}
		}
	}
	return nil
}

func HashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func RandomHex(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (s *Store) seedDefaults() error {
	now := time.Now().Unix()

	// 1. 默认站点配置（不创建默认弱密码管理员或固定注册 Token，交由 /api/v1/setup 首次初始化向导完成）
	var cnt int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM settings WHERE key = 'site'`).Scan(&cnt); err != nil {
		return err
	}
	if cnt == 0 {
		def := defaultSiteSettings()
		raw, _ := json.Marshal(def)
		s.writeMu.Lock()
		_, err := s.db.Exec(`INSERT INTO settings(key, value) VALUES ('site', ?)`, string(raw))
		s.writeMu.Unlock()
		if err != nil {
			return err
		}
	}

	// 2. 默认探测任务（仅当尚未种过初始模板时初始化一次，通过 settings 标记避免用户全删后重启又复活）
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM settings WHERE key = 'seeded_templates'`).Scan(&cnt); err != nil {
		return err
	}
	if cnt == 0 {
		var probeCnt int
		_ = s.db.QueryRow(`SELECT COUNT(*) FROM probe_tasks`).Scan(&probeCnt)
		if probeCnt == 0 {
			defaultProbes := []protocol.ProbeTask{
				{
					ID:          "probe-cf-icmp",
					Name:        "Cloudflare Anycast ICMP",
					Kind:        "icmp",
					Target:      "1.1.1.1",
					IntervalSec: 30,
					TimeoutMs:   2500,
					Selector:    protocol.SelectorRule{Groups: []string{}, Tags: []string{}},
					Enabled:     true,
					CreatedAt:   now,
				},
				{
					ID:          "probe-cf-tcp",
					Name:        "Cloudflare 443 TCP",
					Kind:        "tcp",
					Target:      "1.1.1.1:443",
					IntervalSec: 30,
					TimeoutMs:   3000,
					Selector:    protocol.SelectorRule{Groups: []string{}, Tags: []string{}},
					Enabled:     true,
					CreatedAt:   now,
				},
				{
					ID:          "probe-gh-http",
					Name:        "GitHub HTTPS 可用性",
					Kind:        "http",
					Target:      "https://github.com",
					IntervalSec: 60,
					TimeoutMs:   4000,
					Selector:    protocol.SelectorRule{Groups: []string{"prod"}, Tags: []string{}},
					Enabled:     true,
					CreatedAt:   now,
				},
			}
			for _, p := range defaultProbes {
				_ = s.CreateProbe(p)
			}
		}

		var ruleCnt int
		_ = s.db.QueryRow(`SELECT COUNT(*) FROM alert_rules`).Scan(&ruleCnt)
		if ruleCnt == 0 {
			defaultRules := []protocol.AlertRule{
				{
					ID:             "rule-cpu-high",
					Name:           "CPU 持续高负载",
					Metric:         "cpu",
					Operator:       "gte",
					Threshold:      85,
					DurationSec:    30,
					Selector:       protocol.SelectorRule{Groups: []string{}, Tags: []string{}},
					ChannelIDs:     []string{},
					NotifyRecovery: true,
					Enabled:        true,
				},
				{
					ID:             "rule-node-offline",
					Name:           "节点心跳离线",
					Metric:         "offline",
					Operator:       "gte",
					Threshold:      1,
					DurationSec:    15,
					Selector:       protocol.SelectorRule{Groups: []string{}, Tags: []string{}},
					ChannelIDs:     []string{},
					NotifyRecovery: true,
					Enabled:        true,
				},
				{
					ID:             "rule-ping-loss",
					Name:           "链路探测高丢包",
					Metric:         "ping_loss",
					Operator:       "gte",
					Threshold:      20,
					DurationSec:    60,
					Selector:       protocol.SelectorRule{Groups: []string{}, Tags: []string{}},
					ChannelIDs:     []string{},
					NotifyRecovery: true,
					Enabled:        true,
				},
			}
			for _, r := range defaultRules {
				_ = s.CreateAlertRule(r)
			}
		}

		s.writeMu.Lock()
		_, _ = s.db.Exec(`INSERT OR IGNORE INTO settings(key, value) VALUES ('seeded_templates', '1')`)
		s.writeMu.Unlock()
	}

	return nil
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// ---------- 初始化引导、认证与注册密钥 ----------

func (s *Store) IsInitialized() (bool, error) {
	if s.initialized.Load() {
		return true, nil
	}
	var cnt int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM auth_users`).Scan(&cnt); err != nil {
		return false, err
	}
	if cnt > 0 {
		s.initialized.Store(true)
		return true, nil
	}
	return false, nil
}

// SetupInitialSystem 原子执行首次系统初始化：创建管理员账号、保存站点设置、签发随机注册 Token 与会话。
func (s *Store) SetupInitialSystem(req protocol.SetupRequest, sessionTTL time.Duration) (string, string, protocol.SiteSettings, error) {
	username := strings.TrimSpace(req.Username)
	if username == "" {
		username = "admin"
	}
	if len(req.Password) < 8 {
		return "", "", protocol.SiteSettings{}, fmt.Errorf("password must be at least 8 characters")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		return "", "", protocol.SiteSettings{}, err
	}

	curSite, err := s.GetSettings()
	if err != nil {
		curSite = defaultSiteSettings()
	}
	if v := strings.TrimSpace(req.SiteName); v != "" {
		curSite.SiteName = v
	}
	if v := strings.TrimSpace(req.Description); v != "" {
		curSite.Description = v
	}
	if req.PublicViewMode == "minimal" || req.PublicViewMode == "spatial" {
		curSite.PublicViewMode = req.PublicViewMode
	}
	siteRaw, _ := json.Marshal(curSite)

	enrollToken := "bcn_enroll_" + RandomHex(16)
	sessionToken := "bcn_sess_" + RandomHex(24)
	now := time.Now().Unix()
	exp := now + int64(sessionTTL.Seconds())

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return "", "", protocol.SiteSettings{}, err
	}
	defer func() { _ = tx.Rollback() }()

	var cnt int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM auth_users`).Scan(&cnt); err != nil {
		return "", "", protocol.SiteSettings{}, err
	}
	if cnt > 0 {
		return "", "", protocol.SiteSettings{}, ErrAlreadyInitialized
	}

	if _, err := tx.Exec(
		`INSERT INTO auth_users(username, password_hash, created_at) VALUES (?, ?, ?)`,
		username, string(hash), now,
	); err != nil {
		return "", "", protocol.SiteSettings{}, err
	}

	if _, err := tx.Exec(
		`INSERT INTO settings(key, value) VALUES ('site', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		string(siteRaw),
	); err != nil {
		return "", "", protocol.SiteSettings{}, err
	}

	if _, err := tx.Exec(`DELETE FROM enroll_tokens`); err != nil {
		return "", "", protocol.SiteSettings{}, err
	}
	if _, err := tx.Exec(
		`INSERT INTO enroll_tokens(token_hash, label, created_at) VALUES (?, ?, ?)`,
		HashToken(enrollToken), "active-enroll", now,
	); err != nil {
		return "", "", protocol.SiteSettings{}, err
	}
	if _, err := tx.Exec(
		`INSERT INTO settings(key, value) VALUES ('active_enroll_token', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		enrollToken,
	); err != nil {
		return "", "", protocol.SiteSettings{}, err
	}

	if _, err := tx.Exec(
		`INSERT INTO sessions(token_hash, username, expires_at, created_at) VALUES (?, ?, ?, ?)`,
		HashToken(sessionToken), username, exp, now,
	); err != nil {
		return "", "", protocol.SiteSettings{}, err
	}

	if err := tx.Commit(); err != nil {
		return "", "", protocol.SiteSettings{}, err
	}
	s.initialized.Store(true)
	s.settingsMu.Lock()
	s.settingsCache = cloneSiteSettings(curSite)
	s.settingsLoaded = true
	s.settingsMu.Unlock()
	return sessionToken, enrollToken, curSite, nil
}

func (s *Store) VerifyLogin(username, password string) (bool, error) {
	var hash string
	err := s.db.QueryRow(`SELECT password_hash FROM auth_users WHERE username = ?`, username).Scan(&hash)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil, nil
}

func (s *Store) ChangePassword(username, oldPassword, newPassword, keepSessionToken string) error {
	ok, err := s.VerifyLogin(username, oldPassword)
	if err != nil {
		return err
	}
	if !ok {
		return ErrInvalidCredentials
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost)
	if err != nil {
		return err
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`UPDATE auth_users SET password_hash = ? WHERE username = ?`, string(hash), username); err != nil {
		return err
	}
	keepHash := ""
	if keepSessionToken != "" {
		keepHash = HashToken(keepSessionToken)
		_, _ = tx.Exec(`DELETE FROM sessions WHERE username = ? AND token_hash != ?`, username, keepHash)
	} else {
		_, _ = tx.Exec(`DELETE FROM sessions WHERE username = ?`, username)
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.evictUserSessions(username, keepHash)
	return nil
}

func (s *Store) CreateSession(username string, ttl time.Duration) (string, error) {
	rawToken := "bcn_sess_" + RandomHex(24)
	now := time.Now().Unix()
	exp := now + int64(ttl.Seconds())
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(
		`INSERT INTO sessions(token_hash, username, expires_at, created_at) VALUES (?, ?, ?, ?)`,
		HashToken(rawToken), username, exp, now,
	)
	return rawToken, err
}

func (s *Store) ValidateSession(rawToken string) (string, bool) {
	username, _, ok := s.ValidateAndTouchSession(rawToken, 0)
	return username, ok
}

// ValidateAndTouchSession verifies the session token and optionally extends its expiry (sliding TTL).
func (s *Store) ValidateAndTouchSession(rawToken string, slidingTTL time.Duration) (string, string, bool) {
	return s.validateAndTouchSession(rawToken, slidingTTL, "", "", false)
}

// ValidateAndTouchSessionWithMeta verifies the session token, optionally extends its sliding TTL
// (throttled to 1 hour), and updates client IP, User-Agent, and last_seen_at (throttled to 5 minutes)
// using a single SELECT and at most one UPDATE.
func (s *Store) ValidateAndTouchSessionWithMeta(rawToken string, slidingTTL time.Duration, ip, userAgent string) (string, string, bool) {
	return s.validateAndTouchSession(rawToken, slidingTTL, ip, userAgent, true)
}

func (s *Store) evictSessionHash(tokenHash string) {
	if tokenHash == "" {
		return
	}
	s.sessionsMu.Lock()
	s.sessionsCacheGen++
	delete(s.sessionsCache, tokenHash)
	s.sessionsMu.Unlock()
}

func (s *Store) evictUserSessions(username, keepHash string) {
	s.sessionsMu.Lock()
	s.sessionsCacheGen++
	for k, v := range s.sessionsCache {
		if v.username == username && (keepHash == "" || k != keepHash) {
			delete(s.sessionsCache, k)
		}
	}
	s.sessionsMu.Unlock()
}

func (s *Store) putSessionCacheLocked(tokenHash string, entry cachedSession, now int64) {
	if s.sessionsCache == nil {
		s.sessionsCache = make(map[string]cachedSession)
	}
	maxEntries := s.sessionsCacheMax
	if maxEntries <= 0 {
		maxEntries = defaultAuthCacheMaxEntries
	}
	if _, exists := s.sessionsCache[tokenHash]; !exists && len(s.sessionsCache) >= maxEntries {
		for k, v := range s.sessionsCache {
			if v.expiresAt < now {
				delete(s.sessionsCache, k)
			}
		}
		if len(s.sessionsCache) >= maxEntries {
			var victimKey string
			var victimSeen int64
			first := true
			for k, v := range s.sessionsCache {
				if first || v.lastSeenAt < victimSeen {
					victimKey = k
					victimSeen = v.lastSeenAt
					first = false
				}
			}
			if !first {
				delete(s.sessionsCache, victimKey)
			}
		}
	}
	s.sessionsCache[tokenHash] = entry
}

func (s *Store) validateAndTouchSession(rawToken string, slidingTTL time.Duration, ip, userAgent string, touchMeta bool) (string, string, bool) {
	if rawToken == "" {
		return "", "", false
	}
	tokenHash := HashToken(rawToken)
	now := time.Now().Unix()

	s.sessionsMu.RLock()
	cached, cacheHit := s.sessionsCache[tokenHash]
	gen := s.sessionsCacheGen
	s.sessionsMu.RUnlock()

	var username string
	var expiresAt int64
	var curIP, curUA string
	var lastSeen int64

	if cacheHit {
		if cached.expiresAt < now {
			s.sessionsMu.Lock()
			if cur, ok := s.sessionsCache[tokenHash]; ok && cur.expiresAt < now {
				delete(s.sessionsCache, tokenHash)
			}
			s.sessionsMu.Unlock()
			return "", "", false
		}
		username = cached.username
		expiresAt = cached.expiresAt
		curIP = cached.ip
		curUA = cached.userAgent
		lastSeen = cached.lastSeenAt
	} else {
		s.sessionReads.Add(1)
		err := s.db.QueryRow(
			`SELECT username, expires_at, ip, user_agent, last_seen_at FROM sessions WHERE token_hash = ?`,
			tokenHash,
		).Scan(&username, &expiresAt, &curIP, &curUA, &lastSeen)
		now = time.Now().Unix()
		if err != nil || expiresAt < now {
			return "", "", false
		}
	}

	updateExp := false
	newExp := expiresAt
	if slidingTTL > 0 {
		candidateExp := now + int64(slidingTTL.Seconds())
		// Throttle writes: only update when remaining TTL dropped by at least 1 hour.
		if candidateExp-expiresAt >= 3600 {
			updateExp = true
			newExp = candidateExp
		}
	}

	updateMeta := false
	nextIP := curIP
	nextUA := curUA
	nextLastSeen := lastSeen
	if touchMeta {
		ip = strings.TrimSpace(ip)
		ua := strings.TrimSpace(userAgent)
		if len(ua) > 256 {
			ua = ua[:256]
		}
		if ip != "" {
			nextIP = ip
		}
		if ua != "" {
			nextUA = ua
		}
		if nextIP != curIP || nextUA != curUA || now-lastSeen >= 300 {
			updateMeta = true
			nextLastSeen = now
		}
	}

	if updateExp && updateMeta {
		s.writeMu.Lock()
		_, _ = s.db.Exec(
			`UPDATE sessions SET expires_at = ?, ip = ?, user_agent = ?, last_seen_at = ? WHERE token_hash = ?`,
			newExp, nextIP, nextUA, now, tokenHash,
		)
		s.writeMu.Unlock()
		s.sessionWrites.Add(1)
	} else if updateExp {
		s.writeMu.Lock()
		_, _ = s.db.Exec(`UPDATE sessions SET expires_at = ? WHERE token_hash = ?`, newExp, tokenHash)
		s.writeMu.Unlock()
		s.sessionWrites.Add(1)
	} else if updateMeta {
		s.writeMu.Lock()
		_, _ = s.db.Exec(
			`UPDATE sessions SET ip = ?, user_agent = ?, last_seen_at = ? WHERE token_hash = ?`,
			nextIP, nextUA, now, tokenHash,
		)
		s.writeMu.Unlock()
		s.sessionWrites.Add(1)
	}

	if !cacheHit || updateExp || updateMeta {
		s.sessionsMu.Lock()
		if s.sessionsCacheGen == gen {
			s.putSessionCacheLocked(tokenHash, cachedSession{
				username:   username,
				expiresAt:  newExp,
				ip:         nextIP,
				userAgent:  nextUA,
				lastSeenAt: nextLastSeen,
			}, now)
		}
		s.sessionsMu.Unlock()
	}
	return username, tokenHash, true
}

func (s *Store) CleanupExpiredSessions() (int64, error) {
	now := time.Now().Unix()
	s.writeMu.Lock()
	res, err := s.db.Exec(`DELETE FROM sessions WHERE expires_at < ?`, now)
	s.writeMu.Unlock()
	if err != nil {
		return 0, err
	}
	s.sessionsMu.Lock()
	s.sessionsCacheGen++
	for k, v := range s.sessionsCache {
		if v.expiresAt < now {
			delete(s.sessionsCache, k)
		}
	}
	s.sessionsMu.Unlock()
	return res.RowsAffected()
}

func (s *Store) DeleteSession(rawToken string) error {
	if rawToken == "" {
		return nil
	}
	tokenHash := HashToken(rawToken)
	s.writeMu.Lock()
	_, err := s.db.Exec(`DELETE FROM sessions WHERE token_hash = ?`, tokenHash)
	s.writeMu.Unlock()
	s.evictSessionHash(tokenHash)
	return err
}

type EnrollTokenInfo struct {
	Token     string `json:"enroll_token"`
	ExpiresAt int64  `json:"expires_at"`
	MaxUses   int    `json:"max_uses"`
	UseCount  int    `json:"use_count"`
	CreatedAt int64  `json:"created_at"`
}

func (s *Store) ValidateEnrollToken(rawToken string) bool {
	if rawToken == "" {
		return false
	}
	var expiresAt int64
	var maxUses, useCount int
	err := s.db.QueryRow(
		`SELECT expires_at, max_uses, use_count FROM enroll_tokens WHERE token_hash = ?`,
		HashToken(rawToken),
	).Scan(&expiresAt, &maxUses, &useCount)
	if err != nil {
		return false
	}
	if expiresAt > 0 && time.Now().Unix() >= expiresAt {
		return false
	}
	if maxUses > 0 && useCount >= maxUses {
		return false
	}
	return true
}

// ConsumeEnrollToken atomically validates an enroll token (checking TTL and max_uses)
// and increments its use_count when valid.
func (s *Store) ConsumeEnrollToken(rawToken string) bool {
	if rawToken == "" {
		return false
	}
	hash := HashToken(rawToken)
	now := time.Now().Unix()

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return false
	}
	defer func() { _ = tx.Rollback() }()

	var expiresAt int64
	var maxUses, useCount int
	err = tx.QueryRow(
		`SELECT expires_at, max_uses, use_count FROM enroll_tokens WHERE token_hash = ?`,
		hash,
	).Scan(&expiresAt, &maxUses, &useCount)
	if err != nil {
		return false
	}
	if expiresAt > 0 && now >= expiresAt {
		return false
	}
	if maxUses > 0 && useCount >= maxUses {
		return false
	}
	if _, err := tx.Exec(`UPDATE enroll_tokens SET use_count = use_count + 1 WHERE token_hash = ?`, hash); err != nil {
		return false
	}
	return tx.Commit() == nil
}

func (s *Store) GetActiveEnrollTokenInfo() (EnrollTokenInfo, error) {
	tok, err := s.GetOrCreateEnrollToken()
	if err != nil {
		return EnrollTokenInfo{}, err
	}
	info := EnrollTokenInfo{Token: tok}
	_ = s.db.QueryRow(
		`SELECT expires_at, max_uses, use_count, created_at FROM enroll_tokens WHERE token_hash = ?`,
		HashToken(tok),
	).Scan(&info.ExpiresAt, &info.MaxUses, &info.UseCount, &info.CreatedAt)
	return info, nil
}

func (s *Store) GetOrCreateEnrollToken() (string, error) {
	var tok string
	err := s.db.QueryRow(`SELECT value FROM settings WHERE key = 'active_enroll_token'`).Scan(&tok)
	if err == nil && tok != "" {
		return tok, nil
	}
	return s.RotateEnrollToken()
}

func (s *Store) RotateEnrollToken() (string, error) {
	info, err := s.RotateEnrollTokenWithOptions(0, 0)
	if err != nil {
		return "", err
	}
	return info.Token, nil
}

// RotateEnrollTokenWithOptions issues a new enroll token with optional TTL (seconds, 0 = never expires)
// and maxUses (0 = unlimited), revoking all previous enroll tokens.
func (s *Store) RotateEnrollTokenWithOptions(ttlSec int64, maxUses int) (EnrollTokenInfo, error) {
	if ttlSec < 0 {
		ttlSec = 0
	}
	if maxUses < 0 {
		maxUses = 0
	}
	newToken := "bcn_enroll_" + RandomHex(16)
	now := time.Now().Unix()
	var expiresAt int64
	if ttlSec > 0 {
		expiresAt = now + ttlSec
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return EnrollTokenInfo{}, err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`DELETE FROM enroll_tokens`); err != nil {
		return EnrollTokenInfo{}, err
	}
	if _, err := tx.Exec(
		`INSERT INTO enroll_tokens(token_hash, label, created_at, expires_at, max_uses, use_count) VALUES (?, ?, ?, ?, ?, 0)`,
		HashToken(newToken), "rotated-enroll", now, expiresAt, maxUses,
	); err != nil {
		return EnrollTokenInfo{}, err
	}
	if _, err := tx.Exec(
		`INSERT INTO settings(key, value) VALUES ('active_enroll_token', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		newToken,
	); err != nil {
		return EnrollTokenInfo{}, err
	}
	if err := tx.Commit(); err != nil {
		return EnrollTokenInfo{}, err
	}
	return EnrollTokenInfo{
		Token:     newToken,
		ExpiresAt: expiresAt,
		MaxUses:   maxUses,
		UseCount:  0,
		CreatedAt: now,
	}, nil
}

// ---------- 站点设置 ----------

func defaultSiteSettings() protocol.SiteSettings {
	return protocol.SiteSettings{
		SiteName:            "Beacon 观测台",
		Description:         "",
		PublicViewMode:      "minimal",
		DefaultPalette:      "rainbow",
		MaskIPOnPublic:      true,
		MaskBillingOnPublic: true,
		ReportIntervalMs:    2000,
		BgType:              "image",
		BgURL:               "/branding/rainbow-bg.jpg",
		BgPosterURL:         "",
		BgBlur:              2,
		BgOverlayOpacity:    25,
		MascotEnabled:       true,
		MascotName:          "Beca",
		MascotNormalURL:     "/branding/beca-normal.webp",
		MascotWarningURL:    "/branding/beca-warning.webp",
		MascotOfflineURL:    "/branding/beca-offline.webp",
		MascotNightURL:      "/branding/beca-night.webp",
	}
}

func migrateLegacyBecaMascotURL(u string) string {
	switch u {
	case "/branding/beca-normal.gif":
		return "/branding/beca-normal.webp"
	case "/branding/beca-warning.gif":
		return "/branding/beca-warning.webp"
	case "/branding/beca-offline.gif":
		return "/branding/beca-offline.webp"
	case "/branding/beca-night.gif":
		return "/branding/beca-night.webp"
	default:
		return u
	}
}

func applyPersonalizationDefaults(cfg *protocol.SiteSettings) {
	if strings.TrimSpace(cfg.Description) == "轻量大厂级服务器观测与声明式控制面" {
		cfg.Description = ""
	}
	if cfg.DefaultPalette == "" || cfg.DefaultPalette == "swiss" {
		cfg.DefaultPalette = "rainbow"
	}
	legacyVideoBg := cfg.BgType == "" ||
		cfg.BgType == "video" ||
		cfg.BgURL == "/branding/kyoto-bg.mp4" ||
		cfg.BgURL == "/branding/aurora-bg.mp4"
	if legacyVideoBg {
		cfg.BgType = "image"
		cfg.BgURL = "/branding/rainbow-bg.jpg"
		cfg.BgPosterURL = ""
		if cfg.BgBlur == 0 {
			cfg.BgBlur = 2
		}
		if cfg.BgOverlayOpacity == 0 {
			cfg.BgOverlayOpacity = 25
		}
		if !cfg.MascotEnabled && cfg.MascotName == "" && cfg.MascotNormalURL == "" {
			cfg.MascotEnabled = true
			cfg.MascotName = "Beca"
			cfg.MascotNormalURL = "/branding/beca-normal.webp"
			cfg.MascotWarningURL = "/branding/beca-warning.webp"
			cfg.MascotOfflineURL = "/branding/beca-offline.webp"
			cfg.MascotNightURL = "/branding/beca-night.webp"
		}
	}
	cfg.MascotNormalURL = migrateLegacyBecaMascotURL(cfg.MascotNormalURL)
	cfg.MascotWarningURL = migrateLegacyBecaMascotURL(cfg.MascotWarningURL)
	cfg.MascotOfflineURL = migrateLegacyBecaMascotURL(cfg.MascotOfflineURL)
	cfg.MascotNightURL = migrateLegacyBecaMascotURL(cfg.MascotNightURL)
}

func cloneSiteSettings(cfg protocol.SiteSettings) protocol.SiteSettings {
	if len(cfg.CustomLinks) > 0 {
		cp := make([]protocol.SiteLink, len(cfg.CustomLinks))
		copy(cp, cfg.CustomLinks)
		cfg.CustomLinks = cp
	}
	if len(cfg.DigestChannelIDs) > 0 {
		cp := make([]string, len(cfg.DigestChannelIDs))
		copy(cp, cfg.DigestChannelIDs)
		cfg.DigestChannelIDs = cp
	}
	return cfg
}

func (s *Store) GetSettings() (protocol.SiteSettings, error) {
	s.settingsMu.RLock()
	if s.settingsLoaded {
		cfg := cloneSiteSettings(s.settingsCache)
		s.settingsMu.RUnlock()
		return cfg, nil
	}
	s.settingsMu.RUnlock()

	var raw string
	err := s.db.QueryRow(`SELECT value FROM settings WHERE key = 'site'`).Scan(&raw)
	if err != nil {
		return protocol.SiteSettings{}, err
	}
	var cfg protocol.SiteSettings
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return protocol.SiteSettings{}, err
	}
	if cfg.ReportIntervalMs < 1000 {
		cfg.ReportIntervalMs = 2000
	}
	applyPersonalizationDefaults(&cfg)

	s.settingsMu.Lock()
	s.settingsCache = cloneSiteSettings(cfg)
	s.settingsLoaded = true
	s.settingsMu.Unlock()
	return cfg, nil
}

func (s *Store) SaveSettings(cfg protocol.SiteSettings) error {
	if cfg.ReportIntervalMs < 1000 {
		cfg.ReportIntervalMs = 2000
	}
	applyPersonalizationDefaults(&cfg)
	raw, err := json.Marshal(cfg)
	if err != nil {
		return err
	}
	s.writeMu.Lock()
	_, err = s.db.Exec(
		`INSERT INTO settings(key, value) VALUES ('site', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		string(raw),
	)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	s.settingsMu.Lock()
	s.settingsCache = cloneSiteSettings(cfg)
	s.settingsLoaded = true
	s.settingsMu.Unlock()
	return nil
}

// ---------- 节点资产与月度流量账本 ----------

const nodeSelectCols = `
	id, name, group_name, tags_json, region, os, arch, cpu_cores, mem_total, disk_total,
	ipv4, ipv6, asn, isp, geo_city, geo_lat, geo_lon, traffic_limit, traffic_limit_type, traffic_reset_day, bandwidth_mbps,
	billing_cycle, price, currency, expired_at, auto_renew, provider, remark, sort_order,
	config_version, synced_version, muted_until, last_seen_at, agent_version
`

func (s *Store) ListNodes() ([]protocol.NodeItem, error) {
	s.listNodesQueries.Add(1)
	rows, err := s.db.Query(`
		SELECT ` + nodeSelectCols + `
		FROM nodes ORDER BY sort_order DESC, created_at ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []protocol.NodeItem
	for rows.Next() {
		n, err := scanNode(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	if out == nil {
		out = []protocol.NodeItem{}
	}
	return out, rows.Err()
}

func (s *Store) GetNode(id string) (*protocol.NodeItem, error) {
	row := s.db.QueryRow(`
		SELECT ` + nodeSelectCols + `
		FROM nodes WHERE id = ?
	`, id)
	n, err := scanNode(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &n, nil
}

func (s *Store) FindNodeByToken(rawToken string) (*protocol.NodeItem, error) {
	row := s.db.QueryRow(`
		SELECT ` + nodeSelectCols + `
		FROM nodes WHERE token_hash = ?
	`, HashToken(rawToken))
	n, err := scanNode(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &n, nil
}

type scanner interface {
	Scan(dest ...any) error
}

func scanNode(sc scanner) (protocol.NodeItem, error) {
	var n protocol.NodeItem
	var tagsJSON string
	var autoRenew int
	err := sc.Scan(
		&n.ID, &n.Name, &n.Group, &tagsJSON, &n.Region, &n.OS, &n.Arch,
		&n.CPUCores, &n.MemTotal, &n.DiskTotal, &n.IPv4, &n.IPv6, &n.ASN, &n.ISP,
		&n.GeoCity, &n.GeoLat, &n.GeoLon,
		&n.TrafficLimit, &n.TrafficLimitType, &n.TrafficResetDay, &n.BandwidthMbps,
		&n.BillingCycle, &n.Price, &n.Currency, &n.ExpiredAt, &autoRenew, &n.Provider, &n.Remark, &n.SortOrder,
		&n.ConfigVersion, &n.SyncedVersion, &n.MutedUntil, &n.LastSeenAt, &n.AgentVersion,
	)
	if err != nil {
		return n, err
	}
	n.AutoRenew = autoRenew == 1
	_ = json.Unmarshal([]byte(tagsJSON), &n.Tags)
	if n.Tags == nil {
		n.Tags = []string{}
	}
	n.Status = "offline"
	return n, nil
}

func (s *Store) EnrollNode(hello protocol.AgentHello, remoteIP string) (protocol.NodeItem, string, error) {
	now := time.Now().Unix()
	nodeID := "node-" + RandomHex(6)
	rawToken := "bcn_node_" + RandomHex(20)
	name := strings.TrimSpace(hello.Name)
	if name == "" {
		name = nodeID
	}
	group := strings.TrimSpace(hello.Group)
	if group == "" {
		group = "default"
	}
	tags := hello.Tags
	if tags == nil {
		tags = []string{}
	}
	tagsJSON, _ := json.Marshal(tags)
	ipv4 := hello.IPv4
	if ipv4 == "" {
		ipv4 = remoteIP
	}
	region := hello.Region
	if region == "" {
		region = "LOCAL"
	}

	s.writeMu.Lock()
	_, err := s.db.Exec(`
		INSERT INTO nodes(
			id, name, token_hash, group_name, tags_json, region, os, arch,
			cpu_cores, mem_total, disk_total, ipv4, ipv6, asn, isp, geo_city, geo_lat, geo_lon,
			config_version, synced_version, last_seen_at, agent_version, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?, ?)
	`,
		nodeID, name, HashToken(rawToken), group, string(tagsJSON), region,
		hello.OS, hello.Arch, hello.CPUCores, hello.MemTotal, hello.DiskTotal,
		ipv4, hello.IPv6, strings.TrimSpace(hello.ASN), strings.TrimSpace(hello.ISP),
		strings.TrimSpace(hello.GeoCity), hello.GeoLat, hello.GeoLon,
		now, strings.TrimSpace(hello.Version), now, now,
	)
	s.writeMu.Unlock()
	if err != nil {
		return protocol.NodeItem{}, "", err
	}
	n, err := s.GetNode(nodeID)
	if err != nil || n == nil {
		return protocol.NodeItem{}, "", fmt.Errorf("reload enrolled node: %w", err)
	}
	return *n, rawToken, nil
}

// ApplyNodeHello applies the same metadata updates as UpdateNodeHello to an in-memory NodeItem.
func ApplyNodeHello(n protocol.NodeItem, hello protocol.AgentHello, remoteIP string, now int64) protocol.NodeItem {
	if hello.OS != "" {
		n.OS = hello.OS
	}
	if hello.Arch != "" {
		n.Arch = hello.Arch
	}
	if hello.CPUCores > 0 {
		n.CPUCores = hello.CPUCores
	}
	if hello.MemTotal > 0 {
		n.MemTotal = hello.MemTotal
	}
	if hello.DiskTotal > 0 {
		n.DiskTotal = hello.DiskTotal
	}
	ipv4 := hello.IPv4
	if ipv4 == "" {
		ipv4 = remoteIP
	}
	if ipv4 != "" {
		n.IPv4 = ipv4
	}
	if hello.IPv6 != "" {
		n.IPv6 = hello.IPv6
	}
	if asn := strings.TrimSpace(hello.ASN); asn != "" {
		n.ASN = asn
	}
	if isp := strings.TrimSpace(hello.ISP); isp != "" {
		n.ISP = isp
	}
	if city := strings.TrimSpace(hello.GeoCity); city != "" {
		n.GeoCity = city
	}
	hasCoords := (hello.GeoLat != 0 || hello.GeoLon != 0) && hello.GeoLat >= -90 && hello.GeoLat <= 90 && hello.GeoLon >= -180 && hello.GeoLon <= 180
	if hasCoords {
		n.GeoLat = hello.GeoLat
		n.GeoLon = hello.GeoLon
	}
	if ver := strings.TrimSpace(hello.Version); ver != "" {
		n.AgentVersion = ver
	}
	n.LastSeenAt = now
	return n
}

func (s *Store) UpdateNodeHello(nodeID string, hello protocol.AgentHello, remoteIP string) error {
	now := time.Now().Unix()
	ipv4 := hello.IPv4
	if ipv4 == "" {
		ipv4 = remoteIP
	}
	hasCoords := (hello.GeoLat != 0 || hello.GeoLon != 0) && hello.GeoLat >= -90 && hello.GeoLat <= 90 && hello.GeoLon >= -180 && hello.GeoLon <= 180
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(`
		UPDATE nodes
		SET os = COALESCE(NULLIF(?, ''), os),
		    arch = COALESCE(NULLIF(?, ''), arch),
		    cpu_cores = CASE WHEN ? > 0 THEN ? ELSE cpu_cores END,
		    mem_total = CASE WHEN ? > 0 THEN ? ELSE mem_total END,
		    disk_total = CASE WHEN ? > 0 THEN ? ELSE disk_total END,
		    ipv4 = COALESCE(NULLIF(?, ''), ipv4),
		    ipv6 = COALESCE(NULLIF(?, ''), ipv6),
		    asn = COALESCE(NULLIF(?, ''), asn),
		    isp = COALESCE(NULLIF(?, ''), isp),
		    geo_city = COALESCE(NULLIF(?, ''), geo_city),
		    geo_lat = CASE WHEN ? = 1 THEN ? ELSE geo_lat END,
		    geo_lon = CASE WHEN ? = 1 THEN ? ELSE geo_lon END,
		    agent_version = COALESCE(NULLIF(?, ''), agent_version),
		    last_seen_at = ?,
		    updated_at = ?
		WHERE id = ?
	`, hello.OS, hello.Arch, hello.CPUCores, hello.CPUCores,
		hello.MemTotal, hello.MemTotal, hello.DiskTotal, hello.DiskTotal,
		ipv4, hello.IPv6, strings.TrimSpace(hello.ASN), strings.TrimSpace(hello.ISP),
		strings.TrimSpace(hello.GeoCity), boolInt(hasCoords), hello.GeoLat, boolInt(hasCoords), hello.GeoLon,
		strings.TrimSpace(hello.Version), now, now, nodeID)
	return err
}

// UpdateNodeGeo updates IP-derived geolocation fields (and backfills empty/LOCAL region, ASN, ISP).
func (s *Store) UpdateNodeGeo(nodeID, countryCode, city string, lat, lon float64, asn, isp string) error {
	return s.updateNodeGeo(nodeID, countryCode, city, lat, lon, asn, isp, false)
}

// ForceUpdateNodeGeo overwrites IP-derived geolocation fields for a node (used by manual GeoIP refresh).
func (s *Store) ForceUpdateNodeGeo(nodeID, countryCode, city string, lat, lon float64, asn, isp string) error {
	return s.updateNodeGeo(nodeID, countryCode, city, lat, lon, asn, isp, true)
}

func (s *Store) updateNodeGeo(nodeID, countryCode, city string, lat, lon float64, asn, isp string, force bool) error {
	now := time.Now().Unix()
	hasCoords := (lat != 0 || lon != 0) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180
	cc := strings.ToUpper(strings.TrimSpace(countryCode))
	asnStr := strings.TrimSpace(asn)
	ispStr := strings.TrimSpace(isp)
	cityStr := strings.TrimSpace(city)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if force {
		_, err := s.db.Exec(`
			UPDATE nodes
			SET region = CASE WHEN ? != '' THEN ? ELSE region END,
			    asn = CASE WHEN ? != '' THEN ? ELSE asn END,
			    isp = CASE WHEN ? != '' THEN ? ELSE isp END,
			    geo_city = COALESCE(NULLIF(?, ''), geo_city),
			    geo_lat = CASE WHEN ? = 1 THEN ? ELSE geo_lat END,
			    geo_lon = CASE WHEN ? = 1 THEN ? ELSE geo_lon END,
			    updated_at = ?
			WHERE id = ?
		`, cc, cc, asnStr, asnStr, ispStr, ispStr, cityStr, boolInt(hasCoords), lat, boolInt(hasCoords), lon, now, nodeID)
		return err
	}
	_, err := s.db.Exec(`
		UPDATE nodes
		SET region = CASE WHEN (region = '' OR UPPER(region) = 'LOCAL') AND ? != '' THEN ? ELSE region END,
		    asn = CASE WHEN asn = '' AND ? != '' THEN ? ELSE asn END,
		    isp = CASE WHEN isp = '' AND ? != '' THEN ? ELSE isp END,
		    geo_city = COALESCE(NULLIF(?, ''), geo_city),
		    geo_lat = CASE WHEN ? = 1 THEN ? ELSE geo_lat END,
		    geo_lon = CASE WHEN ? = 1 THEN ? ELSE geo_lon END,
		    updated_at = ?
		WHERE id = ?
	`, cc, cc, asnStr, asnStr, ispStr, ispStr, cityStr, boolInt(hasCoords), lat, boolInt(hasCoords), lon, now, nodeID)
	return err
}

type NodeSyncState struct {
	SyncedVersion int
	LastSeenAt    int64
}

// BatchFlushNodeStates persists dirty node sync versions, last_seen_at, and traffic ledgers in one transaction.
func (s *Store) BatchFlushNodeStates(syncs map[string]NodeSyncState, ledgers map[string]traffic.Ledger) error {
	if len(syncs) == 0 && len(ledgers) == 0 {
		return nil
	}
	now := time.Now().Unix()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if len(syncs) > 0 {
		stmt, err := tx.Prepare(`UPDATE nodes SET synced_version = ?, last_seen_at = ? WHERE id = ?`)
		if err != nil {
			return err
		}
		for nid, st := range syncs {
			if _, err := stmt.Exec(st.SyncedVersion, st.LastSeenAt, nid); err != nil {
				_ = stmt.Close()
				return err
			}
		}
		_ = stmt.Close()
	}

	if len(ledgers) > 0 {
		stmt, err := tx.Prepare(`
			INSERT INTO node_traffic_ledgers(node_id, period_key, acc_in, acc_out, offset_in, offset_out, last_raw_in, last_raw_out, last_uptime, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(node_id) DO UPDATE SET
				period_key = excluded.period_key,
				acc_in = excluded.acc_in,
				acc_out = excluded.acc_out,
				offset_in = excluded.offset_in,
				offset_out = excluded.offset_out,
				last_raw_in = excluded.last_raw_in,
				last_raw_out = excluded.last_raw_out,
				last_uptime = excluded.last_uptime,
				updated_at = excluded.updated_at
		`)
		if err != nil {
			return err
		}
		for nid, l := range ledgers {
			if _, err := stmt.Exec(nid, l.PeriodKey, l.AccIn, l.AccOut, l.OffsetIn, l.OffsetOut, l.LastRawIn, l.LastRawOut, l.LastUptime, now); err != nil {
				_ = stmt.Close()
				return err
			}
		}
		_ = stmt.Close()
	}

	return tx.Commit()
}

// BatchSaveTrafficLedgers upserts multiple node traffic ledgers in a single write transaction.
func (s *Store) BatchSaveTrafficLedgers(ledgers map[string]traffic.Ledger) error {
	if len(ledgers) == 0 {
		return nil
	}
	now := time.Now().Unix()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	stmt, err := tx.Prepare(`
		INSERT INTO node_traffic_ledgers(node_id, period_key, acc_in, acc_out, offset_in, offset_out, last_raw_in, last_raw_out, last_uptime, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(node_id) DO UPDATE SET
			period_key = excluded.period_key,
			acc_in = excluded.acc_in,
			acc_out = excluded.acc_out,
			offset_in = excluded.offset_in,
			offset_out = excluded.offset_out,
			last_raw_in = excluded.last_raw_in,
			last_raw_out = excluded.last_raw_out,
			last_uptime = excluded.last_uptime,
			updated_at = excluded.updated_at
	`)
	if err != nil {
		return err
	}
	for nid, l := range ledgers {
		if _, err := stmt.Exec(nid, l.PeriodKey, l.AccIn, l.AccOut, l.OffsetIn, l.OffsetOut, l.LastRawIn, l.LastRawOut, l.LastUptime, now); err != nil {
			_ = stmt.Close()
			return err
		}
	}
	_ = stmt.Close()

	return tx.Commit()
}

func (s *Store) UpdateNodeSync(nodeID string, syncedVersion int, lastSeen int64) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(
		`UPDATE nodes SET synced_version = ?, last_seen_at = ? WHERE id = ?`,
		syncedVersion, lastSeen, nodeID,
	)
	return err
}

// RotateNodeToken replaces a single node's authentication token hash and returns the new raw token.
// Returns empty string and nil error if the node does not exist.
func (s *Store) RotateNodeToken(nodeID string) (string, error) {
	newToken := "bcn_node_" + RandomHex(20)
	now := time.Now().Unix()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.db.Exec(
		`UPDATE nodes SET token_hash = ?, updated_at = ? WHERE id = ?`,
		HashToken(newToken), now, nodeID,
	)
	if err != nil {
		return "", err
	}
	aff, _ := res.RowsAffected()
	if aff == 0 {
		return "", nil
	}
	return newToken, nil
}

func (s *Store) DeleteNode(nodeID string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(`DELETE FROM node_traffic_ledgers WHERE node_id = ?`, nodeID); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM nodes WHERE id = ?`, nodeID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) LoadTrafficLedgers() (map[string]traffic.Ledger, error) {
	rows, err := s.db.Query(`
		SELECT node_id, period_key, acc_in, acc_out, offset_in, offset_out, last_raw_in, last_raw_out, last_uptime
		FROM node_traffic_ledgers
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make(map[string]traffic.Ledger)
	for rows.Next() {
		var nid string
		var l traffic.Ledger
		if err := rows.Scan(&nid, &l.PeriodKey, &l.AccIn, &l.AccOut, &l.OffsetIn, &l.OffsetOut, &l.LastRawIn, &l.LastRawOut, &l.LastUptime); err != nil {
			return nil, err
		}
		l.Initialized = true
		out[nid] = l
	}
	return out, rows.Err()
}

func (s *Store) SaveTrafficLedger(nodeID string, l traffic.Ledger) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(`
		INSERT INTO node_traffic_ledgers(node_id, period_key, acc_in, acc_out, offset_in, offset_out, last_raw_in, last_raw_out, last_uptime, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(node_id) DO UPDATE SET
			period_key = excluded.period_key,
			acc_in = excluded.acc_in,
			acc_out = excluded.acc_out,
			offset_in = excluded.offset_in,
			offset_out = excluded.offset_out,
			last_raw_in = excluded.last_raw_in,
			last_raw_out = excluded.last_raw_out,
			last_uptime = excluded.last_uptime,
			updated_at = excluded.updated_at
	`, nodeID, l.PeriodKey, l.AccIn, l.AccOut, l.OffsetIn, l.OffsetOut, l.LastRawIn, l.LastRawOut, l.LastUptime, time.Now().Unix())
	return err
}

func (s *Store) BumpAllConfigVersions() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(`UPDATE nodes SET config_version = config_version + 1, updated_at = ?`, time.Now().Unix())
	return err
}

type NodeBatchPatch struct {
	IDs              []string `json:"ids"`
	Group            *string  `json:"group,omitempty"`
	Tags             []string `json:"tags,omitempty"`
	MutedUntil       *int64   `json:"muted_until,omitempty"`
	TrafficLimit     *int64   `json:"traffic_limit,omitempty"`
	TrafficLimitType *string  `json:"traffic_limit_type,omitempty"`
	TrafficResetDay  *int     `json:"traffic_reset_day,omitempty"`
	BandwidthMbps    *int     `json:"bandwidth_mbps,omitempty"`
	RenewCycle       bool     `json:"renew_cycle,omitempty"`
}

func (s *Store) BatchUpdateNodes(p NodeBatchPatch) error {
	if len(p.IDs) == 0 {
		return nil
	}
	now := time.Now().Unix()
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	for _, id := range p.IDs {
		if p.Group != nil {
			grp := strings.TrimSpace(*p.Group)
			if grp == "" {
				grp = "default"
			}
			if _, err := tx.Exec(`UPDATE nodes SET group_name = ?, config_version = config_version + 1, updated_at = ? WHERE id = ?`, grp, now, id); err != nil {
				return err
			}
		}
		if p.Tags != nil {
			raw, _ := json.Marshal(p.Tags)
			if _, err := tx.Exec(`UPDATE nodes SET tags_json = ?, config_version = config_version + 1, updated_at = ? WHERE id = ?`, string(raw), now, id); err != nil {
				return err
			}
		}
		if p.MutedUntil != nil {
			if _, err := tx.Exec(`UPDATE nodes SET muted_until = ?, updated_at = ? WHERE id = ?`, *p.MutedUntil, now, id); err != nil {
				return err
			}
		}
		if p.TrafficLimit != nil {
			limit := *p.TrafficLimit
			if limit < 0 {
				limit = 0
			}
			if _, err := tx.Exec(`UPDATE nodes SET traffic_limit = ?, updated_at = ? WHERE id = ?`, limit, now, id); err != nil {
				return err
			}
		}
		if p.TrafficLimitType != nil {
			lt := *p.TrafficLimitType
			switch lt {
			case "sum", "max", "min", "up", "down":
			default:
				lt = "sum"
			}
			if _, err := tx.Exec(`UPDATE nodes SET traffic_limit_type = ?, updated_at = ? WHERE id = ?`, lt, now, id); err != nil {
				return err
			}
		}
		if p.TrafficResetDay != nil {
			rd := traffic.ClampResetDay(*p.TrafficResetDay)
			if _, err := tx.Exec(`UPDATE nodes SET traffic_reset_day = ?, updated_at = ? WHERE id = ?`, rd, now, id); err != nil {
				return err
			}
		}
		if p.BandwidthMbps != nil {
			bw := *p.BandwidthMbps
			if bw < 0 {
				bw = 0
			}
			if _, err := tx.Exec(`UPDATE nodes SET bandwidth_mbps = ?, updated_at = ? WHERE id = ?`, bw, now, id); err != nil {
				return err
			}
		}
		if p.RenewCycle {
			var billingCycle int
			var expiredAt int64
			err := tx.QueryRow(`SELECT billing_cycle, expired_at FROM nodes WHERE id = ?`, id).Scan(&billingCycle, &expiredAt)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return err
			}
			cycleDays := billingCycle
			if cycleDays <= 0 {
				cycleDays = 30
			}
			baseSec := expiredAt
			if baseSec < now {
				baseSec = now
			}
			nextExpired := baseSec + int64(cycleDays)*86400
			if _, err := tx.Exec(`UPDATE nodes SET expired_at = ?, updated_at = ? WHERE id = ?`, nextExpired, now, id); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

type NodePatch struct {
	Name             *string   `json:"name,omitempty"`
	Group            *string   `json:"group,omitempty"`
	Tags             *[]string `json:"tags,omitempty"`
	Region           *string   `json:"region,omitempty"`
	GeoCity          *string   `json:"geo_city,omitempty"`
	GeoLat           *float64  `json:"geo_lat,omitempty"`
	GeoLon           *float64  `json:"geo_lon,omitempty"`
	TrafficLimit     *int64    `json:"traffic_limit,omitempty"`
	TrafficLimitType *string   `json:"traffic_limit_type,omitempty"`
	TrafficResetDay  *int      `json:"traffic_reset_day,omitempty"`
	BandwidthMbps    *int      `json:"bandwidth_mbps,omitempty"`
	TrafficUsed      *int64    `json:"traffic_used,omitempty"`
	TrafficInUsed    *int64    `json:"traffic_in_used,omitempty"`
	TrafficOutUsed   *int64    `json:"traffic_out_used,omitempty"`
	BillingCycle     *int      `json:"billing_cycle,omitempty"`
	Price            *float64  `json:"price,omitempty"`
	Currency         *string   `json:"currency,omitempty"`
	ExpiredAt        *int64    `json:"expired_at,omitempty"`
	AutoRenew        *bool     `json:"auto_renew,omitempty"`
	Provider         *string   `json:"provider,omitempty"`
	Remark           *string   `json:"remark,omitempty"`
	SortOrder        *int      `json:"sort_order,omitempty"`
	MutedUntil       *int64    `json:"muted_until,omitempty"`
}

// UpdateNode 更新单台节点自定义配置，返回更新后的节点与是否触发策略选择器重算（group/tags 变更）。
func (s *Store) UpdateNode(id string, p NodePatch) (*protocol.NodeItem, bool, error) {
	now := time.Now().Unix()
	configChanged := false

	s.writeMu.Lock()
	tx, err := s.db.Begin()
	if err != nil {
		s.writeMu.Unlock()
		return nil, false, err
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM nodes WHERE id = ?`, id).Scan(&exists); err != nil {
		s.writeMu.Unlock()
		return nil, false, err
	}
	if exists == 0 {
		s.writeMu.Unlock()
		return nil, false, nil
	}

	if p.Name != nil {
		name := strings.TrimSpace(*p.Name)
		if name != "" {
			if _, err := tx.Exec(`UPDATE nodes SET name = ?, updated_at = ? WHERE id = ?`, name, now, id); err != nil {
				s.writeMu.Unlock()
				return nil, false, err
			}
		}
	}
	if p.Group != nil {
		grp := strings.TrimSpace(*p.Group)
		if grp == "" {
			grp = "default"
		}
		if _, err := tx.Exec(`UPDATE nodes SET group_name = ?, config_version = config_version + 1, updated_at = ? WHERE id = ?`, grp, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
		configChanged = true
	}
	if p.Tags != nil {
		clean := make([]string, 0, len(*p.Tags))
		seen := make(map[string]bool)
		for _, t := range *p.Tags {
			t = strings.TrimSpace(t)
			if t != "" && !seen[t] {
				seen[t] = true
				clean = append(clean, t)
			}
		}
		raw, _ := json.Marshal(clean)
		if _, err := tx.Exec(`UPDATE nodes SET tags_json = ?, config_version = config_version + 1, updated_at = ? WHERE id = ?`, string(raw), now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
		configChanged = true
	}
	if p.Region != nil {
		reg := strings.TrimSpace(*p.Region)
		if _, err := tx.Exec(`UPDATE nodes SET region = ?, updated_at = ? WHERE id = ?`, reg, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.GeoCity != nil {
		city := strings.TrimSpace(*p.GeoCity)
		if _, err := tx.Exec(`UPDATE nodes SET geo_city = ?, updated_at = ? WHERE id = ?`, city, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.GeoLat != nil {
		lat := *p.GeoLat
		if lat >= -90 && lat <= 90 {
			if _, err := tx.Exec(`UPDATE nodes SET geo_lat = ?, updated_at = ? WHERE id = ?`, lat, now, id); err != nil {
				s.writeMu.Unlock()
				return nil, false, err
			}
		}
	}
	if p.GeoLon != nil {
		lon := *p.GeoLon
		if lon >= -180 && lon <= 180 {
			if _, err := tx.Exec(`UPDATE nodes SET geo_lon = ?, updated_at = ? WHERE id = ?`, lon, now, id); err != nil {
				s.writeMu.Unlock()
				return nil, false, err
			}
		}
	}
	if p.TrafficLimit != nil {
		limit := *p.TrafficLimit
		if limit < 0 {
			limit = 0
		}
		if _, err := tx.Exec(`UPDATE nodes SET traffic_limit = ?, updated_at = ? WHERE id = ?`, limit, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.TrafficLimitType != nil {
		lt := *p.TrafficLimitType
		switch lt {
		case "sum", "max", "min", "up", "down":
		default:
			lt = "sum"
		}
		if _, err := tx.Exec(`UPDATE nodes SET traffic_limit_type = ?, updated_at = ? WHERE id = ?`, lt, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.TrafficResetDay != nil {
		rd := traffic.ClampResetDay(*p.TrafficResetDay)
		if _, err := tx.Exec(`UPDATE nodes SET traffic_reset_day = ?, updated_at = ? WHERE id = ?`, rd, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.BandwidthMbps != nil {
		bw := *p.BandwidthMbps
		if bw < 0 {
			bw = 0
		}
		if _, err := tx.Exec(`UPDATE nodes SET bandwidth_mbps = ?, updated_at = ? WHERE id = ?`, bw, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.BillingCycle != nil {
		bc := *p.BillingCycle
		if bc < 0 {
			bc = 0
		}
		if _, err := tx.Exec(`UPDATE nodes SET billing_cycle = ?, updated_at = ? WHERE id = ?`, bc, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.Price != nil {
		pr := *p.Price
		if pr < 0 {
			pr = 0
		}
		if _, err := tx.Exec(`UPDATE nodes SET price = ?, updated_at = ? WHERE id = ?`, pr, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.Currency != nil {
		cur := strings.ToUpper(strings.TrimSpace(*p.Currency))
		if cur == "" {
			cur = "CNY"
		}
		if _, err := tx.Exec(`UPDATE nodes SET currency = ?, updated_at = ? WHERE id = ?`, cur, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.ExpiredAt != nil {
		exp := *p.ExpiredAt
		if exp < 0 {
			exp = 0
		}
		if _, err := tx.Exec(`UPDATE nodes SET expired_at = ?, updated_at = ? WHERE id = ?`, exp, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.AutoRenew != nil {
		if _, err := tx.Exec(`UPDATE nodes SET auto_renew = ?, updated_at = ? WHERE id = ?`, boolInt(*p.AutoRenew), now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.Provider != nil {
		if _, err := tx.Exec(`UPDATE nodes SET provider = ?, updated_at = ? WHERE id = ?`, strings.TrimSpace(*p.Provider), now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.Remark != nil {
		if _, err := tx.Exec(`UPDATE nodes SET remark = ?, updated_at = ? WHERE id = ?`, strings.TrimSpace(*p.Remark), now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.SortOrder != nil {
		if _, err := tx.Exec(`UPDATE nodes SET sort_order = ?, updated_at = ? WHERE id = ?`, *p.SortOrder, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}
	if p.MutedUntil != nil {
		if _, err := tx.Exec(`UPDATE nodes SET muted_until = ?, updated_at = ? WHERE id = ?`, *p.MutedUntil, now, id); err != nil {
			s.writeMu.Unlock()
			return nil, false, err
		}
	}

	if err := tx.Commit(); err != nil {
		s.writeMu.Unlock()
		return nil, false, err
	}
	s.writeMu.Unlock()

	node, err := s.GetNode(id)
	return node, configChanged, err
}

// ---------- 探测任务 ----------

func normalizeProbeIPFamily(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "ipv4":
		return "ipv4"
	case "ipv6":
		return "ipv6"
	default:
		return "auto"
	}
}

func cloneProbeTask(p protocol.ProbeTask) protocol.ProbeTask {
	if p.Selector.Groups != nil {
		groups := make([]string, len(p.Selector.Groups))
		copy(groups, p.Selector.Groups)
		p.Selector.Groups = groups
	} else {
		p.Selector.Groups = []string{}
	}
	if p.Selector.Tags != nil {
		tags := make([]string, len(p.Selector.Tags))
		copy(tags, p.Selector.Tags)
		p.Selector.Tags = tags
	} else {
		p.Selector.Tags = []string{}
	}
	return p
}

func cloneProbeTasks(src []protocol.ProbeTask) []protocol.ProbeTask {
	out := make([]protocol.ProbeTask, len(src))
	for i, p := range src {
		out[i] = cloneProbeTask(p)
	}
	return out
}

func (s *Store) invalidateProbesCache() {
	s.probesMu.Lock()
	s.probesCacheGen++
	s.probesLoaded = false
	s.probesCache = nil
	s.probesByID = nil
	s.probesMu.Unlock()
}

func (s *Store) ListProbes() ([]protocol.ProbeTask, error) {
	s.probesMu.RLock()
	if s.probesLoaded {
		cp := cloneProbeTasks(s.probesCache)
		s.probesMu.RUnlock()
		return cp, nil
	}
	gen := s.probesCacheGen
	s.probesMu.RUnlock()

	s.listProbesQueries.Add(1)
	rows, err := s.db.Query(`
		SELECT id, name, kind, target, ip_family, interval_sec, timeout_ms, selector_json, enabled, created_at
		FROM probe_tasks ORDER BY created_at DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []protocol.ProbeTask{}
	for rows.Next() {
		var p protocol.ProbeTask
		var selJSON string
		var enabled int
		if err := rows.Scan(&p.ID, &p.Name, &p.Kind, &p.Target, &p.IPFamily, &p.IntervalSec, &p.TimeoutMs, &selJSON, &enabled, &p.CreatedAt); err != nil {
			return nil, err
		}
		p.IPFamily = normalizeProbeIPFamily(p.IPFamily)
		_ = json.Unmarshal([]byte(selJSON), &p.Selector)
		if p.Selector.Groups == nil {
			p.Selector.Groups = []string{}
		}
		if p.Selector.Tags == nil {
			p.Selector.Tags = []string{}
		}
		p.Enabled = enabled == 1
		out = append(out, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	s.probesMu.Lock()
	if s.probesCacheGen == gen {
		cached := cloneProbeTasks(out)
		byID := make(map[string]protocol.ProbeTask, len(cached))
		for _, p := range cached {
			byID[p.ID] = p
		}
		s.probesCache = cached
		s.probesByID = byID
		s.probesLoaded = true
	}
	s.probesMu.Unlock()
	return out, nil
}

func (s *Store) CreateProbe(p protocol.ProbeTask) error {
	now := time.Now().Unix()
	if p.CreatedAt == 0 {
		p.CreatedAt = now
	}
	p.IPFamily = normalizeProbeIPFamily(p.IPFamily)
	if p.IntervalSec <= 0 {
		p.IntervalSec = 60
	}
	if p.TimeoutMs <= 0 {
		p.TimeoutMs = 3000
	}
	if p.Selector.Groups == nil {
		p.Selector.Groups = []string{}
	}
	if p.Selector.Tags == nil {
		p.Selector.Tags = []string{}
	}
	selJSON, _ := json.Marshal(p.Selector)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(`
		INSERT INTO probe_tasks(id, name, kind, target, ip_family, interval_sec, timeout_ms, selector_json, enabled, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, p.ID, p.Name, p.Kind, p.Target, p.IPFamily, p.IntervalSec, p.TimeoutMs, string(selJSON), boolInt(p.Enabled), p.CreatedAt, now)
	if err == nil {
		s.invalidateProbesCache()
	}
	return err
}

func (s *Store) GetProbe(id string) (*protocol.ProbeTask, error) {
	s.probesMu.RLock()
	if s.probesLoaded {
		p, ok := s.probesByID[id]
		if !ok {
			s.probesMu.RUnlock()
			return nil, nil
		}
		cp := cloneProbeTask(p)
		s.probesMu.RUnlock()
		return &cp, nil
	}
	s.probesMu.RUnlock()

	probes, err := s.ListProbes()
	if err != nil {
		return nil, err
	}
	for i := range probes {
		if probes[i].ID == id {
			cp := cloneProbeTask(probes[i])
			return &cp, nil
		}
	}
	return nil, nil
}

func (s *Store) UpdateProbe(p protocol.ProbeTask) (bool, error) {
	p.IPFamily = normalizeProbeIPFamily(p.IPFamily)
	if p.IntervalSec <= 0 {
		p.IntervalSec = 60
	}
	if p.TimeoutMs <= 0 {
		p.TimeoutMs = 3000
	}
	if p.Selector.Groups == nil {
		p.Selector.Groups = []string{}
	}
	if p.Selector.Tags == nil {
		p.Selector.Tags = []string{}
	}
	selJSON, _ := json.Marshal(p.Selector)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.db.Exec(`
		UPDATE probe_tasks
		SET name = ?, kind = ?, target = ?, ip_family = ?, interval_sec = ?, timeout_ms = ?, selector_json = ?, enabled = ?, updated_at = ?
		WHERE id = ?
	`, p.Name, p.Kind, p.Target, p.IPFamily, p.IntervalSec, p.TimeoutMs, string(selJSON), boolInt(p.Enabled), time.Now().Unix(), p.ID)
	if err != nil {
		return false, err
	}
	s.invalidateProbesCache()
	aff, _ := res.RowsAffected()
	return aff > 0, nil
}

func (s *Store) SetProbeEnabled(id string, enabled bool) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(`UPDATE probe_tasks SET enabled = ?, updated_at = ? WHERE id = ?`, boolInt(enabled), time.Now().Unix(), id)
	if err == nil {
		s.invalidateProbesCache()
	}
	return err
}

func (s *Store) DeleteProbe(id string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(`DELETE FROM probe_tasks WHERE id = ?`, id)
	if err == nil {
		s.invalidateProbesCache()
	}
	return err
}

// ---------- 告警规则、渠道与事件 ----------

func cloneAlertRules(src []protocol.AlertRule) []protocol.AlertRule {
	out := make([]protocol.AlertRule, len(src))
	for i, r := range src {
		if r.Selector.Groups != nil {
			groups := make([]string, len(r.Selector.Groups))
			copy(groups, r.Selector.Groups)
			r.Selector.Groups = groups
		} else {
			r.Selector.Groups = []string{}
		}
		if r.Selector.Tags != nil {
			tags := make([]string, len(r.Selector.Tags))
			copy(tags, r.Selector.Tags)
			r.Selector.Tags = tags
		} else {
			r.Selector.Tags = []string{}
		}
		if r.ChannelIDs != nil {
			ch := make([]string, len(r.ChannelIDs))
			copy(ch, r.ChannelIDs)
			r.ChannelIDs = ch
		} else {
			r.ChannelIDs = []string{}
		}
		out[i] = r
	}
	return out
}

func (s *Store) invalidateAlertRulesCache() {
	s.alertRulesMu.Lock()
	s.alertRulesCacheGen++
	s.alertRulesLoaded = false
	s.alertRulesCache = nil
	s.alertRulesMu.Unlock()
}

func (s *Store) ListAlertRules() ([]protocol.AlertRule, error) {
	s.alertRulesMu.RLock()
	if s.alertRulesLoaded {
		cp := cloneAlertRules(s.alertRulesCache)
		s.alertRulesMu.RUnlock()
		return cp, nil
	}
	gen := s.alertRulesCacheGen
	s.alertRulesMu.RUnlock()

	s.listAlertRulesQueries.Add(1)
	rows, err := s.db.Query(`
		SELECT id, name, metric, operator, threshold, duration_sec, selector_json, channel_ids_json, probe_task_id, notify_recovery, enabled
		FROM alert_rules ORDER BY created_at ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []protocol.AlertRule{}
	for rows.Next() {
		var r protocol.AlertRule
		var selJSON, chJSON string
		var notifyRec, enabled int
		if err := rows.Scan(&r.ID, &r.Name, &r.Metric, &r.Operator, &r.Threshold, &r.DurationSec, &selJSON, &chJSON, &r.ProbeTaskID, &notifyRec, &enabled); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(selJSON), &r.Selector)
		_ = json.Unmarshal([]byte(chJSON), &r.ChannelIDs)
		if r.Selector.Groups == nil {
			r.Selector.Groups = []string{}
		}
		if r.Selector.Tags == nil {
			r.Selector.Tags = []string{}
		}
		if r.ChannelIDs == nil {
			r.ChannelIDs = []string{}
		}
		r.NotifyRecovery = notifyRec == 1
		r.Enabled = enabled == 1
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	s.alertRulesMu.Lock()
	if s.alertRulesCacheGen == gen {
		s.alertRulesCache = cloneAlertRules(out)
		s.alertRulesLoaded = true
	}
	s.alertRulesMu.Unlock()
	return out, nil
}

func (s *Store) CreateAlertRule(r protocol.AlertRule) error {
	now := time.Now().Unix()
	if r.ID == "" {
		r.ID = "rule-" + RandomHex(5)
	}
	if r.Operator == "" {
		r.Operator = "gte"
	}
	if r.DurationSec < 0 {
		r.DurationSec = 0
	}
	if r.Selector.Groups == nil {
		r.Selector.Groups = []string{}
	}
	if r.Selector.Tags == nil {
		r.Selector.Tags = []string{}
	}
	if r.ChannelIDs == nil {
		r.ChannelIDs = []string{}
	}
	selJSON, _ := json.Marshal(r.Selector)
	chJSON, _ := json.Marshal(r.ChannelIDs)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(
		`INSERT INTO alert_rules(id, name, metric, operator, threshold, duration_sec, selector_json, channel_ids_json, probe_task_id, notify_recovery, enabled, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		r.ID, r.Name, r.Metric, r.Operator, r.Threshold, r.DurationSec, string(selJSON), string(chJSON), strings.TrimSpace(r.ProbeTaskID), boolInt(r.NotifyRecovery), boolInt(r.Enabled), now, now,
	)
	if err == nil {
		s.invalidateAlertRulesCache()
	}
	return err
}

func (s *Store) UpdateAlertRule(r protocol.AlertRule) (bool, error) {
	if r.Operator == "" {
		r.Operator = "gte"
	}
	if r.DurationSec < 0 {
		r.DurationSec = 0
	}
	if r.Selector.Groups == nil {
		r.Selector.Groups = []string{}
	}
	if r.Selector.Tags == nil {
		r.Selector.Tags = []string{}
	}
	if r.ChannelIDs == nil {
		r.ChannelIDs = []string{}
	}
	selJSON, _ := json.Marshal(r.Selector)
	chJSON, _ := json.Marshal(r.ChannelIDs)

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	res, err := s.db.Exec(`
		UPDATE alert_rules
		SET name = ?, metric = ?, operator = ?, threshold = ?, duration_sec = ?,
		    selector_json = ?, channel_ids_json = ?, probe_task_id = ?, notify_recovery = ?, enabled = ?, updated_at = ?
		WHERE id = ?
	`, r.Name, r.Metric, r.Operator, r.Threshold, r.DurationSec,
		string(selJSON), string(chJSON), strings.TrimSpace(r.ProbeTaskID), boolInt(r.NotifyRecovery), boolInt(r.Enabled), time.Now().Unix(), r.ID)
	if err != nil {
		return false, err
	}
	s.invalidateAlertRulesCache()
	aff, _ := res.RowsAffected()
	return aff > 0, nil
}

// BatchUpsertDeclarative upserts normalized probe tasks and alert rules in a single
// write transaction using ON CONFLICT(id) DO UPDATE (preserving created_at on existing rows),
// invalidating probesCache at most once after commit when at least one probe is upserted.
func (s *Store) BatchUpsertDeclarative(probes []protocol.ProbeTask, rules []protocol.AlertRule) (int, int, error) {
	if len(probes) == 0 && len(rules) == 0 {
		return 0, 0, nil
	}
	now := time.Now().Unix()

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return 0, 0, err
	}
	defer func() { _ = tx.Rollback() }()

	probesUpserted := 0
	if len(probes) > 0 {
		stmt, err := tx.Prepare(`
			INSERT INTO probe_tasks(id, name, kind, target, ip_family, interval_sec, timeout_ms, selector_json, enabled, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				name = excluded.name,
				kind = excluded.kind,
				target = excluded.target,
				ip_family = excluded.ip_family,
				interval_sec = excluded.interval_sec,
				timeout_ms = excluded.timeout_ms,
				selector_json = excluded.selector_json,
				enabled = excluded.enabled,
				updated_at = excluded.updated_at
		`)
		if err != nil {
			return 0, 0, err
		}
		for _, p := range probes {
			if p.ID == "" {
				p.ID = "probe-" + RandomHex(5)
			}
			if p.CreatedAt == 0 {
				p.CreatedAt = now
			}
			p.IPFamily = normalizeProbeIPFamily(p.IPFamily)
			if p.IntervalSec <= 0 {
				p.IntervalSec = 60
			}
			if p.TimeoutMs <= 0 {
				p.TimeoutMs = 3000
			}
			if p.Selector.Groups == nil {
				p.Selector.Groups = []string{}
			}
			if p.Selector.Tags == nil {
				p.Selector.Tags = []string{}
			}
			selJSON, _ := json.Marshal(p.Selector)
			if _, err := stmt.Exec(
				p.ID, p.Name, p.Kind, p.Target, p.IPFamily, p.IntervalSec, p.TimeoutMs,
				string(selJSON), boolInt(p.Enabled), p.CreatedAt, now,
			); err != nil {
				_ = stmt.Close()
				return 0, 0, err
			}
			probesUpserted++
		}
		_ = stmt.Close()
	}

	rulesUpserted := 0
	if len(rules) > 0 {
		stmt, err := tx.Prepare(`
			INSERT INTO alert_rules(id, name, metric, operator, threshold, duration_sec, selector_json, channel_ids_json, probe_task_id, notify_recovery, enabled, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				name = excluded.name,
				metric = excluded.metric,
				operator = excluded.operator,
				threshold = excluded.threshold,
				duration_sec = excluded.duration_sec,
				selector_json = excluded.selector_json,
				channel_ids_json = excluded.channel_ids_json,
				probe_task_id = excluded.probe_task_id,
				notify_recovery = excluded.notify_recovery,
				enabled = excluded.enabled,
				updated_at = excluded.updated_at
		`)
		if err != nil {
			return 0, 0, err
		}
		for _, r := range rules {
			if r.ID == "" {
				r.ID = "rule-" + RandomHex(5)
			}
			if r.Operator == "" {
				r.Operator = "gte"
			}
			if r.DurationSec < 0 {
				r.DurationSec = 0
			}
			if r.Selector.Groups == nil {
				r.Selector.Groups = []string{}
			}
			if r.Selector.Tags == nil {
				r.Selector.Tags = []string{}
			}
			if r.ChannelIDs == nil {
				r.ChannelIDs = []string{}
			}
			selJSON, _ := json.Marshal(r.Selector)
			chJSON, _ := json.Marshal(r.ChannelIDs)
			if _, err := stmt.Exec(
				r.ID, r.Name, r.Metric, r.Operator, r.Threshold, r.DurationSec,
				string(selJSON), string(chJSON), strings.TrimSpace(r.ProbeTaskID),
				boolInt(r.NotifyRecovery), boolInt(r.Enabled), now, now,
			); err != nil {
				_ = stmt.Close()
				return 0, 0, err
			}
			rulesUpserted++
		}
		_ = stmt.Close()
	}

	if err := tx.Commit(); err != nil {
		return 0, 0, err
	}
	if probesUpserted > 0 {
		s.invalidateProbesCache()
	}
	if rulesUpserted > 0 {
		s.invalidateAlertRulesCache()
	}
	return probesUpserted, rulesUpserted, nil
}

func (s *Store) SetAlertRuleEnabled(id string, enabled bool) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(`UPDATE alert_rules SET enabled = ?, updated_at = ? WHERE id = ?`, boolInt(enabled), time.Now().Unix(), id)
	if err == nil {
		s.invalidateAlertRulesCache()
	}
	return err
}

func (s *Store) DeleteAlertRule(id string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(`DELETE FROM alert_rules WHERE id = ?`, id)
	if err == nil {
		s.invalidateAlertRulesCache()
	}
	return err
}

func DeriveChannelHint(kind string, cfg protocol.ChannelConfig) string {
	switch kind {
	case "telegram":
		if cfg.ChatID != "" {
			return "chat:" + cfg.ChatID
		}
		return "telegram-bot"
	case "email":
		if cfg.ToAddr != "" {
			return cfg.ToAddr
		}
		return cfg.SMTPHost
	default: // webhook & 国内推送模板 (bark / feishu / dingtalk / wecom / serverchan)
		raw := strings.TrimSpace(cfg.WebhookURL)
		if u, err := url.Parse(raw); err == nil && u.Host != "" {
			return u.Scheme + "://" + u.Host + "/..."
		}
		if len(raw) > 8 {
			return raw[:4] + "****" + raw[len(raw)-4:]
		}
		if raw != "" {
			return "****"
		}
		return kind
	}
}

func (s *Store) ListChannels() ([]protocol.NotificationChannel, error) {
	rows, err := s.db.Query(`SELECT id, name, kind, target_hint, enabled FROM notification_channels ORDER BY created_at ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []protocol.NotificationChannel{}
	for rows.Next() {
		var c protocol.NotificationChannel
		var enabled int
		if err := rows.Scan(&c.ID, &c.Name, &c.Kind, &c.TargetHint, &enabled); err != nil {
			return nil, err
		}
		c.Enabled = enabled == 1
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Store) ListChannelsWithConfig() ([]ChannelRecord, error) {
	rows, err := s.db.Query(`SELECT id, name, kind, target_hint, config_json, enabled FROM notification_channels ORDER BY created_at ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ChannelRecord{}
	for rows.Next() {
		var rec ChannelRecord
		var cfgJSON string
		var enabled int
		if err := rows.Scan(&rec.ID, &rec.Name, &rec.Kind, &rec.TargetHint, &cfgJSON, &enabled); err != nil {
			return nil, err
		}
		var rawCfg protocol.ChannelConfig
		_ = json.Unmarshal([]byte(cfgJSON), &rawCfg)
		decCfg, err := s.decryptChannelConfig(rawCfg)
		if err != nil {
			return nil, fmt.Errorf("decrypt channel %s config: %w", rec.ID, err)
		}
		rec.Config = decCfg
		rec.Enabled = enabled == 1
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *Store) GetChannelWithConfig(id string) (*ChannelRecord, error) {
	var rec ChannelRecord
	var cfgJSON string
	var enabled int
	err := s.db.QueryRow(
		`SELECT id, name, kind, target_hint, config_json, enabled FROM notification_channels WHERE id = ?`,
		id,
	).Scan(&rec.ID, &rec.Name, &rec.Kind, &rec.TargetHint, &cfgJSON, &enabled)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var rawCfg protocol.ChannelConfig
	_ = json.Unmarshal([]byte(cfgJSON), &rawCfg)
	decCfg, err := s.decryptChannelConfig(rawCfg)
	if err != nil {
		return nil, fmt.Errorf("decrypt channel %s config: %w", rec.ID, err)
	}
	rec.Config = decCfg
	rec.Enabled = enabled == 1
	return &rec, nil
}

// OnChannelsChanged registers a callback invoked after CreateChannel, UpdateChannel,
// SetChannelEnabled, or DeleteChannel succeeds. removed is true when the channel
// was deleted or disabled. Returns an unsubscribe function.
func (s *Store) OnChannelsChanged(fn func(channelID string, removed bool)) func() {
	if fn == nil {
		return func() {}
	}
	s.channelChangeMu.Lock()
	s.channelChangeNextID++
	id := s.channelChangeNextID
	if s.channelChangeListeners == nil {
		s.channelChangeListeners = make(map[uint64]func(channelID string, removed bool))
	}
	s.channelChangeListeners[id] = fn
	s.channelChangeMu.Unlock()

	return func() {
		s.channelChangeMu.Lock()
		delete(s.channelChangeListeners, id)
		s.channelChangeMu.Unlock()
	}
}

func (s *Store) notifyChannelsChanged(channelID string, removed bool) {
	s.channelChangeMu.RLock()
	listeners := make([]func(string, bool), 0, len(s.channelChangeListeners))
	for _, fn := range s.channelChangeListeners {
		listeners = append(listeners, fn)
	}
	s.channelChangeMu.RUnlock()
	for _, fn := range listeners {
		fn(channelID, removed)
	}
}

func (s *Store) CreateChannel(name, kind string, cfg protocol.ChannelConfig) (protocol.NotificationChannel, error) {
	id := "ch-" + RandomHex(5)
	hint := DeriveChannelHint(kind, cfg)
	encCfg, err := s.encryptChannelConfig(cfg)
	if err != nil {
		return protocol.NotificationChannel{}, err
	}
	cfgRaw, _ := json.Marshal(encCfg)
	now := time.Now().Unix()

	s.writeMu.Lock()
	_, err = s.db.Exec(
		`INSERT INTO notification_channels(id, name, kind, target_hint, config_json, enabled, created_at)
		 VALUES (?, ?, ?, ?, ?, 1, ?)`,
		id, name, kind, hint, string(cfgRaw), now,
	)
	s.writeMu.Unlock()
	if err != nil {
		return protocol.NotificationChannel{}, err
	}
	s.notifyChannelsChanged(id, false)
	return protocol.NotificationChannel{
		ID:         id,
		Name:       name,
		Kind:       kind,
		TargetHint: hint,
		Enabled:    true,
	}, nil
}

// UpdateChannel updates an existing notification channel. Blank secret fields preserve existing stored secrets.
func (s *Store) UpdateChannel(id, name, kind string, enabled *bool, cfg protocol.ChannelConfig) (*protocol.NotificationChannel, error) {
	existing, err := s.GetChannelWithConfig(id)
	if err != nil {
		return nil, err
	}
	if existing == nil {
		return nil, nil
	}

	if strings.TrimSpace(name) == "" {
		name = existing.Name
	}
	if strings.TrimSpace(kind) == "" {
		kind = existing.Kind
	}
	en := existing.Enabled
	if enabled != nil {
		en = *enabled
	}

	merged := cfg
	if strings.TrimSpace(merged.WebhookSecret) == "" {
		merged.WebhookSecret = existing.Config.WebhookSecret
	}
	if strings.TrimSpace(merged.BotToken) == "" {
		merged.BotToken = existing.Config.BotToken
	}
	if strings.TrimSpace(merged.SMTPPass) == "" {
		merged.SMTPPass = existing.Config.SMTPPass
	}

	hint := DeriveChannelHint(kind, merged)
	encCfg, err := s.encryptChannelConfig(merged)
	if err != nil {
		return nil, err
	}
	cfgRaw, _ := json.Marshal(encCfg)

	s.writeMu.Lock()
	_, err = s.db.Exec(
		`UPDATE notification_channels SET name = ?, kind = ?, target_hint = ?, config_json = ?, enabled = ? WHERE id = ?`,
		name, kind, hint, string(cfgRaw), boolInt(en), id,
	)
	s.writeMu.Unlock()
	if err != nil {
		return nil, err
	}
	s.notifyChannelsChanged(id, !en)
	return &protocol.NotificationChannel{
		ID:         id,
		Name:       name,
		Kind:       kind,
		TargetHint: hint,
		Enabled:    en,
	}, nil
}

func (s *Store) SetChannelEnabled(id string, enabled bool) error {
	s.writeMu.Lock()
	_, err := s.db.Exec(`UPDATE notification_channels SET enabled = ? WHERE id = ?`, boolInt(enabled), id)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	s.notifyChannelsChanged(id, !enabled)
	return nil
}

func (s *Store) DeleteChannel(id string) error {
	s.writeMu.Lock()
	_, err := s.db.Exec(`DELETE FROM notification_channels WHERE id = ?`, id)
	s.writeMu.Unlock()
	if err != nil {
		return err
	}
	s.notifyChannelsChanged(id, true)
	return nil
}

func (s *Store) ListAlertEvents(limit int) ([]protocol.AlertEvent, error) {
	if limit <= 0 {
		limit = 50
	}
	if limit > maxAlertEventQueryLimit {
		limit = maxAlertEventQueryLimit
	}
	s.listAlertEventsQueries.Add(1)
	rows, err := s.db.Query(`
		SELECT id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at
		FROM alert_events ORDER BY started_at DESC LIMIT ?
	`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []protocol.AlertEvent{}
	for rows.Next() {
		var e protocol.AlertEvent
		if err := rows.Scan(&e.ID, &e.RuleID, &e.RuleName, &e.NodeID, &e.NodeName, &e.Status, &e.Value, &e.Message, &e.StartedAt, &e.ResolvedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *Store) ListAlertEventsByNode(nodeID string, limit int) ([]protocol.AlertEvent, error) {
	if limit <= 0 {
		limit = 50
	}
	if limit > maxAlertEventQueryLimit {
		limit = maxAlertEventQueryLimit
	}
	rows, err := s.db.Query(`
		SELECT id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at
		FROM alert_events WHERE node_id = ? ORDER BY started_at DESC LIMIT ?
	`, nodeID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []protocol.AlertEvent{}
	for rows.Next() {
		var e protocol.AlertEvent
		if err := rows.Scan(&e.ID, &e.RuleID, &e.RuleName, &e.NodeID, &e.NodeName, &e.Status, &e.Value, &e.Message, &e.StartedAt, &e.ResolvedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *Store) ListFiringAlertEvents() ([]protocol.AlertEvent, error) {
	rows, err := s.db.Query(`
		SELECT id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at
		FROM alert_events WHERE status = 'firing' ORDER BY started_at ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []protocol.AlertEvent{}
	for rows.Next() {
		var e protocol.AlertEvent
		if err := rows.Scan(&e.ID, &e.RuleID, &e.RuleName, &e.NodeID, &e.NodeName, &e.Status, &e.Value, &e.Message, &e.StartedAt, &e.ResolvedAt); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *Store) CountFiringAlertEvents() (int, error) {
	var count int
	err := s.db.QueryRow(`SELECT COUNT(*) FROM alert_events WHERE status = 'firing'`).Scan(&count)
	return count, err
}

func (s *Store) CreateAlertEvent(ev protocol.AlertEvent) error {
	s.writeMu.Lock()
	_, err := s.db.Exec(`
		INSERT INTO alert_events(id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, ev.ID, ev.RuleID, ev.RuleName, ev.NodeID, ev.NodeName, ev.Status, ev.Value, ev.Message, ev.StartedAt, ev.ResolvedAt)
	s.writeMu.Unlock()
	if err == nil {
		s.notifyAlertEventsChanged()
	}
	return err
}

func (s *Store) ResolveAlertEvent(id string) error {
	s.writeMu.Lock()
	_, err := s.db.Exec(
		`UPDATE alert_events SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'firing'`,
		time.Now().Unix(), id,
	)
	s.writeMu.Unlock()
	if err == nil {
		s.notifyAlertEventsChanged()
	}
	return err
}

// BatchPersistAlertEvents inserts newly firing alert events and resolves recovered event IDs
// inside a single SQLite transaction under one writeMu acquisition.
func (s *Store) BatchPersistAlertEvents(created []protocol.AlertEvent, resolvedIDs []string, resolvedAt int64) error {
	if len(created) == 0 && len(resolvedIDs) == 0 {
		return nil
	}
	if resolvedAt <= 0 {
		resolvedAt = time.Now().Unix()
	}

	s.writeMu.Lock()
	err := func() error {
		defer s.writeMu.Unlock()

		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()

		if len(created) > 0 {
			stmt, err := tx.Prepare(`
				INSERT INTO alert_events(id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`)
			if err != nil {
				return err
			}
			for _, ev := range created {
				if _, err := stmt.Exec(ev.ID, ev.RuleID, ev.RuleName, ev.NodeID, ev.NodeName, ev.Status, ev.Value, ev.Message, ev.StartedAt, ev.ResolvedAt); err != nil {
					_ = stmt.Close()
					return err
				}
			}
			_ = stmt.Close()
		}

		if len(resolvedIDs) > 0 {
			stmt, err := tx.Prepare(`UPDATE alert_events SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'firing'`)
			if err != nil {
				return err
			}
			for _, id := range resolvedIDs {
				if _, err := stmt.Exec(resolvedAt, id); err != nil {
					_ = stmt.Close()
					return err
				}
			}
			_ = stmt.Close()
		}

		return tx.Commit()
	}()
	if err == nil {
		s.notifyAlertEventsChanged()
	}
	return err
}

// ---------- 操作审计 ----------

func (s *Store) AppendAudit(actor, action, targetType, targetID, summary string) (protocol.AuditLogItem, error) {
	now := time.Now().Unix()
	s.writeMu.Lock()
	res, err := s.db.Exec(
		`INSERT INTO audit_logs(actor, action, target_type, target_id, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
		actor, action, targetType, targetID, summary, now,
	)
	s.writeMu.Unlock()
	if err != nil {
		return protocol.AuditLogItem{}, err
	}
	id, _ := res.LastInsertId()
	return protocol.AuditLogItem{
		ID:         id,
		Actor:      actor,
		Action:     action,
		TargetType: targetType,
		TargetID:   targetID,
		Summary:    summary,
		CreatedAt:  now,
	}, nil
}

func (s *Store) ListAuditLogs(limit int) ([]protocol.AuditLogItem, error) {
	if limit <= 0 {
		limit = 100
	}
	rows, err := s.db.Query(`
		SELECT id, actor, action, target_type, target_id, summary, created_at
		FROM audit_logs ORDER BY id DESC LIMIT ?
	`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []protocol.AuditLogItem{}
	for rows.Next() {
		var a protocol.AuditLogItem
		if err := rows.Scan(&a.ID, &a.Actor, &a.Action, &a.TargetType, &a.TargetID, &a.Summary, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *Store) ListAuditLogsByTarget(targetID, nodeName string, limit int) ([]protocol.AuditLogItem, error) {
	_ = nodeName
	if limit <= 0 {
		limit = 50
	}
	if limit > maxAuditLogQueryLimit {
		limit = maxAuditLogQueryLimit
	}
	rows, err := s.db.Query(`
		SELECT id, actor, action, target_type, target_id, summary, created_at
		FROM audit_logs
		WHERE target_type = 'node' AND target_id = ?
		ORDER BY id DESC LIMIT ?
	`, targetID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []protocol.AuditLogItem{}
	for rows.Next() {
		var a protocol.AuditLogItem
		if err := rows.Scan(&a.ID, &a.Actor, &a.Action, &a.TargetType, &a.TargetID, &a.Summary, &a.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

type AuditLogFilter struct {
	Limit    int
	BeforeID int64
	Actor    string
	Action   string
	FromTS   int64
	ToTS     int64
}

func asciiToLower(s string) string {
	b := []byte(s)
	for i, c := range b {
		if c >= 'A' && c <= 'Z' {
			b[i] = c + ('a' - 'A')
		}
	}
	return string(b)
}

// nocasePrefixRange returns [lower, upper) bounds for an indexed SQLite
// COLLATE NOCASE prefix scan (col COLLATE NOCASE >= lower AND col COLLATE NOCASE < upper).
// If no exclusive upper bound exists (empty prefix or all utf8.MaxRune), hasUpper is false.
func nocasePrefixRange(prefix string) (lower, upper string, hasUpper bool) {
	lower = asciiToLower(prefix)
	if lower == "" {
		return "", "", false
	}
	for end := len(lower); end > 0; {
		r, size := utf8.DecodeLastRuneInString(lower[:end])
		end -= size
		if r == utf8.MaxRune {
			continue
		}
		var next rune
		switch {
		case r == '@':
			// Under SQLite COLLATE NOCASE, 'A'..'Z' (0x41..0x5A) fold to 'a'..'z' (0x61..0x7A),
			// so the byte immediately following '@' (0x40) in collation order is '[' (0x5B).
			next = '['
		case r == 0xD7FF:
			// Skip UTF-16 surrogate code points (0xD800..0xDFFF).
			next = 0xE000
		default:
			next = r + 1
		}
		return lower, lower[:end] + string(next), true
	}
	return lower, "", false
}

func buildAuditLogsQuery(f AuditLogFilter) (string, []any, int) {
	limit := f.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 500 {
		limit = 500
	}

	var conds []string
	var args []any
	if f.BeforeID > 0 {
		conds = append(conds, "id < ?")
		args = append(args, f.BeforeID)
	}
	if actor := strings.TrimSpace(f.Actor); actor != "" {
		lower, upper, hasUpper := nocasePrefixRange(actor)
		if hasUpper {
			conds = append(conds, "actor COLLATE NOCASE >= ? AND actor COLLATE NOCASE < ?")
			args = append(args, lower, upper)
		} else {
			conds = append(conds, "actor COLLATE NOCASE >= ?")
			args = append(args, lower)
		}
	}
	hasExactAction := false
	if action := strings.TrimSpace(f.Action); action != "" {
		if strings.Contains(action, ".") {
			hasExactAction = true
			conds = append(conds, "action COLLATE NOCASE = ?")
			args = append(args, action)
		} else {
			lower, upper, hasUpper := nocasePrefixRange(action)
			if hasUpper {
				conds = append(conds, "action COLLATE NOCASE >= ? AND action COLLATE NOCASE < ?")
				args = append(args, lower, upper)
			} else {
				conds = append(conds, "action COLLATE NOCASE >= ?")
				args = append(args, lower)
			}
		}
	}
	if f.FromTS > 0 {
		conds = append(conds, "created_at >= ?")
		args = append(args, f.FromTS)
	}
	if f.ToTS > 0 {
		conds = append(conds, "created_at <= ?")
		args = append(args, f.ToTS)
	}

	query := `SELECT id, actor, action, target_type, target_id, summary, created_at FROM audit_logs`
	if len(conds) > 0 {
		query += " WHERE " + strings.Join(conds, " AND ")
	}
	if (f.FromTS > 0 || f.ToTS > 0) && !hasExactAction {
		query += " ORDER BY created_at DESC, id DESC LIMIT ?"
	} else {
		query += " ORDER BY id DESC LIMIT ?"
	}
	args = append(args, limit+1)
	return query, args, limit
}

func (s *Store) QueryAuditLogs(f AuditLogFilter) (protocol.AuditLogPage, error) {
	query, args, limit := buildAuditLogsQuery(f)

	rows, err := s.db.Query(query, args...)
	if err != nil {
		return protocol.AuditLogPage{}, err
	}
	defer rows.Close()

	items := []protocol.AuditLogItem{}
	for rows.Next() {
		var a protocol.AuditLogItem
		if err := rows.Scan(&a.ID, &a.Actor, &a.Action, &a.TargetType, &a.TargetID, &a.Summary, &a.CreatedAt); err != nil {
			return protocol.AuditLogPage{}, err
		}
		items = append(items, a)
	}
	if err := rows.Err(); err != nil {
		return protocol.AuditLogPage{}, err
	}

	hasMore := false
	var nextCursor int64
	if len(items) > limit {
		hasMore = true
		items = items[:limit]
		nextCursor = items[len(items)-1].ID
	}
	return protocol.AuditLogPage{
		Items:      items,
		NextCursor: nextCursor,
		HasMore:    hasMore,
	}, nil
}

// PruneAuditLogs deletes audit_logs rows older than maxAge and trims excess
// rows beyond maxRows (keeping the most recent rows by id). Non-positive
// maxAge or maxRows values are treated as no-ops for their respective bounds.
// Deletions run in small batches acquiring writeMu per batch so concurrent
// writers are not stalled.
func (s *Store) PruneAuditLogs(maxAge time.Duration, maxRows int) (int64, error) {
	var totalDeleted int64

	if maxAge > 0 {
		cutoff := time.Now().Add(-maxAge).Unix()
		for !s.isStopping() {
			s.writeMu.Lock()
			res, err := s.db.Exec(`
				DELETE FROM audit_logs
				WHERE id IN (
					SELECT id FROM audit_logs
					WHERE created_at < ?
					ORDER BY created_at ASC, id ASC
					LIMIT ?
				)
			`, cutoff, auditLogPruneBatchSize)
			s.writeMu.Unlock()
			if err != nil {
				return totalDeleted, err
			}
			n, _ := res.RowsAffected()
			totalDeleted += n
			if n < auditLogPruneBatchSize {
				break
			}
		}
	}

	if maxRows > 0 && !s.isStopping() {
		s.writeMu.Lock()
		var cutoffID int64
		err := s.db.QueryRow(`SELECT id FROM audit_logs ORDER BY id DESC LIMIT 1 OFFSET ?`, maxRows).Scan(&cutoffID)
		s.writeMu.Unlock()
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return totalDeleted, nil
			}
			return totalDeleted, err
		}
		for !s.isStopping() {
			s.writeMu.Lock()
			res, err := s.db.Exec(`
				DELETE FROM audit_logs
				WHERE id IN (
					SELECT id FROM audit_logs
					WHERE id <= ?
					ORDER BY id ASC
					LIMIT ?
				)
			`, cutoffID, auditLogPruneBatchSize)
			s.writeMu.Unlock()
			if err != nil {
				return totalDeleted, err
			}
			n, _ := res.RowsAffected()
			totalDeleted += n
			if n < auditLogPruneBatchSize {
				break
			}
		}
	}

	return totalDeleted, nil
}

// PruneAlertEvents deletes resolved alert_events older than maxAge and trims
// excess resolved rows beyond maxRows (keeping the most recent resolved rows).
// Active/firing alert events (status = 'firing') are always preserved.
// Non-positive maxAge or maxRows values are treated as no-ops for their
// respective bounds. Deletions run in small batches acquiring writeMu per batch
// so concurrent writers are not stalled.
func (s *Store) PruneAlertEvents(maxAge time.Duration, maxRows int) (int64, error) {
	var totalDeleted int64
	defer func() {
		if totalDeleted > 0 {
			s.notifyAlertEventsChanged()
		}
	}()

	if maxAge > 0 {
		cutoff := time.Now().Add(-maxAge).Unix()
		for !s.isStopping() {
			s.writeMu.Lock()
			res, err := s.db.Exec(`
				DELETE FROM alert_events
				WHERE id IN (
					SELECT id FROM alert_events
					WHERE status = 'resolved'
					  AND started_at < ?
					  AND (resolved_at = 0 OR resolved_at < ?)
					ORDER BY started_at ASC
					LIMIT ?
				)
			`, cutoff, cutoff, alertEventPruneBatchSize)
			s.writeMu.Unlock()
			if err != nil {
				return totalDeleted, err
			}
			n, _ := res.RowsAffected()
			totalDeleted += n
			if n < alertEventPruneBatchSize {
				break
			}
		}
	}

	if maxRows > 0 && !s.isStopping() {
		var resolvedCount int
		if err := s.db.QueryRow(`SELECT COUNT(*) FROM alert_events WHERE status = 'resolved'`).Scan(&resolvedCount); err != nil {
			return totalDeleted, err
		}
		excess := resolvedCount - maxRows
		for excess > 0 && !s.isStopping() {
			batch := excess
			if batch > alertEventPruneBatchSize {
				batch = alertEventPruneBatchSize
			}
			s.writeMu.Lock()
			res, err := s.db.Exec(`
				DELETE FROM alert_events
				WHERE id IN (
					SELECT id FROM alert_events
					WHERE status = 'resolved'
					ORDER BY started_at ASC, id ASC
					LIMIT ?
				)
			`, batch)
			s.writeMu.Unlock()
			if err != nil {
				return totalDeleted, err
			}
			n, _ := res.RowsAffected()
			totalDeleted += n
			excess -= int(n)
			if n < int64(batch) {
				break
			}
		}
	}

	return totalDeleted, nil
}
