package ts

import (
	"database/sql"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	_ "modernc.org/sqlite"

	"beacon/internal/protocol"
)

const (
	maxBufferPoints          = 50000
	targetMetricSeriesPoints = 250
	maxMetricSeriesPoints    = 1000
	targetProbeSeriesPoints  = 250
	maxProbeSeriesPoints     = 1000

	rollup5mBucketSec        = 300
	rollup5mWindowSec        = 300 // 5 minutes (1 x 300s bucket)
	rollup1hBucketSec        = 3600
	rollup1hWindowSec        = 3 * 3600 // 3 hours (3 x 3600s buckets)
	rollupWriteNodeBatchSize = 10       // max nodes per atomic INSERT+DELETE transaction
	maxRollup5mRetries       = 3        // unlocked backfill-taint retries before in-lock fallback
	probeRollup5mWindowSec   = 3600     // 1 hour per chunk for 5m probe rollups
	probeRollup1hWindowSec   = 6 * 3600 // 6 hours per chunk for 1h probe rollups
	probeRollupGraceSec       = 60        // grace period so 5s-flushed pBuf settles before rollup
	probeMatrixRollup5mSpan   = 4 * 3600  // minimum span to use 5m rollups for probe matrix (CSV or step>=300s)
	probeMatrixRollupSpan     = 24 * 3600 // minimum span to use 1h rollups for probe matrix
	probeRollupBoundsCacheTTL = 5 * time.Second
	pruneRawMetricWinSec     = 60
	prune5mMetricWinSec      = 3600
	prune1hMetricWinSec      = 24 * 3600
	pruneProbeWinSec         = 60
	pruneVacuumPages         = 10
	pruneVacuumSteps         = 20
)

type MetricRow struct {
	NodeID      string
	TS          int64
	CPU         float64
	RAMUsed     int64
	DiskUsed    int64
	NetInBps    int64
	NetOutBps   int64
	NetTotalIn  int64
	NetTotalOut int64
	Load1       float64
	Uptime      int64
	TCPConns    int
	UDPConns    int
}

type ProbeRow struct {
	NodeID    string
	TaskID    string
	TS        int64
	LatencyMs float64
}

type NodeProbeWindowStat struct {
	AvgLatencyMs float64
	LossPct      float64
	SampleCount  int
}

type NodeTaskKey struct {
	NodeID string
	TaskID string
}

type NodeProbeSeries struct {
	AvgMs       float64
	LossPct     float64
	SampleCount int
	Points      []protocol.ProbeSeriesPoint
}

type ProbeTaskStatsOptions struct {
	NodeIDs       []string
	StepSec       int64
	IncludePoints bool
}

type ProbeTaskNodeSeries struct {
	AvgMs       float64
	P95Ms       float64
	P99Ms       float64
	JitterMs    float64
	LossPct     float64
	SampleCount int
	Points      []protocol.ProbeSeriesPoint
}

type NodeMetricsSummary struct {
	CPUAvg       float64
	RAMUsedAvg   float64
	NetInBpsAvg  float64
	NetOutBpsAvg float64
	SampleCount  int64
}

type Options struct {
	LowMemory bool
}

type rollup5mWindow struct {
	lo      int64
	hi      int64
	tainted bool
}

type probeRollupTableBounds struct {
	loadedAt time.Time
	hasRows  bool
	minTS    int64
	maxTS    int64
}

type Store struct {
	db                    *sql.DB
	dbPath                string
	lowMemory             bool
	writeMu               sync.Mutex
	mu                    sync.Mutex
	mBuf                  []MetricRow
	pBuf                  []ProbeRow
	pBufMinTS             int64 // guarded by mu; valid when len(pBuf) > 0
	pBufMaxTS             int64 // guarded by mu; valid when len(pBuf) > 0
	lastUptimeBucket      map[string]int64  // guarded by writeMu
	activeRollup5m        []*rollup5mWindow // guarded by writeMu
	onRollup5mScan        func(lo, hi int64)
	rollupBoundsMu        sync.Mutex
	rollupBounds          map[string]probeRollupTableBounds
	rollupBoundsNow       func() time.Time
	stopCh                chan struct{}
	wg                    sync.WaitGroup
	probeQueries          atomic.Int64
	probeRawQueries       atomic.Int64
	probeRollupQueries    atomic.Int64
	metricQueries         atomic.Int64
	metricsSummaryQueries atomic.Int64
}

func sqliteDSN(dbPath string, lowMemory bool) string {
	cacheKB := -8000
	if lowMemory {
		cacheKB = -2000
	}
	return fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)&_pragma=temp_store(MEMORY)&_pragma=cache_size(%d)&_pragma=auto_vacuum(INCREMENTAL)", filepath.ToSlash(dbPath), cacheKB)
}

func Open(dbPath string) (*Store, error) {
	return OpenWithOptions(dbPath, Options{})
}

func OpenWithOptions(dbPath string, opts Options) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", sqliteDSN(dbPath, opts.LowMemory))
	if err != nil {
		return nil, err
	}
	// WAL 模式下允许多个并发读连接，写事务由 writeMu 串行化，避免读写互相阻塞。
	maxConns := 4
	if opts.LowMemory {
		maxConns = 2
	}
	db.SetMaxOpenConns(maxConns)
	db.SetMaxIdleConns(maxConns)

	s := &Store{
		db:               db,
		dbPath:           dbPath,
		lowMemory:        opts.LowMemory,
		lastUptimeBucket: make(map[string]int64),
		rollupBounds:     make(map[string]probeRollupTableBounds, 2),
		rollupBoundsNow:  time.Now,
		stopCh:           make(chan struct{}),
	}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	s.startBackground()
	return s, nil
}

// LowMemory reports whether the store was opened with the low-memory preset.
func (s *Store) LowMemory() bool {
	if s == nil {
		return false
	}
	return s.lowMemory
}

// Ping checks database connectivity for readiness probes.
func (s *Store) Ping() error {
	return s.db.Ping()
}

// BufferLen returns the current total number of buffered metric and probe points awaiting flush.
func (s *Store) BufferLen() int {
	s.mu.Lock()
	n := len(s.mBuf) + len(s.pBuf)
	s.mu.Unlock()
	return n
}

// DBSizeBytes returns the total on-disk size of ts.db plus its WAL/SHM sidecar files.
func (s *Store) DBSizeBytes() int64 {
	var total int64
	for _, p := range []string{s.dbPath, s.dbPath + "-wal", s.dbPath + "-shm"} {
		if st, err := os.Stat(p); err == nil {
			total += st.Size()
		}
	}
	return total
}

