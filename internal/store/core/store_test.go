package core

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"beacon/internal/protocol"
	"beacon/internal/traffic"
)

func openTestStore(t *testing.T) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "core.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open core.db: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st, dir
}

func TestSetupAuthSessionsAndSlidingTTL(t *testing.T) {
	st, _ := openTestStore(t)

	initOK, err := st.IsInitialized()
	if err != nil || initOK {
		t.Fatalf("expected uninitialized store, got init=%v err=%v", initOK, err)
	}

	// Password too short must fail
	if _, _, _, err := st.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "123",
	}, 30*24*time.Hour); err == nil {
		t.Fatalf("expected error for short password")
	}

	sess1, enrollTok, site, err := st.SetupInitialSystem(protocol.SetupRequest{
		Username:       "admin",
		Password:       "StrongPass2026!",
		SiteName:       "My Beacon",
		Description:    "Prod Monitor",
		PublicViewMode: "spatial",
	}, 30*24*time.Hour)
	if err != nil {
		t.Fatalf("SetupInitialSystem: %v", err)
	}
	if sess1 == "" || enrollTok == "" || site.SiteName != "My Beacon" || site.PublicViewMode != "spatial" {
		t.Fatalf("unexpected setup outputs: sess=%q tok=%q site=%+v", sess1, enrollTok, site)
	}

	initOK, _ = st.IsInitialized()
	if !initOK {
		t.Fatalf("expected initialized=true after setup")
	}

	// Duplicate setup must return ErrAlreadyInitialized
	if _, _, _, err := st.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin2",
		Password: "StrongPass2026!",
	}, 30*24*time.Hour); err != ErrAlreadyInitialized {
		t.Fatalf("expected ErrAlreadyInitialized, got %v", err)
	}

	// VerifyLogin
	if ok, err := st.VerifyLogin("admin", "StrongPass2026!"); err != nil || !ok {
		t.Fatalf("VerifyLogin valid: ok=%v err=%v", ok, err)
	}
	if ok, err := st.VerifyLogin("admin", "wrong"); err != nil || ok {
		t.Fatalf("VerifyLogin invalid: ok=%v err=%v", ok, err)
	}
	if ok, err := st.VerifyLogin("nobody", "StrongPass2026!"); err != nil || ok {
		t.Fatalf("VerifyLogin unknown user: ok=%v err=%v", ok, err)
	}

	// ValidateSession & sliding TTL touch
	user, ok := st.ValidateSession(sess1)
	if !ok || user != "admin" {
		t.Fatalf("ValidateSession failed: user=%q ok=%v", user, ok)
	}
	// Create a short-lived session and verify sliding renewal extends expires_at
	sess2, err := st.CreateSession("admin", 2*time.Hour)
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	var expBefore int64
	_ = st.db.QueryRow(`SELECT expires_at FROM sessions WHERE token_hash = ?`, HashToken(sess2)).Scan(&expBefore)
	if u, h, ok := st.ValidateAndTouchSession(sess2, 30*24*time.Hour); !ok || u != "admin" || h != HashToken(sess2) {
		t.Fatalf("ValidateAndTouchSession failed: u=%q h=%q ok=%v", u, h, ok)
	}
	var expAfter int64
	_ = st.db.QueryRow(`SELECT expires_at FROM sessions WHERE token_hash = ?`, HashToken(sess2)).Scan(&expAfter)
	if expAfter <= expBefore+24*3600 {
		t.Fatalf("expected sliding TTL to extend expires_at: before=%d after=%d", expBefore, expAfter)
	}

	// Expired session returns false and is removed by CleanupExpiredSessions
	expiredTok, _ := st.CreateSession("admin", -10*time.Second)
	if _, ok := st.ValidateSession(expiredTok); ok {
		t.Fatalf("expired session should not validate")
	}
	removed, err := st.CleanupExpiredSessions()
	if err != nil || removed < 1 {
		t.Fatalf("CleanupExpiredSessions: removed=%d err=%v", removed, err)
	}

	// ChangePassword wrong old password
	if err := st.ChangePassword("admin", "wrong", "NewStrongPass99!", sess1); err != ErrInvalidCredentials {
		t.Fatalf("expected ErrInvalidCredentials, got %v", err)
	}
	// ChangePassword keeping sess1 invalidates sess2
	if err := st.ChangePassword("admin", "StrongPass2026!", "NewStrongPass99!", sess1); err != nil {
		t.Fatalf("ChangePassword: %v", err)
	}
	if _, ok := st.ValidateSession(sess1); !ok {
		t.Fatalf("kept session should remain valid")
	}
	if _, ok := st.ValidateSession(sess2); ok {
		t.Fatalf("other session should be invalidated after password change")
	}

	// DeleteSession
	if err := st.DeleteSession(sess1); err != nil {
		t.Fatalf("DeleteSession: %v", err)
	}
	if _, ok := st.ValidateSession(sess1); ok {
		t.Fatalf("deleted session should be invalid")
	}
}

func TestEnrollTokensAndSettings(t *testing.T) {
	st, _ := openTestStore(t)

	tok1, err := st.GetOrCreateEnrollToken()
	if err != nil || tok1 == "" {
		t.Fatalf("GetOrCreateEnrollToken: tok=%q err=%v", tok1, err)
	}
	if !st.ValidateEnrollToken(tok1) {
		t.Fatalf("expected tok1 to validate")
	}
	if st.ValidateEnrollToken("") || st.ValidateEnrollToken("bad") {
		t.Fatalf("expected invalid tokens to fail")
	}

	tok2, err := st.RotateEnrollToken()
	if err != nil || tok2 == "" || tok2 == tok1 {
		t.Fatalf("RotateEnrollToken: tok2=%q err=%v", tok2, err)
	}
	if st.ValidateEnrollToken(tok1) {
		t.Fatalf("old token should be revoked after rotate")
	}
	if !st.ValidateEnrollToken(tok2) {
		t.Fatalf("new token should validate")
	}

	cfg, err := st.GetSettings()
	if err != nil {
		t.Fatalf("GetSettings: %v", err)
	}
	cfg.SiteName = "Updated Site"
	cfg.ReportIntervalMs = 5000
	if err := st.SaveSettings(cfg); err != nil {
		t.Fatalf("SaveSettings: %v", err)
	}
	cfg2, err := st.GetSettings()
	if err != nil || cfg2.SiteName != "Updated Site" || cfg2.ReportIntervalMs != 5000 {
		t.Fatalf("unexpected reloaded settings: %+v err=%v", cfg2, err)
	}
}

