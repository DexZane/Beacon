package ts

import (
	"database/sql"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	_ "modernc.org/sqlite"

	"beacon/internal/protocol"
)

const (
	maxBufferPoints = 50000

	rollup5mBucketSec    = 300
	rollup5mWindowSec    = 300 // 5 minutes (1 x 300s bucket)
	rollup1hBucketSec    = 3600
	rollup1hWindowSec    = 6 * 3600 // 6 hours (6 x 3600s buckets)
	pruneRawMetricWinSec = 900
	prune5mMetricWinSec  = 12 * 3600
	prune1hMetricWinSec  = 7 * 24 * 3600
	pruneProbeWinSec     = 900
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

type ProbeTaskNodeSeries struct {
	AvgMs       float64
	P95Ms       float64
	P99Ms       float64
	JitterMs    float64
	LossPct     float64
	SampleCount int
	Points      []protocol.ProbeSeriesPoint
}

type Options struct {
	LowMemory bool
}

type Store struct {
	db      *sql.DB
	dbPath  string
	writeMu sync.Mutex
	mu      sync.Mutex
	mBuf    []MetricRow
	pBuf    []ProbeRow
	stopCh  chan struct{}
	wg      sync.WaitGroup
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
		db:     db,
		dbPath: dbPath,
		stopCh: make(chan struct{}),
	}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	s.startBackground()
	return s, nil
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

CREATE INDEX IF NOT EXISTS idx_metric_points_ts ON metric_points(ts);
CREATE INDEX IF NOT EXISTS idx_metric_points_5m_ts ON metric_points_5m(ts);
CREATE INDEX IF NOT EXISTS idx_metric_points_1h_ts ON metric_points_1h(ts);
CREATE INDEX IF NOT EXISTS idx_probe_points_ts_latency ON probe_points(ts, latency_ms);
DROP INDEX IF EXISTS idx_probe_points_ts;
CREATE INDEX IF NOT EXISTS idx_probe_points_task_ts ON probe_points(task_id, ts);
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

func (s *Store) startBackground() {
	s.wg.Add(2)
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

func (s *Store) EnqueueProbe(r ProbeRow) {
	s.mu.Lock()
	if len(s.pBuf) >= maxBufferPoints {
		s.pBuf = s.pBuf[1:]
	}
	s.pBuf = append(s.pBuf, r)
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
	s.mu.Unlock()

	if err := s.writeBatch(metrics, probes); err != nil {
		s.requeueFailed(metrics, probes)
		return err
	}
	return nil
}

func (s *Store) writeBatch(metrics []MetricRow, probes []ProbeRow) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if len(metrics) > 0 {
		stmt, err := tx.Prepare(`
			INSERT OR REPLACE INTO metric_points(
				node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
				net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`)
		if err != nil {
			return err
		}
		for _, m := range metrics {
			if _, err := stmt.Exec(
				m.NodeID, m.TS, m.CPU, m.RAMUsed, m.DiskUsed,
				m.NetInBps, m.NetOutBps, m.NetTotalIn, m.NetTotalOut, m.Load1, m.Uptime,
				m.TCPConns, m.UDPConns,
			); err != nil {
				_ = stmt.Close()
				return err
			}
		}
		_ = stmt.Close()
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

	return tx.Commit()
}

func (s *Store) minTSBefore(table string, cutoff int64) (int64, bool, error) {
	var minTS sql.NullInt64
	err := s.db.QueryRow(fmt.Sprintf(`SELECT MIN(ts) FROM %s WHERE ts < ?`, table), cutoff).Scan(&minTS)
	if err != nil {
		return 0, false, err
	}
	return minTS.Int64, minTS.Valid, nil
}

func (s *Store) minTSInRange(table string, fromTS, cutoff int64) (int64, bool, error) {
	var minTS sql.NullInt64
	err := s.db.QueryRow(fmt.Sprintf(`SELECT MIN(ts) FROM %s WHERE ts >= ? AND ts < ?`, table), fromTS, cutoff).Scan(&minTS)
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

func (s *Store) rollupMetrics5mChunk(lo, hi int64) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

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
	return tx.Commit()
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
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.Exec(`
		INSERT OR REPLACE INTO metric_points_1h(
			node_id, ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps,
			net_total_in, net_total_out, load1, uptime, tcp_conns, udp_conns
		)
		SELECT node_id,
		       CAST(ts / 3600 AS INTEGER) * 3600 AS bucket_ts,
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
		FROM metric_points_5m
		WHERE ts >= ? AND ts < ?
		GROUP BY +node_id, bucket_ts
	`, lo, hi); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM metric_points_5m WHERE ts >= ? AND ts < ?`, lo, hi); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) deleteBeforeInChunks(table string, cutoff, windowSec int64) error {
	if s.isStopping() {
		return nil
	}
	lo, ok, err := s.minTSBefore(table, cutoff)
	if err != nil || !ok {
		return err
	}

	delSQL := fmt.Sprintf(`DELETE FROM %s WHERE ts >= ? AND ts < ?`, table)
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
		if hi >= cutoff {
			break
		}
		nextMin, hasNext, err := s.minTSInRange(table, hi, cutoff)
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
	if err := s.deleteBeforeInChunks("probe_points", probeCutoff, pruneProbeWinSec); err != nil {
		return err
	}

	for _, pragma := range []string{
		`PRAGMA incremental_vacuum(200)`,
		`PRAGMA wal_checkpoint(PASSIVE)`,
		`PRAGMA optimize`,
	} {
		if s.isStopping() {
			return nil
		}
		s.writeMu.Lock()
		_, _ = s.db.Exec(pragma)
		s.writeMu.Unlock()
	}
	return nil
}

// QueryMetrics 按时间窗口和步长降采样查询历史负载序列（保证前端图表控制在 200-300 点内）
func (s *Store) QueryMetrics(nodeID string, memTotal, diskTotal int64, fromTS, toTS, stepSec int64) ([]protocol.MetricPoint, error) {
	if stepSec <= 0 {
		span := toTS - fromTS
		if span <= 3600 {
			stepSec = 15
		} else if span <= 4*3600 {
			stepSec = 60
		} else {
			stepSec = 300
		}
	}
	rows, err := s.db.Query(`
		SELECT CAST(ts / ? AS INTEGER) * ? AS bucket_ts,
		       AVG(cpu), AVG(ram_used), AVG(disk_used),
		       AVG(net_in_bps), AVG(net_out_bps), AVG(load1),
		       MAX(tcp_conns), MAX(udp_conns)
		FROM (
			SELECT ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, load1, tcp_conns, udp_conns
			FROM metric_points
			WHERE node_id = ? AND ts >= ? AND ts <= ?
			UNION ALL
			SELECT ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, load1, tcp_conns, udp_conns
			FROM metric_points_5m
			WHERE node_id = ? AND ts >= ? AND ts <= ?
			UNION ALL
			SELECT ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, load1, tcp_conns, udp_conns
			FROM metric_points_1h
			WHERE node_id = ? AND ts >= ? AND ts <= ?
		)
		GROUP BY bucket_ts
		ORDER BY bucket_ts ASC
	`, stepSec, stepSec, nodeID, fromTS, toTS, nodeID, fromTS, toTS, nodeID, fromTS, toTS)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []protocol.MetricPoint{}
	for rows.Next() {
		var ts int64
		var cpu, ramUsed, diskUsed, netIn, netOut, load1, tcpConns, udpConns float64
		if err := rows.Scan(&ts, &cpu, &ramUsed, &diskUsed, &netIn, &netOut, &load1, &tcpConns, &udpConns); err != nil {
			return nil, err
		}
		ramPct := 0.0
		if memTotal > 0 {
			ramPct = math.Round((ramUsed/float64(memTotal))*1000) / 10
		}
		diskPct := 0.0
		if diskTotal > 0 {
			diskPct = math.Round((diskUsed/float64(diskTotal))*1000) / 10
		}
		out = append(out, protocol.MetricPoint{
			TS:        ts,
			CPU:       math.Round(cpu*10) / 10,
			RAMPct:    ramPct,
			DiskPct:   diskPct,
			NetInBps:  int64(netIn),
			NetOutBps: int64(netOut),
			Load1:     math.Round(load1*100) / 100,
			TCPConns:  int(math.Round(tcpConns)),
			UDPConns:  int(math.Round(udpConns)),
		})
	}
	return out, rows.Err()
}

func (s *Store) QueryProbes(nodeID, taskID string, fromTS, toTS int64) ([]protocol.ProbeSeriesPoint, float64, float64, error) {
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

// QueryProbeTaskStats returns per-node probe series and aggregates for a single probe task in one query.
func (s *Store) QueryProbeTaskStats(taskID string, fromTS, toTS int64) (map[string]ProbeTaskNodeSeries, error) {
	type acc struct {
		pts   []protocol.ProbeSeriesPoint
		sum   float64
		okCnt int
	}
	byNode := make(map[string]*acc)

	rows, err := s.db.Query(`
		SELECT node_id, ts, latency_ms FROM probe_points
		WHERE task_id = ? AND ts >= ? AND ts <= ?
		ORDER BY node_id ASC, ts ASC
	`, taskID, fromTS, toTS)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var nid string
		var pt protocol.ProbeSeriesPoint
		if err := rows.Scan(&nid, &pt.TS, &pt.LatencyMs); err != nil {
			return nil, err
		}
		a := byNode[nid]
		if a == nil {
			a = &acc{}
			byNode[nid] = a
		}
		a.pts = append(a.pts, pt)
		if pt.LatencyMs >= 0 {
			a.sum += pt.LatencyMs
			a.okCnt++
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	s.mu.Lock()
	bufCopy := append([]ProbeRow(nil), s.pBuf...)
	s.mu.Unlock()
	for _, p := range bufCopy {
		if p.TaskID != taskID || p.TS < fromTS || p.TS > toTS {
			continue
		}
		a := byNode[p.NodeID]
		if a == nil {
			a = &acc{}
			byNode[p.NodeID] = a
		}
		a.pts = append(a.pts, protocol.ProbeSeriesPoint{TS: p.TS, LatencyMs: p.LatencyMs})
		if p.LatencyMs >= 0 {
			a.sum += p.LatencyMs
			a.okCnt++
		}
	}

	out := make(map[string]ProbeTaskNodeSeries, len(byNode))
	for nid, a := range byNode {
		total := len(a.pts)
		var avgMs, p95Ms, p99Ms, jitterMs, lossPct float64
		if a.okCnt > 0 {
			avgMs = math.Round((a.sum/float64(a.okCnt))*10) / 10
			okVals := make([]float64, 0, a.okCnt)
			var jitterSum float64
			var prevOK float64
			hasPrev := false
			for _, pt := range a.pts {
				if pt.LatencyMs >= 0 {
					okVals = append(okVals, pt.LatencyMs)
					if hasPrev {
						jitterSum += math.Abs(pt.LatencyMs - prevOK)
					}
					prevOK = pt.LatencyMs
					hasPrev = true
				}
			}
			if len(okVals) >= 2 {
				jitterMs = math.Round((jitterSum/float64(len(okVals)-1))*10) / 10
			}
			sort.Float64s(okVals)
			p95Ms = math.Round(percentileSorted(okVals, 0.95)*10) / 10
			p99Ms = math.Round(percentileSorted(okVals, 0.99)*10) / 10
		}
		if total > 0 {
			lossPct = math.Round((float64(total-a.okCnt)/float64(total))*1000) / 10
		}
		out[nid] = ProbeTaskNodeSeries{
			AvgMs:       avgMs,
			P95Ms:       p95Ms,
			P99Ms:       p99Ms,
			JitterMs:    jitterMs,
			LossPct:     lossPct,
			SampleCount: total,
			Points:      a.pts,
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
