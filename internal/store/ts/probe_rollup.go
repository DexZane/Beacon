package ts

import (
	"database/sql"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"beacon/internal/protocol"
)

const (
	metaProbeRollup5mTS = "probe_rollup_5m_ts"
	metaProbeRollup1hTS = "probe_rollup_1h_ts"
)

type probeRollupKey struct {
	nodeID   string
	taskID   string
	bucketTS int64
}

type probeRollupAcc struct {
	key       probeRollupKey
	totalCnt  int
	okCnt     int
	okSum     float64
	jitterSum float64
	firstOK   float64
	lastOK    float64
	hasOK     bool
	hist      probeHist
}

func (a *probeRollupAcc) addRaw(latencyMs float64) {
	a.totalCnt++
	if latencyMs < 0 {
		return
	}
	a.okCnt++
	a.okSum += latencyMs
	if !a.hasOK {
		a.firstOK = latencyMs
		a.lastOK = latencyMs
		a.hasOK = true
	} else {
		a.jitterSum += math.Abs(latencyMs - a.lastOK)
		a.lastOK = latencyMs
	}
	a.hist.Add(latencyMs)
}

func (a *probeRollupAcc) mergeRollup(totalCnt, okCnt int, okSum, jitterSum, firstOK, lastOK float64, histBlob []byte) {
	a.totalCnt += totalCnt
	if okCnt <= 0 {
		return
	}
	a.okCnt += okCnt
	a.okSum += okSum
	if !a.hasOK {
		a.firstOK = firstOK
		a.lastOK = lastOK
		a.jitterSum += jitterSum
		a.hasOK = true
	} else {
		a.jitterSum += math.Abs(firstOK-a.lastOK) + jitterSum
		a.lastOK = lastOK
	}
	a.hist.MergeFromBlob(histBlob)
}

func (s *Store) getMetaInt64(key string) (int64, bool, error) {
	var raw string
	err := s.db.QueryRow(`SELECT value FROM ts_meta WHERE key = ?`, key).Scan(&raw)
	if err == sql.ErrNoRows {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return 0, false, nil
	}
	return v, true, nil
}

// RollupProbes incrementally materializes completed 5-minute probe buckets from probe_points
// and completed 1-hour probe buckets from probe_points_5m, advancing ts_meta watermarks.
func (s *Store) RollupProbes() error {
	if s.isStopping() {
		return nil
	}
	now := time.Now().Unix()
	cutoff5m := alignBucketFloor(now-probeRollupGraceSec, rollup5mBucketSec)
	cutoff1h := alignBucketFloor(cutoff5m, rollup1hBucketSec)

	wm5m, has5m, err := s.getMetaInt64(metaProbeRollup5mTS)
	if err != nil {
		return err
	}
	if err := s.rollupProbes5mRange(wm5m, has5m, cutoff5m, true); err != nil {
		return err
	}
	if s.isStopping() {
		return nil
	}

	wm1h, has1h, err := s.getMetaInt64(metaProbeRollup1hTS)
	if err != nil {
		return err
	}
	return s.rollupProbes1hRange(wm1h, has1h, cutoff1h, true)
}

// RollupProbesBefore materializes all completed 5-minute buckets (< alignFloor(cutoff, 300))
// from probe_points into probe_points_5m, and all completed 1-hour buckets (< alignFloor(cutoff, 3600))
// from probe_points_5m into probe_points_1h. Raw probe_points are retained.
func (s *Store) RollupProbesBefore(cutoff int64) error {
	if err := s.RollupProbes5mBefore(cutoff); err != nil {
		return err
	}
	if s.isStopping() {
		return nil
	}
	return s.RollupProbes1hBefore(cutoff)
}

// RollupProbes5mBefore materializes completed 5-minute buckets with ts < alignFloor(cutoff, 300).
func (s *Store) RollupProbes5mBefore(cutoff int64) error {
	cutoff5m := alignBucketFloor(cutoff, rollup5mBucketSec)
	return s.rollupProbes5mRange(0, false, cutoff5m, true)
}

// RollupProbes1hBefore materializes completed 1-hour buckets with ts < alignFloor(cutoff, 3600).
func (s *Store) RollupProbes1hBefore(cutoff int64) error {
	cutoff1h := alignBucketFloor(cutoff, rollup1hBucketSec)
	return s.rollupProbes1hRange(0, false, cutoff1h, true)
}