func TestNodesCRUDAndBatchFlush(t *testing.T) {
	st, _ := openTestStore(t)

	n1, rawTok, err := st.EnrollNode(protocol.AgentHello{
		Name:      "tokyo-01",
		Group:     "prod",
		Tags:      []string{"asia"},
		Region:    "JP",
		OS:        "linux",
		Arch:      "amd64",
		CPUCores:  4,
		MemTotal:  8192,
		DiskTotal: 80000,
		IPv4:      "203.0.113.10",
		IPv6:      "2001:db8::1",
		Version:   "v1.1.0",
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("EnrollNode: %v", err)
	}
	if n1.AgentVersion != "v1.1.0" || n1.IPv6 != "2001:db8::1" {
		t.Fatalf("unexpected enrolled node: %+v", n1)
	}

	found, err := st.FindNodeByToken(rawTok)
	if err != nil || found == nil || found.ID != n1.ID {
		t.Fatalf("FindNodeByToken: %+v err=%v", found, err)
	}

	// UpdateNodeHello updates agent_version & ipv6
	if err := st.UpdateNodeHello(n1.ID, protocol.AgentHello{
		OS:       "linux",
		Arch:     "amd64",
		CPUCores: 8,
		IPv6:     "2001:db8::2",
		Version:  "v1.2.0",
	}, "127.0.0.1"); err != nil {
		t.Fatalf("UpdateNodeHello: %v", err)
	}
	reloaded, _ := st.GetNode(n1.ID)
	if reloaded.AgentVersion != "v1.2.0" || reloaded.CPUCores != 8 || reloaded.IPv6 != "2001:db8::2" {
		t.Fatalf("UpdateNodeHello not persisted: %+v", reloaded)
	}

	// UpdateNode all fields
	newName := "tokyo-edge-01"
	newGrp := "edge"
	newTags := []string{"asia", "hk", "asia"} // duplicate trimmed
	newReg := "HK"
	limit := int64(1000000)
	lt := "max"
	rd := 15
	bc := 365
	price := 99.5
	cur := "usd"
	exp := time.Now().Add(10 * 24 * time.Hour).Unix()
	ar := true
	prov := "CloudCo"
	rem := "primary"
	sortOrd := 10
	muted := int64(123456)
	updated, cfgChanged, err := st.UpdateNode(n1.ID, NodePatch{
		Name:             &newName,
		Group:            &newGrp,
		Tags:             &newTags,
		Region:           &newReg,
		TrafficLimit:     &limit,
		TrafficLimitType: &lt,
		TrafficResetDay:  &rd,
		BillingCycle:     &bc,
		Price:            &price,
		Currency:         &cur,
		ExpiredAt:        &exp,
		AutoRenew:        &ar,
		Provider:         &prov,
		Remark:           &rem,
		SortOrder:        &sortOrd,
		MutedUntil:       &muted,
	})
	if err != nil || !cfgChanged || updated == nil {
		t.Fatalf("UpdateNode: updated=%+v cfgChanged=%v err=%v", updated, cfgChanged, err)
	}
	if updated.Name != "tokyo-edge-01" || updated.Currency != "USD" || len(updated.Tags) != 2 || !updated.AutoRenew {
		t.Fatalf("unexpected updated node: %+v", updated)
	}

	// BatchUpdateNodes
	batchGrp := "vip"
	batchLimit := int64(5000)
	batchLT := "up"
	batchRD := 5
	batchMute := int64(0)
	expBeforeRenew := updated.ExpiredAt
	if err := st.BatchUpdateNodes(NodeBatchPatch{
		IDs:              []string{n1.ID},
		Group:            &batchGrp,
		Tags:             []string{"t1"},
		MutedUntil:       &batchMute,
		TrafficLimit:     &batchLimit,
		TrafficLimitType: &batchLT,
		TrafficResetDay:  &batchRD,
		RenewCycle:       true,
	}); err != nil {
		t.Fatalf("BatchUpdateNodes: %v", err)
	}
	afterBatch, _ := st.GetNode(n1.ID)
	if afterBatch.TrafficResetDay != 5 {
		t.Fatalf("expected traffic_reset_day=5 after batch update, got %d", afterBatch.TrafficResetDay)
	}
	if afterBatch.ExpiredAt != expBeforeRenew+int64(bc)*86400 {
		t.Fatalf("expected expired_at=%d after batch renew, got %d", expBeforeRenew+int64(bc)*86400, afterBatch.ExpiredAt)
	}

	if err := st.BumpAllConfigVersions(); err != nil {
		t.Fatalf("BumpAllConfigVersions: %v", err)
	}

	// BatchFlushNodeStates
	now := time.Now().Unix()
	if err := st.BatchFlushNodeStates(
		map[string]NodeSyncState{n1.ID: {SyncedVersion: 7, LastSeenAt: now}},
		map[string]traffic.Ledger{n1.ID: {
			PeriodKey:   "2026-12",
			AccIn:       100,
			AccOut:      200,
			LastRawIn:   100,
			LastRawOut:  200,
			Initialized: true,
		}},
	); err != nil {
		t.Fatalf("BatchFlushNodeStates: %v", err)
	}
	afterFlush, _ := st.GetNode(n1.ID)
	if afterFlush.SyncedVersion != 7 || afterFlush.LastSeenAt != now {
		t.Fatalf("BatchFlushNodeStates sync not applied: %+v", afterFlush)
	}
	ledgers, err := st.LoadTrafficLedgers()
	if err != nil || ledgers[n1.ID].AccIn != 100 || ledgers[n1.ID].AccOut != 200 {
		t.Fatalf("LoadTrafficLedgers: %+v err=%v", ledgers, err)
	}

	nodes, err := st.ListNodes()
	if err != nil || len(nodes) != 1 {
		t.Fatalf("ListNodes: len=%d err=%v", len(nodes), err)
	}

	if err := st.DeleteNode(n1.ID); err != nil {
		t.Fatalf("DeleteNode: %v", err)
	}
	gone, _ := st.GetNode(n1.ID)
	if gone != nil {
		t.Fatalf("expected node to be deleted")
	}
}

func TestChannelEncryptionAndUpdate(t *testing.T) {
	st, dir := openTestStore(t)

	// Verify secret.key permissions are 0600
	info, err := os.Stat(filepath.Join(dir, "secret.key"))
	if err != nil {
		t.Fatalf("stat secret.key: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("expected secret.key perm 0600, got %o", info.Mode().Perm())
	}

	wh, err := st.CreateChannel("Hook", "webhook", protocol.ChannelConfig{
		WebhookURL:    "https://hooks.example.com/abc",
		WebhookSecret: "super-webhook-secret",
	})
	if err != nil {
		t.Fatalf("CreateChannel webhook: %v", err)
	}
	tg, err := st.CreateChannel("TG", "telegram", protocol.ChannelConfig{
		BotToken: "123456:ABCDEF-bot-token",
		ChatID:   "-100999",
	})
	if err != nil {
		t.Fatalf("CreateChannel telegram: %v", err)
	}
	em, err := st.CreateChannel("Mail", "email", protocol.ChannelConfig{
		SMTPHost: "smtp.example.com",
		SMTPPort: 587,
		SMTPUser: "bot@example.com",
		SMTPPass: "super-smtp-pass",
		ToAddr:   "ops@example.com",
	})
	if err != nil {
		t.Fatalf("CreateChannel email: %v", err)
	}

	// Inspect raw config_json in SQLite: plaintext secrets MUST NOT be visible!
	for _, tc := range []struct {
		id     string
		secret string
	}{
		{wh.ID, "super-webhook-secret"},
		{tg.ID, "123456:ABCDEF-bot-token"},
		{em.ID, "super-smtp-pass"},
	} {
		var rawJSON string
		if err := st.db.QueryRow(`SELECT config_json FROM notification_channels WHERE id = ?`, tc.id).Scan(&rawJSON); err != nil {
			t.Fatalf("query raw config_json for %s: %v", tc.id, err)
		}
		if strings.Contains(rawJSON, tc.secret) {
			t.Fatalf("SECURITY FAILURE: plaintext secret %q found in core.db config_json: %s", tc.secret, rawJSON)
		}
		if !strings.Contains(rawJSON, encPrefix) {
			t.Fatalf("expected encrypted prefix %q in config_json: %s", encPrefix, rawJSON)
		}
	}

	// Decrypted read must return exact plaintext secrets
	rec, err := st.GetChannelWithConfig(wh.ID)
	if err != nil || rec == nil || rec.Config.WebhookSecret != "super-webhook-secret" {
		t.Fatalf("GetChannelWithConfig webhook: %+v err=%v", rec, err)
	}
	allRecs, err := st.ListChannelsWithConfig()
	if err != nil || len(allRecs) != 3 {
		t.Fatalf("ListChannelsWithConfig: len=%d err=%v", len(allRecs), err)
	}

	// UpdateChannel with blank secret keeps existing secret
	enFalse := false
	updated, err := st.UpdateChannel(wh.ID, "Hook Renamed", "", &enFalse, protocol.ChannelConfig{
		WebhookURL:    "https://hooks.example.com/v2",
		WebhookSecret: "", // blank -> preserve existing!
	})
	if err != nil || updated == nil || updated.Name != "Hook Renamed" || updated.Enabled {
		t.Fatalf("UpdateChannel: %+v err=%v", updated, err)
	}
	recAfter, _ := st.GetChannelWithConfig(wh.ID)
	if recAfter.Config.WebhookSecret != "super-webhook-secret" || recAfter.Config.WebhookURL != "https://hooks.example.com/v2" {
		t.Fatalf("blank secret should preserve existing secret: %+v", recAfter.Config)
	}

	if err := st.SetChannelEnabled(wh.ID, true); err != nil {
		t.Fatalf("SetChannelEnabled: %v", err)
	}
	chs, err := st.ListChannels()
	if err != nil || len(chs) != 3 {
		t.Fatalf("ListChannels: len=%d err=%v", len(chs), err)
	}
	if err := st.DeleteChannel(em.ID); err != nil {
		t.Fatalf("DeleteChannel: %v", err)
	}
}

func TestProbesAlertRulesEventsAuditsAndBackup(t *testing.T) {
	st, dir := openTestStore(t)

	// Probes CRUD
	p := protocol.ProbeTask{
		ID:          "probe-custom",
		Name:        "DNS TCP",
		Kind:        "tcp",
		Target:      "8.8.8.8:53",
		IntervalSec: 30,
		TimeoutMs:   2000,
		Selector:    protocol.SelectorRule{Groups: []string{"prod"}, Tags: []string{"asia"}},
		Enabled:     true,
	}
	if err := st.CreateProbe(p); err != nil {
		t.Fatalf("CreateProbe: %v", err)
	}
	gotP, err := st.GetProbe(p.ID)
	if err != nil || gotP == nil || gotP.Target != "8.8.8.8:53" {
		t.Fatalf("GetProbe: %+v err=%v", gotP, err)
	}
	p.Target = "1.1.1.1:53"
	if ok, err := st.UpdateProbe(p); err != nil || !ok {
		t.Fatalf("UpdateProbe: ok=%v err=%v", ok, err)
	}
	if err := st.SetProbeEnabled(p.ID, false); err != nil {
		t.Fatalf("SetProbeEnabled: %v", err)
	}
	if err := st.DeleteProbe(p.ID); err != nil {
		t.Fatalf("DeleteProbe: %v", err)
	}

	// AlertRules CRUD with ProbeTaskID
	r := protocol.AlertRule{
		ID:             "rule-custom",
		Name:           "Task Ping",
		Metric:         "ping_ms",
		Operator:       "gt",
		Threshold:      120,
		DurationSec:    30,
		Selector:       protocol.SelectorRule{Groups: []string{"prod"}},
		ChannelIDs:     []string{"ch-1"},
		ProbeTaskID:    "probe-cf-icmp",
		NotifyRecovery: true,
		Enabled:        true,
	}
	if err := st.CreateAlertRule(r); err != nil {
		t.Fatalf("CreateAlertRule: %v", err)
	}
	r.Threshold = 150
	r.ProbeTaskID = "probe-cf-tcp"
	if ok, err := st.UpdateAlertRule(r); err != nil || !ok {
		t.Fatalf("UpdateAlertRule: ok=%v err=%v", ok, err)
	}
	rules, _ := st.ListAlertRules()
	foundRule := false
	for _, x := range rules {
		if x.ID == r.ID && x.Threshold == 150 && x.ProbeTaskID == "probe-cf-tcp" {
			foundRule = true
		}
	}
	if !foundRule {
		t.Fatalf("updated alert rule not found in ListAlertRules: %+v", rules)
	}
	_ = st.SetAlertRuleEnabled(r.ID, false)
	_ = st.DeleteAlertRule(r.ID)

	// M4 L1: 200 other-node events must not truncate target-node events
	baseTS := time.Now().Unix() - 500
	if err := st.CreateAlertEvent(protocol.AlertEvent{
		ID: "evt-target-1", RuleID: "r1", RuleName: "CPU", NodeID: "node-target", NodeName: "target",
		Status: "firing", Value: 95, Message: "high cpu", StartedAt: baseTS,
	}); err != nil {
		t.Fatalf("CreateAlertEvent target: %v", err)
	}
	for i := 0; i < 200; i++ {
		_ = st.CreateAlertEvent(protocol.AlertEvent{
			ID: fmt.Sprintf("evt-other-%d", i), RuleID: "r1", RuleName: "CPU", NodeID: "node-other", NodeName: "other",
			Status: "firing", Value: 90, Message: "other", StartedAt: baseTS + int64(i+1),
		})
	}
	nodeEvs, err := st.ListAlertEventsByNode("node-target", 50)
	if err != nil || len(nodeEvs) != 1 || nodeEvs[0].ID != "evt-target-1" {
		t.Fatalf("ListAlertEventsByNode failed: %+v err=%v", nodeEvs, err)
	}
	if err := st.ResolveAlertEvent("evt-target-1"); err != nil {
		t.Fatalf("ResolveAlertEvent: %v", err)
	}

	// M4 L1 & M6 F7: Audit logs by target + cursor pagination + filters
	_, _ = st.AppendAudit("alice", "node.update", "node", "node-target", "updated target")
	_, _ = st.AppendAudit("admin", "system.setup", "system", "bootstrap", "initialized target workspace")
	_, _ = st.AppendAudit("charlie", "probe.update", "probe", "node-target", "updated probe with same target_id")
	for i := 0; i < 60; i++ {
		_, _ = st.AppendAudit("bob", "probe.patch", "probe", fmt.Sprintf("p-%d", i), "toggled probe")
	}
	targetAudits, err := st.ListAuditLogsByTarget("node-target", "target", 10)
	if err != nil || len(targetAudits) != 1 || targetAudits[0].Actor != "alice" || targetAudits[0].TargetType != "node" {
		t.Fatalf("ListAuditLogsByTarget: %+v err=%v", targetAudits, err)
	}

	page1, err := st.QueryAuditLogs(AuditLogFilter{Limit: 20, Actor: "bob", Action: "probe"})
	if err != nil || len(page1.Items) != 20 || !page1.HasMore || page1.NextCursor == 0 {
		t.Fatalf("QueryAuditLogs page1: len=%d hasMore=%v cursor=%d err=%v", len(page1.Items), page1.HasMore, page1.NextCursor, err)
	}
	page2, err := st.QueryAuditLogs(AuditLogFilter{Limit: 20, BeforeID: page1.NextCursor, Actor: "bob"})
	if err != nil || len(page2.Items) != 20 || page2.Items[0].ID >= page1.NextCursor {
		t.Fatalf("QueryAuditLogs page2: len=%d err=%v", len(page2.Items), err)
	}

	// M5 E6: Backup via VACUUM INTO
	backupFile := filepath.Join(dir, "backups", "core-backup.db")
	if err := st.Backup(backupFile); err != nil {
		t.Fatalf("Backup: %v", err)
	}
	// Copy secret.key alongside backup so opening works cleanly
	restored, err := Open(backupFile)
	if err != nil {
		t.Fatalf("Open backup db: %v", err)
	}
	defer restored.Close()
	restoredAudits, err := restored.ListAuditLogs(10)
	if err != nil || len(restoredAudits) != 10 {
		t.Fatalf("expected 10 audits in restored backup, got %d err=%v", len(restoredAudits), err)
	}
}

func TestBatchPersistAlertEvents(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(filepath.Join(dir, "core.db"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	// Empty batch is a no-op.
	if err := st.BatchPersistAlertEvents(nil, nil, 0); err != nil {
		t.Fatalf("empty BatchPersistAlertEvents: %v", err)
	}

	now := time.Now().Unix()
	initial := []protocol.AlertEvent{
		{
			ID: "evt-b1", RuleID: "r1", RuleName: "CPU", NodeID: "n1", NodeName: "Node 1",
			Status: "firing", Value: 92, Message: "high cpu", StartedAt: now - 10,
		},
		{
			ID: "evt-b2", RuleID: "r1", RuleName: "CPU", NodeID: "n2", NodeName: "Node 2",
			Status: "firing", Value: 95, Message: "high cpu", StartedAt: now - 10,
		},
	}
	if err := st.BatchPersistAlertEvents(initial, nil, now); err != nil {
		t.Fatalf("BatchPersistAlertEvents create: %v", err)
	}

	firing, err := st.ListFiringAlertEvents()
	if err != nil || len(firing) != 2 {
		t.Fatalf("expected 2 firing events, got len=%d err=%v", len(firing), err)
	}

	// Atomically create evt-b3 and resolve evt-b1 in one transaction.
	next := []protocol.AlertEvent{
		{
			ID: "evt-b3", RuleID: "r2", RuleName: "RAM", NodeID: "n3", NodeName: "Node 3",
			Status: "firing", Value: 88, Message: "high ram", StartedAt: now,
		},
	}
	if err := st.BatchPersistAlertEvents(next, []string{"evt-b1"}, now); err != nil {
		t.Fatalf("BatchPersistAlertEvents mixed: %v", err)
	}

	firing, err = st.ListFiringAlertEvents()
	if err != nil || len(firing) != 2 {
		t.Fatalf("expected 2 firing events (evt-b2, evt-b3), got %+v err=%v", firing, err)
	}
	ids := map[string]bool{}
	for _, ev := range firing {
		ids[ev.ID] = true
	}
	if !ids["evt-b2"] || !ids["evt-b3"] || ids["evt-b1"] {
		t.Fatalf("unexpected firing set after mixed batch: %+v", ids)
	}

	// Duplicate ID causes the entire transaction to roll back (evt-b2 must remain firing, evt-b4 must not exist).
	badBatch := []protocol.AlertEvent{
		{
			ID: "evt-b4", RuleID: "r2", RuleName: "RAM", NodeID: "n4", NodeName: "Node 4",
			Status: "firing", Value: 91, Message: "high ram", StartedAt: now,
		},
		{
			ID: "evt-b2", RuleID: "r1", RuleName: "CPU", NodeID: "n2", NodeName: "Node 2",
			Status: "firing", Value: 99, Message: "dup", StartedAt: now,
		},
	}
	if err := st.BatchPersistAlertEvents(badBatch, []string{"evt-b2"}, now); err == nil {
		t.Fatalf("expected duplicate primary key error in BatchPersistAlertEvents")
	}

	firing, err = st.ListFiringAlertEvents()
	if err != nil || len(firing) != 2 {
		t.Fatalf("rollback failed: expected 2 firing events intact, got %+v err=%v", firing, err)
	}
}

func TestCountFiringAlertEventsBeyond200(t *testing.T) {
	st, _ := openTestStore(t)

	cnt, err := st.CountFiringAlertEvents()
	if err != nil || cnt != 0 {
		t.Fatalf("initial CountFiringAlertEvents: got %d err=%v", cnt, err)
	}

	baseTS := time.Now().Unix() - 1000
	var batch []protocol.AlertEvent
	// 5 older firing alerts (older than the 200 most recent events)
	for i := 0; i < 5; i++ {
		batch = append(batch, protocol.AlertEvent{
			ID: fmt.Sprintf("evt-old-fire-%d", i), RuleID: "r1", RuleName: "CPU",
			NodeID: fmt.Sprintf("node-%d", i), NodeName: fmt.Sprintf("Node %d", i),
			Status: "firing", Value: 95, Message: "high cpu", StartedAt: baseTS + int64(i),
		})
	}
	// 250 newer resolved alerts
	for i := 0; i < 250; i++ {
		batch = append(batch, protocol.AlertEvent{
			ID: fmt.Sprintf("evt-resolved-%d", i), RuleID: "r1", RuleName: "CPU",
			NodeID: "node-other", NodeName: "Other",
			Status: "resolved", Value: 80, Message: "recovered", StartedAt: baseTS + 100 + int64(i), ResolvedAt: baseTS + 150 + int64(i),
		})
	}
	// 2 recent firing alerts
	for i := 0; i < 2; i++ {
		batch = append(batch, protocol.AlertEvent{
			ID: fmt.Sprintf("evt-new-fire-%d", i), RuleID: "r2", RuleName: "RAM",
			NodeID: fmt.Sprintf("node-new-%d", i), NodeName: fmt.Sprintf("New %d", i),
			Status: "firing", Value: 92, Message: "high ram", StartedAt: baseTS + 500 + int64(i),
		})
	}
	if err := st.BatchPersistAlertEvents(batch, nil, baseTS+500); err != nil {
		t.Fatalf("BatchPersistAlertEvents: %v", err)
	}

	cnt, err = st.CountFiringAlertEvents()
	if err != nil {
		t.Fatalf("CountFiringAlertEvents: %v", err)
	}
	if cnt != 7 {
		t.Fatalf("expected 7 firing alerts (including 5 older than top 200), got %d", cnt)
	}

	if err := st.ResolveAlertEvent("evt-old-fire-0"); err != nil {
		t.Fatalf("ResolveAlertEvent: %v", err)
	}
	cnt, err = st.CountFiringAlertEvents()
	if err != nil || cnt != 6 {
		t.Fatalf("expected 6 firing alerts after resolving one, got %d err=%v", cnt, err)
	}
}

func explainQueryPlan(t *testing.T, st *Store, query string, args ...any) string {
	t.Helper()
	rows, err := st.db.Query("EXPLAIN QUERY PLAN "+query, args...)
	if err != nil {
		t.Fatalf("EXPLAIN QUERY PLAN %q: %v", query, err)
	}
	defer rows.Close()
	var details []string
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			t.Fatalf("scan EXPLAIN QUERY PLAN: %v", err)
		}
		details = append(details, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows.Err EXPLAIN QUERY PLAN: %v", err)
	}
	return strings.Join(details, " | ")
}

func TestAlertAndAuditQueryPlansUseIndexes(t *testing.T) {
	st, _ := openTestStore(t)

	// Seed representative rows so SQLite statistics reflect real table distribution.
	baseTS := time.Now().Unix() - 10000
	tx, err := st.db.Begin()
	if err != nil {
		t.Fatalf("begin seed tx: %v", err)
	}
	evStmt, err := tx.Prepare(`INSERT INTO alert_events(id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		t.Fatalf("prepare alert_events: %v", err)
	}
	for i := 0; i < 1000; i++ {
		status := "resolved"
		resolvedAt := baseTS + int64(i) + 60
		if i < 5 {
			status = "firing"
			resolvedAt = 0
		}
		if _, err := evStmt.Exec(fmt.Sprintf("ev-%d", i), "r1", "CPU", fmt.Sprintf("node-%d", i%50), "Node", status, 90.0, "msg", baseTS+int64(i), resolvedAt); err != nil {
			t.Fatalf("insert alert_event: %v", err)
		}
	}
	_ = evStmt.Close()

	auStmt, err := tx.Prepare(`INSERT INTO audit_logs(actor, action, target_type, target_id, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
	if err != nil {
		t.Fatalf("prepare audit_logs: %v", err)
	}
	actors := []string{"admin", "alice", "bob", "charlie", "ops"}
	actions := []string{"node.update", "probe.patch", "probe.create", "alert.resolve", "system.setup"}
	for i := 0; i < 1000; i++ {
		ttype := "node"
		if i%3 == 0 {
			ttype = "probe"
		}
		if _, err := auStmt.Exec(actors[i%len(actors)], actions[i%len(actions)], ttype, fmt.Sprintf("node-%d", i%50), "updated", baseTS+int64(i)); err != nil {
			t.Fatalf("insert audit_log: %v", err)
		}
	}
	_ = auStmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit seed tx: %v", err)
	}

	actorQ, actorArgs, _ := buildAuditLogsQuery(AuditLogFilter{Actor: "bob", Limit: 50})
	exactActionQ, exactActionArgs, _ := buildAuditLogsQuery(AuditLogFilter{Action: "probe.patch", Limit: 50})
	prefixActionQ, prefixActionArgs, _ := buildAuditLogsQuery(AuditLogFilter{Action: "probe", Limit: 50})
	dateRangeQ, dateRangeArgs, _ := buildAuditLogsQuery(AuditLogFilter{FromTS: baseTS + 100, ToTS: baseTS + 500, Limit: 50})

	cases := []struct {
		name            string
		query           string
		args            []any
		wantIndex       string
		forbidAnyScan   bool
		forbidTempBTree bool
	}{
		{
			name:            "ListAlertEvents",
			query:           `SELECT id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at FROM alert_events ORDER BY started_at DESC LIMIT ?`,
			args:            []any{200},
			wantIndex:       "USING INDEX idx_alert_events_started",
			forbidAnyScan:   false, // ORDER BY without WHERE uses ordered index scan (SCAN ... USING INDEX)
			forbidTempBTree: true,
		},
		{
			name:            "ListFiringAlertEvents",
			query:           `SELECT id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at FROM alert_events WHERE status = 'firing' ORDER BY started_at ASC`,
			args:            nil,
			wantIndex:       "USING INDEX idx_alert_events_status_started",
			forbidAnyScan:   true,
			forbidTempBTree: true,
		},
		{
			name:            "CountFiringAlertEvents",
			query:           `SELECT COUNT(*) FROM alert_events WHERE status = 'firing'`,
			args:            nil,
			wantIndex:       "USING COVERING INDEX idx_alert_events_status_started",
			forbidAnyScan:   true,
			forbidTempBTree: true,
		},
		{
			name:            "ListAuditLogsByTarget",
			query:           `SELECT id, actor, action, target_type, target_id, summary, created_at FROM audit_logs WHERE target_type = 'node' AND target_id = ? ORDER BY id DESC LIMIT ?`,
			args:            []any{"node-1", 50},
			wantIndex:       "USING INDEX idx_audit_target_type_id",
			forbidAnyScan:   true,
			forbidTempBTree: true,
		},
		{
			name:            "QueryAuditLogs_ActorPrefix",
			query:           actorQ,
			args:            actorArgs,
			wantIndex:       "USING INDEX idx_audit_actor_id",
			forbidAnyScan:   true,
			forbidTempBTree: false,
		},
		{
			name:            "QueryAuditLogs_ExactAction",
			query:           exactActionQ,
			args:            exactActionArgs,
			wantIndex:       "USING INDEX idx_audit_action_id",
			forbidAnyScan:   true,
			forbidTempBTree: true,
		},
		{
			name:            "QueryAuditLogs_PrefixAction",
			query:           prefixActionQ,
			args:            prefixActionArgs,
			wantIndex:       "USING INDEX idx_audit_action_id",
			forbidAnyScan:   true,
			forbidTempBTree: false,
		},
		{
			name:            "QueryAuditLogs_DateRange",
			query:           dateRangeQ,
			args:            dateRangeArgs,
			wantIndex:       "USING INDEX idx_audit_created_id",
			forbidAnyScan:   true,
			forbidTempBTree: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			plan := explainQueryPlan(t, st, tc.query, tc.args...)
			if tc.forbidTempBTree && strings.Contains(plan, "USE TEMP B-TREE") {
				t.Fatalf("%s regressed to temp B-tree sort: %s", tc.name, plan)
			}
			if !strings.Contains(plan, tc.wantIndex) {
				t.Fatalf("%s did not use expected index %q: %s", tc.name, tc.wantIndex, plan)
			}
			if tc.forbidAnyScan && strings.Contains(plan, "SCAN ") {
				t.Fatalf("%s regressed to SCAN: %s", tc.name, plan)
			}
		})
	}
}

func TestAuditLogsMigrationDropsLegacyIndex(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "core.db")
	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	// Simulate a legacy database that still has idx_audit_created.
	if _, err := st.db.Exec(`CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC)`); err != nil {
		t.Fatalf("create legacy index: %v", err)
	}
	if err := st.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	st2, err := Open(dbPath)
	if err != nil {
		t.Fatalf("re-Open: %v", err)
	}
	defer st2.Close()

	rows, err := st2.db.Query(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'audit_logs'`)
	if err != nil {
		t.Fatalf("query sqlite_master: %v", err)
	}
	defer rows.Close()
	indexes := make(map[string]bool)
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatalf("scan index name: %v", err)
		}
		indexes[name] = true
	}
	if indexes["idx_audit_created"] {
		t.Fatalf("expected legacy idx_audit_created to be dropped, indexes=%v", indexes)
	}
	for _, want := range []string{"idx_audit_created_id", "idx_audit_action_id", "idx_audit_actor_id"} {
		if !indexes[want] {
			t.Fatalf("expected index %q to exist, indexes=%v", want, indexes)
		}
	}
}

func TestNocasePrefixRange(t *testing.T) {
	cases := []struct {
		prefix       string
		wantLower    string
		wantUpper    string
		wantHasUpper bool
	}{
		{"", "", "", false},
		{"bob", "bob", "boc", true},
		{"BOB", "bob", "boc", true},
		{"Probe", "probe", "probf", true},
		{"z", "z", "{", true},
		{"Z", "z", "{", true},
		{"@", "@", "[", true},
		{"a@", "a@", "a[", true},
		{"\uD7FF", "\uD7FF", "\uE000", true},
		{string(utf8.MaxRune), string(utf8.MaxRune), "", false},
		{"a" + string(utf8.MaxRune), "a" + string(utf8.MaxRune), "b", true},
	}
	for _, tc := range cases {
		lower, upper, hasUpper := nocasePrefixRange(tc.prefix)
		if lower != tc.wantLower || upper != tc.wantUpper || hasUpper != tc.wantHasUpper {
			t.Errorf("nocasePrefixRange(%q) = (%q, %q, %v), want (%q, %q, %v)",
				tc.prefix, lower, upper, hasUpper, tc.wantLower, tc.wantUpper, tc.wantHasUpper)
		}
	}
}

func TestQueryAuditLogsFiltersAndPagination(t *testing.T) {
	st, _ := openTestStore(t)

	baseTS := int64(1700000000)
	entries := []struct {
		actor  string
		action string
		ts     int64
	}{
		{"Alice", "node.update", baseTS + 1},
		{"Bob", "probe.patch", baseTS + 2},
		{"bobby", "probe.create", baseTS + 3},
		{"abob", "probe.patch", baseTS + 4}, // mid-string "bob" must NOT match actor prefix "bob"
		{"BOB", "PROBE.PATCH", baseTS + 5},
		{"bob", "probe.patch2", baseTS + 6}, // must NOT match exact action "probe.patch"
		{"bob", "node.probe", baseTS + 7},   // mid-string "probe" must NOT match prefix action "probe"
		{"@ops", "alert.resolve", baseTS + 8},
		{"[bracket", "alert.resolve", baseTS + 9}, // must NOT match actor prefix "@"
	}
	for i, e := range entries {
		if _, err := st.db.Exec(
			`INSERT INTO audit_logs(actor, action, target_type, target_id, summary, created_at) VALUES (?, ?, 'node', ?, 'sum', ?)`,
			e.actor, e.action, fmt.Sprintf("t-%d", i), e.ts,
		); err != nil {
			t.Fatalf("insert audit_log %d: %v", i, err)
		}
	}

	// Exact action (contains dot): case-insensitive exact match.
	page, err := st.QueryAuditLogs(AuditLogFilter{Action: "probe.patch", Limit: 50})
	if err != nil {
		t.Fatalf("exact action query: %v", err)
	}
	if len(page.Items) != 3 {
		t.Fatalf("exact action probe.patch: got %d items, want 3 (%+v)", len(page.Items), page.Items)
	}
	for _, it := range page.Items {
		if !strings.EqualFold(it.Action, "probe.patch") {
			t.Fatalf("unexpected action %q in exact match", it.Action)
		}
	}

	// Prefix action (no dot): case-insensitive prefix match.
	page, err = st.QueryAuditLogs(AuditLogFilter{Action: "PROBE", Limit: 50})
	if err != nil {
		t.Fatalf("prefix action query: %v", err)
	}
	if len(page.Items) != 5 {
		t.Fatalf("prefix action PROBE: got %d items, want 5 (%+v)", len(page.Items), page.Items)
	}

	// Prefix actor: case-insensitive prefix match, excludes "abob".
	page, err = st.QueryAuditLogs(AuditLogFilter{Actor: "BoB", Limit: 50})
	if err != nil {
		t.Fatalf("prefix actor query: %v", err)
	}
	if len(page.Items) != 5 {
		t.Fatalf("prefix actor BoB: got %d items, want 5 (%+v)", len(page.Items), page.Items)
	}
	for _, it := range page.Items {
		if !strings.HasPrefix(strings.ToLower(it.Actor), "bob") {
			t.Fatalf("unexpected actor %q for prefix BoB", it.Actor)
		}
	}

	// '@' prefix must match "@ops" but NOT "[bracket".
	page, err = st.QueryAuditLogs(AuditLogFilter{Actor: "@", Limit: 50})
	if err != nil {
		t.Fatalf("prefix actor @ query: %v", err)
	}
	if len(page.Items) != 1 || page.Items[0].Actor != "@ops" {
		t.Fatalf("prefix actor @: got %+v, want [@ops]", page.Items)
	}

	// Date-range cursor pagination stability across multiple pages.
	var seen []int64
	var cursor int64
	for {
		p, err := st.QueryAuditLogs(AuditLogFilter{
			FromTS:   baseTS + 2,
			ToTS:     baseTS + 7,
			BeforeID: cursor,
			Limit:    2,
		})
		if err != nil {
			t.Fatalf("date range page cursor=%d: %v", cursor, err)
		}
		for _, it := range p.Items {
			if len(seen) > 0 && it.ID >= seen[len(seen)-1] {
				t.Fatalf("non-decreasing ID across pages: prev=%d cur=%d", seen[len(seen)-1], it.ID)
			}
			seen = append(seen, it.ID)
		}
		if !p.HasMore {
			break
		}
		cursor = p.NextCursor
	}
	if len(seen) != 6 {
		t.Fatalf("date range pagination collected %d items, want 6: %v", len(seen), seen)
	}
}

func TestPruneAuditLogs(t *testing.T) {
	st, _ := openTestStore(t)

	now := time.Now().Unix()
	oldTS := now - int64((100 * 24 * time.Hour).Seconds())
	recentTS := now - 60

	tx, err := st.db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	stmt, err := tx.Prepare(`INSERT INTO audit_logs(actor, action, target_type, target_id, summary, created_at) VALUES ('admin', 'node.update', 'node', ?, 'sum', ?)`)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	// 1,250 expired rows (> 1 batch of 1,000) + 1,350 recent rows.
	for i := 0; i < 1250; i++ {
		if _, err := stmt.Exec(fmt.Sprintf("old-%d", i), oldTS+int64(i)); err != nil {
			t.Fatalf("insert old %d: %v", i, err)
		}
	}
	for i := 0; i < 1350; i++ {
		if _, err := stmt.Exec(fmt.Sprintf("new-%d", i), recentTS+int64(i%30)); err != nil {
			t.Fatalf("insert recent %d: %v", i, err)
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	countRows := func() int {
		var c int
		if err := st.db.QueryRow(`SELECT COUNT(*) FROM audit_logs`).Scan(&c); err != nil {
			t.Fatalf("count: %v", err)
		}
		return c
	}

	// Non-positive arguments must be no-ops.
	deleted, err := st.PruneAuditLogs(0, 0)
	if err != nil || deleted != 0 {
		t.Fatalf("PruneAuditLogs(0, 0) = (%d, %v), want (0, nil)", deleted, err)
	}
	deleted, err = st.PruneAuditLogs(-time.Hour, -10)
	if err != nil || deleted != 0 {
		t.Fatalf("PruneAuditLogs(-1h, -10) = (%d, %v), want (0, nil)", deleted, err)
	}
	if got := countRows(); got != 2600 {
		t.Fatalf("rows after no-op prune = %d, want 2600", got)
	}

	// Age-only pruning removes all 1,250 expired rows across multiple batches.
	deleted, err = st.PruneAuditLogs(90*24*time.Hour, 0)
	if err != nil || deleted != 1250 {
		t.Fatalf("PruneAuditLogs(90d, 0) = (%d, %v), want (1250, nil)", deleted, err)
	}
	if got := countRows(); got != 1350 {
		t.Fatalf("rows after age prune = %d, want 1350", got)
	}

	// Row-cap pruning trims 1,350 -> 50 across multiple batches, keeping the newest 50 rows.
	deleted, err = st.PruneAuditLogs(0, 50)
	if err != nil || deleted != 1300 {
		t.Fatalf("PruneAuditLogs(0, 50) = (%d, %v), want (1300, nil)", deleted, err)
	}
	if got := countRows(); got != 50 {
		t.Fatalf("rows after maxRows prune = %d, want 50", got)
	}
	remaining, err := st.ListAuditLogs(100)
	if err != nil || len(remaining) != 50 {
		t.Fatalf("ListAuditLogs after prune: len=%d err=%v", len(remaining), err)
	}
	if remaining[0].TargetID != "new-1349" || remaining[len(remaining)-1].TargetID != "new-1300" {
		t.Fatalf("unexpected remaining range: newest=%s oldest=%s", remaining[0].TargetID, remaining[len(remaining)-1].TargetID)
	}

	// Row-cap >= current rows is a no-op.
	deleted, err = st.PruneAuditLogs(0, 50)
	if err != nil || deleted != 0 {
		t.Fatalf("PruneAuditLogs(0, 50) second call = (%d, %v), want (0, nil)", deleted, err)
	}
}

func seedBenchmarkAlertAndAuditStore(b *testing.B, rows int) *Store {
	b.Helper()
	dir := b.TempDir()
	st, err := Open(filepath.Join(dir, "core.db"))
	if err != nil {
		b.Fatalf("Open: %v", err)
	}
	b.Cleanup(func() { _ = st.Close() })

	baseTS := time.Now().Unix() - int64(rows) - 100
	tx, err := st.db.Begin()
	if err != nil {
		b.Fatalf("begin: %v", err)
	}
	evStmt, err := tx.Prepare(`INSERT INTO alert_events(id, rule_id, rule_name, node_id, node_name, status, value, message, started_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		b.Fatalf("prepare alert_events: %v", err)
	}
	for i := 0; i < rows; i++ {
		status := "resolved"
		resolvedAt := baseTS + int64(i) + 30
		if i < 20 {
			status = "firing"
			resolvedAt = 0
		}
		if _, err := evStmt.Exec(fmt.Sprintf("ev-%d", i), "r1", "CPU High", fmt.Sprintf("node-%03d", i%100), fmt.Sprintf("Node %03d", i%100), status, 95.5, "CPU above 90%", baseTS+int64(i), resolvedAt); err != nil {
			b.Fatalf("insert alert_event: %v", err)
		}
	}
	_ = evStmt.Close()

	auStmt, err := tx.Prepare(`INSERT INTO audit_logs(actor, action, target_type, target_id, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
	if err != nil {
		b.Fatalf("prepare audit_logs: %v", err)
	}
	for i := 0; i < rows; i++ {
		ttype := "node"
		if i%4 == 0 {
			ttype = "probe"
		}
		if _, err := auStmt.Exec("admin", "node.update", ttype, fmt.Sprintf("node-%03d", i%100), fmt.Sprintf("updated Node %03d", i%100), baseTS+int64(i)); err != nil {
			b.Fatalf("insert audit_log: %v", err)
		}
	}
	_ = auStmt.Close()
	if err := tx.Commit(); err != nil {
		b.Fatalf("commit: %v", err)
	}
	return st
}

func BenchmarkAlertAndAuditQueries50k(b *testing.B) {
	st := seedBenchmarkAlertAndAuditStore(b, 50000)

	b.Run("ListAlertEvents_200", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			evs, err := st.ListAlertEvents(200)
			if err != nil || len(evs) != 200 {
				b.Fatalf("ListAlertEvents(200): len=%d err=%v", len(evs), err)
			}
		}
	})

	b.Run("ListFiringAlertEvents", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			evs, err := st.ListFiringAlertEvents()
			if err != nil || len(evs) != 20 {
				b.Fatalf("ListFiringAlertEvents: len=%d err=%v", len(evs), err)
			}
		}
	})

	b.Run("CountFiringAlertEvents", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			cnt, err := st.CountFiringAlertEvents()
			if err != nil || cnt != 20 {
				b.Fatalf("CountFiringAlertEvents: cnt=%d err=%v", cnt, err)
			}
		}
	})

	b.Run("ListAuditLogsByTarget", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			logs, err := st.ListAuditLogsByTarget("node-001", "Node 001", 50)
			if err != nil || len(logs) != 50 {
				b.Fatalf("ListAuditLogsByTarget: len=%d err=%v", len(logs), err)
			}
		}
	})
}

func BenchmarkQueryAuditLogs100k(b *testing.B) {
	dir := b.TempDir()
	st, err := Open(filepath.Join(dir, "core.db"))
	if err != nil {
		b.Fatalf("Open: %v", err)
	}
	b.Cleanup(func() { _ = st.Close() })

	const totalRows = 100000
	baseTS := time.Now().Unix() - totalRows - 100
	tx, err := st.db.Begin()
	if err != nil {
		b.Fatalf("begin: %v", err)
	}
	stmt, err := tx.Prepare(`INSERT INTO audit_logs(actor, action, target_type, target_id, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
	if err != nil {
		b.Fatalf("prepare: %v", err)
	}
	actors := []string{"system", "admin", "alice", "charlie", "ops", "bot-1", "bot-2", "bot-3", "bot-4", "bot-5"}
	actions := []string{"route.downgrade", "node.update", "node.create", "alert.resolve", "alert.rule.update", "settings.patch", "token.create", "incident.create", "hook.update", "session.revoke"}
	for i := 0; i < totalRows; i++ {
		actor := actors[i%len(actors)]
		action := actions[i%len(actions)]
		if i%200 == 0 {
			actor = "bob"
			action = "probe.patch"
		} else if i%500 == 1 {
			action = "probe.create"
		}
		if _, err := stmt.Exec(actor, action, "node", fmt.Sprintf("node-%03d", i%100), "audit summary payload", baseTS+int64(i)); err != nil {
			b.Fatalf("insert audit_log %d: %v", i, err)
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		b.Fatalf("commit: %v", err)
	}

	b.ResetTimer()

	b.Run("ActorPrefix_50", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			page, err := st.QueryAuditLogs(AuditLogFilter{Actor: "bob", Limit: 50})
			if err != nil || len(page.Items) != 50 {
				b.Fatalf("ActorPrefix_50: len=%d err=%v", len(page.Items), err)
			}
		}
	})

	b.Run("ExactAction_50", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			page, err := st.QueryAuditLogs(AuditLogFilter{Action: "probe.patch", Limit: 50})
			if err != nil || len(page.Items) != 50 {
				b.Fatalf("ExactAction_50: len=%d err=%v", len(page.Items), err)
			}
		}
	})

	b.Run("PrefixAction_50", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			page, err := st.QueryAuditLogs(AuditLogFilter{Action: "probe", Limit: 50})
			if err != nil || len(page.Items) != 50 {
				b.Fatalf("PrefixAction_50: len=%d err=%v", len(page.Items), err)
			}
		}
	})

	b.Run("DateRange_JSON_50", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			page, err := st.QueryAuditLogs(AuditLogFilter{FromTS: baseTS + 50000, ToTS: baseTS + 99999, Limit: 50})
			if err != nil || len(page.Items) != 50 {
				b.Fatalf("DateRange_JSON_50: len=%d err=%v", len(page.Items), err)
			}
		}
	})

	b.Run("DateRange_CSV_500", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			page, err := st.QueryAuditLogs(AuditLogFilter{FromTS: baseTS + 50000, ToTS: baseTS + 99999, Limit: 500})
			if err != nil || len(page.Items) != 500 {
				b.Fatalf("DateRange_CSV_500: len=%d err=%v", len(page.Items), err)
			}
		}
	})
}

