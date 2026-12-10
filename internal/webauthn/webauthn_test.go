package webauthn

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"testing"
)

func encodeCBORBytes(b []byte) []byte {
	var out []byte
	if len(b) < 24 {
		out = append(out, byte(0x40|len(b)))
	} else {
		out = append(out, 0x58, byte(len(b)))
	}
	return append(out, b...)
}

func encodeCBORText(s string) []byte {
	b := []byte(s)
	var out []byte
	if len(b) < 24 {
		out = append(out, byte(0x60|len(b)))
	} else {
		out = append(out, 0x78, byte(len(b)))
	}
	return append(out, b...)
}

func buildEC2COSE(pub *ecdsa.PublicKey) []byte {
	x := make([]byte, 32)
	y := make([]byte, 32)
	pub.X.FillBytes(x)
	pub.Y.FillBytes(y)
	// Map of 5 items: {1: 2, 3: -7, -1: 1, -2: x, -3: y}
	var out []byte
	out = append(out, 0xa5)
	out = append(out, 0x01, 0x02) // kty: EC2
	out = append(out, 0x03, 0x26) // alg: -7 (ES256)
	out = append(out, 0x20, 0x01) // crv: 1 (P-256)
	out = append(out, 0x21)
	out = append(out, encodeCBORBytes(x)...)
	out = append(out, 0x22)
	out = append(out, encodeCBORBytes(y)...)
	return out
}

func TestVerifyRegistrationAndAssertionES256(t *testing.T) {
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	rpID := "beacon.example.com"
	origin := "https://beacon.example.com"
	challenge, err := GenerateChallenge()
	if err != nil {
		t.Fatalf("GenerateChallenge: %v", err)
	}

	// Build registration authData
	rpHash := sha256.Sum256([]byte(rpID))
	credID := []byte("test-credential-id-01")
	coseKey := buildEC2COSE(&priv.PublicKey)

	var authData []byte
	authData = append(authData, rpHash[:]...)
	authData = append(authData, 0x41)         // UP + AT flags
	authData = append(authData, 0, 0, 0, 1)   // signCount = 1
	authData = append(authData, make([]byte, 16)...) // AAGUID
	lenBuf := make([]byte, 2)
	binary.BigEndian.PutUint16(lenBuf, uint16(len(credID)))
	authData = append(authData, lenBuf...)
	authData = append(authData, credID...)
	authData = append(authData, coseKey...)

	// attestationObject = {"fmt": "none", "authData": authData}
	var attObj []byte
	attObj = append(attObj, 0xa2)
	attObj = append(attObj, encodeCBORText("fmt")...)
	attObj = append(attObj, encodeCBORText("none")...)
	attObj = append(attObj, encodeCBORText("authData")...)
	attObj = append(attObj, encodeCBORBytes(authData)...)

	regCD, _ := json.Marshal(ClientData{
		Type:      "webauthn.create",
		Challenge: challenge,
		Origin:    origin,
	})

	reg, err := VerifyRegistration(challenge, origin, rpID, regCD, attObj)
	if err != nil {
		t.Fatalf("VerifyRegistration failed: %v", err)
	}
	if reg.SignCount != 1 {
		t.Fatalf("expected signCount=1, got %d", reg.SignCount)
	}

	// Build assertion
	assertChallenge, _ := GenerateChallenge()
	assertCD, _ := json.Marshal(ClientData{
		Type:      "webauthn.get",
		Challenge: assertChallenge,
		Origin:    origin,
	})
	var assertAuthData []byte
	assertAuthData = append(assertAuthData, rpHash[:]...)
	assertAuthData = append(assertAuthData, 0x01)       // UP
	assertAuthData = append(assertAuthData, 0, 0, 0, 2) // signCount = 2

	cdHash := sha256.Sum256(assertCD)
	signed := append(append([]byte(nil), assertAuthData...), cdHash[:]...)
	digest := sha256.Sum256(signed)
	sig, err := ecdsa.SignASN1(rand.Reader, priv, digest[:])
	if err != nil {
		t.Fatalf("SignASN1: %v", err)
	}

	newCount, err := VerifyAssertion(assertChallenge, origin, rpID, reg.PublicKeyCOSE, reg.SignCount, assertCD, assertAuthData, sig)
	if err != nil {
		t.Fatalf("VerifyAssertion failed: %v", err)
	}
	if newCount != 2 {
		t.Fatalf("expected newCount=2, got %d", newCount)
	}
}