func (s *Store) migrate() error {
	schema := `
CREATE TABLE IF NOT EXISTS metric_points (
  node_id        TEXT NOT NULL,
  ts             INTEGER NOT NULL,
  cpu            REAL NOT NULL,
  ram_used       INTEGER NOT NULL,
  disk_used      INTEGER NOT NULL,
  net_in_bps     INTEGER NOT NULL,
  net_out_bps    INTEGER NOT NULL,
  net_total_in   INTEGER NOT NULL,
  net_total_out  INTEGER NOT NULL,
  load1          REAL NOT NULL,
  uptime         INTEGER NOT NULL,
  tcp_conns      INTEGER NOT NULL DEFAULT 0,
  udp_conns      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (node_id, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS metric_points_5m (
  node_id        TEXT NOT NULL,
  ts             INTEGER NOT NULL,
  cpu            REAL NOT NULL,
  ram_used       INTEGER NOT NULL,
  disk_used      INTEGER NOT NULL,
  net_in_bps     INTEGER NOT NULL,
  net_out_bps    INTEGER NOT NULL,
  net_total_in   INTEGER NOT NULL,
  net_total_out  INTEGER NOT NULL,
  load1          REAL NOT NULL,
  uptime         INTEGER NOT NULL,
  tcp_conns      INTEGER NOT NULL DEFAULT 0,
  udp_conns      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (node_id, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS metric_points_1h (
  node_id        TEXT NOT NULL,
  ts             INTEGER NOT NULL,
  cpu            REAL NOT NULL,
  ram_used       INTEGER NOT NULL,
  disk_used      INTEGER NOT NULL,
  net_in_bps     INTEGER NOT NULL,
  net_out_bps    INTEGER NOT NULL,
  net_total_in   INTEGER NOT NULL,
  net_total_out  INTEGER NOT NULL,
  load1          REAL NOT NULL,
  uptime         INTEGER NOT NULL,
  tcp_conns      INTEGER NOT NULL DEFAULT 0,
  udp_conns      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (node_id, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS probe_points (
  node_id        TEXT NOT NULL,
  task_id        TEXT NOT NULL,
  ts             INTEGER NOT NULL,
  latency_ms     REAL NOT NULL,
  PRIMARY KEY (node_id, task_id, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS probe_points_5m (
  node_id        TEXT NOT NULL,
  task_id        TEXT NOT NULL,
  ts             INTEGER NOT NULL,
  total_cnt      INTEGER NOT NULL,
  ok_cnt         INTEGER NOT NULL,
  ok_sum         REAL NOT NULL,
  jitter_sum     REAL NOT NULL,
  first_ok       REAL NOT NULL,
  last_ok        REAL NOT NULL,
  hist           BLOB NOT NULL,
  PRIMARY KEY (node_id, task_id, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS probe_points_1h (
  node_id        TEXT NOT NULL,
  task_id        TEXT NOT NULL,
  ts             INTEGER NOT NULL,
  total_cnt      INTEGER NOT NULL,
  ok_cnt         INTEGER NOT NULL,
  ok_sum         REAL NOT NULL,
  jitter_sum     REAL NOT NULL,
  first_ok       REAL NOT NULL,
  last_ok        REAL NOT NULL,
  hist           BLOB NOT NULL,
  PRIMARY KEY (node_id, task_id, ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS uptime_buckets_5m (
  node_id        TEXT NOT NULL,
  bucket_ts      INTEGER NOT NULL,
  PRIMARY KEY (node_id, bucket_ts)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS metric_summary_5m (
  bucket_ts      INTEGER NOT NULL,
  node_id        TEXT NOT NULL,
  sample_count   INTEGER NOT NULL,
  cpu_sum        REAL NOT NULL,
  ram_used_sum   REAL NOT NULL,
  net_in_sum     REAL NOT NULL,
  net_out_sum    REAL NOT NULL,
  PRIMARY KEY (bucket_ts, node_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS ts_meta (
  key            TEXT PRIMARY KEY,
  value          TEXT NOT NULL
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_metric_points_ts ON metric_points(ts);
CREATE INDEX IF NOT EXISTS idx_metric_points_5m_ts ON metric_points_5m(ts);
CREATE INDEX IF NOT EXISTS idx_metric_points_1h_ts ON metric_points_1h(ts);
CREATE INDEX IF NOT EXISTS idx_probe_points_ts_latency ON probe_points(ts, latency_ms);
DROP INDEX IF EXISTS idx_probe_points_ts;
CREATE INDEX IF NOT EXISTS idx_probe_points_task_ts ON probe_points(task_id, ts);
CREATE INDEX IF NOT EXISTS idx_probe_points_5m_task_ts ON probe_points_5m(task_id, ts);
CREATE INDEX IF NOT EXISTS idx_probe_points_1h_task_ts ON probe_points_1h(task_id, ts);
CREATE INDEX IF NOT EXISTS idx_probe_points_5m_ts ON probe_points_5m(ts);
CREATE INDEX IF NOT EXISTS idx_probe_points_1h_ts ON probe_points_1h(ts);
CREATE INDEX IF NOT EXISTS idx_uptime_buckets_5m_ts ON uptime_buckets_5m(bucket_ts);
`
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if _, err := s.db.Exec(schema); err != nil {
		return err
	}
	// 兼容已有数据库：补充 TCP/UDP 连接数列（重复列错误安全忽略）
	alterStmts := []string{
		`ALTER TABLE metric_points ADD COLUMN tcp_conns INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE metric_points ADD COLUMN udp_conns INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE metric_points_5m ADD COLUMN tcp_conns INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE metric_points_5m ADD COLUMN udp_conns INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE metric_points_1h ADD COLUMN tcp_conns INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE metric_points_1h ADD COLUMN udp_conns INTEGER NOT NULL DEFAULT 0`,
	}
	for _, q := range alterStmts {
		_, _ = s.db.Exec(q)
	}

	var backfilled string
	err := s.db.QueryRow(`SELECT value FROM ts_meta WHERE key = 'uptime_buckets_5m_backfilled'`).Scan(&backfilled)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	if backfilled != "1" {
		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		if _, err := tx.Exec(`
			INSERT OR IGNORE INTO uptime_buckets_5m(node_id, bucket_ts)
			SELECT node_id, CAST(ts / 300 AS INTEGER) * 300
			FROM metric_points
			GROUP BY node_id, CAST(ts / 300 AS INTEGER) * 300
		`); err != nil {
			return err
		}
		if _, err := tx.Exec(`
			INSERT OR IGNORE INTO uptime_buckets_5m(node_id, bucket_ts)
			SELECT node_id, CAST(ts / 300 AS INTEGER) * 300
			FROM metric_points_5m
			GROUP BY node_id, CAST(ts / 300 AS INTEGER) * 300
		`); err != nil {
			return err
		}
		if _, err := tx.Exec(`
			INSERT OR REPLACE INTO ts_meta(key, value)
			VALUES ('uptime_buckets_5m_backfilled', '1')
		`); err != nil {
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}

	var summaryBackfilled string
	err = s.db.QueryRow(`SELECT value FROM ts_meta WHERE key = 'metric_summary_5m_backfilled'`).Scan(&summaryBackfilled)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	if summaryBackfilled != "1" {
		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback() }()
		if _, err := tx.Exec(`
			INSERT OR REPLACE INTO metric_summary_5m(
				bucket_ts, node_id, sample_count, cpu_sum, ram_used_sum, net_in_sum, net_out_sum
			)
			SELECT CAST(ts / 300 AS INTEGER) * 300 AS bucket_ts,
			       node_id,
			       COUNT(*),
			       TOTAL(cpu),
			       TOTAL(ram_used),
			       TOTAL(net_in_bps),
			       TOTAL(net_out_bps)
			FROM metric_points
			GROUP BY bucket_ts, node_id
		`); err != nil {
			return err
		}
		if _, err := tx.Exec(`
			INSERT OR REPLACE INTO ts_meta(key, value)
			VALUES ('metric_summary_5m_backfilled', '1')
		`); err != nil {
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) isStopping() bool {
	select {
	case <-s.stopCh:
		return true
	default:
		return false
	}
}

func alignBucketFloor(ts, bucketSec int64) int64 {
	rem := ts % bucketSec
	if rem < 0 {
		rem += bucketSec
	}
	return ts - rem
}

func alignBucketCeil(ts, bucketSec int64) int64 {
	floor := alignBucketFloor(ts, bucketSec)
	if floor == ts {
		return ts
	}
	return floor + bucketSec
}

func (s *Store) startBackground() {
	s.wg.Add(3)
	go func() {
		defer s.wg.Done()
		flushTicker := time.NewTicker(5 * time.Second)
		defer flushTicker.Stop()
		for {
			select {
			case <-flushTicker.C:
				_ = s.Flush()
			case <-s.stopCh:
				_ = s.Flush()
				return
			}
		}
	}()
	go func() {
		defer s.wg.Done()
		probeRollupTicker := time.NewTicker(5 * time.Minute)
		defer probeRollupTicker.Stop()
		for {
			select {
			case <-probeRollupTicker.C:
				_ = s.RollupProbes()
			case <-s.stopCh:
				return
			}
		}
	}()
	go func() {
		defer s.wg.Done()
		pruneTicker := time.NewTicker(1 * time.Hour)
		defer pruneTicker.Stop()
		for {
			select {
			case <-pruneTicker.C:
				_ = s.RollupMetrics(7 * 24 * time.Hour)
				if s.isStopping() {
					return
				}
				_ = s.RollupMetrics1h(30 * 24 * time.Hour)
				if s.isStopping() {
					return
				}
				_ = s.Prune(90*24*time.Hour, 14*24*time.Hour)
			case <-s.stopCh:
				return
			}
		}
	}()
}

func (s *Store) Close() error {
	close(s.stopCh)
	s.wg.Wait()
	s.writeMu.Lock()
	_, _ = s.db.Exec(`PRAGMA optimize`)
	s.writeMu.Unlock()
	return s.db.Close()
}

func (s *Store) EnqueueMetric(r MetricRow) {
	s.mu.Lock()
	if len(s.mBuf) >= maxBufferPoints {
		s.mBuf = s.mBuf[1:]
	}
	s.mBuf = append(s.mBuf, r)
	s.mu.Unlock()
}

func (s *Store) EnqueueMetrics(rows []MetricRow) {
	if len(rows) == 0 {
		return
	}
	s.mu.Lock()
	if len(rows) >= maxBufferPoints {
		s.mBuf = append(s.mBuf[:0], rows[len(rows)-maxBufferPoints:]...)
	} else {
		overflow := len(s.mBuf) + len(rows) - maxBufferPoints
		if overflow > 0 {
			s.mBuf = s.mBuf[overflow:]
		}
		s.mBuf = append(s.mBuf, rows...)
	}
	s.mu.Unlock()
}

func (s *Store) EnqueueProbe(r ProbeRow) {
	s.mu.Lock()
	if len(s.pBuf) == 0 {
		s.pBufMinTS = r.TS
		s.pBufMaxTS = r.TS
	} else {
		if r.TS < s.pBufMinTS {
			s.pBufMinTS = r.TS
		}
		if r.TS > s.pBufMaxTS {
			s.pBufMaxTS = r.TS
		}
	}
	if len(s.pBuf) >= maxBufferPoints {
		s.pBuf = s.pBuf[1:]
	}
	s.pBuf = append(s.pBuf, r)
	s.mu.Unlock()
}

func (s *Store) EnqueueProbes(rows []ProbeRow) {
	if len(rows) == 0 {
		return
	}
	if len(rows) >= maxBufferPoints {
		rows = rows[len(rows)-maxBufferPoints:]
		minTS, maxTS := rows[0].TS, rows[0].TS
		for _, r := range rows[1:] {
			if r.TS < minTS {
				minTS = r.TS
			}
			if r.TS > maxTS {
				maxTS = r.TS
			}
		}
		s.mu.Lock()
		s.pBuf = append(s.pBuf[:0], rows...)
		s.pBufMinTS = minTS
		s.pBufMaxTS = maxTS
		s.mu.Unlock()
		return
	}

	minTS, maxTS := rows[0].TS, rows[0].TS
	for _, r := range rows[1:] {
		if r.TS < minTS {
			minTS = r.TS
		}
		if r.TS > maxTS {
			maxTS = r.TS
		}
	}

	s.mu.Lock()
	if len(s.pBuf) == 0 {
		s.pBufMinTS = minTS
		s.pBufMaxTS = maxTS
	} else {
		if minTS < s.pBufMinTS {
			s.pBufMinTS = minTS
		}
		if maxTS > s.pBufMaxTS {
			s.pBufMaxTS = maxTS
		}
	}
	overflow := len(s.pBuf) + len(rows) - maxBufferPoints
	if overflow > 0 {
		s.pBuf = s.pBuf[overflow:]
	}
	s.pBuf = append(s.pBuf, rows...)
	s.mu.Unlock()
}

func (s *Store) requeueFailed(metrics []MetricRow, probes []ProbeRow) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(metrics) > 0 {
		combined := append(metrics, s.mBuf...)
		if len(combined) > maxBufferPoints {
			combined = combined[len(combined)-maxBufferPoints:]
		}
		s.mBuf = combined
	}
	if len(probes) > 0 {
		combined := append(probes, s.pBuf...)
		if len(combined) > maxBufferPoints {
			combined = combined[len(combined)-maxBufferPoints:]
		}
		s.pBuf = combined
		if len(combined) > 0 {
			minTS, maxTS := combined[0].TS, combined[0].TS
			for _, p := range combined[1:] {
				if p.TS < minTS {
					minTS = p.TS
				}
				if p.TS > maxTS {
					maxTS = p.TS
				}
			}
			s.pBufMinTS = minTS
			s.pBufMaxTS = maxTS
		}
	}
}

func (s *Store) Flush() error {
	s.mu.Lock()
	if len(s.mBuf) == 0 && len(s.pBuf) == 0 {
		s.mu.Unlock()
		return nil
	}
	metrics := s.mBuf
	probes := s.pBuf
	s.mBuf = nil
	s.pBuf = nil
	s.pBufMinTS = 0
	s.pBufMaxTS = 0
	s.mu.Unlock()

	if err := s.writeBatch(metrics, probes); err != nil {
		s.requeueFailed(metrics, probes)
		return err
	}
	return nil
}

// snapshotProbeBuf copies matching unflushed probe rows while holding s.mu as
// briefly as possible, skipping the scan in O(1) when [fromTS, toTS] does not
// overlap the buffered timestamp range.
func (s *Store) snapshotProbeBuf(
	nodeID, taskID string,
	nodeSet, taskSet map[string]struct{},
	fromTS, toTS int64,
) []ProbeRow {
	s.mu.Lock()
	if len(s.pBuf) == 0 || toTS < s.pBufMinTS || fromTS > s.pBufMaxTS {
		s.mu.Unlock()
		return nil
	}
	var matched []ProbeRow
	for _, p := range s.pBuf {
		if p.TS < fromTS || p.TS > toTS {
			continue
		}
		if nodeID != "" && p.NodeID != nodeID {
			continue
		}
		if taskID != "" && p.TaskID != taskID {
			continue
		}
		if nodeSet != nil {
			if _, ok := nodeSet[p.NodeID]; !ok {
				continue
			}
		}
		if taskSet != nil {
			if _, ok := taskSet[p.TaskID]; !ok {
				continue
			}
		}
		matched = append(matched, p)
	}
	s.mu.Unlock()
	return matched
}

func (s *Store) writeBatch(metrics []MetricRow, probes []ProbeRow) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	type summaryBucketKey struct {
		bucketTS int64
		nodeID   string
	}
	type summaryBucketDelta struct {
		count      int64
		cpuSum     float64
		ramUsedSum float64
		netInSum   float64
		netOutSum  float64
	}

	var batchUptimeBuckets map[string]int64
	if len(metrics) > 0 {
		insStmt, err := tx.Prepare(`
			INSERT OR IGNORE INTO metric_points(
				node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
				net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`)
		if err != nil {
			return err
		}
		var (
			selectOldStmt     *sql.Stmt
			replaceStmt       *sql.Stmt
			uptimeStmt        *sql.Stmt
			summaryUpsertStmt *sql.Stmt
			summaryUpdateStmt *sql.Stmt
		)
		closeStmts := func() {
			if insStmt != nil {
				_ = insStmt.Close()
				insStmt = nil
			}
			if selectOldStmt != nil {
				_ = selectOldStmt.Close()
				selectOldStmt = nil
			}
			if replaceStmt != nil {
				_ = replaceStmt.Close()
				replaceStmt = nil
			}
			if uptimeStmt != nil {
				_ = uptimeStmt.Close()
				uptimeStmt = nil
			}
			if summaryUpsertStmt != nil {
				_ = summaryUpsertStmt.Close()
				summaryUpsertStmt = nil
			}
			if summaryUpdateStmt != nil {
				_ = summaryUpdateStmt.Close()
				summaryUpdateStmt = nil
			}
		}
		defer closeStmts()

		summaryDeltas := make(map[summaryBucketKey]*summaryBucketDelta)
		for _, m := range metrics {
			res, err := insStmt.Exec(
				m.NodeID, m.TS, m.CPU, m.RAMUsed, m.DiskUsed,
				m.NetInBps, m.NetOutBps, m.NetTotalIn, m.NetTotalOut, m.Load1, m.Uptime,
				m.TCPConns, m.UDPConns,
			)
			if err != nil {
				return err
			}
			affected, err := res.RowsAffected()
			if err != nil {
				return err
			}
			bucketTS := alignBucketFloor(m.TS, rollup5mBucketSec)
			sKey := summaryBucketKey{bucketTS: bucketTS, nodeID: m.NodeID}
			if affected > 0 {
				d := summaryDeltas[sKey]
				if d == nil {
					d = &summaryBucketDelta{}
					summaryDeltas[sKey] = d
				}
				d.count++
				d.cpuSum += m.CPU
				d.ramUsedSum += float64(m.RAMUsed)
				d.netInSum += float64(m.NetInBps)
				d.netOutSum += float64(m.NetOutBps)
			} else {
				// Duplicate (node_id, ts) already exists (e.g. backfill replay or overwrite).
				// Preserve INSERT OR REPLACE semantics on metric_points while keeping
				// metric_summary_5m sample_count and sums exact.
				if selectOldStmt == nil {
					selectOldStmt, err = tx.Prepare(`
						SELECT cpu, ram_used, net_in_bps, net_out_bps
						FROM metric_points
						WHERE node_id = ? AND ts = ?
					`)
					if err != nil {
						return err
					}
				}
				var oldCPU float64
				var oldRAM, oldNetIn, oldNetOut int64
				if err := selectOldStmt.QueryRow(m.NodeID, m.TS).Scan(&oldCPU, &oldRAM, &oldNetIn, &oldNetOut); err != nil {
					return err
				}
				if replaceStmt == nil {
					replaceStmt, err = tx.Prepare(`
						INSERT OR REPLACE INTO metric_points(
							node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
							net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
						) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					`)
					if err != nil {
						return err
					}
				}
				if _, err := replaceStmt.Exec(
					m.NodeID, m.TS, m.CPU, m.RAMUsed, m.DiskUsed,
					m.NetInBps, m.NetOutBps, m.NetTotalIn, m.NetTotalOut, m.Load1, m.Uptime,
					m.TCPConns, m.UDPConns,
				); err != nil {
					return err
				}
				dCPU := m.CPU - oldCPU
				dRAM := float64(m.RAMUsed - oldRAM)
				dNetIn := float64(m.NetInBps - oldNetIn)
				dNetOut := float64(m.NetOutBps - oldNetOut)
				if dCPU != 0 || dRAM != 0 || dNetIn != 0 || dNetOut != 0 {
					d := summaryDeltas[sKey]
					if d == nil {
						d = &summaryBucketDelta{}
						summaryDeltas[sKey] = d
					}
					d.cpuSum += dCPU
					d.ramUsedSum += dRAM
					d.netInSum += dNetIn
					d.netOutSum += dNetOut
				}
			}

			if last, ok := s.lastUptimeBucket[m.NodeID]; ok && last == bucketTS {
				continue
			}
			if pending, ok := batchUptimeBuckets[m.NodeID]; ok && pending == bucketTS {
				continue
			}
			if uptimeStmt == nil {
				uptimeStmt, err = tx.Prepare(`INSERT OR IGNORE INTO uptime_buckets_5m(node_id, bucket_ts) VALUES (?, ?)`)
				if err != nil {
					return err
				}
			}
			if _, err := uptimeStmt.Exec(m.NodeID, bucketTS); err != nil {
				return err
			}
			if batchUptimeBuckets == nil {
				batchUptimeBuckets = make(map[string]int64)
			}
			if prev, ok := batchUptimeBuckets[m.NodeID]; !ok || bucketTS > prev {
				batchUptimeBuckets[m.NodeID] = bucketTS
			}
		}

		for sKey, d := range summaryDeltas {
			if d.count > 0 {
				if summaryUpsertStmt == nil {
					summaryUpsertStmt, err = tx.Prepare(`
						INSERT INTO metric_summary_5m(
							bucket_ts, node_id, sample_count, cpu_sum, ram_used_sum, net_in_sum, net_out_sum
						) VALUES (?, ?, ?, ?, ?, ?, ?)
						ON CONFLICT(bucket_ts, node_id) DO UPDATE SET
							sample_count = sample_count + excluded.sample_count,
							cpu_sum      = cpu_sum      + excluded.cpu_sum,
							ram_used_sum = ram_used_sum + excluded.ram_used_sum,
							net_in_sum   = net_in_sum   + excluded.net_in_sum,
							net_out_sum  = net_out_sum  + excluded.net_out_sum
					`)
					if err != nil {
						return err
					}
				}
				if _, err := summaryUpsertStmt.Exec(
					sKey.bucketTS, sKey.nodeID, d.count,
					d.cpuSum, d.ramUsedSum, d.netInSum, d.netOutSum,
				); err != nil {
					return err
				}
			} else if d.cpuSum != 0 || d.ramUsedSum != 0 || d.netInSum != 0 || d.netOutSum != 0 {
				if summaryUpdateStmt == nil {
					summaryUpdateStmt, err = tx.Prepare(`
						UPDATE metric_summary_5m
						SET cpu_sum      = cpu_sum      + ?,
						    ram_used_sum = ram_used_sum + ?,
						    net_in_sum   = net_in_sum   + ?,
						    net_out_sum  = net_out_sum  + ?
						WHERE bucket_ts = ? AND node_id = ?
					`)
					if err != nil {
						return err
					}
				}
				if _, err := summaryUpdateStmt.Exec(
					d.cpuSum, d.ramUsedSum, d.netInSum, d.netOutSum,
					sKey.bucketTS, sKey.nodeID,
				); err != nil {
					return err
				}
			}
		}
		closeStmts()
	}

	if len(probes) > 0 {
		stmt, err := tx.Prepare(`
			INSERT OR REPLACE INTO probe_points(node_id, task_id, ts, latency_ms)
			VALUES (?, ?, ?, ?)
		`)
		if err != nil {
			return err
		}
		for _, p := range probes {
			if _, err := stmt.Exec(p.NodeID, p.TaskID, p.TS, p.LatencyMs); err != nil {
				_ = stmt.Close()
				return err
			}
		}
		_ = stmt.Close()
	}

	if err := tx.Commit(); err != nil {
		return err
	}
	if len(s.activeRollup5m) > 0 && len(metrics) > 0 {
		for _, w := range s.activeRollup5m {
			if w.tainted {
				continue
			}
			for _, m := range metrics {
				if m.TS >= w.lo && m.TS < w.hi {
					w.tainted = true
					break
				}
			}
		}
	}
	if len(batchUptimeBuckets) > 0 {
		if s.lastUptimeBucket == nil {
			s.lastUptimeBucket = make(map[string]int64, len(batchUptimeBuckets))
		}
		for nid, bucketTS := range batchUptimeBuckets {
			if prev, ok := s.lastUptimeBucket[nid]; !ok || bucketTS > prev {
				s.lastUptimeBucket[nid] = bucketTS
			}
		}
	}
	return nil
}

