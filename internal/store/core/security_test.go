package core

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/totp"
)

func TestEnrollTokenLifecycle(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core store: %v", err)
	}
	defer st.Close()

	info, err := st.RotateEnrollTokenWithOptions(3600, 2)
	if err != nil {
		t.Fatalf("rotate enroll token: %v", err)
	}
	if info.Token == "" || info.MaxUses != 2 || info.UseCount != 0 || info.ExpiresAt <= time.Now().Unix() {
		t.Fatalf("unexpected enroll token info: %+v", info)
	}

	if !st.ConsumeEnrollToken(info.Token) {
		t.Fatalf("expected 1st consume to succeed")
	}
	if !st.ConsumeEnrollToken(info.Token) {
		t.Fatalf("expected 2nd consume to succeed")
	}
	if st.ConsumeEnrollToken(info.Token) {
		t.Fatalf("expected 3rd consume to be rejected after max_uses=2")
	}
	if st.ValidateEnrollToken(info.Token) {
		t.Fatalf("expected exhausted token to fail ValidateEnrollToken")
	}

	got, err := st.GetActiveEnrollTokenInfo()
	if err != nil {
		t.Fatalf("get active enroll token info: %v", err)
	}
	if got.UseCount != 2 || got.MaxUses != 2 {
		t.Fatalf("expected use_count=2 max_uses=2, got %+v", got)
	}

	// Test TTL expiration
	expInfo, err := st.RotateEnrollTokenWithOptions(1, 0)
	if err != nil {
		t.Fatalf("rotate expiring token: %v", err)
	}
	_, err = st.db.Exec(`UPDATE enroll_tokens SET expires_at = ? WHERE token_hash = ?`, time.Now().Unix()-10, HashToken(expInfo.Token))
	if err != nil {
		t.Fatalf("force expire token: %v", err)
	}
	if st.ValidateEnrollToken(expInfo.Token) {
		t.Fatalf("expected expired enroll token to fail validation")
	}
	if st.ConsumeEnrollToken(expInfo.Token) {
		t.Fatalf("expected expired enroll token to fail consumption")
	}
}

func TestRotateNodeToken(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core store: %v", err)
	}
	defer st.Close()

	node, oldTok, err := st.EnrollNode(protocol.AgentHello{
		Type:  "agent.hello",
		Name:  "edge-node-1",
		Group: "prod",
	}, "10.0.0.10")
	if err != nil {
		t.Fatalf("enroll node: %v", err)
	}
	if found, err := st.FindNodeByToken(oldTok); err != nil || found == nil || found.ID != node.ID {
		t.Fatalf("expected old token to resolve node %s, got %+v err=%v", node.ID, found, err)
	}

	newTok, err := st.RotateNodeToken(node.ID)
	if err != nil {
		t.Fatalf("rotate node token: %v", err)
	}
	if newTok == "" || newTok == oldTok {
		t.Fatalf("expected distinct non-empty new token")
	}
	if found, err := st.FindNodeByToken(oldTok); err != nil || found != nil {
		t.Fatalf("expected old token to be invalidated, got %+v err=%v", found, err)
	}
	if found, err := st.FindNodeByToken(newTok); err != nil || found == nil || found.ID != node.ID {
		t.Fatalf("expected new token to resolve node %s, got %+v err=%v", node.ID, found, err)
	}
}

