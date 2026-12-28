package hub

import (
	"math"
	"sync"

	"beacon/internal/protocol"
	"beacon/internal/store/ts"
)

const (
	probeStatsWindowSec        = 180
	probeMaxFutureSkewSec      = 60
	probeWindowMaxNodes        = 10000
	probeWindowMaxTasksPerNode = 256
)

type probeWindowAcc struct {
	sumMs float64
	ok    int
	total int
}

// probeStatsWindow maintains a bounded rolling window of recent probe samples
// in per-second buckets for O(1) live ingestion and sub-millisecond snapshot reads.
// It is guarded by its own mutex so neither ingestion nor snapshot finalization
// contends with Hub.mu.
type probeStatsWindow struct {
	mu              sync.Mutex
	windowSec       int64
	maxNodes        int
	maxTasksPerNode int
	lastEvictSince  int64
	// buckets maps unix second -> (node_id, task_id) -> latency_ms,
	// preserving SQLite's PRIMARY KEY (node_id, task_id, ts) replacement semantics.
	buckets map[int64]map[ts.NodeTaskKey]float64
	// byNode and byTask maintain running aggregates over all currently retained buckets.
	byNode        map[string]*probeWindowAcc
	byTask        map[ts.NodeTaskKey]*probeWindowAcc
	nodeTaskCount map[string]int
}

func newProbeStatsWindow(windowSec int64) *probeStatsWindow {
	if windowSec <= 0 {
		windowSec = probeStatsWindowSec
	}
	return &probeStatsWindow{
		windowSec:       windowSec,
		maxNodes:        probeWindowMaxNodes,
		maxTasksPerNode: probeWindowMaxTasksPerNode,
		buckets:         make(map[int64]map[ts.NodeTaskKey]float64),
		byNode:          make(map[string]*probeWindowAcc),
		byTask:          make(map[ts.NodeTaskKey]*probeWindowAcc),
		nodeTaskCount:   make(map[string]int),
	}
}

func (w *probeStatsWindow) addLocked(nodeID, taskID string, sampleTS int64, latencyMs float64, sinceTS, maxTS int64) {
	if sampleTS < sinceTS || sampleTS > maxTS {
		return
	}
	k := ts.NodeTaskKey{NodeID: nodeID, TaskID: taskID}
	if _, nodeExists := w.byNode[nodeID]; !nodeExists && w.maxNodes > 0 && len(w.byNode) >= w.maxNodes {
		return
	}
	if taskID != "" {
		if _, taskExists := w.byTask[k]; !taskExists && w.maxTasksPerNode > 0 && w.nodeTaskCount[nodeID] >= w.maxTasksPerNode {
			return
		}
	}
	secMap := w.buckets[sampleTS]
	if secMap == nil {
		secMap = make(map[ts.NodeTaskKey]float64)
		w.buckets[sampleTS] = secMap
	}
	if oldLat, existed := secMap[k]; existed {
		secMap[k] = latencyMs
		w.replaceAccLocked(nodeID, k, oldLat, latencyMs)
		return
	}
	secMap[k] = latencyMs
	w.incrementAccLocked(nodeID, k, latencyMs)
}

func (w *probeStatsWindow) incrementAccLocked(nodeID string, k ts.NodeTaskKey, latencyMs float64) {
	na := w.byNode[nodeID]
	if na == nil {
		na = &probeWindowAcc{}
		w.byNode[nodeID] = na
	}
	na.total++
	if latencyMs >= 0 {
		na.ok++
		na.sumMs += latencyMs
	}

	if k.TaskID != "" {
		ta := w.byTask[k]
		if ta == nil {
			ta = &probeWindowAcc{}
			w.byTask[k] = ta
			w.nodeTaskCount[nodeID]++
		}
		ta.total++
		if latencyMs >= 0 {
			ta.ok++
			ta.sumMs += latencyMs
		}
	}
}

func (w *probeStatsWindow) replaceAccLocked(nodeID string, k ts.NodeTaskKey, oldLat, newLat float64) {
	if na := w.byNode[nodeID]; na != nil {
		if oldLat >= 0 {
			na.ok--
			na.sumMs -= oldLat
		}
		if newLat >= 0 {
			na.ok++
			na.sumMs += newLat
		}
		if na.ok <= 0 || na.sumMs < 0 {
			na.sumMs = 0
		}
	}

	if k.TaskID != "" {
		if ta := w.byTask[k]; ta != nil {
			if oldLat >= 0 {
				ta.ok--
				ta.sumMs -= oldLat
			}
			if newLat >= 0 {
				ta.ok++
				ta.sumMs += newLat
			}
			if ta.ok <= 0 || ta.sumMs < 0 {
				ta.sumMs = 0
			}
		}
	}
}