func (s *Store) minTSBefore(table string, cutoff int64) (int64, bool, error) {
	return s.minTSBeforeCol(table, "ts", cutoff)
}

func (s *Store) minTSBeforeCol(table, col string, cutoff int64) (int64, bool, error) {
	var minTS sql.NullInt64
	err := s.db.QueryRow(fmt.Sprintf(`SELECT MIN(%s) FROM %s WHERE %s < ?`, col, table, col), cutoff).Scan(&minTS)
	if err != nil {
		return 0, false, err
	}
	return minTS.Int64, minTS.Valid, nil
}

func (s *Store) minTSInRange(table string, fromTS, cutoff int64) (int64, bool, error) {
	return s.minTSInRangeCol(table, "ts", fromTS, cutoff)
}

func (s *Store) minTSInRangeCol(table, col string, fromTS, cutoff int64) (int64, bool, error) {
	var minTS sql.NullInt64
	err := s.db.QueryRow(fmt.Sprintf(`SELECT MIN(%s) FROM %s WHERE %s >= ? AND %s < ?`, col, table, col, col), fromTS, cutoff).Scan(&minTS)
	if err != nil {
		return 0, false, err
	}
	return minTS.Int64, minTS.Valid, nil
}

// RollupMetrics archives raw metric_points older than olderThan into 5-minute buckets in metric_points_5m.
func (s *Store) RollupMetrics(olderThan time.Duration) error {
	cutoff := time.Now().Unix() - int64(olderThan.Seconds())
	return s.RollupMetricsBefore(cutoff)
}

// RollupMetricsBefore archives raw metric_points with ts < cutoff into metric_points_5m.
func (s *Store) RollupMetricsBefore(cutoff int64) error {
	if s.isStopping() {
		return nil
	}
	minTS, ok, err := s.minTSBefore("metric_points", cutoff)
	if err != nil || !ok {
		return err
	}

	lo := alignBucketFloor(minTS, rollup5mBucketSec)
	for lo < cutoff {
		if s.isStopping() {
			return nil
		}
		hi := lo + rollup5mWindowSec
		if hi > cutoff || hi < lo {
			hi = cutoff
		}
		if err := s.rollupMetrics5mChunk(lo, hi); err != nil {
			return err
		}
		if !s.isStopping() {
			_, _ = s.db.Exec(`PRAGMA wal_checkpoint(PASSIVE)`)
		}
		if hi >= cutoff {
			break
		}
		nextMin, hasNext, err := s.minTSInRange("metric_points", hi, cutoff)
		if err != nil || !hasNext {
			return err
		}
		lo = alignBucketFloor(nextMin, rollup5mBucketSec)
	}
	return nil
}

func (s *Store) registerRollup5mWindow(lo, hi int64) *rollup5mWindow {
	w := &rollup5mWindow{lo: lo, hi: hi}
	s.writeMu.Lock()
	s.activeRollup5m = append(s.activeRollup5m, w)
	s.writeMu.Unlock()
	return w
}

func (s *Store) unregisterRollup5mWindow(w *rollup5mWindow) {
	s.writeMu.Lock()
	for i, cur := range s.activeRollup5m {
		if cur == w {
			last := len(s.activeRollup5m) - 1
			s.activeRollup5m[i] = s.activeRollup5m[last]
			s.activeRollup5m[last] = nil
			s.activeRollup5m = s.activeRollup5m[:last]
			break
		}
	}
	s.writeMu.Unlock()
}

func (s *Store) scanMetricRollupRows(srcTable string, bucketSec, lo, hi int64) ([]MetricRow, error) {
	query := fmt.Sprintf(`
		SELECT node_id,
		       CAST(ts / %d AS INTEGER) * %d AS bucket_ts,
		       AVG(cpu),
		       CAST(AVG(ram_used) AS INTEGER),
		       CAST(AVG(disk_used) AS INTEGER),
		       CAST(AVG(net_in_bps) AS INTEGER),
		       CAST(AVG(net_out_bps) AS INTEGER),
		       MAX(net_total_in),
		       MAX(net_total_out),
		       AVG(load1),
		       MAX(uptime),
		       MAX(tcp_conns),
		       MAX(udp_conns)
		FROM %s
		WHERE ts >= ? AND ts < ?
		GROUP BY +node_id, bucket_ts
	`, bucketSec, bucketSec, srcTable)

	rows, err := s.db.Query(query, lo, hi)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []MetricRow
	for rows.Next() {
		var r MetricRow
		if err := rows.Scan(
			&r.NodeID, &r.TS, &r.CPU, &r.RAMUsed, &r.DiskUsed,
			&r.NetInBps, &r.NetOutBps, &r.NetTotalIn, &r.NetTotalOut,
			&r.Load1, &r.Uptime, &r.TCPConns, &r.UDPConns,
		); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].NodeID != out[j].NodeID {
			return out[i].NodeID < out[j].NodeID
		}
		return out[i].TS < out[j].TS
	})
	return out, nil
}

func groupMetricRollupByNode(rows []MetricRow) [][]MetricRow {
	if len(rows) == 0 {
		return nil
	}
	groups := make([][]MetricRow, 0, len(rows))
	start := 0
	for i := 1; i < len(rows); i++ {
		if rows[i].NodeID != rows[start].NodeID {
			groups = append(groups, rows[start:i])
			start = i
		}
	}
	groups = append(groups, rows[start:])
	return groups
}