func TestBatchUpsertDeclarative(t *testing.T) {
	st, _ := openTestStore(t)

	// Warm probes cache.
	if _, err := st.ListProbes(); err != nil {
		t.Fatalf("ListProbes warm: %v", err)
	}
	genBefore := st.ProbesCacheGen()
	queriesBefore := st.ProbeListQueryCount()

	// 1. Empty inputs return early without invalidating probesCache.
	pu, ru, err := st.BatchUpsertDeclarative(nil, nil)
	if err != nil || pu != 0 || ru != 0 {
		t.Fatalf("empty BatchUpsertDeclarative: pu=%d ru=%d err=%v", pu, ru, err)
	}
	if st.ProbesCacheGen() != genBefore {
		t.Fatalf("expected probesCacheGen unchanged on empty batch, got %d vs %d", st.ProbesCacheGen(), genBefore)
	}
	if _, err := st.ListProbes(); err != nil {
		t.Fatalf("ListProbes after empty batch: %v", err)
	}
	if st.ProbeListQueryCount() != queriesBefore {
		t.Fatalf("expected warm probesCache hit after empty batch, query delta=%d", st.ProbeListQueryCount()-queriesBefore)
	}

	// 2. Create multiple probes and rules in one transaction: probesCache invalidates once.
	origCreatedAt := int64(1700000000)
	probes := []protocol.ProbeTask{
		{ID: "probe-b1", Name: "Probe 1", Kind: "tcp", Target: "1.1.1.1:443", IPFamily: "ipv4", IntervalSec: 30, TimeoutMs: 2000, Enabled: true, CreatedAt: origCreatedAt},
		{ID: "probe-b2", Name: "Probe 2", Kind: "http", Target: "https://example.com", IPFamily: "auto", IntervalSec: 60, TimeoutMs: 3000, Enabled: true, CreatedAt: origCreatedAt + 1},
		{ID: "probe-b3", Name: "Probe 3", Kind: "icmp", Target: "8.8.8.8", IPFamily: "ipv6", IntervalSec: 15, TimeoutMs: 1000, Enabled: false, CreatedAt: origCreatedAt + 2},
	}
	rules := []protocol.AlertRule{
		{ID: "rule-b1", Name: "CPU High", Metric: "cpu", Operator: "gte", Threshold: 90, DurationSec: 60, Enabled: true, NotifyRecovery: true},
		{ID: "rule-b2", Name: "Mem High", Metric: "mem", Operator: "gt", Threshold: 85, DurationSec: 30, Enabled: true},
	}

	pu, ru, err = st.BatchUpsertDeclarative(probes, rules)
	if err != nil {
		t.Fatalf("BatchUpsertDeclarative create: %v", err)
	}
	if pu != 3 || ru != 2 {
		t.Fatalf("expected pu=3 ru=2, got pu=%d ru=%d", pu, ru)
	}
	if st.ProbesCacheGen() != genBefore+1 {
		t.Fatalf("expected exactly 1 probesCache invalidation, got delta=%d", st.ProbesCacheGen()-genBefore)
	}

	// Capture original alert_rules created_at for rule-b1.
	var ruleOrigCreatedAt int64
	if err := st.db.QueryRow(`SELECT created_at FROM alert_rules WHERE id = ?`, "rule-b1").Scan(&ruleOrigCreatedAt); err != nil {
		t.Fatalf("query rule-b1 created_at: %v", err)
	}
	// Backdate rule-b1 created_at so we can prove ON CONFLICT preserves it.
	const backdatedRuleTS = int64(1699999000)
	if _, err := st.db.Exec(`UPDATE alert_rules SET created_at = ? WHERE id = ?`, backdatedRuleTS, "rule-b1"); err != nil {
		t.Fatalf("backdate rule-b1: %v", err)
	}

	// 3. Update existing rows + duplicate IDs within the same batch.
	genBefore = st.ProbesCacheGen()
	updateProbes := []protocol.ProbeTask{
		{ID: "probe-b1", Name: "Probe 1 Mid", Kind: "tcp", Target: "1.0.0.1:443", IntervalSec: 45, TimeoutMs: 2500, Enabled: true, CreatedAt: origCreatedAt + 9999},
		{ID: "probe-b1", Name: "Probe 1 Final", Kind: "tls", Target: "1.1.1.1:853", IntervalSec: 20, TimeoutMs: 1500, Enabled: false, CreatedAt: origCreatedAt + 8888},
		{ID: "probe-b4", Name: "Probe 4 First", Kind: "dns", Target: "9.9.9.9", IntervalSec: 60, TimeoutMs: 3000, Enabled: true, CreatedAt: origCreatedAt + 100},
		{ID: "probe-b4", Name: "Probe 4 Second", Kind: "dns", Target: "8.8.4.4", IntervalSec: 30, TimeoutMs: 2000, Enabled: true, CreatedAt: origCreatedAt + 200},
	}
	updateRules := []protocol.AlertRule{
		{ID: "rule-b1", Name: "CPU Updated Mid", Metric: "cpu", Operator: "gt", Threshold: 80, DurationSec: 15, Enabled: false},
		{ID: "rule-b1", Name: "CPU Updated Final", Metric: "cpu", Operator: "gte", Threshold: 95, DurationSec: 120, Enabled: true},
	}
	pu, ru, err = st.BatchUpsertDeclarative(updateProbes, updateRules)
	if err != nil {
		t.Fatalf("BatchUpsertDeclarative update/dup: %v", err)
	}
	if pu != 4 || ru != 2 {
		t.Fatalf("expected pu=4 ru=2, got pu=%d ru=%d", pu, ru)
	}
	if st.ProbesCacheGen() != genBefore+1 {
		t.Fatalf("expected exactly 1 probesCache invalidation on update batch, got delta=%d", st.ProbesCacheGen()-genBefore)
	}

	gotP1, err := st.GetProbe("probe-b1")
	if err != nil || gotP1 == nil {
		t.Fatalf("GetProbe probe-b1: err=%v p=%+v", err, gotP1)
	}
	if gotP1.Name != "Probe 1 Final" || gotP1.Kind != "tls" || gotP1.Target != "1.1.1.1:853" || gotP1.Enabled {
		t.Fatalf("unexpected probe-b1 after duplicate upsert: %+v", gotP1)
	}
	if gotP1.CreatedAt != origCreatedAt {
		t.Fatalf("expected probe-b1 created_at=%d preserved, got %d", origCreatedAt, gotP1.CreatedAt)
	}

	gotP4, err := st.GetProbe("probe-b4")
	if err != nil || gotP4 == nil {
		t.Fatalf("GetProbe probe-b4: err=%v p=%+v", err, gotP4)
	}
	if gotP4.Name != "Probe 4 Second" || gotP4.Target != "8.8.4.4" || gotP4.CreatedAt != origCreatedAt+100 {
		t.Fatalf("unexpected probe-b4 after in-batch duplicate: %+v", gotP4)
	}

	var ruleAfterCreatedAt int64
	if err := st.db.QueryRow(`SELECT created_at FROM alert_rules WHERE id = ?`, "rule-b1").Scan(&ruleAfterCreatedAt); err != nil {
		t.Fatalf("query rule-b1 created_at after update: %v", err)
	}
	if ruleAfterCreatedAt != backdatedRuleTS {
		t.Fatalf("expected rule-b1 created_at=%d preserved, got %d", backdatedRuleTS, ruleAfterCreatedAt)
	}
	allRules, err := st.ListAlertRules()
	if err != nil {
		t.Fatalf("ListAlertRules: %v", err)
	}
	foundUpdatedRule := false
	for _, r := range allRules {
		if r.ID == "rule-b1" {
			foundUpdatedRule = true
			if r.Name != "CPU Updated Final" || r.Threshold != 95 || r.DurationSec != 120 || !r.Enabled {
				t.Fatalf("unexpected rule-b1 after duplicate upsert: %+v", r)
			}
		}
	}
	if !foundUpdatedRule {
		t.Fatalf("rule-b1 not found after upsert")
	}

	// 4. Rules-only batch must NOT invalidate probesCache.
	if _, err := st.ListProbes(); err != nil {
		t.Fatalf("ListProbes re-warm: %v", err)
	}
	genBefore = st.ProbesCacheGen()
	queriesBefore = st.ProbeListQueryCount()
	pu, ru, err = st.BatchUpsertDeclarative(nil, []protocol.AlertRule{
		{ID: "rule-b3", Name: "Disk High", Metric: "disk", Operator: "gte", Threshold: 90, DurationSec: 60, Enabled: true},
	})
	if err != nil || pu != 0 || ru != 1 {
		t.Fatalf("rules-only BatchUpsertDeclarative: pu=%d ru=%d err=%v", pu, ru, err)
	}
	if st.ProbesCacheGen() != genBefore {
		t.Fatalf("expected probesCacheGen unchanged on rules-only batch, got delta=%d", st.ProbesCacheGen()-genBefore)
	}
	if _, err := st.ListProbes(); err != nil {
		t.Fatalf("ListProbes after rules-only batch: %v", err)
	}
	if st.ProbeListQueryCount() != queriesBefore {
		t.Fatalf("expected warm probesCache hit after rules-only batch, query delta=%d", st.ProbeListQueryCount()-queriesBefore)
	}
}

