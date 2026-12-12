package core

import (
	"path/filepath"
	"testing"
	"time"

	"beacon/internal/protocol"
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
