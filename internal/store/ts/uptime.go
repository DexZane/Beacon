package ts

import (
	"database/sql"
	"math"
	"time"

	"beacon/internal/protocol"
)

const (
	uptimeRawMinTSQuery    = `SELECT MIN(ts) FROM metric_points WHERE ts >= ? AND ts <= ?`
	uptimeRollupMaxTSQuery = `SELECT MAX(ts) FROM metric_points_5m WHERE ts >= ? AND ts <= ?`

	uptimeRawRangeQuery = `
		SELECT node_id, ts
		FROM metric_points
		WHERE ts >= ? AND ts <= ?
		ORDER BY ts ASC
	`

	uptimeRollupRangeQuery = `
		SELECT node_id, ts
		FROM metric_points_5m
		WHERE ts >= ? AND ts <= ?
		ORDER BY ts ASC
	`

	uptimeOverlapRangeQuery = `
		SELECT node_id,
		       CAST((ts - ?) / 86400 AS INTEGER) AS day_idx,
		       COUNT(DISTINCT CAST(ts / 300 AS INTEGER)) AS buckets
		FROM (
			SELECT node_id, ts FROM metric_points WHERE ts >= ? AND ts <= ?
			UNION ALL
			SELECT node_id, ts FROM metric_points_5m WHERE ts >= ? AND ts <= ?
		)
		GROUP BY node_id, day_idx
	`
)

type nodeDayCounts struct {
	days       []int
	hasLast    bool
	lastBucket int64
}

func floorBucket300(ts int64) int64 {
	if ts >= 0 {
		return (ts / 300) * 300
	}
	rem := ts % 300
	if rem == 0 {
		return ts
	}
	return ts - (300 + rem)
}

func getOrInitNodeDays(byNode map[string]*nodeDayCounts, nid string, days int) *nodeDayCounts {
	nc := byNode[nid]
	if nc == nil {
		nc = &nodeDayCounts{days: make([]int, days)}
		byNode[nid] = nc
	}
	return nc
}

// accumulateOrderedTableRange streams (node_id, ts) ordered by ts from a single table's
// covering timestamp index and deduplicates 5-minute buckets in O(1) memory per node.
func (s *Store) accumulateOrderedTableRange(byNode map[string]*nodeDayCounts, days int, fromTS, rangeFrom, rangeTo int64, query string) error {
	for _, nc := range byNode {
		nc.hasLast = false
	}

	rows, err := s.db.Query(query, rangeFrom, rangeTo)
	if err != nil {
		return err
	}
	defer rows.Close()

	var rawNID sql.RawBytes
	var ts int64
	for rows.Next() {
		if err := rows.Scan(&rawNID, &ts); err != nil {
			return err
		}
		dayIdx := int((ts - fromTS) / 86400)
		if dayIdx < 0 || dayIdx >= days {
			continue
		}
		bucket := ts / 300
		nc := byNode[string(rawNID)]
		if nc == nil {
			nc = &nodeDayCounts{days: make([]int, days)}
			byNode[string(rawNID)] = nc
		}
		if nc.hasLast && nc.lastBucket == bucket {
			continue
		}
		nc.hasLast = true
		nc.lastBucket = bucket
		nc.days[dayIdx]++
	}
	return rows.Err()
}

func (s *Store) accumulateOverlapRange(byNode map[string]*nodeDayCounts, days int, fromTS, rangeFrom, rangeTo int64) error {
	rows, err := s.db.Query(uptimeOverlapRangeQuery, fromTS, rangeFrom, rangeTo, rangeFrom, rangeTo)
	if err != nil {
		return err
	}
	defer rows.Close()

	for rows.Next() {
		var nid string
		var dayIdx, buckets int
		if err := rows.Scan(&nid, &dayIdx, &buckets); err != nil {
			return err
		}
		if dayIdx < 0 || dayIdx >= days {
			continue
		}
		nc := getOrInitNodeDays(byNode, nid, days)
		nc.days[dayIdx] += buckets
	}
	return rows.Err()
}

// QueryNodesUptime aggregates 5-minute presence buckets from metric_points and metric_points_5m
// over the past `days` UTC days (default 30, clamped 1..90) to compute per-day SLA bars and 7d/30d uptime %.
func (s *Store) QueryNodesUptime(days int) (map[string]protocol.NodeUptimeSummary, error) {
	return s.QueryNodesUptimeAt(days, time.Now().UTC())
}