func TestTOTPSetupGuardsActiveSecret(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core store: %v", err)
	}
	defer st.Close()

	if _, _, _, err := st.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "StrongPass2026!",
		SiteName: "Beacon Test",
	}, time.Hour); err != nil {
		t.Fatalf("setup initial system: %v", err)
	}

	secret1, err := totp.GenerateSecret()
	if err != nil {
		t.Fatalf("GenerateSecret 1: %v", err)
	}
	if err := st.BeginTOTPSetup("admin", secret1); err != nil {
		t.Fatalf("BeginTOTPSetup 1: %v", err)
	}
	now := time.Now()
	code1, err := totp.GenerateCode(secret1, now)
	if err != nil {
		t.Fatalf("GenerateCode 1: %v", err)
	}
	codes1, err := st.ConfirmTOTPSetup("admin", code1, now)
	if err != nil || len(codes1) != 8 {
		t.Fatalf("ConfirmTOTPSetup 1: err=%v codes=%d", err, len(codes1))
	}

	var origSecretEnc, origRecoveryHashes string
	if err := st.db.QueryRow(
		`SELECT totp_secret_enc, totp_recovery_hashes FROM auth_users WHERE username = ?`,
		"admin",
	).Scan(&origSecretEnc, &origRecoveryHashes); err != nil {
		t.Fatalf("query active totp columns: %v", err)
	}

	// Second BeginTOTPSetup must fail with ErrTOTPAlreadyEnabled.
	secret2, err := totp.GenerateSecret()
	if err != nil {
		t.Fatalf("GenerateSecret 2: %v", err)
	}
	if err := st.BeginTOTPSetup("admin", secret2); !errors.Is(err, ErrTOTPAlreadyEnabled) {
		t.Fatalf("expected ErrTOTPAlreadyEnabled from BeginTOTPSetup, got %v", err)
	}

	// Second ConfirmTOTPSetup must also fail with ErrTOTPAlreadyEnabled.
	if _, err := st.ConfirmTOTPSetup("admin", code1, now); !errors.Is(err, ErrTOTPAlreadyEnabled) {
		t.Fatalf("expected ErrTOTPAlreadyEnabled from ConfirmTOTPSetup, got %v", err)
	}

	// Active secret, recovery hashes, and pending secret must remain unchanged.
	var afterSecretEnc, afterRecoveryHashes, afterPendingEnc string
	if err := st.db.QueryRow(
		`SELECT totp_secret_enc, totp_recovery_hashes, totp_pending_enc FROM auth_users WHERE username = ?`,
		"admin",
	).Scan(&afterSecretEnc, &afterRecoveryHashes, &afterPendingEnc); err != nil {
		t.Fatalf("query totp columns after rejected overwrite: %v", err)
	}
	if afterSecretEnc != origSecretEnc || afterRecoveryHashes != origRecoveryHashes || afterPendingEnc != "" {
		t.Fatalf("expected active TOTP columns unchanged; got secretChanged=%v recoveryChanged=%v pending=%q",
			afterSecretEnc != origSecretEnc, afterRecoveryHashes != origRecoveryHashes, afterPendingEnc)
	}

	// Disabling TOTP via password + active code must allow re-enrollment.
	if err := st.DisableTOTP("admin", "StrongPass2026!", code1, now); err != nil {
		t.Fatalf("DisableTOTP: %v", err)
	}
	if err := st.BeginTOTPSetup("admin", secret2); err != nil {
		t.Fatalf("BeginTOTPSetup after disable: %v", err)
	}
	code2, err := totp.GenerateCode(secret2, now)
	if err != nil {
		t.Fatalf("GenerateCode 2: %v", err)
	}
	if codes2, err := st.ConfirmTOTPSetup("admin", code2, now); err != nil || len(codes2) != 8 {
		t.Fatalf("ConfirmTOTPSetup after disable: err=%v codes=%d", err, len(codes2))
	}
}

func TestConfirmTOTPSetup_ConcurrentTOCTOU(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "core.db"))
	if err != nil {
		t.Fatalf("open core store: %v", err)
	}
	defer st.Close()

	if _, _, _, err := st.SetupInitialSystem(protocol.SetupRequest{
		Username: "admin",
		Password: "StrongPass2026!",
		SiteName: "Beacon Test",
	}, time.Hour); err != nil {
		t.Fatalf("setup initial system: %v", err)
	}

	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatalf("GenerateSecret: %v", err)
	}
	if err := st.BeginTOTPSetup("admin", secret); err != nil {
		t.Fatalf("BeginTOTPSetup: %v", err)
	}
	now := time.Now()
	code, err := totp.GenerateCode(secret, now)
	if err != nil {
		t.Fatalf("GenerateCode: %v", err)
	}

	const workers = 4
	start := make(chan struct{})
	errs := make(chan error, workers)
	for i := 0; i < workers; i++ {
		go func() {
			<-start
			_, cerr := st.ConfirmTOTPSetup("admin", code, now)
			errs <- cerr
		}()
	}
	close(start)

	var okCount, alreadyCount int
	for i := 0; i < workers; i++ {
		cerr := <-errs
		switch {
		case cerr == nil:
			okCount++
		case errors.Is(cerr, ErrTOTPAlreadyEnabled):
			alreadyCount++
		default:
			t.Fatalf("unexpected concurrent ConfirmTOTPSetup error: %v", cerr)
		}
	}
	if okCount != 1 || alreadyCount != workers-1 {
		t.Fatalf("expected exactly 1 success and %d ErrTOTPAlreadyEnabled, got ok=%d already=%d", workers-1, okCount, alreadyCount)
	}
}
