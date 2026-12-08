package ts

import (
	"math"
	"time"

	"beacon/internal/protocol"
)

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

	rows, err := s.db.Query(`
		SELECT node_id,
		       CAST((ts - ?) / 86400 AS INTEGER) AS day_idx,
		       COUNT(DISTINCT CAST(ts / 300 AS INTEGER)) AS buckets
		FROM (
			SELECT node_id, ts FROM metric_points WHERE ts >= ? AND ts <= ?
			UNION ALL
			SELECT node_id, ts FROM metric_points_5m WHERE ts >= ? AND ts <= ?
		)
		GROUP BY node_id, day_idx
	`, fromTS, fromTS, nowTS, fromTS, nowTS)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type nodeDayMap map[int]int
	byNode := make(map[string]nodeDayMap)
	for rows.Next() {
		var nid string
		var dayIdx, buckets int
		if err := rows.Scan(&nid, &dayIdx, &buckets); err != nil {
			return nil, err
		}
		if dayIdx < 0 || dayIdx >= days {
			continue
		}
		m := byNode[nid]
		if m == nil {
			m = make(nodeDayMap)
			byNode[nid] = m
		}
		m[dayIdx] = buckets
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	elapsedTodayBuckets := int((nowTS-todayStart.Unix())/300) + 1
	if elapsedTodayBuckets < 1 {
		elapsedTodayBuckets = 1
	}
	if elapsedTodayBuckets > 288 {
		elapsedTodayBuckets = 288
	}

	out := make(map[string]protocol.NodeUptimeSummary, len(byNode))
	for nid, dm := range byNode {
		dayList := make([]protocol.UptimeDayBucket, days)
		var sum30, cnt30 float64
		var sum7, cnt7 float64

		for i := 0; i < days; i++ {
			d := fromTime.AddDate(0, 0, i)
			buckets := dm[i]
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