func (w *probeStatsWindow) evictLocked(sinceTS int64) {
	for sec, secMap := range w.buckets {
		if sec >= sinceTS {
			continue
		}
		for k, lat := range secMap {
			if na := w.byNode[k.NodeID]; na != nil {
				na.total--
				if lat >= 0 {
					na.ok--
					na.sumMs -= lat
				}
				if na.total <= 0 {
					delete(w.byNode, k.NodeID)
				} else if na.ok <= 0 || na.sumMs < 0 {
					na.sumMs = 0
				}
			}
			if k.TaskID != "" {
				if ta := w.byTask[k]; ta != nil {
					ta.total--
					if lat >= 0 {
						ta.ok--
						ta.sumMs -= lat
					}
					if ta.total <= 0 {
						delete(w.byTask, k)
						if c := w.nodeTaskCount[k.NodeID] - 1; c > 0 {
							w.nodeTaskCount[k.NodeID] = c
						} else {
							delete(w.nodeTaskCount, k.NodeID)
						}
					} else if ta.ok <= 0 || ta.sumMs < 0 {
						ta.sumMs = 0
					}
				}
			}
		}
		delete(w.buckets, sec)
	}
	if sinceTS > w.lastEvictSince {
		w.lastEvictSince = sinceTS
	}
}

// Add records a single probe sample into the rolling window in O(1) time.
// Samples older than now - windowSec or further in the future than now + probeMaxFutureSkewSec are ignored.
func (w *probeStatsWindow) Add(nodeID, taskID string, sampleTS int64, latencyMs float64, now int64) {
	sinceTS := now - w.windowSec
	maxTS := now + probeMaxFutureSkewSec
	w.mu.Lock()
	if sinceTS > w.lastEvictSince {
		w.evictLocked(sinceTS)
	}
	w.addLocked(nodeID, taskID, sampleTS, latencyMs, sinceTS, maxTS)
	w.mu.Unlock()
}

// AddTelemetry records all probe results from a telemetry report under a single lock acquisition.
func (w *probeStatsWindow) AddTelemetry(nodeID string, results []protocol.AgentProbeResult, now int64) {
	if len(results) == 0 {
		return
	}
	sinceTS := now - w.windowSec
	maxTS := now + probeMaxFutureSkewSec
	w.mu.Lock()
	if sinceTS > w.lastEvictSince {
		w.evictLocked(sinceTS)
	}
	for _, pr := range results {
		tsVal := pr.TS
		if tsVal == 0 {
			tsVal = now
		}
		w.addLocked(nodeID, pr.TaskID, tsVal, pr.LatencyMs, sinceTS, maxTS)
	}
	w.mu.Unlock()
}

// Seed loads initial probe rows (typically from SQLite at startup) into the rolling window.
func (w *probeStatsWindow) Seed(rows []ts.ProbeRow, now int64) {
	sinceTS := now - w.windowSec
	maxTS := now + probeMaxFutureSkewSec
	w.mu.Lock()
	if sinceTS > w.lastEvictSince {
		w.evictLocked(sinceTS)
	}
	for _, r := range rows {
		w.addLocked(r.NodeID, r.TaskID, r.TS, r.LatencyMs, sinceTS, maxTS)
	}
	w.mu.Unlock()
}

func finalizeProbeWindowAcc(a *probeWindowAcc) ts.NodeProbeWindowStat {
	var avg float64
	if a.ok > 0 {
		avg = math.Round((a.sumMs/float64(a.ok))*10) / 10
	}
	loss := math.Round((float64(a.total-a.ok)/float64(a.total))*1000) / 10
	return ts.NodeProbeWindowStat{
		AvgLatencyMs: avg,
		LossPct:      loss,
		SampleCount:  a.total,
	}
}

// Snapshot evicts buckets older than now - windowSec and returns per-node and
// per-(node, task) probe window statistics matching ts.Store.QueryRecentProbeStats.
func (w *probeStatsWindow) Snapshot(now int64) (map[string]ts.NodeProbeWindowStat, map[ts.NodeTaskKey]ts.NodeProbeWindowStat) {
	sinceTS := now - w.windowSec
	w.mu.Lock()
	w.evictLocked(sinceTS)

	outNode := make(map[string]ts.NodeProbeWindowStat, len(w.byNode))
	for nid, a := range w.byNode {
		if a.total > 0 {
			outNode[nid] = finalizeProbeWindowAcc(a)
		}
	}
	outTask := make(map[ts.NodeTaskKey]ts.NodeProbeWindowStat, len(w.byTask))
	for k, a := range w.byTask {
		if a.total > 0 {
			outTask[k] = finalizeProbeWindowAcc(a)
		}
	}
	w.mu.Unlock()
	return outNode, outTask
}