func (s *Store) rollupProbes5mRange(fromTS int64, hasFrom bool, cutoff int64, updateWatermark bool) error {
	if s.isStopping() {
		return nil
	}
	if hasFrom && fromTS >= cutoff {
		return nil
	}
	var minTS int64
	var ok bool
	var err error
	if hasFrom {
		minTS, ok, err = s.minTSInRange("probe_points", fromTS, cutoff)
	} else {
		minTS, ok, err = s.minTSBefore("probe_points", cutoff)
	}
	if err != nil {
		return err
	}
	if !ok {
		if updateWatermark {
			return s.advanceMetaInt64(metaProbeRollup5mTS, cutoff)
		}
		return nil
	}

	lo := alignBucketFloor(minTS, rollup5mBucketSec)
	for lo < cutoff {
		if s.isStopping() {
			return nil
		}
		hi := lo + probeRollup5mWindowSec
		if hi > cutoff || hi < lo {
			hi = cutoff
		}
		if err := s.rollupProbes5mChunk(lo, hi, updateWatermark); err != nil {
			return err
		}
		if hi >= cutoff {
			break
		}
		nextMin, hasNext, err := s.minTSInRange("probe_points", hi, cutoff)
		if err != nil {
			return err
		}
		if !hasNext {
			if updateWatermark {
				return s.advanceMetaInt64(metaProbeRollup5mTS, cutoff)
			}
			break
		}
		lo = alignBucketFloor(nextMin, rollup5mBucketSec)
	}
	return nil
}

func (s *Store) rollupProbes1hRange(fromTS int64, hasFrom bool, cutoff int64, updateWatermark bool) error {
	if s.isStopping() {
		return nil
	}
	if hasFrom && fromTS >= cutoff {
		return nil
	}
	var minTS int64
	var ok bool
	var err error
	if hasFrom {
		minTS, ok, err = s.minTSInRange("probe_points_5m", fromTS, cutoff)
	} else {
		minTS, ok, err = s.minTSBefore("probe_points_5m", cutoff)
	}
	if err != nil {
		return err
	}
	if !ok {
		if updateWatermark {
			return s.advanceMetaInt64(metaProbeRollup1hTS, cutoff)
		}
		return nil
	}

	lo := alignBucketFloor(minTS, rollup1hBucketSec)
	for lo < cutoff {
		if s.isStopping() {
			return nil
		}
		hi := lo + probeRollup1hWindowSec
		if hi > cutoff || hi < lo {
			hi = cutoff
		}
		if err := s.rollupProbes1hChunk(lo, hi, updateWatermark); err != nil {
			return err
		}
		if hi >= cutoff {
			break
		}
		nextMin, hasNext, err := s.minTSInRange("probe_points_5m", hi, cutoff)
		if err != nil {
			return err
		}
		if !hasNext {
			if updateWatermark {
				return s.advanceMetaInt64(metaProbeRollup1hTS, cutoff)
			}
			break
		}
		lo = alignBucketFloor(nextMin, rollup1hBucketSec)
	}
	return nil
}

