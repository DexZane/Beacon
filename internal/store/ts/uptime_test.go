package ts

import (
	"path/filepath"
	"testing"
	"time"
)

func TestQueryNodesUptimeAt(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "ts.db"))
	if err != nil {
		t.Fatalf("open ts store: %v", err)
	}
	defer st.Close()

	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	yesterday := now.AddDate(0, 0, -1)
	yStart := time.Date(yesterday.Year(), yesterday.Month(), yesterday.Day(), 0, 0, 0, 0, time.UTC)

	// Yesterday: 144 of 288 5-minute buckets = 50%
	for i := 0; i < 144; i++ {
		st.EnqueueMetric(MetricRow{
			NodeID: "node-a",
			TS:     yStart.Unix() + int64(i*300),
			CPU:    10,
		})
	}
	// Today (12:00 UTC -> 145 buckets): populate 145 buckets = 100%
	tStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	for i := 0; i < 145; i++ {
		st.EnqueueMetric(MetricRow{
			NodeID: "node-a",
			TS:     tStart.Unix() + int64(i*300),
			CPU:    20,
		})
	}
	if err := st.Flush(); err != nil {
		t.Fatalf("flush: %v", err)
	}

	res, err := st.QueryNodesUptimeAt(7, now)
	if err != nil {
		t.Fatalf("QueryNodesUptimeAt: %v", err)
	}
	summary, ok := res["node-a"]
	if !ok {
		t.Fatalf("expected node-a in uptime summary")
	}
	if len(summary.Days) != 7 {
		t.Fatalf("expected 7 day buckets, got %d", len(summary.Days))
	}
	if summary.Days[5].Pct != 50 {
		t.Fatalf("expected yesterday 50%%, got %.2f", summary.Days[5].Pct)
	}
	if summary.Days[6].Pct != 100 {
		t.Fatalf("expected today 100%%, got %.2f", summary.Days[6].Pct)
	}
	if summary.Uptime7d != 75 {
		t.Fatalf("expected 7d avg 75%%, got %.2f", summary.Uptime7d)
	}
}