func TestBatchSaveTrafficLedgers(t *testing.T) {
	st, _ := openTestStore(t)

	// Empty map is a no-op.
	if err := st.BatchSaveTrafficLedgers(nil); err != nil {
		t.Fatalf("BatchSaveTrafficLedgers(nil): %v", err)
	}
	if err := st.BatchSaveTrafficLedgers(map[string]traffic.Ledger{}); err != nil {
		t.Fatalf("BatchSaveTrafficLedgers(empty): %v", err)
	}

	initial := map[string]traffic.Ledger{
		"node-1": {PeriodKey: "2026-12-01", AccIn: 100, AccOut: 200, OffsetIn: 10, OffsetOut: 20, LastRawIn: 100, LastRawOut: 200, LastUptime: 3600, Initialized: true},
		"node-2": {PeriodKey: "2026-12-01", AccIn: 300, AccOut: 400, OffsetIn: 30, OffsetOut: 40, LastRawIn: 300, LastRawOut: 400, LastUptime: 7200, Initialized: true},
	}
	if err := st.BatchSaveTrafficLedgers(initial); err != nil {
		t.Fatalf("BatchSaveTrafficLedgers initial: %v", err)
	}

	loaded, err := st.LoadTrafficLedgers()
	if err != nil {
		t.Fatalf("LoadTrafficLedgers: %v", err)
	}
	if len(loaded) != 2 || loaded["node-1"].PeriodKey != "2026-12-01" || loaded["node-2"].AccOut != 400 {
		t.Fatalf("unexpected ledgers after initial save: %+v", loaded)
	}

	// Update node-1 and insert node-3 in one batch.
	updated := map[string]traffic.Ledger{
		"node-1": {PeriodKey: "2026-12-15", AccIn: 150, AccOut: 250, OffsetIn: 10, OffsetOut: 20, LastRawIn: 150, LastRawOut: 250, LastUptime: 4000, Initialized: true},
		"node-3": {PeriodKey: "2026-12-15", AccIn: 500, AccOut: 600, LastRawIn: 500, LastRawOut: 600, LastUptime: 100, Initialized: true},
	}
	if err := st.BatchSaveTrafficLedgers(updated); err != nil {
		t.Fatalf("BatchSaveTrafficLedgers update: %v", err)
	}
	loaded, err = st.LoadTrafficLedgers()
	if err != nil {
		t.Fatalf("LoadTrafficLedgers after update: %v", err)
	}
	if len(loaded) != 3 || loaded["node-1"].PeriodKey != "2026-12-15" || loaded["node-1"].AccIn != 150 || loaded["node-2"].PeriodKey != "2026-12-01" || loaded["node-3"].AccOut != 600 {
		t.Fatalf("unexpected ledgers after update save: %+v", loaded)
	}
}

