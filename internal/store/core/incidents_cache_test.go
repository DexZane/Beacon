package core

import (
	"fmt"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func explainIncidentQueryPlan(t *testing.T, st *Store, query string, args ...any) []string {
	t.Helper()
	rows, err := st.db.Query("EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatalf("EXPLAIN QUERY PLAN failed: %v", err)
	}
	defer rows.Close()
	var details []string
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			t.Fatalf("scan plan: %v", err)
		}
		details = append(details, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("plan rows err: %v", err)
	}
	return details
}

func TestListIncidentsExplainQueryPlan(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	defer st.Close()

	activePlan := explainIncidentQueryPlan(t, st, `
		SELECT id, title, body, status, severity, created_at, updated_at, resolved_at
		FROM incidents
		WHERE status != 'resolved'
		ORDER BY updated_at DESC
		LIMIT ?
	`, 30)
	activeJoined := strings.Join(activePlan, " | ")
	if !strings.Contains(activeJoined, "USING INDEX idx_incidents_active_updated") {
		t.Fatalf("expected active query to use idx_incidents_active_updated, got: %s", activeJoined)
	}
	if strings.Contains(activeJoined, "USE TEMP B-TREE FOR ORDER BY") {
		t.Fatalf("active query unexpectedly used temp B-tree sort: %s", activeJoined)
	}

	resolvedPlan := explainIncidentQueryPlan(t, st, `
		SELECT id, title, body, status, severity, created_at, updated_at, resolved_at
		FROM incidents
		WHERE status = 'resolved'
		ORDER BY updated_at DESC
		LIMIT ?
	`, 30)
	resolvedJoined := strings.Join(resolvedPlan, " | ")
	if !strings.Contains(resolvedJoined, "USING INDEX idx_incidents_resolved_updated") {
		t.Fatalf("expected resolved query to use idx_incidents_resolved_updated, got: %s", resolvedJoined)
	}
	if strings.Contains(resolvedJoined, "USE TEMP B-TREE FOR ORDER BY") {
		t.Fatalf("resolved query unexpectedly used temp B-tree sort: %s", resolvedJoined)
	}
}

func TestListIncidentsOrderingParity(t *testing.T) {
	cases := []struct {
		name  string
		items []protocol.IncidentItem
	}{
		{
			name: "active_only",
			items: []protocol.IncidentItem{
				{ID: "a1", Title: "A1", Status: "investigating", Severity: "warning", UpdatedAt: 100},
				{ID: "a2", Title: "A2", Status: "monitoring", Severity: "info", UpdatedAt: 300},
				{ID: "a3", Title: "A3", Status: "identified", Severity: "critical", UpdatedAt: 200},
			},
		},
		{
			name: "resolved_only",
			items: []protocol.IncidentItem{
				{ID: "r1", Title: "R1", Status: "resolved", Severity: "warning", UpdatedAt: 150, ResolvedAt: 150},
				{ID: "r2", Title: "R2", Status: "resolved", Severity: "critical", UpdatedAt: 400, ResolvedAt: 400},
				{ID: "r3", Title: "R3", Status: "resolved", Severity: "info", UpdatedAt: 250, ResolvedAt: 250},
			},
		},
		{
			name: "mixed",
			items: []protocol.IncidentItem{
				{ID: "r-newest", Title: "R Newest", Status: "resolved", Severity: "info", UpdatedAt: 900, ResolvedAt: 900},
				{ID: "a-old", Title: "A Old", Status: "investigating", Severity: "warning", UpdatedAt: 100},
				{ID: "a-new", Title: "A New", Status: "identified", Severity: "critical", UpdatedAt: 500},
				{ID: "r-mid", Title: "R Mid", Status: "resolved", Severity: "warning", UpdatedAt: 600, ResolvedAt: 600},
				{ID: "a-mid", Title: "A Mid", Status: "monitoring", Severity: "info", UpdatedAt: 300},
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			st, err := Open(filepath.Join(t.TempDir(), "core.db"))
			if err != nil {
				t.Fatalf("open core: %v", err)
			}
			defer st.Close()

			for _, it := range tc.items {
				_, err := st.db.Exec(`
					INSERT INTO incidents(id, title, body, status, severity, created_at, updated_at, resolved_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?)
				`, it.ID, it.Title, it.Body, it.Status, it.Severity, it.UpdatedAt, it.UpdatedAt, it.ResolvedAt)
				if err != nil {
					t.Fatalf("insert incident %s: %v", it.ID, err)
				}
			}

			for _, limit := range []int{1, 2, 3, 10} {
				// Reference: legacy CASE ordering query
				rows, err := st.db.Query(`
					SELECT id FROM incidents
					ORDER BY CASE WHEN status = 'resolved' THEN 1 ELSE 0 END ASC, updated_at DESC
					LIMIT ?
				`, limit)
				if err != nil {
					t.Fatalf("legacy query: %v", err)
				}
				var wantIDs []string
				for rows.Next() {
					var id string
					if err := rows.Scan(&id); err != nil {
						t.Fatalf("scan: %v", err)
					}
					wantIDs = append(wantIDs, id)
				}
				_ = rows.Close()

				got, err := st.ListIncidents(limit)
				if err != nil {
					t.Fatalf("ListIncidents(%d): %v", limit, err)
				}
				if len(got) != len(wantIDs) {
					t.Fatalf("limit=%d: got %d rows, want %d", limit, len(got), len(wantIDs))
				}
				for i := range wantIDs {
					if got[i].ID != wantIDs[i] {
						t.Fatalf("limit=%d idx=%d: got %s, want %s", limit, i, got[i].ID, wantIDs[i])
					}
				}
			}
		})
	}
}

