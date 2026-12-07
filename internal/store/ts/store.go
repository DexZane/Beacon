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
	return fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)", filepath.ToSlash(dbPath))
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

CREATE TABLE IF NOT EXISTS probe_points (
  node_id        TEXT NOT NULL,
  task_id        TEXT NOT NULL,
  ts             INTEGER NOT NULL,
  latency_ms     REAL NOT NULL,
  PRIMARY KEY (node_id, task_id, ts)
) WITHOUT ROWID;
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
				_ = s.Prune(30*24*time.Hour, 14*24*time.Hour)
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

func (s *Store) Prune(metricTTL, probeTTL time.Duration) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	now := time.Now().Unix()
	if _, err := s.db.Exec(`DELETE FROM metric_points WHERE ts < ?`, now-int64(metricTTL.Seconds())); err != nil {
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
		FROM metric_points
		WHERE node_id = ? AND ts >= ? AND ts <= ?
		GROUP BY bucket_ts
		ORDER BY bucket_ts ASC
	`, stepSec, stepSec, nodeID, fromTS, toTS)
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
	type acc struct {
		sumMs float64
		ok    int
		total int
	}
	byNode := make(map[string]*acc)

	rows, err := s.db.Query(`
		SELECT node_id, latency_ms FROM probe_points WHERE ts >= ?
	`, sinceTS)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var nid string
		var lat float64
		if err := rows.Scan(&nid, &lat); err != nil {
			return nil, err
		}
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
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// 合并内存中尚未刷盘的探测点，确保秒级实时评估
	s.mu.Lock()
	bufCopy := append([]ProbeRow(nil), s.pBuf...)
	s.mu.Unlock()
	for _, p := range bufCopy {
		if p.TS < sinceTS {
			continue
		}
		a := byNode[p.NodeID]
		if a == nil {
			a = &acc{}
			byNode[p.NodeID] = a
		}
		a.total++
		if p.LatencyMs >= 0 {
			a.sumMs += p.LatencyMs
			a.ok++
		}
	}

	out := make(map[string]NodeProbeWindowStat, len(byNode))
	for nid, a := range byNode {
		if a.total == 0 {
			continue
		}
		var avg float64
		if a.ok > 0 {
			avg = math.Round((a.sumMs/float64(a.ok))*10) / 10
		}
		loss := math.Round((float64(a.total-a.ok)/float64(a.total))*1000) / 10
		out[nid] = NodeProbeWindowStat{
			AvgLatencyMs: avg,
			LossPct:      loss,
			SampleCount:  a.total,
		}
	}
	return out, nil
}