// QueryNodesUptimeAt is the deterministic time-anchored variant of QueryNodesUptime for testing.
func (s *Store) QueryNodesUptimeAt(days int, now time.Time) (map[string]protocol.NodeUptimeSummary, error) {
	if days <= 0 {
		days = 30
	}
	if days > 90 {
		days = 90
	}
	nowUTC := now.UTC()
	todayStart := time.Date(nowUTC.Year(), nowUTC.Month(), nowUTC.Day(), 0, 0, 0, 0, time.UTC)
	fromTime := todayStart.AddDate(0, 0, -(days - 1))
	fromTS := fromTime.Unix()
	nowTS := nowUTC.Unix()

	var rawMinTS, rollupMaxTS sql.NullInt64
	if err := s.db.QueryRow(uptimeRawMinTSQuery, fromTS, nowTS).Scan(&rawMinTS); err != nil {
		return nil, err
	}
	if err := s.db.QueryRow(uptimeRollupMaxTSQuery, fromTS, nowTS).Scan(&rollupMaxTS); err != nil {
		return nil, err
	}

	byNode := make(map[string]*nodeDayCounts)
	switch {
	case !rawMinTS.Valid && !rollupMaxTS.Valid:
		return make(map[string]protocol.NodeUptimeSummary), nil
	case rawMinTS.Valid && !rollupMaxTS.Valid:
		if err := s.accumulateOrderedTableRange(byNode, days, fromTS, rawMinTS.Int64, nowTS, uptimeRawRangeQuery); err != nil {
			return nil, err
		}
	case !rawMinTS.Valid && rollupMaxTS.Valid:
		if err := s.accumulateOrderedTableRange(byNode, days, fromTS, fromTS, rollupMaxTS.Int64, uptimeRollupRangeQuery); err != nil {
			return nil, err
		}
	default:
		// Split into disjoint 5-minute-bucket-aligned segments so non-overlapping ranges
		// avoid cross-table UNION ALL while overlapping buckets are still deduplicated.
		rawMinBucketStart := floorBucket300(rawMinTS.Int64)
		rollupMaxBucketEnd := floorBucket300(rollupMaxTS.Int64) + 299

		if rollupMaxBucketEnd < rawMinBucketStart {
			if err := s.accumulateOrderedTableRange(byNode, days, fromTS, fromTS, rollupMaxTS.Int64, uptimeRollupRangeQuery); err != nil {
				return nil, err
			}
			if err := s.accumulateOrderedTableRange(byNode, days, fromTS, rawMinTS.Int64, nowTS, uptimeRawRangeQuery); err != nil {
				return nil, err
			}
		} else {
			overlapFrom := rawMinBucketStart
			if overlapFrom < fromTS {
				overlapFrom = fromTS
			}
			overlapTo := rollupMaxBucketEnd
			if overlapTo > nowTS {
				overlapTo = nowTS
			}

			if fromTS < overlapFrom {
				if err := s.accumulateOrderedTableRange(byNode, days, fromTS, fromTS, overlapFrom-1, uptimeRollupRangeQuery); err != nil {
					return nil, err
				}
			}
			if err := s.accumulateOverlapRange(byNode, days, fromTS, overlapFrom, overlapTo); err != nil {
				return nil, err
			}
			if overlapTo < nowTS {
				if err := s.accumulateOrderedTableRange(byNode, days, fromTS, overlapTo+1, nowTS, uptimeRawRangeQuery); err != nil {
					return nil, err
				}
			}
		}
	}

	elapsedTodayBuckets := int((nowTS-todayStart.Unix())/300) + 1
	if elapsedTodayBuckets < 1 {
		elapsedTodayBuckets = 1
	}
	if elapsedTodayBuckets > 288 {
		elapsedTodayBuckets = 288
	}

	out := make(map[string]protocol.NodeUptimeSummary, len(byNode))
	for nid, nc := range byNode {
		dayList := make([]protocol.UptimeDayBucket, days)
		var sum30, cnt30 float64
		var sum7, cnt7 float64

		for i := 0; i < days; i++ {
			d := fromTime.AddDate(0, 0, i)
			buckets := nc.days[i]
			denom := 288
			if i == days-1 {
				denom = elapsedTodayBuckets
			}
			pct := -1.0
			if buckets > 0 {
				raw := (float64(buckets) / float64(denom)) * 100.0
				if raw > 100.0 {
					raw = 100.0
				}
				pct = math.Round(raw*100) / 100
				sum30 += pct
				cnt30++
				if i >= days-7 {
					sum7 += pct
					cnt7++
				}
			}
			dayList[i] = protocol.UptimeDayBucket{
				Date:    d.Format("2006-01-02"),
				Pct:     pct,
				Samples: buckets,
			}
		}

		u30 := 0.0
		if cnt30 > 0 {
			u30 = math.Round((sum30/cnt30)*100) / 100
		}
		u7 := 0.0
		if cnt7 > 0 {
			u7 = math.Round((sum7/cnt7)*100) / 100
		}

		out[nid] = protocol.NodeUptimeSummary{
			NodeID:    nid,
			Uptime7d:  u7,
			Uptime30d: u30,
			Days:      dayList,
		}
	}
	return out, nil
}
