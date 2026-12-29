package core

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"beacon/internal/protocol"
)

func TestEventHooksEncryptionAndDeliveries(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	secret := "my-plain-webhook-secret-999"
	h, err := store.CreateEventHook("PagerDuty", "https://example.com/hook", []string{"alert.firing", "node.offline"}, secret, true)
	if err != nil {
		t.Fatal(err)
	}
	if !h.HasSecret || !h.Enabled || len(h.Events) != 2 {
		t.Fatalf("unexpected hook: %+v", h)
	}

	// Verify secret is encrypted at rest in SQLite
	var rawEnc string
	if err := store.db.QueryRow(`SELECT secret_enc FROM event_hooks WHERE id = ?`, h.ID).Scan(&rawEnc); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(rawEnc, secret) || !strings.HasPrefix(rawEnc, encPrefix) {
		t.Fatalf("expected encrypted secret in DB, got %q", rawEnc)
	}

	// Verify decryption via GetEventHookWithSecret
	rec, err := store.GetEventHookWithSecret(h.ID)
	if err != nil || rec == nil || rec.Secret != secret {
		t.Fatalf("expected decrypted secret %q, got %+v (err=%v)", secret, rec, err)
	}

	// Empty secret on update preserves existing secret
	disabled := false
	upd, err := store.UpdateEventHook(h.ID, "PagerDuty v2", "", nil, "", &disabled)
	if err != nil || upd == nil || upd.Name != "PagerDuty v2" || upd.Enabled || !upd.HasSecret {
		t.Fatalf("unexpected updated hook: %+v (err=%v)", upd, err)
	}
	rec2, _ := store.GetEventHookWithSecret(h.ID)
	if rec2 == nil || rec2.Secret != secret {
		t.Fatalf("expected existing secret to be preserved, got %+v", rec2)
	}

	// Record & list deliveries
	if err := store.RecordHookDelivery(protocol.HookDelivery{
		HookID:     h.ID,
		Event:      "alert.firing",
		StatusCode: 200,
		Success:    true,
		Attempts:   1,
		DurationMs: 42,
	}); err != nil {
		t.Fatal(err)
	}
	dlvs, err := store.ListHookDeliveries(h.ID, 10)
	if err != nil || len(dlvs) != 1 || !dlvs[0].Success {
		t.Fatalf("unexpected deliveries: %+v (err=%v)", dlvs, err)
	}

	if err := store.DeleteEventHook(h.ID); err != nil {
		t.Fatal(err)
	}
	dlvsAfter, _ := store.ListHookDeliveries(h.ID, 10)
	if len(dlvsAfter) != 0 {
		t.Fatalf("expected deliveries deleted with hook, got %d", len(dlvsAfter))
	}
}