func TestListIncidentsCacheAndInvalidation(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	defer st.Close()

	var changeCount atomic.Int64
	unsub := st.OnIncidentsChanged(func() {
		changeCount.Add(1)
	})
	defer unsub()

	// Empty list should warm cache and return non-nil slice.
	items, err := st.ListIncidents(30)
	if err != nil {
		t.Fatalf("ListIncidents empty: %v", err)
	}
	if items == nil || len(items) != 0 {
		t.Fatalf("expected non-nil empty slice, got %#v", items)
	}
	if q := st.IncidentListQueryCount(); q != 1 {
		t.Fatalf("expected 1 query on cold miss, got %d", q)
	}
	if _, err := st.ListIncidents(10); err != nil {
		t.Fatalf("ListIncidents warm empty: %v", err)
	}
	if q := st.IncidentListQueryCount(); q != 1 {
		t.Fatalf("expected 0 extra queries on warm empty hit, got %d", q)
	}

	// CreateIncident invalidates cache and notifies listeners.
	gen0 := st.IncidentsCacheGen()
	created, err := st.CreateIncident(protocol.IncidentItem{
		Title:    "Database latency",
		Body:     "Investigating slow queries",
		Status:   "investigating",
		Severity: "warning",
	})
	if err != nil {
		t.Fatalf("CreateIncident: %v", err)
	}
	if st.IncidentsCacheGen() == gen0 {
		t.Fatalf("expected IncidentsCacheGen to advance after CreateIncident")
	}
	if changeCount.Load() != 1 {
		t.Fatalf("expected 1 change notification, got %d", changeCount.Load())
	}

	// First read after create hits DB once; subsequent reads with different limits hit cache.
	got, err := st.ListIncidents(30)
	if err != nil || len(got) != 1 || got[0].ID != created.ID {
		t.Fatalf("unexpected incidents after create: %+v err=%v", got, err)
	}
	if q := st.IncidentListQueryCount(); q != 2 {
		t.Fatalf("expected 2 total queries, got %d", q)
	}
	// Mutate returned slice to verify defensive cloning.
	got[0].Title = "mutated"
	got2, err := st.ListIncidents(10)
	if err != nil || len(got2) != 1 || got2[0].Title != "Database latency" {
		t.Fatalf("expected cloned cached incident, got %+v err=%v", got2, err)
	}
	if q := st.IncidentListQueryCount(); q != 2 {
		t.Fatalf("expected warm hit with 0 extra queries, got %d", q)
	}

	// UpdateIncident invalidates cache immediately.
	newStatus := "resolved"
	newTitle := "Database latency resolved"
	if _, err := st.UpdateIncident(created.ID, &newTitle, nil, &newStatus, nil); err != nil {
		t.Fatalf("UpdateIncident: %v", err)
	}
	if changeCount.Load() != 2 {
		t.Fatalf("expected 2 change notifications, got %d", changeCount.Load())
	}
	got3, err := st.ListIncidents(30)
	if err != nil || len(got3) != 1 || got3[0].Status != "resolved" || got3[0].Title != newTitle {
		t.Fatalf("expected updated incident immediately, got %+v err=%v", got3, err)
	}
	if q := st.IncidentListQueryCount(); q != 3 {
		t.Fatalf("expected 3 total queries after update invalidation, got %d", q)
	}

	// DeleteIncident invalidates cache immediately.
	if err := st.DeleteIncident(created.ID); err != nil {
		t.Fatalf("DeleteIncident: %v", err)
	}
	if changeCount.Load() != 3 {
		t.Fatalf("expected 3 change notifications, got %d", changeCount.Load())
	}
	got4, err := st.ListIncidents(30)
	if err != nil || len(got4) != 0 {
		t.Fatalf("expected 0 incidents after delete, got %+v err=%v", got4, err)
	}
}

