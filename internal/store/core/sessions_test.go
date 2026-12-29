package core

import (
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestValidateAndTouchSessionWithMeta(t *testing.T) {
	st, _ := openTestStore(t)

	// Empty token performs 0 queries.
	r0, w0 := st.SessionQueryCounts()
	if u, h, ok := st.ValidateAndTouchSessionWithMeta("", 30*24*time.Hour, "10.0.0.1", "TestUA/1.0"); ok || u != "" || h != "" {
		t.Fatalf("empty token should fail, got u=%q h=%q ok=%v", u, h, ok)
	}
	r1, w1 := st.SessionQueryCounts()
	if r1-r0 != 0 || w1-w0 != 0 {
		t.Fatalf("empty token expected 0 reads/writes, got reads=%d writes=%d", r1-r0, w1-w0)
	}

	// Steady-state valid session: 1 SELECT, 0 UPDATEs.
	sess, err := st.CreateSessionWithMeta("admin", "192.0.2.10", "BeaconTest/1.0", 30*24*time.Hour)
	if err != nil {
		t.Fatalf("CreateSessionWithMeta: %v", err)
	}
	tokHash := HashToken(sess)

	r0, w0 = st.SessionQueryCounts()
	u, h, ok := st.ValidateAndTouchSessionWithMeta(sess, 30*24*time.Hour, "192.0.2.10", "BeaconTest/1.0")
	r1, w1 = st.SessionQueryCounts()
	if !ok || u != "admin" || h != tokHash {
		t.Fatalf("ValidateAndTouchSessionWithMeta failed: u=%q h=%q ok=%v", u, h, ok)
	}
	if r1-r0 != 1 || w1-w0 != 0 {
		t.Fatalf("steady-state expected 1 read and 0 writes, got reads=%d writes=%d", r1-r0, w1-w0)
	}

	// Warm steady-state repeat: 0 SELECTs, 0 UPDATEs.
	r0, w0 = st.SessionQueryCounts()
	u, h, ok = st.ValidateAndTouchSessionWithMeta(sess, 30*24*time.Hour, "192.0.2.10", "BeaconTest/1.0")
	r1, w1 = st.SessionQueryCounts()
	if !ok || u != "admin" || h != tokHash {
		t.Fatalf("warm ValidateAndTouchSessionWithMeta failed: u=%q h=%q ok=%v", u, h, ok)
	}
	if r1-r0 != 0 || w1-w0 != 0 {
		t.Fatalf("warm steady-state expected 0 reads and 0 writes, got reads=%d writes=%d", r1-r0, w1-w0)
	}

	// Metadata-only update on warm cache (IP/UA changed, UA > 256 chars truncated): 0 SELECTs, 1 UPDATE.
	longUA := strings.Repeat("A", 300)
	r0, w0 = st.SessionQueryCounts()
	u, h, ok = st.ValidateAndTouchSessionWithMeta(sess, 30*24*time.Hour, "198.51.100.20", longUA)
	r1, w1 = st.SessionQueryCounts()
	if !ok || u != "admin" || h != tokHash {
		t.Fatalf("ValidateAndTouchSessionWithMeta meta update failed: u=%q h=%q ok=%v", u, h, ok)
	}
	if r1-r0 != 0 || w1-w0 != 1 {
		t.Fatalf("meta-only update expected 0 reads and 1 write, got reads=%d writes=%d", r1-r0, w1-w0)
	}
	var gotIP, gotUA string
	var gotLastSeen, gotExp int64
	if err := st.db.QueryRow(`SELECT ip, user_agent, last_seen_at, expires_at FROM sessions WHERE token_hash = ?`, tokHash).
		Scan(&gotIP, &gotUA, &gotLastSeen, &gotExp); err != nil {
		t.Fatalf("select session: %v", err)
	}
	if gotIP != "198.51.100.20" || len(gotUA) != 256 {
		t.Fatalf("unexpected updated meta: ip=%q ua_len=%d", gotIP, len(gotUA))
	}

	// Both sliding TTL (>= 1h) AND metadata (last_seen_at >= 5m + IP change) due: 1 SELECT, 1 combined UPDATE.
	now := time.Now().Unix()
	staleExp := now + 2*3600 // well over 1h below 30d sliding TTL
	staleLastSeen := now - 600
	if _, err := st.db.Exec(`UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE token_hash = ?`, staleExp, staleLastSeen, tokHash); err != nil {
		t.Fatalf("backdate session: %v", err)
	}
	st.resetAuthCaches()
	r0, w0 = st.SessionQueryCounts()
	u, h, ok = st.ValidateAndTouchSessionWithMeta(sess, 30*24*time.Hour, "203.0.113.42", "BeaconTest/2.0")
	r1, w1 = st.SessionQueryCounts()
	if !ok || u != "admin" || h != tokHash {
		t.Fatalf("combined update failed: u=%q h=%q ok=%v", u, h, ok)
	}
	if r1-r0 != 1 || w1-w0 != 1 {
		t.Fatalf("combined TTL+meta update expected 1 read and 1 write, got reads=%d writes=%d", r1-r0, w1-w0)
	}
	if err := st.db.QueryRow(`SELECT ip, user_agent, last_seen_at, expires_at FROM sessions WHERE token_hash = ?`, tokHash).
		Scan(&gotIP, &gotUA, &gotLastSeen, &gotExp); err != nil {
		t.Fatalf("select session after combined update: %v", err)
	}
	if gotIP != "203.0.113.42" || gotUA != "BeaconTest/2.0" || gotLastSeen < now || gotExp <= staleExp+24*3600 {
		t.Fatalf("combined update did not persist all fields: ip=%q ua=%q lastSeen=%d exp=%d", gotIP, gotUA, gotLastSeen, gotExp)
	}

	// Sliding-TTL-only update (expires_at stale, meta fresh and unchanged): 1 SELECT, 1 UPDATE.
	if _, err := st.db.Exec(`UPDATE sessions SET expires_at = ? WHERE token_hash = ?`, staleExp, tokHash); err != nil {
		t.Fatalf("backdate expires_at: %v", err)
	}
	st.resetAuthCaches()
	r0, w0 = st.SessionQueryCounts()
	if _, _, ok := st.ValidateAndTouchSessionWithMeta(sess, 30*24*time.Hour, "203.0.113.42", "BeaconTest/2.0"); !ok {
		t.Fatalf("TTL-only update failed")
	}
	r1, w1 = st.SessionQueryCounts()
	if r1-r0 != 1 || w1-w0 != 1 {
		t.Fatalf("TTL-only update expected 1 read and 1 write, got reads=%d writes=%d", r1-r0, w1-w0)
	}

	// Expired session: 1 SELECT, 0 UPDATEs, ok=false.
	expSess, err := st.CreateSessionWithMeta("admin", "203.0.113.42", "BeaconTest/2.0", -10*time.Second)
	if err != nil {
		t.Fatalf("CreateSessionWithMeta expired: %v", err)
	}
	r0, w0 = st.SessionQueryCounts()
	if _, _, ok := st.ValidateAndTouchSessionWithMeta(expSess, 30*24*time.Hour, "203.0.113.42", "BeaconTest/2.0"); ok {
		t.Fatalf("expired session should not validate")
	}
	r1, w1 = st.SessionQueryCounts()
	if r1-r0 != 1 || w1-w0 != 0 {
		t.Fatalf("expired session expected 1 read and 0 writes, got reads=%d writes=%d", r1-r0, w1-w0)
	}

	// Deleted session: 1 SELECT, 0 UPDATEs, ok=false.
	if err := st.DeleteSession(sess); err != nil {
		t.Fatalf("DeleteSession: %v", err)
	}
	r0, w0 = st.SessionQueryCounts()
	if _, _, ok := st.ValidateAndTouchSessionWithMeta(sess, 30*24*time.Hour, "203.0.113.42", "BeaconTest/2.0"); ok {
		t.Fatalf("deleted session should not validate")
	}
	r1, w1 = st.SessionQueryCounts()
	if r1-r0 != 1 || w1-w0 != 0 {
		t.Fatalf("deleted session expected 1 read and 0 writes, got reads=%d writes=%d", r1-r0, w1-w0)
	}
}

func BenchmarkSessionValidation(b *testing.B) {
	modes := []struct {
		name      string
		lowMemory bool
	}{
		{name: "Default4Conn", lowMemory: false},
		{name: "LowMemory2Conn", lowMemory: true},
	}

	for _, mode := range modes {
		b.Run(mode.name, func(b *testing.B) {
			openBenchStore := func(b *testing.B) (*Store, string) {
				b.Helper()
				st, err := OpenWithOptions(filepath.Join(b.TempDir(), "core.db"), Options{LowMemory: mode.lowMemory})
				if err != nil {
					b.Fatalf("OpenWithOptions: %v", err)
				}
				b.Cleanup(func() { _ = st.Close() })
				sess, err := st.CreateSessionWithMeta("admin", "127.0.0.1", "BeaconBench/1.0", 30*24*time.Hour)
				if err != nil {
					b.Fatalf("CreateSessionWithMeta: %v", err)
				}
				return st, sess
			}

			// Baseline pattern: 4 repeated ValidateAndTouchSession + TouchSessionMeta pairs (8 SELECTs/op).
			b.Run("Before_4xUnmergedPairs", func(b *testing.B) {
				st, sess := openBenchStore(b)
				waitBefore := st.DBStats().WaitCount
				b.ResetTimer()
				b.RunParallel(func(pb *testing.PB) {
					for pb.Next() {
						for range 4 {
							_, tokHash, ok := st.ValidateAndTouchSession(sess, 30*24*time.Hour)
							if !ok {
								b.Fatal("session validation failed")
							}
							st.TouchSessionMeta(tokHash, "127.0.0.1", "BeaconBench/1.0")
						}
					}
				})
				b.StopTimer()
				waitDelta := st.DBStats().WaitCount - waitBefore
				b.ReportMetric(float64(waitDelta)/float64(b.N), "waits/op")
			})

			// Optimized pattern: 1 merged ValidateAndTouchSessionWithMeta (1 SELECT/op).
			b.Run("After_1xMergedRead", func(b *testing.B) {
				st, sess := openBenchStore(b)
				waitBefore := st.DBStats().WaitCount
				b.ResetTimer()
				b.RunParallel(func(pb *testing.PB) {
					for pb.Next() {
						if _, _, ok := st.ValidateAndTouchSessionWithMeta(sess, 30*24*time.Hour, "127.0.0.1", "BeaconBench/1.0"); !ok {
							b.Fatal("merged session validation failed")
						}
					}
				})
				b.StopTimer()
				waitDelta := st.DBStats().WaitCount - waitBefore
				b.ReportMetric(float64(waitDelta)/float64(b.N), "waits/op")
			})
		})
	}
}
