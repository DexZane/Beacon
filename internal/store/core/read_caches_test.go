package core

import (
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestAuthCachesEvictionAndBounds(t *testing.T) {
	st, err := OpenWithOptions(filepath.Join(t.TempDir(), "core.db"), Options{LowMemory: true})
	if err != nil {
		t.Fatalf("OpenWithOptions: %v", err)
	}
	defer st.Close()

	// Seed admin user so ChangePassword works.
	sess1, _, _, err := st.SetupInitialSystem(protocol.SetupRequest{
		Username:       "admin",
		Password:       "StrongPass2026!",
		SiteName:       "Test",
		PublicViewMode: "minimal",
	}, 24*time.Hour)
	if err != nil {
		t.Fatalf("SetupInitialSystem: %v", err)
	}
	sess2, err := st.CreateSessionWithMeta("admin", "127.0.0.1", "UA/2", 24*time.Hour)
	if err != nil {
		t.Fatalf("CreateSessionWithMeta sess2: %v", err)
	}
	sess3, err := st.CreateSessionWithMeta("admin", "127.0.0.1", "UA/3", 24*time.Hour)
	if err != nil {
		t.Fatalf("CreateSessionWithMeta sess3: %v", err)
	}

	// Warm all 3 sessions.
	for _, tok := range []string{sess1, sess2, sess3} {
		if _, _, ok := st.ValidateAndTouchSessionWithMeta(tok, 24*time.Hour, "127.0.0.1", "UA"); !ok {
			t.Fatalf("expected session to validate")
		}
	}

	// Negative lookup must not be cached.
	r0, _ := st.SessionQueryCounts()
	if _, _, ok := st.ValidateAndTouchSession("bcn_sess_nonexistent", 0); ok {
		t.Fatal("nonexistent session should not validate")
	}
	if _, _, ok := st.ValidateAndTouchSession("bcn_sess_nonexistent", 0); ok {
		t.Fatal("nonexistent session should not validate on repeat")
	}
	r1, _ := st.SessionQueryCounts()
	if r1-r0 != 2 {
		t.Fatalf("negative session lookups must not be cached, expected 2 reads, got %d", r1-r0)
	}

	// RevokeSessionByPrefix evicts sess2 immediately.
	if _, ok, err := st.RevokeSessionByPrefix("admin", HashToken(sess2)[:16]); err != nil || !ok {
		t.Fatalf("RevokeSessionByPrefix: ok=%v err=%v", ok, err)
	}
	if _, _, ok := st.ValidateAndTouchSession(sess2, 0); ok {
		t.Fatal("revoked sess2 should fail immediately")
	}

	// ChangePassword evicts sess3 while keeping sess1 valid.
	if err := st.ChangePassword("admin", "StrongPass2026!", "NewStrongPass2026!", sess1); err != nil {
		t.Fatalf("ChangePassword: %v", err)
	}
	if _, _, ok := st.ValidateAndTouchSession(sess3, 0); ok {
		t.Fatal("sess3 should be evicted after ChangePassword")
	}
	r0, _ = st.SessionQueryCounts()
	if _, _, ok := st.ValidateAndTouchSession(sess1, 0); !ok {
		t.Fatal("kept sess1 should remain valid")
	}
	r1, _ = st.SessionQueryCounts()
	if r1-r0 != 0 {
		t.Fatalf("kept sess1 should stay warm in cache, got %d reads", r1-r0)
	}

	// CleanupExpiredSessions evicts expired cached entries.
	st.sessionsMu.Lock()
	st.sessionsCache["fake-expired-hash"] = cachedSession{
		username:  "admin",
		expiresAt: time.Now().Unix() - 10,
	}
	st.sessionsMu.Unlock()
	if _, err := st.CleanupExpiredSessions(); err != nil {
		t.Fatalf("CleanupExpiredSessions: %v", err)
	}
	st.sessionsMu.RLock()
	_, stillPresent := st.sessionsCache["fake-expired-hash"]
	st.sessionsMu.RUnlock()
	if stillPresent {
		t.Fatal("expected CleanupExpiredSessions to evict expired cached session")
	}

	// Enforce hard cap on session cache.
	st.sessionsMu.Lock()
	st.sessionsCacheMax = 4
	clear(st.sessionsCache)
	st.sessionsMu.Unlock()
	for i := 0; i < 8; i++ {
		s, err := st.CreateSessionWithMeta("admin", "127.0.0.1", "CapTest", time.Hour)
		if err != nil {
			t.Fatalf("CreateSessionWithMeta %d: %v", i, err)
		}
		if _, _, ok := st.ValidateAndTouchSession(s, 0); !ok {
			t.Fatalf("ValidateAndTouchSession %d failed", i)
		}
	}
	st.sessionsMu.RLock()
	sessCacheLen := len(st.sessionsCache)
	st.sessionsMu.RUnlock()
	if sessCacheLen > 4 {
		t.Fatalf("session cache exceeded hard cap 4: got %d", sessCacheLen)
	}

	// Enforce hard cap and negative non-caching on API token cache.
	st.apiTokensMu.Lock()
	st.apiTokensCacheMax = 3
	clear(st.apiTokensCache)
	clear(st.apiTokenHashByID)
	st.apiTokensMu.Unlock()

	q0 := st.APITokenQueryCount()
	if tok, err := st.ValidateAPIToken("bcn_api_does_not_exist"); err != nil || tok != nil {
		t.Fatalf("expected nil for invalid token, got %+v err=%v", tok, err)
	}
	if tok, err := st.ValidateAPIToken("bcn_api_does_not_exist"); err != nil || tok != nil {
		t.Fatalf("expected nil for repeat invalid token, got %+v err=%v", tok, err)
	}
	if st.APITokenQueryCount()-q0 != 2 {
		t.Fatalf("invalid API tokens must not be cached, expected 2 reads, got %d", st.APITokenQueryCount()-q0)
	}

	for i := 0; i < 6; i++ {
		_, raw, err := st.CreateAPIToken(fmt.Sprintf("cap-tok-%d", i), []string{"nodes:read"}, time.Now().Add(time.Hour).Unix())
		if err != nil {
			t.Fatalf("CreateAPIToken %d: %v", i, err)
		}
		if v, err := st.ValidateAPIToken(raw); err != nil || v == nil {
			t.Fatalf("ValidateAPIToken %d failed: v=%+v err=%v", i, v, err)
		}
	}
	st.apiTokensMu.RLock()
	tokCacheLen := len(st.apiTokensCache)
	tokIdxLen := len(st.apiTokenHashByID)
	st.apiTokensMu.RUnlock()
	if tokCacheLen > 3 || tokIdxLen > 3 {
		t.Fatalf("API token cache exceeded hard cap 3: cache=%d idx=%d", tokCacheLen, tokIdxLen)
	}
}

func TestGetProbeCacheAndInvalidation(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	p1 := protocol.ProbeTask{
		ID:          "probe-get-1",
		Name:        "Get Probe 1",
		Kind:        "tcp",
		Target:      "1.1.1.1:443",
		IntervalSec: 30,
		TimeoutMs:   2000,
		Enabled:     true,
		Selector:    protocol.SelectorRule{Groups: []string{"prod"}, Tags: []string{"edge"}},
	}
	if err := st.CreateProbe(p1); err != nil {
		t.Fatalf("CreateProbe: %v", err)
	}

	// Cold GetProbe warms probesCache via ListProbes (1 SQLite query).
	q0 := st.ProbeListQueryCount()
	got, err := st.GetProbe(p1.ID)
	if err != nil || got == nil || got.Name != p1.Name {
		t.Fatalf("cold GetProbe failed: got=%+v err=%v", got, err)
	}
	if st.ProbeListQueryCount() != q0+1 {
		t.Fatalf("expected 1 SQLite query on cold GetProbe, got %d", st.ProbeListQueryCount()-q0)
	}

	// Mutate returned probe to verify deep-copy isolation.
	got.Name = "mutated"
	got.Selector.Groups[0] = "mutated-group"
	got.Selector.Tags[0] = "mutated-tag"

	// Warm GetProbe executes zero SQLite queries and returns unmutated data.
	gotWarm, err := st.GetProbe(p1.ID)
	if err != nil || gotWarm == nil {
		t.Fatalf("warm GetProbe failed: got=%+v err=%v", gotWarm, err)
	}
	if st.ProbeListQueryCount() != q0+1 {
		t.Fatalf("expected 0 extra SQLite queries on warm GetProbe, got %d", st.ProbeListQueryCount()-(q0+1))
	}
	if gotWarm.Name != p1.Name || gotWarm.Selector.Groups[0] != "prod" || gotWarm.Selector.Tags[0] != "edge" {
		t.Fatalf("warm GetProbe returned mutated data: %+v", gotWarm)
	}

	// Missing probe returns nil, nil from warm cache with zero SQLite queries.
	missing, err := st.GetProbe("probe-does-not-exist")
	if err != nil || missing != nil {
		t.Fatalf("expected nil, nil for missing probe, got %+v err=%v", missing, err)
	}
	if st.ProbeListQueryCount() != q0+1 {
		t.Fatalf("expected 0 extra SQLite queries for warm missing GetProbe, got %d", st.ProbeListQueryCount()-(q0+1))
	}

	// UpdateProbe invalidates probesByID.
	p1.Name = "Get Probe 1 Updated"
	if ok, err := st.UpdateProbe(p1); err != nil || !ok {
		t.Fatalf("UpdateProbe: ok=%v err=%v", ok, err)
	}
	gotAfterUpdate, err := st.GetProbe(p1.ID)
	if err != nil || gotAfterUpdate == nil || gotAfterUpdate.Name != "Get Probe 1 Updated" {
		t.Fatalf("GetProbe after UpdateProbe: got=%+v err=%v", gotAfterUpdate, err)
	}
	if st.ProbeListQueryCount() != q0+2 {
		t.Fatalf("expected cache reload after UpdateProbe, got delta=%d", st.ProbeListQueryCount()-q0)
	}

	// SetProbeEnabled invalidates probesByID.
	if err := st.SetProbeEnabled(p1.ID, false); err != nil {
		t.Fatalf("SetProbeEnabled: %v", err)
	}
	gotDisabled, err := st.GetProbe(p1.ID)
	if err != nil || gotDisabled == nil || gotDisabled.Enabled {
		t.Fatalf("GetProbe after SetProbeEnabled: got=%+v err=%v", gotDisabled, err)
	}

	// BatchUpsertDeclarative invalidates probesByID.
	p1.Name = "Get Probe 1 Declarative"
	p1.Enabled = true
	if n, _, err := st.BatchUpsertDeclarative([]protocol.ProbeTask{p1}, nil); err != nil || n != 1 {
		t.Fatalf("BatchUpsertDeclarative: n=%d err=%v", n, err)
	}
	gotDecl, err := st.GetProbe(p1.ID)
	if err != nil || gotDecl == nil || gotDecl.Name != "Get Probe 1 Declarative" || !gotDecl.Enabled {
		t.Fatalf("GetProbe after BatchUpsertDeclarative: got=%+v err=%v", gotDecl, err)
	}

	// DeleteProbe invalidates probesByID.
	if err := st.DeleteProbe(p1.ID); err != nil {
		t.Fatalf("DeleteProbe: %v", err)
	}
	gotDeleted, err := st.GetProbe(p1.ID)
	if err != nil || gotDeleted != nil {
		t.Fatalf("expected nil, nil after DeleteProbe, got %+v err=%v", gotDeleted, err)
	}
}

func TestHasAnyPasskeysCacheAndInvalidation(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	// Cold call: 1 query, false.
	q0 := st.HasAnyPasskeysQueryCount()
	if st.HasAnyPasskeys() {
		t.Fatal("expected false with no passkeys")
	}
	if st.HasAnyPasskeysQueryCount() != q0+1 {
		t.Fatalf("expected 1 SQLite query on cold HasAnyPasskeys, got %d", st.HasAnyPasskeysQueryCount()-q0)
	}

	// Warm repeat: 0 extra queries, false.
	if st.HasAnyPasskeys() {
		t.Fatal("expected cached false")
	}
	if st.HasAnyPasskeysQueryCount() != q0+1 {
		t.Fatalf("expected 0 extra queries on warm HasAnyPasskeys, got %d", st.HasAnyPasskeysQueryCount()-(q0+1))
	}

	// CreatePasskey invalidates cache.
	pk, err := st.CreatePasskey("admin", "Test Key", "cred-1", []byte{1, 2, 3}, 0, "internal")
	if err != nil {
		t.Fatalf("CreatePasskey: %v", err)
	}
	if !st.HasAnyPasskeys() {
		t.Fatal("expected true after CreatePasskey")
	}
	if st.HasAnyPasskeysQueryCount() != q0+2 {
		t.Fatalf("expected reload after CreatePasskey, got %d", st.HasAnyPasskeysQueryCount()-q0)
	}
	// Warm repeat: 0 extra queries, true.
	if !st.HasAnyPasskeys() {
		t.Fatal("expected cached true")
	}
	if st.HasAnyPasskeysQueryCount() != q0+2 {
		t.Fatalf("expected 0 extra queries on warm true HasAnyPasskeys, got %d", st.HasAnyPasskeysQueryCount()-(q0+2))
	}

	// DeletePasskey invalidates cache.
	if ok, err := st.DeletePasskey("admin", pk.ID); err != nil || !ok {
		t.Fatalf("DeletePasskey: ok=%v err=%v", ok, err)
	}
	if st.HasAnyPasskeys() {
		t.Fatal("expected false after DeletePasskey")
	}
	if st.HasAnyPasskeysQueryCount() != q0+3 {
		t.Fatalf("expected reload after DeletePasskey, got %d", st.HasAnyPasskeysQueryCount()-q0)
	}
}

func TestListAlertRulesCacheAndInvalidation(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	initialRules, err := st.ListAlertRules()
	if err != nil {
		t.Fatalf("ListAlertRules initial: %v", err)
	}
	baseCount := len(initialRules)

	r1 := protocol.AlertRule{
		ID:             "rule-cache-1",
		Name:           "High CPU",
		Metric:         "cpu",
		Operator:       "gte",
		Threshold:      90,
		DurationSec:    60,
		Selector:       protocol.SelectorRule{Groups: []string{"prod"}, Tags: []string{"web"}},
		ChannelIDs:     []string{"ch-1"},
		NotifyRecovery: true,
		Enabled:        true,
	}
	if err := st.CreateAlertRule(r1); err != nil {
		t.Fatalf("CreateAlertRule: %v", err)
	}

	findRule := func(rules []protocol.AlertRule, id string) (protocol.AlertRule, bool) {
		for _, r := range rules {
			if r.ID == id {
				return r, true
			}
		}
		return protocol.AlertRule{}, false
	}

	q0 := st.AlertRuleListQueryCount()
	got1, err := st.ListAlertRules()
	if err != nil {
		t.Fatalf("ListAlertRules cold: %v", err)
	}
	if st.AlertRuleListQueryCount() != q0+1 {
		t.Fatalf("expected 1 SQLite query on cold ListAlertRules, got %d", st.AlertRuleListQueryCount()-q0)
	}
	if len(got1) != baseCount+1 {
		t.Fatalf("unexpected rules len: got %d want %d", len(got1), baseCount+1)
	}
	r1Idx := -1
	for i, r := range got1 {
		if r.ID == r1.ID {
			r1Idx = i
			break
		}
	}
	if r1Idx < 0 {
		t.Fatalf("created rule %s not found", r1.ID)
	}

	// Mutate returned copy to verify deep-copy isolation.
	got1[r1Idx].Name = "mutated"
	got1[r1Idx].Selector.Groups[0] = "mutated-group"
	got1[r1Idx].Selector.Tags[0] = "mutated-tag"
	got1[r1Idx].ChannelIDs[0] = "mutated-ch"

	// Warm repeat: 0 SQLite queries and unmutated data.
	for i := 0; i < 5; i++ {
		gotWarm, err := st.ListAlertRules()
		if err != nil {
			t.Fatalf("ListAlertRules warm %d: %v", i, err)
		}
		if st.AlertRuleListQueryCount() != q0+1 {
			t.Fatalf("expected warm ListAlertRules to hit cache, got delta=%d", st.AlertRuleListQueryCount()-q0)
		}
		warmR1, ok := findRule(gotWarm, r1.ID)
		if !ok || warmR1.Name != "High CPU" || warmR1.Selector.Groups[0] != "prod" ||
			warmR1.Selector.Tags[0] != "web" || warmR1.ChannelIDs[0] != "ch-1" {
			t.Fatalf("cache was mutated through returned slice: %+v", warmR1)
		}
	}

	// 1. CreateAlertRule invalidates cache.
	r2 := protocol.AlertRule{
		ID:        "rule-cache-2",
		Name:      "High Mem",
		Metric:    "mem",
		Operator:  "gte",
		Threshold: 85,
		Enabled:   true,
	}
	if err := st.CreateAlertRule(r2); err != nil {
		t.Fatalf("CreateAlertRule r2: %v", err)
	}
	afterCreate, err := st.ListAlertRules()
	if err != nil || len(afterCreate) != baseCount+2 {
		t.Fatalf("ListAlertRules after create: len=%d want=%d err=%v", len(afterCreate), baseCount+2, err)
	}
	gotR2, ok := findRule(afterCreate, r2.ID)
	if !ok || gotR2.Selector.Groups == nil || gotR2.Selector.Tags == nil || gotR2.ChannelIDs == nil {
		t.Fatalf("expected non-nil empty slices, got ok=%v rule=%+v", ok, gotR2)
	}
	if st.AlertRuleListQueryCount() != q0+2 {
		t.Fatalf("expected CreateAlertRule invalidation, got delta=%d", st.AlertRuleListQueryCount()-q0)
	}

	// 2. UpdateAlertRule invalidates cache.
	r2.Name = "High Mem Updated"
	if ok, err := st.UpdateAlertRule(r2); err != nil || !ok {
		t.Fatalf("UpdateAlertRule: ok=%v err=%v", ok, err)
	}
	afterUpdate, err := st.ListAlertRules()
	gotR2, ok = findRule(afterUpdate, r2.ID)
	if err != nil || !ok || gotR2.Name != "High Mem Updated" {
		t.Fatalf("ListAlertRules after update: %+v err=%v", gotR2, err)
	}
	if st.AlertRuleListQueryCount() != q0+3 {
		t.Fatalf("expected UpdateAlertRule invalidation, got delta=%d", st.AlertRuleListQueryCount()-q0)
	}

	// 3. BatchUpsertDeclarative invalidates cache when rulesUpserted > 0.
	r2.Name = "High Mem Declarative"
	if _, nRules, err := st.BatchUpsertDeclarative(nil, []protocol.AlertRule{r2}); err != nil || nRules != 1 {
		t.Fatalf("BatchUpsertDeclarative: nRules=%d err=%v", nRules, err)
	}
	afterBatch, err := st.ListAlertRules()
	gotR2, ok = findRule(afterBatch, r2.ID)
	if err != nil || !ok || gotR2.Name != "High Mem Declarative" {
		t.Fatalf("ListAlertRules after batch upsert: %+v err=%v", gotR2, err)
	}
	if st.AlertRuleListQueryCount() != q0+4 {
		t.Fatalf("expected BatchUpsertDeclarative invalidation, got delta=%d", st.AlertRuleListQueryCount()-q0)
	}

	// 4. SetAlertRuleEnabled invalidates cache.
	if err := st.SetAlertRuleEnabled(r2.ID, false); err != nil {
		t.Fatalf("SetAlertRuleEnabled: %v", err)
	}
	afterToggle, err := st.ListAlertRules()
	gotR2, ok = findRule(afterToggle, r2.ID)
	if err != nil || !ok || gotR2.Enabled {
		t.Fatalf("ListAlertRules after toggle: %+v err=%v", gotR2, err)
	}
	if st.AlertRuleListQueryCount() != q0+5 {
		t.Fatalf("expected SetAlertRuleEnabled invalidation, got delta=%d", st.AlertRuleListQueryCount()-q0)
	}

	// 5. DeleteAlertRule invalidates cache.
	if err := st.DeleteAlertRule(r2.ID); err != nil {
		t.Fatalf("DeleteAlertRule: %v", err)
	}
	afterDelete, err := st.ListAlertRules()
	if err != nil || len(afterDelete) != baseCount+1 {
		t.Fatalf("ListAlertRules after delete: len=%d want=%d err=%v", len(afterDelete), baseCount+1, err)
	}
	if st.AlertRuleListQueryCount() != q0+6 {
		t.Fatalf("expected DeleteAlertRule invalidation, got delta=%d", st.AlertRuleListQueryCount()-q0)
	}
}

func TestListAlertRulesCacheConcurrentReadWrite(t *testing.T) {
	st, err := OpenWithOptions(filepath.Join(t.TempDir(), "core.db"), Options{LowMemory: true})
	if err != nil {
		t.Fatalf("OpenWithOptions: %v", err)
	}
	defer st.Close()

	initialRules, err := st.ListAlertRules()
	if err != nil {
		t.Fatalf("initial ListAlertRules: %v", err)
	}
	baseCount := len(initialRules)

	var wg sync.WaitGroup
	stop := make(chan struct{})

	for w := 0; w < 4; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
					rules, err := st.ListAlertRules()
					if err != nil {
						t.Errorf("ListAlertRules: %v", err)
						return
					}
					for i := range rules {
						rules[i].Name = "local-mutation"
					}
				}
			}
		}()
	}

	for i := 0; i < 15; i++ {
		id := fmt.Sprintf("conc-rule-%d", i)
		if err := st.CreateAlertRule(protocol.AlertRule{
			ID:        id,
			Name:      fmt.Sprintf("Rule %d", i),
			Metric:    "cpu",
			Operator:  "gte",
			Threshold: float64(50 + i),
			Enabled:   true,
		}); err != nil {
			t.Fatalf("CreateAlertRule %d: %v", i, err)
		}
		if err := st.SetAlertRuleEnabled(id, i%2 == 0); err != nil {
			t.Fatalf("SetAlertRuleEnabled %d: %v", i, err)
		}
	}
	close(stop)
	wg.Wait()

	finalRules, err := st.ListAlertRules()
	if err != nil {
		t.Fatalf("final ListAlertRules: %v", err)
	}
	if len(finalRules) != baseCount+15 {
		t.Fatalf("expected %d rules after concurrent writes, got %d", baseCount+15, len(finalRules))
	}
}