func (s *Store) advanceMetaInt64(key string, val int64) error {
	cur, has, err := s.getMetaInt64(key)
	if err != nil {
		return err
	}
	if has && cur >= val {
		return nil
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	_, err = s.db.Exec(`INSERT OR REPLACE INTO ts_meta(key, value) VALUES (?, ?)`, key, strconv.FormatInt(val, 10))
	return err
}

func (s *Store) rollupProbes5mChunk(lo, hi int64, updateWatermark bool) error {
	// Read raw rows in ts ASC order via covering index idx_probe_points_ts_latency
	// outside writeMu so live Flush() and concurrent WAL readers are never blocked.
	rows, err := s.db.Query(`
		SELECT node_id, task_id, ts, latency_ms
		FROM probe_points
		WHERE ts >= ? AND ts < ?
		ORDER BY ts ASC
	`, lo, hi)
	if err != nil {
		return err
	}

	byKey := make(map[probeRollupKey]*probeRollupAcc)
	accs := make([]*probeRollupAcc, 0, 256)
	var nidRaw, tidRaw sql.RawBytes
	for rows.Next() {
		var ts int64
		var lat float64
		if err := rows.Scan(&nidRaw, &tidRaw, &ts, &lat); err != nil {
			_ = rows.Close()
			return err
		}
		k := probeRollupKey{
			nodeID:   string(nidRaw),
			taskID:   string(tidRaw),
			bucketTS: alignBucketFloor(ts, rollup5mBucketSec),
		}
		acc := byKey[k]
		if acc == nil {
			acc = &probeRollupAcc{key: k}
			byKey[k] = acc
			accs = append(accs, acc)
		}
		acc.addRaw(lat)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()

	return s.writeProbeRollupRows("probe_points_5m", accs, metaProbeRollup5mTS, hi, updateWatermark)
}

func (s *Store) rollupProbes1hChunk(lo, hi int64, updateWatermark bool) error {
	// Read 5m rows in ts ASC order via idx_probe_points_5m_ts outside writeMu.
	rows, err := s.db.Query(`
		SELECT node_id, task_id, ts, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist
		FROM probe_points_5m
		WHERE ts >= ? AND ts < ?
		ORDER BY ts ASC
	`, lo, hi)
	if err != nil {
		return err
	}

	byKey := make(map[probeRollupKey]*probeRollupAcc)
	accs := make([]*probeRollupAcc, 0, 128)
	var nidRaw, tidRaw, histRaw sql.RawBytes
	for rows.Next() {
		var ts int64
		var totalCnt, okCnt int
		var okSum, jitterSum, firstOK, lastOK float64
		if err := rows.Scan(&nidRaw, &tidRaw, &ts, &totalCnt, &okCnt, &okSum, &jitterSum, &firstOK, &lastOK, &histRaw); err != nil {
			_ = rows.Close()
			return err
		}
		k := probeRollupKey{
			nodeID:   string(nidRaw),
			taskID:   string(tidRaw),
			bucketTS: alignBucketFloor(ts, rollup1hBucketSec),
		}
		acc := byKey[k]
		if acc == nil {
			acc = &probeRollupAcc{key: k}
			byKey[k] = acc
			accs = append(accs, acc)
		}
		acc.mergeRollup(totalCnt, okCnt, okSum, jitterSum, firstOK, lastOK, histRaw)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()

	return s.writeProbeRollupRows("probe_points_1h", accs, metaProbeRollup1hTS, hi, updateWatermark)
}

func (s *Store) writeProbeRollupRows(table string, accs []*probeRollupAcc, metaKey string, hi int64, updateWatermark bool) error {
	if len(accs) == 0 && !updateWatermark {
		return nil
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	if len(accs) > 0 {
		stmt, err := tx.Prepare(`
			INSERT OR REPLACE INTO ` + table + `(
				node_id, task_id, ts, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`)
		if err != nil {
			return err
		}
		histBuf := make([]byte, 0, 256)
		for _, a := range accs {
			firstOK := -1.0
			lastOK := -1.0
			if a.hasOK {
				firstOK = a.firstOK
				lastOK = a.lastOK
			}
			histBuf = a.hist.Encode(histBuf)
			if _, err := stmt.Exec(
				a.key.nodeID, a.key.taskID, a.key.bucketTS,
				a.totalCnt, a.okCnt, a.okSum, a.jitterSum, firstOK, lastOK, histBuf,
			); err != nil {
				_ = stmt.Close()
				return err
			}
		}
		_ = stmt.Close()
	}

	if updateWatermark {
		var curRaw string
		err := tx.QueryRow(`SELECT value FROM ts_meta WHERE key = ?`, metaKey).Scan(&curRaw)
		shouldUpdate := err == sql.ErrNoRows
		if err == nil {
			if cur, parseErr := strconv.ParseInt(curRaw, 10, 64); parseErr != nil || hi > cur {
				shouldUpdate = true
			}
		} else if err != sql.ErrNoRows {
			return err
		}
		if shouldUpdate {
			if _, err := tx.Exec(`INSERT OR REPLACE INTO ts_meta(key, value) VALUES (?, ?)`, metaKey, strconv.FormatInt(hi, 10)); err != nil {
				return err
			}
		}
	}

	if err := tx.Commit(); err != nil {
		return err
	}
	s.invalidateProbeRollupBounds()
	return nil
}

func (s *Store) invalidateProbeRollupBounds() {
	s.rollupBoundsMu.Lock()
	clear(s.rollupBounds)
	s.rollupBoundsMu.Unlock()
}

func (s *Store) probeRollupTableGlobalBounds(table string) (probeRollupTableBounds, error) {
	nowFn := s.rollupBoundsNow
	if nowFn == nil {
		nowFn = time.Now
	}
	now := nowFn()

	s.rollupBoundsMu.Lock()
	if b, ok := s.rollupBounds[table]; ok && now.Sub(b.loadedAt) < probeRollupBoundsCacheTTL {
		s.rollupBoundsMu.Unlock()
		return b, nil
	}
	s.rollupBoundsMu.Unlock()

	var minTS, maxTS sql.NullInt64
	err := s.db.QueryRow(
		`SELECT (SELECT ts FROM ` + table + ` ORDER BY ts ASC LIMIT 1), (SELECT ts FROM ` + table + ` ORDER BY ts DESC LIMIT 1)`,
	).Scan(&minTS, &maxTS)
	if err != nil {
		return probeRollupTableBounds{}, err
	}
	b := probeRollupTableBounds{
		loadedAt: nowFn(),
		hasRows:  minTS.Valid && maxTS.Valid,
		minTS:    minTS.Int64,
		maxTS:    maxTS.Int64,
	}
	s.rollupBoundsMu.Lock()
	if s.rollupBounds == nil {
		s.rollupBounds = make(map[string]probeRollupTableBounds, 2)
	}
	s.rollupBounds[table] = b
	s.rollupBoundsMu.Unlock()
	return b, nil
}

// probeRollupCoverage returns the materialized rollup range [coveredStart, coveredEndExcl)
// inside [fromTS, toTS] for the given rollup table and bucket size.
func (s *Store) probeRollupCoverage(table string, bucketSec, fromTS, toTS int64) (coveredStart, coveredEndExcl int64, ok bool, err error) {
	if fromTS > toTS {
		return 0, 0, false, nil
	}
	alignedStart := alignBucketCeil(fromTS, bucketSec)
	alignedEndExcl := alignBucketFloor(toTS+1, bucketSec)
	if alignedStart >= alignedEndExcl {
		return 0, 0, false, nil
	}

	gb, err := s.probeRollupTableGlobalBounds(table)
	if err != nil {
		return 0, 0, false, err
	}
	if !gb.hasRows || alignedEndExcl <= gb.minTS || alignedStart > gb.maxTS {
		return 0, 0, false, nil
	}
	if alignedStart <= gb.minTS && alignedEndExcl > gb.maxTS {
		return gb.minTS, gb.maxTS + bucketSec, true, nil
	}

	var minTS, maxTS sql.NullInt64
	err = s.db.QueryRow(
		`SELECT
			(SELECT ts FROM `+table+` WHERE ts >= ? AND ts < ? ORDER BY ts ASC LIMIT 1),
			(SELECT ts FROM `+table+` WHERE ts >= ? AND ts < ? ORDER BY ts DESC LIMIT 1)`,
		alignedStart, alignedEndExcl,
		alignedStart, alignedEndExcl,
	).Scan(&minTS, &maxTS)
	if err != nil {
		return 0, 0, false, err
	}
	if !minTS.Valid || !maxTS.Valid {
		return 0, 0, false, nil
	}
	return minTS.Int64, maxTS.Int64 + bucketSec, true, nil
}

// queryNodeProbesRollup queries probe_points_5m or probe_points_1h for [coveredStart, coveredEndExcl)
// and stitches unrolled prefix/suffix boundaries from raw probe_points plus unflushed pBuf.
func (s *Store) queryNodeProbesRollup(
	table string,
	nodeID string,
	uniqueTasks []string,
	taskSet map[string]struct{},
	fromTS, toTS, coveredStart, coveredEndExcl, effStep int64,
) (map[string]NodeProbeSeries, error) {
	type taskAcc struct {
		buckets  []probeBucketAcc
		okSum    float64
		okCnt    int
		totalCnt int
	}
	byTask := make(map[string]*taskAcc, len(uniqueTasks))

	placeholders := strings.Repeat("?,", len(uniqueTasks))
	placeholders = placeholders[:len(placeholders)-1]

	scanRawSpan := func(spanFrom, spanTo int64) error {
		if spanFrom > spanTo {
			return nil
		}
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
		args = append(args, spanFrom, spanTo)

		s.probeQueries.Add(1)
		s.probeRawQueries.Add(1)
		rows, err := s.db.Query(query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()

		var tidRaw sql.RawBytes
		for rows.Next() {
			var bucketTS int64
			var totalCnt, okCnt int
			var okSum float64
			if err := rows.Scan(&tidRaw, &bucketTS, &totalCnt, &okCnt, &okSum); err != nil {
				return err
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
		return rows.Err()
	}

	// 1. Prefix raw boundary [fromTS, coveredStart-1]
	if fromTS < coveredStart {
		if err := scanRawSpan(fromTS, coveredStart-1); err != nil {
			return nil, err
		}
	}

	// 2. Rollup table [coveredStart, coveredEndExcl) via PRIMARY KEY (node_id, task_id, ts).
	// Streaming directly from PRIMARY KEY avoids any temp B-tree for GROUP BY / ORDER BY.
	rollupQuery := fmt.Sprintf(`
		SELECT task_id, ts, total_cnt, ok_cnt, ok_sum
		FROM %s
		WHERE node_id = ? AND task_id IN (%s) AND ts >= ? AND ts < ?
	`, table, placeholders)
	rArgs := make([]any, 0, 3+len(uniqueTasks))
	rArgs = append(rArgs, nodeID)
	for _, tid := range uniqueTasks {
		rArgs = append(rArgs, tid)
	}
	rArgs = append(rArgs, coveredStart, coveredEndExcl)

	s.probeQueries.Add(1)
	s.probeRollupQueries.Add(1)
	rows, err := s.db.Query(rollupQuery, rArgs...)
	if err != nil {
		return nil, err
	}
	var tidRaw sql.RawBytes
	var curTID string
	var curAcc *taskAcc
	for rows.Next() {
		var ts int64
		var totalCnt, okCnt int
		var okSum float64
		if err := rows.Scan(&tidRaw, &ts, &totalCnt, &okCnt, &okSum); err != nil {
			_ = rows.Close()
			return nil, err
		}
		if curAcc == nil || string(tidRaw) != curTID {
			curTID = string(tidRaw)
			curAcc = byTask[curTID]
			if curAcc == nil {
				curAcc = &taskAcc{}
				byTask[curTID] = curAcc
			}
		}
		bucketTS := (ts / effStep) * effStep
		curAcc.totalCnt += totalCnt
		curAcc.okCnt += okCnt
		curAcc.okSum += okSum
		curAcc.buckets = addProbeBucketSample(curAcc.buckets, bucketTS, totalCnt, okCnt, okSum)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()

	// 3. Suffix raw boundary [coveredEndExcl, toTS]
	if coveredEndExcl <= toTS {
		if err := scanRawSpan(coveredEndExcl, toTS); err != nil {
			return nil, err
		}
	}

	// 4. Merge unflushed pBuf samples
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

// queryProbeTaskStatsRollup queries probe_points_5m or probe_points_1h for multi-day matrix
// windows, stitching prefix/suffix raw boundaries and pBuf with exact counters, cross-bucket
// jitter, downsampled points, and histogram-based P95/P99.
func (s *Store) queryProbeTaskStatsRollup(
	table string,
	taskID string,
	fromTS, toTS, coveredStart, coveredEndExcl int64,
	opts ProbeTaskStatsOptions,
	effStep int64,
) (map[string]ProbeTaskNodeSeries, error) {
	type nodeRollupAcc struct {
		buckets   []probeBucketAcc
		hist      probeHist
		sum       float64
		okCnt     int
		totalCnt  int
		jitterSum float64
		prevOK    float64
		hasPrev   bool
	}

	var uniqueNodes []string
	var nodeSet map[string]struct{}
	var placeholders string
	if len(opts.NodeIDs) > 0 {
		nodeSet = make(map[string]struct{}, len(opts.NodeIDs))
		uniqueNodes = make([]string, 0, len(opts.NodeIDs))
		for _, nid := range opts.NodeIDs {
			if _, seen := nodeSet[nid]; seen {
				continue
			}
			nodeSet[nid] = struct{}{}
			uniqueNodes = append(uniqueNodes, nid)
		}
		placeholders = strings.Repeat("?,", len(uniqueNodes))
		placeholders = placeholders[:len(placeholders)-1]
	}

	bucketCapHint := 0
	if opts.IncludePoints && effStep > 0 && toTS >= fromTS {
		est := (toTS-fromTS)/effStep + 2
		if est > maxProbeSeriesPoints {
			est = maxProbeSeriesPoints
		}
		bucketCapHint = int(est)
	}

	byNode := make(map[string]*nodeRollupAcc, len(uniqueNodes))
	getAcc := func(nid string) *nodeRollupAcc {
		a := byNode[nid]
		if a == nil {
			a = &nodeRollupAcc{}
			if bucketCapHint > 0 {
				a.buckets = make([]probeBucketAcc, 0, bucketCapHint)
			}
			byNode[nid] = a
		}
		return a
	}

	addRawSample := func(a *nodeRollupAcc, ts int64, latencyMs float64) {
		a.totalCnt++
		if latencyMs >= 0 {
			a.sum += latencyMs
			a.okCnt++
			a.hist.Add(latencyMs)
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

	addRollupRow := func(a *nodeRollupAcc, ts int64, totalCnt, okCnt int, okSum, jitterSum, firstOK, lastOK float64, histBlob []byte) {
		a.totalCnt += totalCnt
		if okCnt > 0 {
			a.sum += okSum
			a.okCnt += okCnt
			if a.hasPrev {
				a.jitterSum += math.Abs(firstOK-a.prevOK) + jitterSum
			} else {
				a.jitterSum += jitterSum
			}
			a.prevOK = lastOK
			a.hasPrev = true
			a.hist.MergeFromBlob(histBlob)
		}
		if opts.IncludePoints {
			a.buckets = addProbeBucketSample(a.buckets, (ts/effStep)*effStep, totalCnt, okCnt, okSum)
		}
	}

	scanRawSpan := func(spanFrom, spanTo int64) error {
		if spanFrom > spanTo {
			return nil
		}
		var query string
		var args []any
		if len(uniqueNodes) > 0 {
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
			args = make([]any, 0, len(uniqueNodes)+3)
			for _, nid := range uniqueNodes {
				args = append(args, nid)
			}
			args = append(args, taskID, spanFrom, spanTo)
		} else {
			query = `
				SELECT node_id, ts, latency_ms FROM probe_points
				WHERE task_id = ? AND ts >= ? AND ts <= ?
				ORDER BY ts ASC
			`
			args = []any{taskID, spanFrom, spanTo}
		}

		s.probeQueries.Add(1)
		s.probeRawQueries.Add(1)
		rows, err := s.db.Query(query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()

		var nidRaw sql.RawBytes
		var curNID string
		var curAcc *nodeRollupAcc
		if len(uniqueNodes) > 0 && !opts.IncludePoints {
			for rows.Next() {
				var lat float64
				if err := rows.Scan(&nidRaw, &lat); err != nil {
					return err
				}
				if curAcc == nil || string(nidRaw) != curNID {
					curNID = string(nidRaw)
					curAcc = getAcc(curNID)
				}
				addRawSample(curAcc, 0, lat)
			}
		} else {
			for rows.Next() {
				var ts int64
				var lat float64
				if err := rows.Scan(&nidRaw, &ts, &lat); err != nil {
					return err
				}
				if curAcc == nil || string(nidRaw) != curNID {
					curNID = string(nidRaw)
					curAcc = getAcc(curNID)
				}
				addRawSample(curAcc, ts, lat)
			}
		}
		return rows.Err()
	}

	// 1. Prefix raw boundary [fromTS, coveredStart-1]
	if fromTS < coveredStart {
		if err := scanRawSpan(fromTS, coveredStart-1); err != nil {
			return nil, err
		}
	}

	// 2. Rollup rows [coveredStart, coveredEndExcl)
	var rollupQuery string
	var rArgs []any
	if len(uniqueNodes) > 0 {
		if opts.IncludePoints {
			rollupQuery = fmt.Sprintf(`
				SELECT node_id, ts, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist
				FROM %s
				WHERE node_id IN (%s) AND task_id = ? AND ts >= ? AND ts < ?
			`, table, placeholders)
		} else {
			rollupQuery = fmt.Sprintf(`
				SELECT node_id, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist
				FROM %s
				WHERE node_id IN (%s) AND task_id = ? AND ts >= ? AND ts < ?
			`, table, placeholders)
		}
		rArgs = make([]any, 0, len(uniqueNodes)+3)
		for _, nid := range uniqueNodes {
			rArgs = append(rArgs, nid)
		}
		rArgs = append(rArgs, taskID, coveredStart, coveredEndExcl)
	} else {
		rollupQuery = fmt.Sprintf(`
			SELECT node_id, ts, total_cnt, ok_cnt, ok_sum, jitter_sum, first_ok, last_ok, hist
			FROM %s
			WHERE task_id = ? AND ts >= ? AND ts < ?
			ORDER BY ts ASC
		`, table)
		rArgs = []any{taskID, coveredStart, coveredEndExcl}
	}

	s.probeQueries.Add(1)
	s.probeRollupQueries.Add(1)
	rows, err := s.db.Query(rollupQuery, rArgs...)
	if err != nil {
		return nil, err
	}
	var nidRaw, histRaw sql.RawBytes
	var curNID string
	var curAcc *nodeRollupAcc
	if len(uniqueNodes) > 0 && !opts.IncludePoints {
		for rows.Next() {
			var totalCnt, okCnt int
			var okSum, jitterSum, firstOK, lastOK float64
			if err := rows.Scan(&nidRaw, &totalCnt, &okCnt, &okSum, &jitterSum, &firstOK, &lastOK, &histRaw); err != nil {
				_ = rows.Close()
				return nil, err
			}
			if curAcc == nil || string(nidRaw) != curNID {
				curNID = string(nidRaw)
				curAcc = getAcc(curNID)
			}
			addRollupRow(curAcc, 0, totalCnt, okCnt, okSum, jitterSum, firstOK, lastOK, histRaw)
		}
	} else {
		for rows.Next() {
			var ts int64
			var totalCnt, okCnt int
			var okSum, jitterSum, firstOK, lastOK float64
			if err := rows.Scan(&nidRaw, &ts, &totalCnt, &okCnt, &okSum, &jitterSum, &firstOK, &lastOK, &histRaw); err != nil {
				_ = rows.Close()
				return nil, err
			}
			if curAcc == nil || string(nidRaw) != curNID {
				curNID = string(nidRaw)
				curAcc = getAcc(curNID)
			}
			addRollupRow(curAcc, ts, totalCnt, okCnt, okSum, jitterSum, firstOK, lastOK, histRaw)
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()

	// 3. Suffix raw boundary [coveredEndExcl, toTS]
	if coveredEndExcl <= toTS {
		if err := scanRawSpan(coveredEndExcl, toTS); err != nil {
			return nil, err
		}
	}

	// 4. Merge unflushed pBuf samples
	matchedBuf := s.snapshotProbeBuf("", taskID, nodeSet, nil, fromTS, toTS)
	for _, p := range matchedBuf {
		addRawSample(getAcc(p.NodeID), p.TS, p.LatencyMs)
	}

	out := make(map[string]ProbeTaskNodeSeries, len(byNode))
	for nid, a := range byNode {
		var avgMs, p95Ms, p99Ms, jitterMs, lossPct float64
		if a.okCnt > 0 {
			avgMs = math.Round((a.sum/float64(a.okCnt))*10) / 10
			if a.okCnt >= 2 {
				jitterMs = math.Round((a.jitterSum/float64(a.okCnt-1))*10) / 10
			}
			p95Ms = math.Round(a.hist.Quantile(0.95)*10) / 10
			p99Ms = math.Round(a.hist.Quantile(0.99)*10) / 10
		}
		if a.totalCnt > 0 {
			lossPct = math.Round((float64(a.totalCnt-a.okCnt)/float64(a.totalCnt))*1000) / 10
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
			SampleCount: a.totalCnt,
			Points:      pts,
		}
	}
	return out, nil
}