// commitMetricRollupNodeBatch atomically inserts rollup rows and deletes source rows
// for a batch of nodes in a single transaction. Caller must hold s.writeMu.
func (s *Store) commitMetricRollupNodeBatch(dstTable, srcTable string, lo, hi int64, batch [][]MetricRow) error {
	if len(batch) == 0 {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	insStmt, err := tx.Prepare(`
		INSERT OR REPLACE INTO ` + dstTable + `(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`)
	if err != nil {
		return err
	}
	delStmt, err := tx.Prepare(`DELETE FROM ` + srcTable + ` WHERE node_id = ? AND ts >= ? AND ts < ?`)
	if err != nil {
		_ = insStmt.Close()
		return err
	}
	var delSummaryStmt *sql.Stmt
	var rebuildSummaryStmt *sql.Stmt
	partialHi := srcTable == "metric_points" && hi%rollup5mBucketSec != 0
	var partialBucketLo, partialBucketHi int64
	if srcTable == "metric_points" {
		delSummaryStmt, err = tx.Prepare(`DELETE FROM metric_summary_5m WHERE bucket_ts >= ? AND bucket_ts < ? AND node_id = ?`)
		if err != nil {
			_ = delStmt.Close()
			_ = insStmt.Close()
			return err
		}
		if partialHi {
			partialBucketLo = alignBucketFloor(hi, rollup5mBucketSec)
			partialBucketHi = partialBucketLo + rollup5mBucketSec
			rebuildSummaryStmt, err = tx.Prepare(`
				INSERT OR REPLACE INTO metric_summary_5m(
					bucket_ts, node_id, sample_count, cpu_sum, ram_used_sum, net_in_sum, net_out_sum
				)
				SELECT CAST(ts / 300 AS INTEGER) * 300 AS bucket_ts,
				       node_id,
				       COUNT(*),
				       TOTAL(cpu),
				       TOTAL(ram_used),
				       TOTAL(net_in_bps),
				       TOTAL(net_out_bps)
				FROM metric_points
				WHERE node_id = ? AND ts >= ? AND ts < ?
				GROUP BY bucket_ts, node_id
			`)
			if err != nil {
				_ = delSummaryStmt.Close()
				_ = delStmt.Close()
				_ = insStmt.Close()
				return err
			}
		}
	}
	closeRollupStmts := func() {
		if rebuildSummaryStmt != nil {
			_ = rebuildSummaryStmt.Close()
		}
		if delSummaryStmt != nil {
			_ = delSummaryStmt.Close()
		}
		_ = delStmt.Close()
		_ = insStmt.Close()
	}

	for _, nodeRows := range batch {
		for _, r := range nodeRows {
			if _, err := insStmt.Exec(
				r.NodeID, r.TS, r.CPU, r.RAMUsed, r.DiskUsed,
				r.NetInBps, r.NetOutBps, r.NetTotalIn, r.NetTotalOut,
				r.Load1, r.Uptime, r.TCPConns, r.UDPConns,
			); err != nil {
				closeRollupStmts()
				return err
			}
		}
		nodeID := nodeRows[0].NodeID
		if _, err := delStmt.Exec(nodeID, lo, hi); err != nil {
			closeRollupStmts()
			return err
		}
		if delSummaryStmt != nil {
			if _, err := delSummaryStmt.Exec(lo, hi, nodeID); err != nil {
				closeRollupStmts()
				return err
			}
			if rebuildSummaryStmt != nil {
				if _, err := rebuildSummaryStmt.Exec(nodeID, partialBucketLo, partialBucketHi); err != nil {
					closeRollupStmts()
					return err
				}
			}
		}
	}
	closeRollupStmts()
	return tx.Commit()
}

// rollupMetrics5mChunkInLock performs an atomic in-lock scan+write fallback.
// Caller must hold s.writeMu.
func (s *Store) rollupMetrics5mChunkInLock(lo, hi int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`
		INSERT OR REPLACE INTO metric_points_5m(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		)
		SELECT node_id,
		       CAST(ts / 300 AS INTEGER) * 300 AS bucket_ts,
		       AVG(cpu),
		       CAST(AVG(ram_used) AS INTEGER),
		       CAST(AVG(disk_used) AS INTEGER),
		       CAST(AVG(net_in_bps) AS INTEGER),
		       CAST(AVG(net_out_bps) AS INTEGER),
		       MAX(net_total_in),
		       MAX(net_total_out),
		       AVG(load1),
		       MAX(uptime),
		       MAX(tcp_conns),
		       MAX(udp_conns)
		FROM metric_points
		WHERE ts >= ? AND ts < ?
		GROUP BY +node_id, bucket_ts
	`, lo, hi); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM metric_points WHERE ts >= ? AND ts < ?`, lo, hi); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM metric_summary_5m WHERE bucket_ts >= ? AND bucket_ts < ?`, lo, hi); err != nil {
		return err
	}
	if hi%rollup5mBucketSec != 0 {
		partialLo := alignBucketFloor(hi, rollup5mBucketSec)
		partialHi := partialLo + rollup5mBucketSec
		if _, err := tx.Exec(`
			INSERT OR REPLACE INTO metric_summary_5m(
				bucket_ts, node_id, sample_count, cpu_sum, ram_used_sum, net_in_sum, net_out_sum
			)
			SELECT CAST(ts / 300 AS INTEGER) * 300 AS bucket_ts,
			       node_id,
			       COUNT(*),
			       TOTAL(cpu),
			       TOTAL(ram_used),
			       TOTAL(net_in_bps),
			       TOTAL(net_out_bps)
			FROM metric_points
			WHERE ts >= ? AND ts < ?
			GROUP BY bucket_ts, node_id
		`, partialLo, partialHi); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) rollupMetrics5mChunk(lo, hi int64) error {
	w := s.registerRollup5mWindow(lo, hi)
	defer s.unregisterRollup5mWindow(w)

	for attempt := 0; attempt <= maxRollup5mRetries; attempt++ {
		if s.isStopping() {
			return nil
		}
		rows, err := s.scanMetricRollupRows("metric_points", rollup5mBucketSec, lo, hi)
		if err != nil {
			return err
		}
		if hook := s.onRollup5mScan; hook != nil {
			hook(lo, hi)
		}
		if len(rows) == 0 {
			s.writeMu.Lock()
			tainted := w.tainted
			if !tainted {
				s.writeMu.Unlock()
				return nil
			}
			if attempt < maxRollup5mRetries {
				w.tainted = false
				s.writeMu.Unlock()
				continue
			}
			err := s.rollupMetrics5mChunkInLock(lo, hi)
			s.writeMu.Unlock()
			return err
		}

		nodeGroups := groupMetricRollupByNode(rows)
		retry := false
		for start := 0; start < len(nodeGroups); start += rollupWriteNodeBatchSize {
			if s.isStopping() {
				return nil
			}
			end := start + rollupWriteNodeBatchSize
			if end > len(nodeGroups) {
				end = len(nodeGroups)
			}

			s.writeMu.Lock()
			if w.tainted {
				if attempt < maxRollup5mRetries {
					w.tainted = false
					s.writeMu.Unlock()
					retry = true
					break
				}
				err := s.rollupMetrics5mChunkInLock(lo, hi)
				s.writeMu.Unlock()
				return err
			}
			err := s.commitMetricRollupNodeBatch("metric_points_5m", "metric_points", lo, hi, nodeGroups[start:end])
			s.writeMu.Unlock()
			if err != nil {
				return err
			}
			runtime.Gosched()
		}
		if !retry {
			return nil
		}
	}
	return nil
}

// RollupMetrics1h archives 5m metric_points_5m older than olderThan into 1-hour buckets in metric_points_1h.
func (s *Store) RollupMetrics1h(olderThan time.Duration) error {
	cutoff := time.Now().Unix() - int64(olderThan.Seconds())
	return s.RollupMetrics1hBefore(cutoff)
}

// RollupMetrics1hBefore archives 5m metric_points_5m with ts < cutoff into metric_points_1h.
func (s *Store) RollupMetrics1hBefore(cutoff int64) error {
	if s.isStopping() {
		return nil
	}
	minTS, ok, err := s.minTSBefore("metric_points_5m", cutoff)
	if err != nil || !ok {
		return err
	}

	lo := alignBucketFloor(minTS, rollup1hBucketSec)
	for lo < cutoff {
		if s.isStopping() {
			return nil
		}
		hi := lo + rollup1hWindowSec
		if hi > cutoff || hi < lo {
			hi = cutoff
		}
		if err := s.rollupMetrics1hChunk(lo, hi); err != nil {
			return err
		}
		if !s.isStopping() {
			_, _ = s.db.Exec(`PRAGMA wal_checkpoint(PASSIVE)`)
		}
		if hi >= cutoff {
			break
		}
		nextMin, hasNext, err := s.minTSInRange("metric_points_5m", hi, cutoff)
		if err != nil || !hasNext {
			return err
		}
		lo = alignBucketFloor(nextMin, rollup1hBucketSec)
	}
	return nil
}

func (s *Store) rollupMetrics1hChunk(lo, hi int64) error {
	if s.isStopping() {
		return nil
	}
	rows, err := s.scanMetricRollupRows("metric_points_5m", rollup1hBucketSec, lo, hi)
	if err != nil || len(rows) == 0 {
		return err
	}

	nodeGroups := groupMetricRollupByNode(rows)
	for start := 0; start < len(nodeGroups); start += rollupWriteNodeBatchSize {
		if s.isStopping() {
			return nil
		}
		end := start + rollupWriteNodeBatchSize
		if end > len(nodeGroups) {
			end = len(nodeGroups)
		}
		s.writeMu.Lock()
		err := s.commitMetricRollupNodeBatch("metric_points_1h", "metric_points_5m", lo, hi, nodeGroups[start:end])
		s.writeMu.Unlock()
		if err != nil {
			return err
		}
		runtime.Gosched()
	}
	return nil
}

func (s *Store) deleteBeforeInChunks(table string, cutoff, windowSec int64) error {
	return s.deleteBeforeInChunksCol(table, "ts", cutoff, windowSec)
}

func (s *Store) deleteBeforeInChunksCol(table, col string, cutoff, windowSec int64) error {
	if s.isStopping() {
		return nil
	}
	lo, ok, err := s.minTSBeforeCol(table, col, cutoff)
	if err != nil || !ok {
		return err
	}

	delSQL := fmt.Sprintf(`DELETE FROM %s WHERE %s >= ? AND %s < ?`, table, col, col)
	chunkCount := 0
	for lo < cutoff {
		if s.isStopping() {
			return nil
		}
		hi := lo + windowSec
		if hi > cutoff || hi < lo {
			hi = cutoff
		}
		s.writeMu.Lock()
		_, err := s.db.Exec(delSQL, lo, hi)
		s.writeMu.Unlock()
		if err != nil {
			return err
		}
		chunkCount++
		if chunkCount%3 == 0 && !s.isStopping() {
			_, _ = s.db.Exec(`PRAGMA wal_checkpoint(PASSIVE)`)
		}
		runtime.Gosched()
		if hi >= cutoff {
			break
		}
		nextMin, hasNext, err := s.minTSInRangeCol(table, col, hi, cutoff)
		if err != nil || !hasNext {
			return err
		}
		lo = nextMin
	}
	return nil
}

func (s *Store) Prune(metricTTL, probeTTL time.Duration) error {
	now := time.Now().Unix()
	metricCutoff := now - int64(metricTTL.Seconds())
	probeCutoff := now - int64(probeTTL.Seconds())

	if err := s.deleteBeforeInChunks("metric_points", metricCutoff, pruneRawMetricWinSec); err != nil {
		return err
	}
	if err := s.deleteBeforeInChunks("metric_points_5m", metricCutoff, prune5mMetricWinSec); err != nil {
		return err
	}
	if err := s.deleteBeforeInChunks("metric_points_1h", metricCutoff, prune1hMetricWinSec); err != nil {
		return err
	}
	if err := s.deleteBeforeInChunksCol("uptime_buckets_5m", "bucket_ts", metricCutoff, prune5mMetricWinSec); err != nil {
		return err
	}
	if err := s.deleteBeforeInChunksCol("metric_summary_5m", "bucket_ts", metricCutoff, prune5mMetricWinSec); err != nil {
		return err
	}
	if err := s.deleteBeforeInChunks("probe_points", probeCutoff, pruneProbeWinSec); err != nil {
		return err
	}
	if err := s.deleteBeforeInChunks("probe_points_5m", probeCutoff, prune5mMetricWinSec); err != nil {
		return err
	}
	if err := s.deleteBeforeInChunks("probe_points_1h", probeCutoff, prune1hMetricWinSec); err != nil {
		return err
	}
	s.invalidateProbeRollupBounds()

	s.writeMu.Lock()
	clear(s.lastUptimeBucket)
	s.writeMu.Unlock()

	if !s.isStopping() {
		_, _ = s.db.Exec(`PRAGMA wal_checkpoint(PASSIVE)`)
	}
	vacuumPragma := fmt.Sprintf(`PRAGMA incremental_vacuum(%d)`, pruneVacuumPages)
	for i := 0; i < pruneVacuumSteps; i++ {
		if s.isStopping() {
			return nil
		}
		s.writeMu.Lock()
		_, _ = s.db.Exec(vacuumPragma)
		s.writeMu.Unlock()
		runtime.Gosched()
	}
	if s.isStopping() {
		return nil
	}
	// PASSIVE checkpoint is non-blocking for concurrent WAL writers; running it
	// outside writeMu avoids stalling Flush() during WAL-to-DB page copy/fsync.
	_, _ = s.db.Exec(`PRAGMA wal_checkpoint(PASSIVE)`)
	if s.isStopping() {
		return nil
	}
	s.writeMu.Lock()
	_, _ = s.db.Exec(`PRAGMA optimize`)
	s.writeMu.Unlock()
	return nil
}

var metricTables = [3]string{"metric_points", "metric_points_5m", "metric_points_1h"}