func TestAPITokensLifecycle(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	tok, raw, err := store.CreateAPIToken("grafana", []string{"nodes:read", "metrics:read"}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(raw, "bcn_api_") || tok.Prefix != raw[:16] {
		t.Fatalf("unexpected token format: raw=%q prefix=%q", raw, tok.Prefix)
	}

	validated, err := store.ValidateAPIToken(raw)
	if err != nil || validated == nil || validated.ID != tok.ID || validated.LastUsedAt == 0 {
		t.Fatalf("expected valid token with updated last_used_at, got %+v (err=%v)", validated, err)
	}

	// Expired token must fail validation
	_, expiredRaw, err := store.CreateAPIToken("expired", []string{"nodes:read"}, time.Now().Add(-time.Minute).Unix())
	if err != nil {
		t.Fatal(err)
	}
	if v, err := store.ValidateAPIToken(expiredRaw); err != nil || v != nil {
		t.Fatalf("expected expired token to be rejected, got %+v (err=%v)", v, err)
	}

	// Revoke token
	ok, err := store.RevokeAPIToken(tok.ID)
	if err != nil || !ok {
		t.Fatalf("expected revoke ok, got ok=%v err=%v", ok, err)
	}
	if v, err := store.ValidateAPIToken(raw); err != nil || v != nil {
		t.Fatalf("expected revoked token to be rejected, got %+v (err=%v)", v, err)
	}
}

func TestValidateAPITokenThrottleLastUsedAt(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	tok, raw, err := store.CreateAPIToken("throttle-test", []string{"nodes:read"}, time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatal(err)
	}

	readLastUsed := func() int64 {
		t.Helper()
		var lastUsed int64
		if err := store.db.QueryRow(`SELECT last_used_at FROM api_tokens WHERE id = ?`, tok.ID).Scan(&lastUsed); err != nil {
			t.Fatal(err)
		}
		return lastUsed
	}

	if got := readLastUsed(); got != 0 {
		t.Fatalf("expected initial last_used_at=0, got %d", got)
	}

	// First use writes last_used_at immediately.
	v1, err := store.ValidateAPIToken(raw)
	if err != nil || v1 == nil || v1.LastUsedAt == 0 {
		t.Fatalf("expected first validation to set last_used_at, got %+v (err=%v)", v1, err)
	}
	if got := readLastUsed(); got != v1.LastUsedAt {
		t.Fatalf("expected DB last_used_at=%d after first use, got %d", v1.LastUsedAt, got)
	}
	// Warm repeat hits memory with zero SQLite reads.
	q0 := store.APITokenQueryCount()
	vWarm, err := store.ValidateAPIToken(raw)
	if err != nil || vWarm == nil || vWarm.LastUsedAt != v1.LastUsedAt {
		t.Fatalf("expected warm cached token, got %+v (err=%v)", vWarm, err)
	}
	if store.APITokenQueryCount() != q0 {
		t.Fatalf("expected 0 SQLite reads on warm ValidateAPIToken, got %d", store.APITokenQueryCount()-q0)
	}
	// Mutating returned Scopes must not affect cached copy.
	vWarm.Scopes[0] = "mutated:scope"
	vWarm2, err := store.ValidateAPIToken(raw)
	if err != nil || vWarm2 == nil || len(vWarm2.Scopes) != 1 || vWarm2.Scopes[0] != "nodes:read" {
		t.Fatalf("expected defensive copy of Scopes, got %+v (err=%v)", vWarm2, err)
	}

	// Within the 300s throttle window, ValidateAPIToken skips the SQLite write.
	recent := time.Now().Unix() - 60
	if _, err := store.db.Exec(`UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, recent, tok.ID); err != nil {
		t.Fatal(err)
	}
	store.resetAuthCaches()
	v2, err := store.ValidateAPIToken(raw)
	if err != nil || v2 == nil {
		t.Fatalf("expected valid token within throttle window, got %+v (err=%v)", v2, err)
	}
	if v2.LastUsedAt != recent {
		t.Fatalf("expected throttled token LastUsedAt=%d, got %d", recent, v2.LastUsedAt)
	}
	if got := readLastUsed(); got != recent {
		t.Fatalf("expected DB last_used_at to remain %d within throttle window, got %d", recent, got)
	}

	// Once the 300s throttle window elapses, ValidateAPIToken writes last_used_at again.
	stale := time.Now().Unix() - apiTokenLastUsedThrottleSeconds
	if _, err := store.db.Exec(`UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, stale, tok.ID); err != nil {
		t.Fatal(err)
	}
	store.resetAuthCaches()
	v3, err := store.ValidateAPIToken(raw)
	if err != nil || v3 == nil {
		t.Fatalf("expected valid token after throttle window, got %+v (err=%v)", v3, err)
	}
	if v3.LastUsedAt <= stale {
		t.Fatalf("expected updated LastUsedAt > %d after throttle window, got %d", stale, v3.LastUsedAt)
	}
	if got := readLastUsed(); got != v3.LastUsedAt {
		t.Fatalf("expected DB last_used_at=%d after throttle window, got %d", v3.LastUsedAt, got)
	}
}

func TestHookDeliveryBatchingAndThrottledPrune(t *testing.T) {
	store, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	h, err := store.CreateEventHook("batch-hook", "https://example.com/hook", []string{"alert.firing"}, "", true)
	if err != nil {
		t.Fatal(err)
	}

	const totalBatched = 250
	const batchSize = 50
	baseTime := time.Now().Unix() - 1000
	for start := 0; start < totalBatched; start += batchSize {
		batch := make([]protocol.HookDelivery, 0, batchSize)
		for i := 0; i < batchSize; i++ {
			seq := start + i
			batch = append(batch, protocol.HookDelivery{
				HookID:     h.ID,
				Event:      "alert.firing",
				StatusCode: 200,
				Success:    true,
				Attempts:   1,
				DurationMs: int64(seq),
				CreatedAt:  baseTime + int64(seq),
			})
		}
		if err := store.RecordHookDeliveries(batch); err != nil {
			t.Fatalf("RecordHookDeliveries failed: %v", err)
		}
	}

	// Verify DB row count is capped at 200 after the 250th insert triggered pruning.
	var rowCount int
	if err := store.db.QueryRow(`SELECT COUNT(*) FROM hook_deliveries WHERE hook_id = ?`, h.ID).Scan(&rowCount); err != nil {
		t.Fatal(err)
	}
	if rowCount != hookDeliveryRetentionLimit {
		t.Fatalf("expected %d rows after throttled prune, got %d", hookDeliveryRetentionLimit, rowCount)
	}

	// Verify writeMu acquisitions and prune executions were drastically reduced.
	writes := store.hookDeliveryWrites.Load()
	if writes != totalBatched/batchSize {
		t.Fatalf("expected %d batched writeMu acquisitions, got %d", totalBatched/batchSize, writes)
	}
	prunes := store.hookDeliveryPrunes.Load()
	if prunes == 0 || prunes > totalBatched/hookDeliveryPruneEvery {
		t.Fatalf("expected periodic prunes in (0, %d], got %d", totalBatched/hookDeliveryPruneEvery, prunes)
	}

	// Verify ListHookDeliveries returns the 200 newest deliveries in descending order.
	dlvs, err := store.ListHookDeliveries(h.ID, 200)
	if err != nil {
		t.Fatal(err)
	}
	if len(dlvs) != 200 {
		t.Fatalf("expected 200 deliveries, got %d", len(dlvs))
	}
	if dlvs[0].DurationMs != totalBatched-1 {
		t.Fatalf("expected newest delivery DurationMs=%d, got %d", totalBatched-1, dlvs[0].DurationMs)
	}

	// Single synchronous RecordHookDelivery (used by DeliverTest) still works and is immediately visible.
	if err := store.RecordHookDelivery(protocol.HookDelivery{
		HookID:     h.ID,
		Event:      "hook.test",
		StatusCode: 200,
		Success:    true,
		Attempts:   1,
		DurationMs: 999,
		CreatedAt:  baseTime + totalBatched + 10,
	}); err != nil {
		t.Fatal(err)
	}
	latest, err := store.ListHookDeliveries(h.ID, 1)
	if err != nil || len(latest) != 1 || latest[0].Event != "hook.test" || latest[0].DurationMs != 999 {
		t.Fatalf("expected latest delivery to be hook.test, got %+v (err=%v)", latest, err)
	}
}