func TestAlertEventsChangeListeners(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core: %v", err)
	}
	defer st.Close()

	var changes atomic.Int64
	unsub := st.OnAlertEventsChanged(func() {
		changes.Add(1)
	})
	defer unsub()

	now := time.Now().Unix()
	if err := st.CreateAlertEvent(protocol.AlertEvent{
		ID: "ev-1", RuleID: "r1", RuleName: "CPU", NodeID: "n1", NodeName: "Node 1",
		Status: "firing", Value: 95, Message: "high cpu", StartedAt: now - 3600,
	}); err != nil {
		t.Fatalf("CreateAlertEvent: %v", err)
	}
	if changes.Load() != 1 {
		t.Fatalf("expected 1 change after CreateAlertEvent, got %d", changes.Load())
	}

	if err := st.ResolveAlertEvent("ev-1"); err != nil {
		t.Fatalf("ResolveAlertEvent: %v", err)
	}
	if changes.Load() != 2 {
		t.Fatalf("expected 2 changes after ResolveAlertEvent, got %d", changes.Load())
	}

	if err := st.BatchPersistAlertEvents([]protocol.AlertEvent{
		{
			ID: "ev-2", RuleID: "r1", RuleName: "CPU", NodeID: "n1", NodeName: "Node 1",
			Status: "resolved", Value: 50, Message: "old", StartedAt: now - 10*24*3600, ResolvedAt: now - 10*24*3600,
		},
	}, nil, now); err != nil {
		t.Fatalf("BatchPersistAlertEvents: %v", err)
	}
	if changes.Load() != 3 {
		t.Fatalf("expected 3 changes after BatchPersistAlertEvents, got %d", changes.Load())
	}

	// Prune that deletes 0 rows should not notify.
	if deleted, err := st.PruneAlertEvents(365*24*time.Hour, 0); err != nil || deleted != 0 {
		t.Fatalf("PruneAlertEvents no-op = (%d, %v), want (0, nil)", deleted, err)
	}
	if changes.Load() != 3 {
		t.Fatalf("expected no notification for 0-row prune, got %d", changes.Load())
	}

	// Prune that deletes >= 1 row must notify.
	if deleted, err := st.PruneAlertEvents(24*time.Hour, 0); err != nil || deleted != 1 {
		t.Fatalf("PruneAlertEvents = (%d, %v), want (1, nil)", deleted, err)
	}
	if changes.Load() != 4 {
		t.Fatalf("expected 4 changes after PruneAlertEvents, got %d", changes.Load())
	}
}

func BenchmarkListIncidents5000Rows(b *testing.B) {
	st, err := Open(filepath.Join(b.TempDir(), "core.db"))
	if err != nil {
		b.Fatalf("open core: %v", err)
	}
	defer st.Close()

	tx, err := st.db.Begin()
	if err != nil {
		b.Fatalf("begin: %v", err)
	}
	stmt, err := tx.Prepare(`
		INSERT INTO incidents(id, title, body, status, severity, created_at, updated_at, resolved_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`)
	if err != nil {
		b.Fatalf("prepare: %v", err)
	}
	baseTS := int64(1700000000)
	for i := 0; i < 5000; i++ {
		status := "resolved"
		resolvedAt := baseTS + int64(i)
		if i%100 == 0 {
			status = "investigating"
			resolvedAt = 0
		}
		if _, err := stmt.Exec(
			fmt.Sprintf("inc-%05d", i),
			fmt.Sprintf("Incident %d", i),
			"Detailed incident body text for benchmark",
			status,
			"warning",
			baseTS+int64(i),
			baseTS+int64(i),
			resolvedAt,
		); err != nil {
			b.Fatalf("insert %d: %v", i, err)
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		b.Fatalf("commit: %v", err)
	}

	b.Run("cold_miss_limit30", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			st.invalidateIncidentsCache()
			items, err := st.ListIncidents(30)
			if err != nil || len(items) != 30 {
				b.Fatalf("ListIncidents: len=%d err=%v", len(items), err)
			}
		}
	})

	b.Run("warm_cache_limit30", func(b *testing.B) {
		if _, err := st.ListIncidents(30); err != nil {
			b.Fatalf("warm: %v", err)
		}
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			items, err := st.ListIncidents(30)
			if err != nil || len(items) != 30 {
				b.Fatalf("ListIncidents: len=%d err=%v", len(items), err)
			}
		}
	})
}