func resolveMetricStep(fromTS, toTS, stepSec int64) int64 {
	if fromTS >= toTS {
		if stepSec > 0 {
			return stepSec
		}
		return 1
	}
	span := toTS - fromTS
	if span < 0 {
		span = math.MaxInt64
	}
	if stepSec <= 0 {
		switch {
		case span <= 3600:
			stepSec = 15
		case span <= 4*3600:
			stepSec = 60
		case span <= 24*3600:
			stepSec = 300
		default:
			stepSec = (span + targetMetricSeriesPoints - 1) / targetMetricSeriesPoints
		}
	}
	if maxBuckets := int64(maxMetricSeriesPoints - 2); span > maxBuckets {
		minStep := span/maxBuckets + 1
		if stepSec < minStep {
			stepSec = minStep
		}
	}
	if stepSec < 1 {
		stepSec = 1
	}
	return stepSec
}

type metricBucketAcc struct {
	ts          int64
	count       int64
	cpuSum      float64
	ramUsedSum  float64
	diskUsedSum float64
	netInSum    float64
	netOutSum   float64
	load1Sum    float64
	maxTCPConns int
	maxUDPConns int
}

func (a *metricBucketAcc) reset(bucketTS int64) {
	*a = metricBucketAcc{ts: bucketTS}
}

func (a *metricBucketAcc) add(cpu float64, ramUsed, diskUsed, netIn, netOut int64, load1 float64, tcpConns, udpConns int) {
	if a.count == 0 {
		a.maxTCPConns = tcpConns
		a.maxUDPConns = udpConns
	} else {
		if tcpConns > a.maxTCPConns {
			a.maxTCPConns = tcpConns
		}
		if udpConns > a.maxUDPConns {
			a.maxUDPConns = udpConns
		}
	}
	a.count++
	a.cpuSum += cpu
	a.ramUsedSum += float64(ramUsed)
	a.diskUsedSum += float64(diskUsed)
	a.netInSum += float64(netIn)
	a.netOutSum += float64(netOut)
	a.load1Sum += load1
}

func (a *metricBucketAcc) merge(count int64, cpuSum, ramUsedSum, diskUsedSum, netInSum, netOutSum, load1Sum float64, maxTCP, maxUDP int) {
	if count <= 0 {
		return
	}
	if a.count == 0 {
		a.maxTCPConns = maxTCP
		a.maxUDPConns = maxUDP
	} else {
		if maxTCP > a.maxTCPConns {
			a.maxTCPConns = maxTCP
		}
		if maxUDP > a.maxUDPConns {
			a.maxUDPConns = maxUDP
		}
	}
	a.count += count
	a.cpuSum += cpuSum
	a.ramUsedSum += ramUsedSum
	a.diskUsedSum += diskUsedSum
	a.netInSum += netInSum
	a.netOutSum += netOutSum
	a.load1Sum += load1Sum
}

func (a *metricBucketAcc) toPoint(memTotal, diskTotal int64) protocol.MetricPoint {
	cnt := float64(a.count)
	cpu := a.cpuSum / cnt
	ramUsed := a.ramUsedSum / cnt
	diskUsed := a.diskUsedSum / cnt
	netIn := a.netInSum / cnt
	netOut := a.netOutSum / cnt
	load1 := a.load1Sum / cnt

	ramPct := 0.0
	if memTotal > 0 {
		ramPct = math.Round((ramUsed/float64(memTotal))*1000) / 10
	}
	diskPct := 0.0
	if diskTotal > 0 {
		diskPct = math.Round((diskUsed/float64(diskTotal))*1000) / 10
	}
	return protocol.MetricPoint{
		TS:        a.ts,
		CPU:       math.Round(cpu*10) / 10,
		RAMPct:    ramPct,
		DiskPct:   diskPct,
		NetInBps:  int64(netIn),
		NetOutBps: int64(netOut),
		Load1:     math.Round(load1*100) / 100,
		TCPConns:  a.maxTCPConns,
		UDPConns:  a.maxUDPConns,
	}
}

type metricTableSpan struct {
	table string
	minTS int64
	maxTS int64
}

func metricTableMinSQL(table string) string {
	return `SELECT ts FROM ` + table + ` WHERE node_id = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC LIMIT 1`
}

func metricTableMaxSQL(table string) string {
	return `SELECT ts FROM ` + table + ` WHERE node_id = ? AND ts >= ? AND ts <= ? ORDER BY ts DESC LIMIT 1`
}

func metricTableBucketAggSQL(table string) string {
	return `
		WITH RECURSIVE buckets(b) AS (
			SELECT ?
			UNION ALL
			SELECT b + ? FROM buckets WHERE b <= ?
		)
		SELECT b, (
			SELECT CASE WHEN COUNT(*) > 0 THEN
				printf('%d|%.17g|%.17g|%.17g|%.17g|%.17g|%.17g|%d|%d',
					COUNT(*),
					TOTAL(cpu),
					TOTAL(ram_used),
					TOTAL(disk_used),
					TOTAL(net_in_bps),
					TOTAL(net_out_bps),
					TOTAL(load1),
					COALESCE(MAX(tcp_conns), 0),
					COALESCE(MAX(udp_conns), 0)
				)
			END
			FROM ` + table + `
			WHERE node_id = ?
			  AND ts >= MAX(b, ?)
			  AND ts <= MIN(b + ? - 1, ?)
		)
		FROM buckets
	`
}

func metricTableQuerySQL(table string) string {
	return `
		SELECT ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, load1, tcp_conns, udp_conns
		FROM ` + table + `
		WHERE node_id = ? AND ts >= ? AND ts <= ?
		ORDER BY ts ASC
	`
}

func metricTableSummaryAggSQL(table string) string {
	return `
		SELECT node_id,
		       COUNT(*),
		       TOTAL(cpu),
		       TOTAL(ram_used),
		       TOTAL(net_in_bps),
		       TOTAL(net_out_bps)
		FROM ` + table + `
		WHERE ts >= ? AND ts <= ?
		GROUP BY node_id
	`
}

func metricSummary5mAggSQL() string {
	return `
		SELECT node_id,
		       SUM(sample_count),
		       TOTAL(cpu_sum),
		       TOTAL(ram_used_sum),
		       TOTAL(net_in_sum),
		       TOTAL(net_out_sum)
		FROM metric_summary_5m
		WHERE bucket_ts >= ? AND bucket_ts <= ?
		GROUP BY node_id
	`
}