func BenchmarkBatchUpsertDeclarative(b *testing.B) {
	const count = 100
	probes := make([]protocol.ProbeTask, count)
	rules := make([]protocol.AlertRule, count)
	for i := 0; i < count; i++ {
		probes[i] = protocol.ProbeTask{
			ID:          fmt.Sprintf("bench-probe-%03d", i),
			Name:        fmt.Sprintf("Bench Probe %d", i),
			Kind:        "tcp",
			Target:      fmt.Sprintf("198.51.100.%d:443", i%250+1),
			IPFamily:    "auto",
			IntervalSec: 30,
			TimeoutMs:   2000,
			Enabled:     true,
		}
		rules[i] = protocol.AlertRule{
			ID:          fmt.Sprintf("bench-rule-%03d", i),
			Name:        fmt.Sprintf("Bench Rule %d", i),
			Metric:      "cpu",
			Operator:    "gte",
			Threshold:   90,
			DurationSec: 60,
			Enabled:     true,
		}
	}

	b.Run("PerItemLoop_100x2", func(b *testing.B) {
		st, err := Open(filepath.Join(b.TempDir(), "core.db"))
		if err != nil {
			b.Fatalf("Open: %v", err)
		}
		b.Cleanup(func() { _ = st.Close() })
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			for _, p := range probes {
				if existing, err := st.GetProbe(p.ID); err == nil && existing != nil {
					_, _ = st.UpdateProbe(p)
				} else {
					_ = st.CreateProbe(p)
				}
			}
			for _, r := range rules {
				if ok, err := st.UpdateAlertRule(r); err != nil || !ok {
					_ = st.CreateAlertRule(r)
				}
			}
		}
	})

	b.Run("BatchUpsertDeclarative_100x2", func(b *testing.B) {
		st, err := Open(filepath.Join(b.TempDir(), "core.db"))
		if err != nil {
			b.Fatalf("Open: %v", err)
		}
		b.Cleanup(func() { _ = st.Close() })
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, _, err := st.BatchUpsertDeclarative(probes, rules); err != nil {
				b.Fatalf("BatchUpsertDeclarative: %v", err)
			}
		}
	})
}