func BenchmarkListAlertRules(b *testing.B) {
	for _, count := range []int{10, 50, 200} {
		b.Run(fmt.Sprintf("Rules%d_Serial", count), func(b *testing.B) {
			st, err := OpenWithOptions(filepath.Join(b.TempDir(), "core.db"), Options{LowMemory: true})
			if err != nil {
				b.Fatalf("OpenWithOptions: %v", err)
			}
			defer st.Close()
			rules := make([]protocol.AlertRule, count)
			for i := 0; i < count; i++ {
				rules[i] = protocol.AlertRule{
					ID:         fmt.Sprintf("rule-%03d", i),
					Name:       fmt.Sprintf("Alert Rule %d", i),
					Metric:     "cpu",
					Operator:   "gte",
					Threshold:  80,
					Selector:   protocol.SelectorRule{Groups: []string{"prod"}, Tags: []string{"asia"}},
					ChannelIDs: []string{"ch-1"},
					Enabled:    true,
				}
			}
			if _, _, err := st.BatchUpsertDeclarative(nil, rules); err != nil {
				b.Fatalf("BatchUpsertDeclarative: %v", err)
			}
			warm, err := st.ListAlertRules()
			if err != nil {
				b.Fatalf("warmup: %v", err)
			}
			wantCount := len(warm)
			waitBefore := st.DBStats().WaitCount
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				got, err := st.ListAlertRules()
				if err != nil || len(got) != wantCount {
					b.Fatalf("ListAlertRules: len=%d err=%v", len(got), err)
				}
			}
			b.StopTimer()
			b.ReportMetric(float64(st.DBStats().WaitCount-waitBefore)/float64(b.N), "pool_waits/op")
		})

		b.Run(fmt.Sprintf("Rules%d_ParallelLowMem", count), func(b *testing.B) {
			st, err := OpenWithOptions(filepath.Join(b.TempDir(), "core.db"), Options{LowMemory: true})
			if err != nil {
				b.Fatalf("OpenWithOptions: %v", err)
			}
			defer st.Close()
			rules := make([]protocol.AlertRule, count)
			for i := 0; i < count; i++ {
				rules[i] = protocol.AlertRule{
					ID:         fmt.Sprintf("rule-%03d", i),
					Name:       fmt.Sprintf("Alert Rule %d", i),
					Metric:     "cpu",
					Operator:   "gte",
					Threshold:  80,
					Selector:   protocol.SelectorRule{Groups: []string{"prod"}, Tags: []string{"asia"}},
					ChannelIDs: []string{"ch-1"},
					Enabled:    true,
				}
			}
			if _, _, err := st.BatchUpsertDeclarative(nil, rules); err != nil {
				b.Fatalf("BatchUpsertDeclarative: %v", err)
			}
			warm, err := st.ListAlertRules()
			if err != nil {
				b.Fatalf("warmup: %v", err)
			}
			wantCount := len(warm)
			waitBefore := st.DBStats().WaitCount
			b.ResetTimer()
			b.RunParallel(func(pb *testing.PB) {
				for pb.Next() {
					got, err := st.ListAlertRules()
					if err != nil || len(got) != wantCount {
						b.Fatalf("ListAlertRules: len=%d err=%v", len(got), err)
					}
				}
			})
			b.StopTimer()
			b.ReportMetric(float64(st.DBStats().WaitCount-waitBefore)/float64(b.N), "pool_waits/op")
		})
	}
}