func (s *Store) summaryTableHasRowsInRange(table, col string, fromTS, toTS int64) (bool, error) {
	var one int
	err := s.db.QueryRow(
		`SELECT 1 FROM `+table+` WHERE `+col+` >= ? AND `+col+` <= ? LIMIT 1`,
		fromTS, toTS,
	).Scan(&one)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) summaryTableHasAnyRows(table string) (bool, error) {
	var one int
	err := s.db.QueryRow(`SELECT 1 FROM ` + table + ` LIMIT 1`).Scan(&one)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// MetricsSummaryQueryCount returns the cumulative number of SQLite queries executed by QueryNodesMetricsSummary.
func (s *Store) MetricsSummaryQueryCount() int64 {
	return s.metricsSummaryQueries.Load()
}

// QueryNodesMetricsSummary aggregates per-node window averages across metric rollup tables.
// For windows >= 1h, recent data is served via a covering primary-key scan on metric_summary_5m,
// and non-overlapping archive tables (metric_points_5m, metric_points_1h) are pruned automatically.
func (s *Store) QueryNodesMetricsSummary(from, to int64) (map[string]NodeMetricsSummary, error) {
	if from > to {
		return map[string]NodeMetricsSummary{}, nil
	}

	type nodeSummaryAcc struct {
		count      int64
		cpuSum     float64
		ramUsedSum float64
		netInSum   float64
		netOutSum  float64
	}
	accByNode := make(map[string]*nodeSummaryAcc)

	scanSummaryQuery := func(query string, qFrom, qTo int64) error {
		s.metricsSummaryQueries.Add(1)
		rows, err := s.db.Query(query, qFrom, qTo)
		if err != nil {
			return err
		}
		for rows.Next() {
			var nodeID string
			var cnt int64
			var cpuSum, ramUsedSum, netInSum, netOutSum float64
			if err := rows.Scan(&nodeID, &cnt, &cpuSum, &ramUsedSum, &netInSum, &netOutSum); err != nil {
				_ = rows.Close()
				return err
			}
			if cnt <= 0 {
				continue
			}
			acc := accByNode[nodeID]
			if acc == nil {
				acc = &nodeSummaryAcc{}
				accByNode[nodeID] = acc
			}
			acc.count += cnt
			acc.cpuSum += cpuSum
			acc.ramUsedSum += ramUsedSum
			acc.netInSum += netInSum
			acc.netOutSum += netOutSum
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		return rows.Close()
	}

	span := to - from
	useRollup5m := span >= 3600 || span < 0 // span < 0 handles int64 overflow for huge ranges

	if useRollup5m {
		fromBucket := alignBucketFloor(from, rollup5mBucketSec)
		toBucket := alignBucketFloor(to, rollup5mBucketSec)
		hasSummaryInRange, err := s.summaryTableHasRowsInRange("metric_summary_5m", "bucket_ts", fromBucket, toBucket)
		if err != nil {
			return nil, err
		}
		if hasSummaryInRange {
			if err := scanSummaryQuery(metricSummary5mAggSQL(), fromBucket, toBucket); err != nil {
				return nil, err
			}
		} else {
			// Fallback to raw metric_points only if metric_summary_5m has no rows at all
			// (e.g. direct SQL inserts bypassing writeBatch in unit tests).
			hasAnySummary, err := s.summaryTableHasAnyRows("metric_summary_5m")
			if err != nil {
				return nil, err
			}
			if !hasAnySummary {
				hasRaw, err := s.summaryTableHasRowsInRange("metric_points", "ts", from, to)
				if err != nil {
					return nil, err
				}
				if hasRaw {
					if err := scanSummaryQuery(metricTableSummaryAggSQL("metric_points"), from, to); err != nil {
						return nil, err
					}
				}
			}
		}
	} else {
		hasRaw, err := s.summaryTableHasRowsInRange("metric_points", "ts", from, to)
		if err != nil {
			return nil, err
		}
		if hasRaw {
			if err := scanSummaryQuery(metricTableSummaryAggSQL("metric_points"), from, to); err != nil {
				return nil, err
			}
		}
	}

	for _, table := range [2]string{"metric_points_5m", "metric_points_1h"} {
		hasArchive, err := s.summaryTableHasRowsInRange(table, "ts", from, to)
		if err != nil {
			return nil, err
		}
		if !hasArchive {
			continue
		}
		if err := scanSummaryQuery(metricTableSummaryAggSQL(table), from, to); err != nil {
			return nil, err
		}
	}

	out := make(map[string]NodeMetricsSummary, len(accByNode))
	for nodeID, acc := range accByNode {
		if acc.count <= 0 {
			continue
		}
		cnt := float64(acc.count)
		out[nodeID] = NodeMetricsSummary{
			CPUAvg:       acc.cpuSum / cnt,
			RAMUsedAvg:   acc.ramUsedSum / cnt,
			NetInBpsAvg:  acc.netInSum / cnt,
			NetOutBpsAvg: acc.netOutSum / cnt,
			SampleCount:  acc.count,
		}
	}
	return out, nil
}

func (s *Store) metricTableBounds(table, nodeID string, fromTS, toTS int64) (metricTableSpan, bool, error) {
	var minTS int64
	err := s.db.QueryRow(metricTableMinSQL(table), nodeID, fromTS, toTS).Scan(&minTS)
	if err == sql.ErrNoRows {
		return metricTableSpan{}, false, nil
	}
	if err != nil {
		return metricTableSpan{}, false, err
	}
	var maxTS int64
	if err := s.db.QueryRow(metricTableMaxSQL(table), nodeID, fromTS, toTS).Scan(&maxTS); err != nil {
		if err == sql.ErrNoRows {
			return metricTableSpan{}, false, nil
		}
		return metricTableSpan{}, false, err
	}
	return metricTableSpan{table: table, minTS: minTS, maxTS: maxTS}, true, nil
}

func metricTablesBoundsSQL() string {
	return `SELECT
		(SELECT ts FROM metric_points    WHERE node_id = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC LIMIT 1),
		(SELECT ts FROM metric_points    WHERE node_id = ? AND ts >= ? AND ts <= ? ORDER BY ts DESC LIMIT 1),
		(SELECT ts FROM metric_points_5m WHERE node_id = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC LIMIT 1),
		(SELECT ts FROM metric_points_5m WHERE node_id = ? AND ts >= ? AND ts <= ? ORDER BY ts DESC LIMIT 1),
		(SELECT ts FROM metric_points_1h WHERE node_id = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC LIMIT 1),
		(SELECT ts FROM metric_points_1h WHERE node_id = ? AND ts >= ? AND ts <= ? ORDER BY ts DESC LIMIT 1)`
}

func (s *Store) intersectingMetricTables(nodeID string, fromTS, toTS int64) ([]metricTableSpan, error) {
	var minRaw, maxRaw, min5m, max5m, min1h, max1h sql.NullInt64
	err := s.db.QueryRow(
		metricTablesBoundsSQL(),
		nodeID, fromTS, toTS,
		nodeID, fromTS, toTS,
		nodeID, fromTS, toTS,
		nodeID, fromTS, toTS,
		nodeID, fromTS, toTS,
		nodeID, fromTS, toTS,
	).Scan(&minRaw, &maxRaw, &min5m, &max5m, &min1h, &max1h)
	if err != nil {
		return nil, err
	}
	spans := make([]metricTableSpan, 0, len(metricTables))
	if minRaw.Valid && maxRaw.Valid {
		spans = append(spans, metricTableSpan{table: "metric_points", minTS: minRaw.Int64, maxTS: maxRaw.Int64})
	}
	if min5m.Valid && max5m.Valid {
		spans = append(spans, metricTableSpan{table: "metric_points_5m", minTS: min5m.Int64, maxTS: max5m.Int64})
	}
	if min1h.Valid && max1h.Valid {
		spans = append(spans, metricTableSpan{table: "metric_points_1h", minTS: min1h.Int64, maxTS: max1h.Int64})
	}
	return spans, nil
}

func metricSliceCapHint(fromTS, toTS, stepSec int64) int {
	if toTS <= fromTS || stepSec <= 0 {
		return 1
	}
	span := toTS - fromTS
	if span < 0 {
		return maxMetricSeriesPoints
	}
	capHint := span/stepSec + 2
	if capHint > maxMetricSeriesPoints {
		return maxMetricSeriesPoints
	}
	return int(capHint)
}

// MetricQueryCount returns the cumulative number of SQLite bucket aggregation queries executed by QueryMetrics.
func (s *Store) MetricQueryCount() int64 {
	return s.metricQueries.Load()
}

func parseMetricBucketAgg(raw string) (cnt int64, cpuSum, ramSum, diskSum, netInSum, netOutSum, load1Sum float64, maxTCP, maxUDP int, err error) {
	nextField := func() (string, error) {
		i := strings.IndexByte(raw, '|')
		if i < 0 {
			f := raw
			raw = ""
			return f, nil
		}
		f := raw[:i]
		raw = raw[i+1:]
		return f, nil
	}
	var f string
	if f, err = nextField(); err != nil {
		return
	}
	if cnt, err = strconv.ParseInt(f, 10, 64); err != nil {
		return
	}
	if f, err = nextField(); err != nil {
		return
	}
	if cpuSum, err = strconv.ParseFloat(f, 64); err != nil {
		return
	}
	if f, err = nextField(); err != nil {
		return
	}
	if ramSum, err = strconv.ParseFloat(f, 64); err != nil {
		return
	}
	if f, err = nextField(); err != nil {
		return
	}
	if diskSum, err = strconv.ParseFloat(f, 64); err != nil {
		return
	}
	if f, err = nextField(); err != nil {
		return
	}
	if netInSum, err = strconv.ParseFloat(f, 64); err != nil {
		return
	}
	if f, err = nextField(); err != nil {
		return
	}
	if netOutSum, err = strconv.ParseFloat(f, 64); err != nil {
		return
	}
	if f, err = nextField(); err != nil {
		return
	}
	if load1Sum, err = strconv.ParseFloat(f, 64); err != nil {
		return
	}
	if f, err = nextField(); err != nil {
		return
	}
	if maxTCP, err = strconv.Atoi(f); err != nil {
		return
	}
	if f, err = nextField(); err != nil {
		return
	}
	maxUDP, err = strconv.Atoi(f)
	return
}

func (s *Store) querySingleMetricTable(sp metricTableSpan, nodeID string, memTotal, diskTotal, fromTS, toTS, stepSec int64) ([]protocol.MetricPoint, error) {
	if fromTS < 0 {
		return s.querySingleMetricTableScan(sp.table, nodeID, memTotal, diskTotal, fromTS, toTS, stepSec)
	}
	firstBucket := (sp.minTS / stepSec) * stepSec
	lastBucket := (sp.maxTS / stepSec) * stepSec
	s.metricQueries.Add(1)
	rows, err := s.db.Query(
		metricTableBucketAggSQL(sp.table),
		firstBucket, stepSec, lastBucket-stepSec,
		nodeID, fromTS, stepSec, toTS,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]protocol.MetricPoint, 0, metricSliceCapHint(sp.minTS, sp.maxTS, stepSec))
	var bucketTS int64
	var payload sql.NullString
	for rows.Next() {
		if err := rows.Scan(&bucketTS, &payload); err != nil {
			return nil, err
		}
		if !payload.Valid {
			continue
		}
		cnt, cpuSum, ramSum, diskSum, netInSum, netOutSum, load1Sum, maxTCP, maxUDP, err := parseMetricBucketAgg(payload.String)
		if err != nil {
			return nil, err
		}
		if cnt > 0 {
			acc := metricBucketAcc{ts: bucketTS}
			acc.merge(cnt, cpuSum, ramSum, diskSum, netInSum, netOutSum, load1Sum, maxTCP, maxUDP)
			out = append(out, acc.toPoint(memTotal, diskTotal))
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Store) querySingleMetricTableScan(table, nodeID string, memTotal, diskTotal, fromTS, toTS, stepSec int64) ([]protocol.MetricPoint, error) {
	s.metricQueries.Add(1)
	rows, err := s.db.Query(metricTableQuerySQL(table), nodeID, fromTS, toTS)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]protocol.MetricPoint, 0, metricSliceCapHint(fromTS, toTS, stepSec))
	var acc metricBucketAcc
	var hasAcc bool
	var ts, ramUsed, diskUsed, netIn, netOut int64
	var cpu, load1 float64
	var tcpConns, udpConns int

	for rows.Next() {
		if err := rows.Scan(&ts, &cpu, &ramUsed, &diskUsed, &netIn, &netOut, &load1, &tcpConns, &udpConns); err != nil {
			return nil, err
		}
		bucketTS := (ts / stepSec) * stepSec
		if !hasAcc {
			acc.reset(bucketTS)
			hasAcc = true
		} else if bucketTS != acc.ts {
			out = append(out, acc.toPoint(memTotal, diskTotal))
			acc.reset(bucketTS)
		}
		acc.add(cpu, ramUsed, diskUsed, netIn, netOut, load1, tcpConns, udpConns)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if hasAcc {
		out = append(out, acc.toPoint(memTotal, diskTotal))
	}
	return out, nil
}

func (s *Store) queryMultiMetricTables(spans []metricTableSpan, nodeID string, memTotal, diskTotal, fromTS, toTS, stepSec int64) ([]protocol.MetricPoint, error) {
	if fromTS < 0 {
		return s.queryMultiMetricTablesScan(spans, nodeID, memTotal, diskTotal, fromTS, toTS, stepSec)
	}
	capHint := metricSliceCapHint(fromTS, toTS, stepSec)
	buckets := make([]metricBucketAcc, 0, capHint)
	idxByTS := make(map[int64]int, capHint)

	var bucketTS int64
	var payload sql.NullString

	for _, sp := range spans {
		firstBucket := (sp.minTS / stepSec) * stepSec
		lastBucket := (sp.maxTS / stepSec) * stepSec
		s.metricQueries.Add(1)
		rows, err := s.db.Query(
			metricTableBucketAggSQL(sp.table),
			firstBucket, stepSec, lastBucket-stepSec,
			nodeID, fromTS, stepSec, toTS,
		)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			if err := rows.Scan(&bucketTS, &payload); err != nil {
				_ = rows.Close()
				return nil, err
			}
			if !payload.Valid {
				continue
			}
			cnt, cpuSum, ramSum, diskSum, netInSum, netOutSum, load1Sum, maxTCP, maxUDP, err := parseMetricBucketAgg(payload.String)
			if err != nil {
				_ = rows.Close()
				return nil, err
			}
			if cnt <= 0 {
				continue
			}
			idx, ok := idxByTS[bucketTS]
			if !ok {
				idx = len(buckets)
				buckets = append(buckets, metricBucketAcc{ts: bucketTS})
				idxByTS[bucketTS] = idx
			}
			buckets[idx].merge(cnt, cpuSum, ramSum, diskSum, netInSum, netOutSum, load1Sum, maxTCP, maxUDP)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
	}

	sort.Slice(buckets, func(i, j int) bool {
		return buckets[i].ts < buckets[j].ts
	})

	out := make([]protocol.MetricPoint, len(buckets))
	for i := range buckets {
		out[i] = buckets[i].toPoint(memTotal, diskTotal)
	}
	return out, nil
}

func (s *Store) queryMultiMetricTablesScan(spans []metricTableSpan, nodeID string, memTotal, diskTotal, fromTS, toTS, stepSec int64) ([]protocol.MetricPoint, error) {
	capHint := metricSliceCapHint(fromTS, toTS, stepSec)
	buckets := make([]metricBucketAcc, 0, capHint)
	idxByTS := make(map[int64]int, capHint)

	var ts, ramUsed, diskUsed, netIn, netOut int64
	var cpu, load1 float64
	var tcpConns, udpConns int

	for _, sp := range spans {
		s.metricQueries.Add(1)
		rows, err := s.db.Query(metricTableQuerySQL(sp.table), nodeID, fromTS, toTS)
		if err != nil {
			return nil, err
		}
		curIdx := -1
		var curBucketTS int64
		for rows.Next() {
			if err := rows.Scan(&ts, &cpu, &ramUsed, &diskUsed, &netIn, &netOut, &load1, &tcpConns, &udpConns); err != nil {
				_ = rows.Close()
				return nil, err
			}
			bucketTS := (ts / stepSec) * stepSec
			if curIdx < 0 || bucketTS != curBucketTS {
				if idx, ok := idxByTS[bucketTS]; ok {
					curIdx = idx
				} else {
					curIdx = len(buckets)
					buckets = append(buckets, metricBucketAcc{ts: bucketTS})
					idxByTS[bucketTS] = curIdx
				}
				curBucketTS = bucketTS
			}
			buckets[curIdx].add(cpu, ramUsed, diskUsed, netIn, netOut, load1, tcpConns, udpConns)
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
	}

	sort.Slice(buckets, func(i, j int) bool {
		return buckets[i].ts < buckets[j].ts
	})

	out := make([]protocol.MetricPoint, len(buckets))
	for i := range buckets {
		out[i] = buckets[i].toPoint(memTotal, diskTotal)
	}
	return out, nil
}

// QueryMetrics 按时间窗口和步长降采样查询历史负载序列（保证前端图表控制在 200-300 点内，显式步长不超过 1000 点）
func (s *Store) QueryMetrics(nodeID string, memTotal, diskTotal int64, fromTS, toTS, stepSec int64) ([]protocol.MetricPoint, error) {
	if fromTS > toTS {
		return []protocol.MetricPoint{}, nil
	}
	stepSec = resolveMetricStep(fromTS, toTS, stepSec)

	spans, err := s.intersectingMetricTables(nodeID, fromTS, toTS)
	if err != nil {
		return nil, err
	}
	switch len(spans) {
	case 0:
		return []protocol.MetricPoint{}, nil
	case 1:
		return s.querySingleMetricTable(spans[0], nodeID, memTotal, diskTotal, fromTS, toTS, stepSec)
	default:
		return s.queryMultiMetricTables(spans, nodeID, memTotal, diskTotal, fromTS, toTS, stepSec)
	}
}

// ProbeQueryCount returns the total number of SQLite probe read queries executed by the store.
func (s *Store) ProbeQueryCount() int64 {
	return s.probeQueries.Load()
}

func resolveProbeStep(fromTS, toTS, stepSec int64) int64 {
	span := toTS - fromTS
	if span <= 0 {
		if stepSec > 0 {
			return stepSec
		}
		return 1
	}
	if stepSec <= 0 {
		switch {
		case span <= 3600:
			stepSec = 15
		case span <= 4*3600:
			stepSec = 60
		case span <= 24*3600:
			stepSec = 300
		default:
			stepSec = (span + targetProbeSeriesPoints - 1) / targetProbeSeriesPoints
		}
	}
	if maxBuckets := int64(maxProbeSeriesPoints - 2); span > maxBuckets {
		minStep := span/maxBuckets + 1
		if stepSec < minStep {
			stepSec = minStep
		}
	}
	if stepSec < 1 {
		stepSec = 1
	}
	return stepSec
}

type probeBucketAcc struct {
	ts       int64
	okSum    float64
	okCnt    int
	totalCnt int
}

func addProbeBucketSample(buckets []probeBucketAcc, bucketTS int64, totalCnt, okCnt int, okSum float64) []probeBucketAcc {
	n := len(buckets)
	if n > 0 {
		last := &buckets[n-1]
		if last.ts == bucketTS {
			last.totalCnt += totalCnt
			last.okCnt += okCnt
			last.okSum += okSum
			return buckets
		}
		if bucketTS > last.ts {
			return append(buckets, probeBucketAcc{ts: bucketTS, okSum: okSum, okCnt: okCnt, totalCnt: totalCnt})
		}
		idx := sort.Search(n, func(i int) bool { return buckets[i].ts >= bucketTS })
		if idx < n && buckets[idx].ts == bucketTS {
			buckets[idx].totalCnt += totalCnt
			buckets[idx].okCnt += okCnt
			buckets[idx].okSum += okSum
			return buckets
		}
		buckets = append(buckets, probeBucketAcc{})
		copy(buckets[idx+1:], buckets[idx:])
		buckets[idx] = probeBucketAcc{ts: bucketTS, okSum: okSum, okCnt: okCnt, totalCnt: totalCnt}
		return buckets
	}
	return append(buckets, probeBucketAcc{ts: bucketTS, okSum: okSum, okCnt: okCnt, totalCnt: totalCnt})
}

func finalizeProbeBuckets(buckets []probeBucketAcc) []protocol.ProbeSeriesPoint {
	pts := make([]protocol.ProbeSeriesPoint, len(buckets))
	for i, b := range buckets {
		lat := -1.0
		if b.okCnt > 0 {
			lat = math.Round((b.okSum/float64(b.okCnt))*10) / 10
		}
		pts[i] = protocol.ProbeSeriesPoint{TS: b.ts, LatencyMs: lat}
	}
	return pts
}

func (s *Store) QueryProbes(nodeID, taskID string, fromTS, toTS int64) ([]protocol.ProbeSeriesPoint, float64, float64, error) {
	s.probeQueries.Add(1)
	rows, err := s.db.Query(`
		SELECT ts, latency_ms FROM probe_points
		WHERE node_id = ? AND task_id = ? AND ts >= ? AND ts <= ?
		ORDER BY ts ASC
	`, nodeID, taskID, fromTS, toTS)
	if err != nil {
		return nil, 0, 0, err
	}
	defer rows.Close()

	pts := []protocol.ProbeSeriesPoint{}
	var sum float64
	var okCnt, totalCnt int
	for rows.Next() {
		var pt protocol.ProbeSeriesPoint
		if err := rows.Scan(&pt.TS, &pt.LatencyMs); err != nil {
			return nil, 0, 0, err
		}
		totalCnt++
		if pt.LatencyMs >= 0 {
			sum += pt.LatencyMs
			okCnt++
		}
		pts = append(pts, pt)
	}
	avgMs := 0.0
	lossPct := 0.0
	if okCnt > 0 {
		avgMs = math.Round((sum/float64(okCnt))*10) / 10
	}
	if totalCnt > 0 {
		lossPct = math.Round((float64(totalCnt-okCnt)/float64(totalCnt))*1000) / 10
	}
	return pts, avgMs, lossPct, rows.Err()
}

// QueryNodeProbes batches all requested probe tasks for a single node into one SQLite query,
// downsampling returned points by stepSec (auto-selected and capped when <= 0 or too small)
// while computing exact avg_ms and loss_pct over the full sample set (including unflushed pBuf).
func (s *Store) QueryNodeProbes(nodeID string, taskIDs []string, fromTS, toTS, stepSec int64) (map[string]NodeProbeSeries, error) {
	if len(taskIDs) == 0 || fromTS > toTS {
		return map[string]NodeProbeSeries{}, nil
	}

	taskSet := make(map[string]struct{}, len(taskIDs))
	uniqueTasks := make([]string, 0, len(taskIDs))
	for _, tid := range taskIDs {
		if _, seen := taskSet[tid]; seen {
			continue
		}
		taskSet[tid] = struct{}{}
		uniqueTasks = append(uniqueTasks, tid)
	}

	effStep := resolveProbeStep(fromTS, toTS, stepSec)

	try1h := effStep >= rollup1hBucketSec || (stepSec <= 0 && toTS-fromTS > probeMatrixRollupSpan)
	if try1h {
		if cStart, cEnd, ok, err := s.probeRollupCoverage("probe_points_1h", rollup1hBucketSec, fromTS, toTS); err != nil {
			return nil, err
		} else if ok {
			return s.queryNodeProbesRollup("probe_points_1h", nodeID, uniqueTasks, taskSet, fromTS, toTS, cStart, cEnd, effStep)
		}
	}
	if effStep >= rollup5mBucketSec {
		if cStart, cEnd, ok, err := s.probeRollupCoverage("probe_points_5m", rollup5mBucketSec, fromTS, toTS); err != nil {
			return nil, err
		} else if ok {
			return s.queryNodeProbesRollup("probe_points_5m", nodeID, uniqueTasks, taskSet, fromTS, toTS, cStart, cEnd, effStep)
		}
	}

	placeholders := strings.Repeat("?,", len(uniqueTasks))
	placeholders = placeholders[:len(placeholders)-1]
	query := fmt.Sprintf(`
		SELECT
			task_id,
			CAST(ts / ? AS INTEGER) * ? AS bucket_ts,
			COUNT(*),
			SUM(CASE WHEN latency_ms >= 0 THEN 1 ELSE 0 END),
			COALESCE(SUM(CASE WHEN latency_ms >= 0 THEN latency_ms ELSE 0.0 END), 0.0)
		FROM probe_points
		WHERE node_id = ? AND task_id IN (%s) AND ts >= ? AND ts <= ?
		GROUP BY task_id, bucket_ts
		ORDER BY task_id ASC, bucket_ts ASC
	`, placeholders)

	args := make([]any, 0, 5+len(uniqueTasks))
	args = append(args, effStep, effStep, nodeID)
	for _, tid := range uniqueTasks {
		args = append(args, tid)
	}
	args = append(args, fromTS, toTS)

	s.probeQueries.Add(1)
	s.probeRawQueries.Add(1)
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type taskAcc struct {
		buckets  []probeBucketAcc
		okSum    float64
		okCnt    int
		totalCnt int
	}
	byTask := make(map[string]*taskAcc, len(uniqueTasks))

	var tidRaw sql.RawBytes
	for rows.Next() {
		var bucketTS int64
		var totalCnt, okCnt int
		var okSum float64
		if err := rows.Scan(&tidRaw, &bucketTS, &totalCnt, &okCnt, &okSum); err != nil {
			return nil, err
		}
		a := byTask[string(tidRaw)]
		if a == nil {
			tid := string(tidRaw)
			a = &taskAcc{}
			byTask[tid] = a
		}
		a.totalCnt += totalCnt
		a.okCnt += okCnt
		a.okSum += okSum
		a.buckets = addProbeBucketSample(a.buckets, bucketTS, totalCnt, okCnt, okSum)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Merge unflushed buffered probe samples matching (nodeID, taskIDs, [fromTS, toTS]).
	matchedBuf := s.snapshotProbeBuf(nodeID, "", nil, taskSet, fromTS, toTS)

	for _, p := range matchedBuf {
		a := byTask[p.TaskID]
		if a == nil {
			a = &taskAcc{}
			byTask[p.TaskID] = a
		}
		bucketTS := (p.TS / effStep) * effStep
		a.totalCnt++
		if p.LatencyMs >= 0 {
			a.okCnt++
			a.okSum += p.LatencyMs
			a.buckets = addProbeBucketSample(a.buckets, bucketTS, 1, 1, p.LatencyMs)
		} else {
			a.buckets = addProbeBucketSample(a.buckets, bucketTS, 1, 0, 0)
		}
	}

	out := make(map[string]NodeProbeSeries, len(byTask))
	for tid, a := range byTask {
		var avgMs, lossPct float64
		if a.okCnt > 0 {
			avgMs = math.Round((a.okSum/float64(a.okCnt))*10) / 10
		}
		if a.totalCnt > 0 {
			lossPct = math.Round((float64(a.totalCnt-a.okCnt)/float64(a.totalCnt))*1000) / 10
		}
		out[tid] = NodeProbeSeries{
			AvgMs:       avgMs,
			LossPct:     lossPct,
			SampleCount: a.totalCnt,
			Points:      finalizeProbeBuckets(a.buckets),
		}
	}
	return out, nil
}

// QueryRecentNodeProbeStats 汇总最近窗口内（已落库 + 尚未刷盘缓冲区）各节点的探测均值延迟与丢包率，供告警引擎评估 ping_ms / ping_loss。
func (s *Store) QueryRecentNodeProbeStats(sinceTS int64) (map[string]NodeProbeWindowStat, error) {
	byNode, _, err := s.QueryRecentProbeStats(sinceTS)
	return byNode, err
}

// QueryRecentProbeStats simultaneously returns node-aggregated and per-(node, task) probe window stats.
func (s *Store) QueryRecentProbeStats(sinceTS int64) (map[string]NodeProbeWindowStat, map[NodeTaskKey]NodeProbeWindowStat, error) {
	type acc struct {
		sumMs float64
		ok    int
		total int
	}
	byNode := make(map[string]*acc)
	byNodeTask := make(map[NodeTaskKey]*acc)

	addCounts := func(nid, tid string, total, ok int, sumMs float64) {
		a := byNode[nid]
		if a == nil {
			a = &acc{}
			byNode[nid] = a
		}
		a.total += total
		a.ok += ok
		a.sumMs += sumMs

		if tid != "" {
			k := NodeTaskKey{NodeID: nid, TaskID: tid}
			ta := byNodeTask[k]
			if ta == nil {
				ta = &acc{}
				byNodeTask[k] = ta
			}
			ta.total += total
			ta.ok += ok
			ta.sumMs += sumMs
		}
	}

	s.probeQueries.Add(1)
	s.probeRawQueries.Add(1)
	rows, err := s.db.Query(`
		SELECT
			node_id,
			task_id,
			COUNT(*),
			SUM(CASE WHEN latency_ms >= 0 THEN 1 ELSE 0 END),
			COALESCE(SUM(CASE WHEN latency_ms >= 0 THEN latency_ms ELSE 0.0 END), 0.0)
		FROM probe_points
		WHERE ts >= ?
		GROUP BY +node_id, +task_id
	`, sinceTS)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var nid, tid string
		var total, okCnt int
		var sumMs float64
		if err := rows.Scan(&nid, &tid, &total, &okCnt, &sumMs); err != nil {
			return nil, nil, err
		}
		addCounts(nid, tid, total, okCnt, sumMs)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}

	// 合并内存中尚未刷盘的探测点，确保秒级实时评估
	s.mu.Lock()
	for _, p := range s.pBuf {
		if p.TS < sinceTS {
			continue
		}
		if p.LatencyMs >= 0 {
			addCounts(p.NodeID, p.TaskID, 1, 1, p.LatencyMs)
		} else {
			addCounts(p.NodeID, p.TaskID, 1, 0, 0)
		}
	}
	s.mu.Unlock()

	finalize := func(a *acc) NodeProbeWindowStat {
		var avg float64
		if a.ok > 0 {
			avg = math.Round((a.sumMs/float64(a.ok))*10) / 10
		}
		loss := math.Round((float64(a.total-a.ok)/float64(a.total))*1000) / 10
		return NodeProbeWindowStat{
			AvgLatencyMs: avg,
			LossPct:      loss,
			SampleCount:  a.total,
		}
	}

	outNode := make(map[string]NodeProbeWindowStat, len(byNode))
	for nid, a := range byNode {
		if a.total > 0 {
			outNode[nid] = finalize(a)
		}
	}
	outTask := make(map[NodeTaskKey]NodeProbeWindowStat, len(byNodeTask))
	for k, a := range byNodeTask {
		if a.total > 0 {
			outTask[k] = finalize(a)
		}
	}
	return outNode, outTask, nil
}

// QueryRecentProbePoints returns all raw probe rows with sinceTS <= ts <= untilTS from SQLite
// plus any unflushed rows in the in-memory probe buffer. Used once at Hub startup
// to seed the rolling in-memory probe stats aggregator.
func (s *Store) QueryRecentProbePoints(sinceTS, untilTS int64) ([]ProbeRow, error) {
	if untilTS < sinceTS {
		return nil, nil
	}
	s.probeQueries.Add(1)
	s.probeRawQueries.Add(1)
	rows, err := s.db.Query(`
		SELECT node_id, task_id, ts, latency_ms
		FROM probe_points
		WHERE ts >= ? AND ts <= ?
	`, sinceTS, untilTS)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []ProbeRow
	for rows.Next() {
		var r ProbeRow
		if err := rows.Scan(&r.NodeID, &r.TaskID, &r.TS, &r.LatencyMs); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	s.mu.Lock()
	for _, p := range s.pBuf {
		if p.TS < sinceTS || p.TS > untilTS {
			continue
		}
		out = append(out, p)
	}
	s.mu.Unlock()
	return out, nil
}

// QueryProbeTaskStats returns per-node probe series and aggregates for a single probe task in one query.
func (s *Store) QueryProbeTaskStats(taskID string, fromTS, toTS int64) (map[string]ProbeTaskNodeSeries, error) {
	return s.QueryProbeTaskStatsWithOptions(taskID, fromTS, toTS, ProbeTaskStatsOptions{
		StepSec:       1,
		IncludePoints: true,
	})
}

// QueryProbeTaskStatsWithOptions returns per-node probe aggregates (computed from the full sample set)
// and optionally downsampled point series for a single probe task in one query.
func (s *Store) QueryProbeTaskStatsWithOptions(taskID string, fromTS, toTS int64, opts ProbeTaskStatsOptions) (map[string]ProbeTaskNodeSeries, error) {
	if (opts.NodeIDs != nil && len(opts.NodeIDs) == 0) || fromTS > toTS {
		return map[string]ProbeTaskNodeSeries{}, nil
	}

	var effStep int64
	if opts.IncludePoints {
		effStep = resolveProbeStep(fromTS, toTS, opts.StepSec)
	}

	if span := toTS - fromTS; span >= probeMatrixRollup5mSpan {
		if span >= probeMatrixRollupSpan {
			try1h := !opts.IncludePoints || effStep >= rollup1hBucketSec || (opts.StepSec <= 0 && span > probeMatrixRollupSpan)
			if try1h {
				if cStart, cEnd, ok, err := s.probeRollupCoverage("probe_points_1h", rollup1hBucketSec, fromTS, toTS); err != nil {
					return nil, err
				} else if ok {
					return s.queryProbeTaskStatsRollup("probe_points_1h", taskID, fromTS, toTS, cStart, cEnd, opts, effStep)
				}
			}
		}
		if !opts.IncludePoints || effStep >= rollup5mBucketSec {
			if cStart, cEnd, ok, err := s.probeRollupCoverage("probe_points_5m", rollup5mBucketSec, fromTS, toTS); err != nil {
				return nil, err
			} else if ok {
				return s.queryProbeTaskStatsRollup("probe_points_5m", taskID, fromTS, toTS, cStart, cEnd, opts, effStep)
			}
		}
	}

	// Fast path: when caller supplies matching node IDs, query via PRIMARY KEY (node_id, task_id, ts)
	// so rows stream sequentially per node in ts order with zero secondary-index lookups and zero temp B-tree,
	// allowing us to reuse a single okVals slice across all nodes.
	if len(opts.NodeIDs) > 0 {
		nodeSet := make(map[string]struct{}, len(opts.NodeIDs))
		uniqueNodes := make([]string, 0, len(opts.NodeIDs))
		for _, nid := range opts.NodeIDs {
			if _, seen := nodeSet[nid]; seen {
				continue
			}
			nodeSet[nid] = struct{}{}
			uniqueNodes = append(uniqueNodes, nid)
		}

		// Snapshot matching unflushed buffer rows grouped by node_id up front.
		var bufByNode map[string][]ProbeRow
		if matched := s.snapshotProbeBuf("", taskID, nodeSet, nil, fromTS, toTS); len(matched) > 0 {
			bufByNode = make(map[string][]ProbeRow)
			for _, p := range matched {
				bufByNode[p.NodeID] = append(bufByNode[p.NodeID], p)
			}
		}

		placeholders := strings.Repeat("?,", len(uniqueNodes))
		placeholders = placeholders[:len(placeholders)-1]
		var query string
		if opts.IncludePoints {
			query = fmt.Sprintf(`
				SELECT node_id, ts, latency_ms FROM probe_points
				WHERE node_id IN (%s) AND task_id = ? AND ts >= ? AND ts <= ?
			`, placeholders)
		} else {
			query = fmt.Sprintf(`
				SELECT node_id, latency_ms FROM probe_points
				WHERE node_id IN (%s) AND task_id = ? AND ts >= ? AND ts <= ?
			`, placeholders)
		}
		args := make([]any, 0, len(uniqueNodes)+3)
		for _, nid := range uniqueNodes {
			args = append(args, nid)
		}
		args = append(args, taskID, fromTS, toTS)

		s.probeQueries.Add(1)
		s.probeRawQueries.Add(1)
		rows, err := s.db.Query(query, args...)
		if err != nil {
			return nil, err
		}
		defer rows.Close()

		out := make(map[string]ProbeTaskNodeSeries, len(uniqueNodes))
		var curNode string
		var hasNode bool
		var sum, jitterSum, prevOK float64
		var okCnt, totalCnt int
		var hasPrev bool
		var okVals []float64
		var buckets []probeBucketAcc

		addSample := func(ts int64, latencyMs float64) {
			totalCnt++
			if latencyMs >= 0 {
				sum += latencyMs
				okCnt++
				okVals = append(okVals, latencyMs)
				if hasPrev {
					jitterSum += math.Abs(latencyMs - prevOK)
				}
				prevOK = latencyMs
				hasPrev = true
				if opts.IncludePoints {
					buckets = addProbeBucketSample(buckets, (ts/effStep)*effStep, 1, 1, latencyMs)
				}
			} else if opts.IncludePoints {
				buckets = addProbeBucketSample(buckets, (ts/effStep)*effStep, 1, 0, 0)
			}
		}

		finalizeCurrent := func() {
			if !hasNode {
				return
			}
			if extra, ok := bufByNode[curNode]; ok {
				for _, p := range extra {
					addSample(p.TS, p.LatencyMs)
				}
				delete(bufByNode, curNode)
			}
			var avgMs, p95Ms, p99Ms, jitterMs, lossPct float64
			if okCnt > 0 {
				avgMs = math.Round((sum/float64(okCnt))*10) / 10
				if len(okVals) >= 2 {
					jitterMs = math.Round((jitterSum/float64(len(okVals)-1))*10) / 10
				}
				sort.Float64s(okVals)
				p95Ms = math.Round(percentileSorted(okVals, 0.95)*10) / 10
				p99Ms = math.Round(percentileSorted(okVals, 0.99)*10) / 10
			}
			if totalCnt > 0 {
				lossPct = math.Round((float64(totalCnt-okCnt)/float64(totalCnt))*1000) / 10
			}
			var pts []protocol.ProbeSeriesPoint
			if opts.IncludePoints {
				pts = finalizeProbeBuckets(buckets)
			}
			out[curNode] = ProbeTaskNodeSeries{
				AvgMs:       avgMs,
				P95Ms:       p95Ms,
				P99Ms:       p99Ms,
				JitterMs:    jitterMs,
				LossPct:     lossPct,
				SampleCount: totalCnt,
				Points:      pts,
			}
			// Reset accumulators and reuse backing slices for next node
			sum, jitterSum, prevOK = 0, 0, 0
			okCnt, totalCnt = 0, 0
			hasPrev = false
			okVals = okVals[:0]
			buckets = buckets[:0]
		}

		var nidRaw sql.RawBytes
		if opts.IncludePoints {
			for rows.Next() {
				var ts int64
				var latencyMs float64
				if err := rows.Scan(&nidRaw, &ts, &latencyMs); err != nil {
					return nil, err
				}
				if !hasNode || string(nidRaw) != curNode {
					finalizeCurrent()
					curNode = string(nidRaw)
					hasNode = true
				}
				addSample(ts, latencyMs)
			}
		} else {
			for rows.Next() {
				var latencyMs float64
				if err := rows.Scan(&nidRaw, &latencyMs); err != nil {
					return nil, err
				}
				if !hasNode || string(nidRaw) != curNode {
					finalizeCurrent()
					curNode = string(nidRaw)
					hasNode = true
				}
				addSample(0, latencyMs)
			}
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
		finalizeCurrent()

		// Handle any nodes that only had unflushed buffered samples
		for nid, extra := range bufByNode {
			curNode = nid
			hasNode = true
			for _, p := range extra {
				addSample(p.TS, p.LatencyMs)
			}
			delete(bufByNode, nid)
			finalizeCurrent()
		}
		return out, nil
	}

	type nodeAcc struct {
		buckets   []probeBucketAcc
		okVals    []float64
		sum       float64
		okCnt     int
		totalCnt  int
		jitterSum float64
		prevOK    float64
		hasPrev   bool
	}
	byNode := make(map[string]*nodeAcc)

	addSample := func(a *nodeAcc, ts int64, latencyMs float64) {
		a.totalCnt++
		if latencyMs >= 0 {
			a.sum += latencyMs
			a.okCnt++
			a.okVals = append(a.okVals, latencyMs)
			if a.hasPrev {
				a.jitterSum += math.Abs(latencyMs - a.prevOK)
			}
			a.prevOK = latencyMs
			a.hasPrev = true
			if opts.IncludePoints {
				a.buckets = addProbeBucketSample(a.buckets, (ts/effStep)*effStep, 1, 1, latencyMs)
			}
		} else if opts.IncludePoints {
			a.buckets = addProbeBucketSample(a.buckets, (ts/effStep)*effStep, 1, 0, 0)
		}
	}

	s.probeQueries.Add(1)
	s.probeRawQueries.Add(1)
	rows, err := s.db.Query(`
		SELECT node_id, ts, latency_ms FROM probe_points
		WHERE task_id = ? AND ts >= ? AND ts <= ?
		ORDER BY ts ASC
	`, taskID, fromTS, toTS)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var nidRaw sql.RawBytes
	for rows.Next() {
		var ts int64
		var latencyMs float64
		if err := rows.Scan(&nidRaw, &ts, &latencyMs); err != nil {
			return nil, err
		}
		a := byNode[string(nidRaw)]
		if a == nil {
			nid := string(nidRaw)
			a = &nodeAcc{}
			byNode[nid] = a
		}
		addSample(a, ts, latencyMs)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	matchedBuf := s.snapshotProbeBuf("", taskID, nil, nil, fromTS, toTS)
	for _, p := range matchedBuf {
		a := byNode[p.NodeID]
		if a == nil {
			a = &nodeAcc{}
			byNode[p.NodeID] = a
		}
		addSample(a, p.TS, p.LatencyMs)
	}

	out := make(map[string]ProbeTaskNodeSeries, len(byNode))
	for nid, a := range byNode {
		total := a.totalCnt
		var avgMs, p95Ms, p99Ms, jitterMs, lossPct float64
		if a.okCnt > 0 {
			avgMs = math.Round((a.sum/float64(a.okCnt))*10) / 10
			if len(a.okVals) >= 2 {
				jitterMs = math.Round((a.jitterSum/float64(len(a.okVals)-1))*10) / 10
			}
			sort.Float64s(a.okVals)
			p95Ms = math.Round(percentileSorted(a.okVals, 0.95)*10) / 10
			p99Ms = math.Round(percentileSorted(a.okVals, 0.99)*10) / 10
		}
		if total > 0 {
			lossPct = math.Round((float64(total-a.okCnt)/float64(total))*1000) / 10
		}
		var pts []protocol.ProbeSeriesPoint
		if opts.IncludePoints {
			pts = finalizeProbeBuckets(a.buckets)
		}
		out[nid] = ProbeTaskNodeSeries{
			AvgMs:       avgMs,
			P95Ms:       p95Ms,
			P99Ms:       p99Ms,
			JitterMs:    jitterMs,
			LossPct:     lossPct,
			SampleCount: total,
			Points:      pts,
		}
	}
	return out, nil
}

func percentileSorted(sorted []float64, q float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	if len(sorted) == 1 {
		return sorted[0]
	}
	idx := int(math.Ceil(q*float64(len(sorted)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}
