package ts

import (
	"database/sql"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sync"
	"time"

	_ "modernc.org/sqlite"

	"beacon/internal/protocol"
)

const maxBufferPoints = 50000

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
	LossPct     float64
	SampleCount int
	Points      []protocol.ProbeSeriesPoint
}

type Store struct {
	db      *sql.DB
	writeMu sync.Mutex
	mu      sync.Mutex
	mBuf    []MetricRow
	pBuf    []ProbeRow
	stopCh  chan struct{}
	wg      sync.WaitGroup
}

func sqliteDSN(dbPath string) string {
	return fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)&_pragma=temp_store(MEMORY)&_pragma=cache_size(-8000)", filepath.ToSlash(dbPath))
}

func Open(dbPath string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", sqliteDSN(dbPath))
	if err != nil {
		return nil, err
	}
	// WAL 模式下允许多个并发读连接，写事务由 writeMu 串行化，避免读写互相阻塞。
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(4)

	s := &Store{
		db:     db,
		stopCh: make(chan struct{}),
	}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	s.startBackground()
	return s, nil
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
CREATE INDEX IF NOT EXISTS idx_probe_points_ts ON probe_points(ts);
CREATE INDEX IF NOT EXISTS idx_probe_points_task_ts ON probe_points(task_id, ts);
`
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err := s.db.Exec(schema)
	return err
}

func (s *Store) startBackground() {
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		flushTicker := time.NewTicker(5 * time.Second)
		pruneTicker := time.NewTicker(1 * time.Hour)
		defer flushTicker.Stop()
		defer pruneTicker.Stop()
		for {
			select {
			case <-flushTicker.C:
				_ = s.Flush()
			case <-pruneTicker.C:
				_ = s.RollupMetrics(7 * 24 * time.Hour)
				_ = s.Prune(90*24*time.Hour, 14*24*time.Hour)
			case <-s.stopCh:
				_ = s.Flush()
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
				net_total_in, net_total_out, load1, uptime
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`)
		if err != nil {
			return err
		}
		for _, m := range metrics {
			if _, err := stmt.Exec(
				m.NodeID, m.TS, m.CPU, m.RAMUsed, m.DiskUsed,
				m.NetInBps, m.NetOutBps, m.NetTotalIn, m.NetTotalOut, m.Load1, m.Uptime,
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

// RollupMetrics archives raw metric_points older than olderThan into 5-minute buckets in metric_points_5m.
func (s *Store) RollupMetrics(olderThan time.Duration) error {
	cutoff := time.Now().Unix() - int64(olderThan.Seconds())
	return s.RollupMetricsBefore(cutoff)
}

// RollupMetricsBefore archives raw metric_points with ts < cutoff into metric_points_5m.
func (s *Store) RollupMetricsBefore(cutoff int64) error {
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
			net_total_in, net_total_out, load1, uptime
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
		       MAX(uptime)
		FROM metric_points
		WHERE ts < ?
		GROUP BY node_id, bucket_ts
	`, cutoff); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM metric_points WHERE ts < ?`, cutoff); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Store) Prune(metricTTL, probeTTL time.Duration) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	now := time.Now().Unix()
	metricCutoff := now - int64(metricTTL.Seconds())
	if _, err := s.db.Exec(`DELETE FROM metric_points WHERE ts < ?`, metricCutoff); err != nil {
		return err
	}
	if _, err := s.db.Exec(`DELETE FROM metric_points_5m WHERE ts < ?`, metricCutoff); err != nil {
		return err
	}
	_, err := s.db.Exec(`DELETE FROM probe_points WHERE ts < ?`, now-int64(probeTTL.Seconds()))
	return err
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
		       AVG(net_in_bps), AVG(net_out_bps), AVG(load1)
		FROM (
			SELECT ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, load1
			FROM metric_points
			WHERE node_id = ? AND ts >= ? AND ts <= ?
			UNION ALL
			SELECT ts, cpu, ram_used, disk_used, net_in_bps, net_out_bps, load1
			FROM metric_points_5m
			WHERE node_id = ? AND ts >= ? AND ts <= ?
		)
		GROUP BY bucket_ts
		ORDER BY bucket_ts ASC
	`, stepSec, stepSec, nodeID, fromTS, toTS, nodeID, fromTS, toTS)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []protocol.MetricPoint{}
	for rows.Next() {
		var ts int64
		var cpu, ramUsed, diskUsed, netIn, netOut, load1 float64
		if err := rows.Scan(&ts, &cpu, &ramUsed, &diskUsed, &netIn, &netOut, &load1); err != nil {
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

	record := func(nid, tid string, lat float64) {
		a := byNode[nid]
		if a == nil {
			a = &acc{}
			byNode[nid] = a
		}
		a.total++
		if lat >= 0 {
			a.sumMs += lat
			a.ok++
		}

		if tid != "" {
			k := NodeTaskKey{NodeID: nid, TaskID: tid}
			ta := byNodeTask[k]
			if ta == nil {
				ta = &acc{}
				byNodeTask[k] = ta
			}
			ta.total++
			if lat >= 0 {
				ta.sumMs += lat
				ta.ok++
			}
		}
	}

	rows, err := s.db.Query(`
		SELECT node_id, task_id, latency_ms FROM probe_points WHERE ts >= ?
	`, sinceTS)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var nid, tid string
		var lat float64
		if err := rows.Scan(&nid, &tid, &lat); err != nil {
			return nil, nil, err
		}
		record(nid, tid, lat)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}

	// 合并内存中尚未刷盘的探测点，确保秒级实时评估
	s.mu.Lock()
	bufCopy := append([]ProbeRow(nil), s.pBuf...)
	s.mu.Unlock()
	for _, p := range bufCopy {
		if p.TS < sinceTS {
			continue
		}
		record(p.NodeID, p.TaskID, p.LatencyMs)
	}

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
		var avgMs, lossPct float64
		if a.okCnt > 0 {
			avgMs = math.Round((a.sum/float64(a.okCnt))*10) / 10
		}
		if total > 0 {
			lossPct = math.Round((float64(total-a.okCnt)/float64(total))*1000) / 10
		}
		out[nid] = ProbeTaskNodeSeries{
			AvgMs:       avgMs,
			LossPct:     lossPct,
			SampleCount: total,
			Points:      a.pts,
		}
	}
	return out, nil
}