func BenchmarkBatchSaveTrafficLedgers(b *testing.B) {
	const count = 100
	ledgers := make(map[string]traffic.Ledger, count)
	for i := 0; i < count; i++ {
		ledgers[fmt.Sprintf("bench-node-%03d", i)] = traffic.Ledger{
			PeriodKey:   "2026-12-15",
			AccIn:       int64(i * 1024),
			AccOut:      int64(i * 2048),
			LastRawIn:   int64(i * 1024),
			LastRawOut:  int64(i * 2048),
			LastUptime:  3600,
			Initialized: true,
		}
	}

	b.Run("PerNodeSave_100", func(b *testing.B) {
		st, err := Open(filepath.Join(b.TempDir(), "core.db"))
		if err != nil {
			b.Fatalf("Open: %v", err)
		}
		b.Cleanup(func() { _ = st.Close() })
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			for nid, l := range ledgers {
				if err := st.SaveTrafficLedger(nid, l); err != nil {
					b.Fatalf("SaveTrafficLedger: %v", err)
				}
			}
		}
	})

	b.Run("BatchSave_100", func(b *testing.B) {
		st, err := Open(filepath.Join(b.TempDir(), "core.db"))
		if err != nil {
			b.Fatalf("Open: %v", err)
		}
		b.Cleanup(func() { _ = st.Close() })
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if err := st.BatchSaveTrafficLedgers(ledgers); err != nil {
				b.Fatalf("BatchSaveTrafficLedgers: %v", err)
			}
		}
	})
}
