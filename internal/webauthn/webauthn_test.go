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

func TestDecodeCBORHardening(t *testing.T) {
	deepTags := make([]byte, maxCBORDepth+2)
	for i := 0; i < maxCBORDepth+1; i++ {
		deepTags[i] = 0xc0 // tag 0
	}
	deepTags[maxCBORDepth+1] = 0x00

	deepArrays := make([]byte, maxCBORDepth+2)
	for i := 0; i < maxCBORDepth+1; i++ {
		deepArrays[i] = 0x81 // 1-element array
	}
	deepArrays[maxCBORDepth+1] = 0x00

	deepMaps := make([]byte, 0, (maxCBORDepth+1)*2+1)
	for i := 0; i < maxCBORDepth+1; i++ {
		deepMaps = append(deepMaps, 0xa1, 0x00) // {0: ...}
	}
	deepMaps = append(deepMaps, 0x00)

	// Array exceeding maxCBORContainerLen with enough bytes to pass remaining check
	oversizedArray := make([]byte, 3+maxCBORContainerLen+1)
	oversizedArray[0] = 0x99 // array with uint16 length
	binary.BigEndian.PutUint16(oversizedArray[1:3], uint16(maxCBORContainerLen+1))

	// Map exceeding maxCBORContainerLen with enough bytes to pass remaining/2 check
	oversizedMap := make([]byte, 3+2*(maxCBORContainerLen+1))
	oversizedMap[0] = 0xb9 // map with uint16 length
	binary.BigEndian.PutUint16(oversizedMap[1:3], uint16(maxCBORContainerLen+1))

	tests := []struct {
		name string
		data []byte
	}{
		{
			name: "byte string negative overflow uint64 max",
			data: []byte{0x5b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00},
		},
		{
			name: "byte string negative overflow sign bit",
			data: []byte{0x5b, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
		},
		{
			name: "text string negative overflow uint64 max",
			data: []byte{0x7b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00},
		},
		{
			name: "text string negative overflow sign bit",
			data: []byte{0x7b, 0x80, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00},
		},
		{
			name: "array huge count truncated",
			data: []byte{0x9a, 0x7f, 0xff, 0xff, 0xff},
		},
		{
			name: "array uint64 max overflow",
			data: []byte{0x9b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff},
		},
		{
			name: "array exceeds container element limit",
			data: oversizedArray,
		},
		{
			name: "map huge count truncated",
			data: []byte{0xba, 0x7f, 0xff, 0xff, 0xff},
		},
		{
			name: "map uint64 max overflow",
			data: []byte{0xbb, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff},
		},
		{
			name: "map exceeds remaining/2",
			data: []byte{0xa2, 0x00, 0x01, 0x02},
		},
		{
			name: "map exceeds container element limit",
			data: oversizedMap,
		},
		{
			name: "unhashable byte-string map key",
			data: []byte{0xa1, 0x40, 0x00},
		},
		{
			name: "unhashable array map key",
			data: []byte{0xa1, 0x80, 0x00},
		},
		{
			name: "unhashable map map key",
			data: []byte{0xa1, 0xa0, 0x00},
		},
		{
			name: "nil map key",
			data: []byte{0xa1, 0xf6, 0x00},
		},
		{
			name: "deeply nested tags",
			data: deepTags,
		},
		{
			name: "deeply nested arrays",
			data: deepArrays,
		},
		{
			name: "deeply nested maps",
			data: deepMaps,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if _, _, err := decodeCBOR(tc.data); err == nil {
				t.Fatalf("expected error for %s, got nil", tc.name)
			}
		})
	}
}

func TestVerifyRegistrationRejectsMalformedCBOR(t *testing.T) {
	rpID := "beacon.example.com"
	origin := "https://beacon.example.com"
	challenge, err := GenerateChallenge()
	if err != nil {
		t.Fatalf("GenerateChallenge: %v", err)
	}
	regCD, err := json.Marshal(ClientData{
		Type:      "webauthn.create",
		Challenge: challenge,
		Origin:    origin,
	})
	if err != nil {
		t.Fatalf("Marshal ClientData: %v", err)
	}

	malformedPayloads := []struct {
		name string
		data []byte
	}{
		{name: "byte-string map key", data: []byte{0xa1, 0x40, 0x00}},
		{name: "overflow byte string", data: []byte{0x5b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00}},
		{name: "huge array count", data: []byte{0x9a, 0x7f, 0xff, 0xff, 0xff}},
		{name: "huge map count", data: []byte{0xba, 0x7f, 0xff, 0xff, 0xff}},
	}

	for _, tc := range malformedPayloads {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := VerifyRegistration(challenge, origin, rpID, regCD, tc.data); err == nil {
				t.Fatalf("expected VerifyRegistration to reject %s", tc.name)
			}
		})
	}
}

func TestDecodeCBORValidNestedAttestationAndCOSEKeys(t *testing.T) {
	// Nested map with string keys, negative int keys, byte strings, bools, and short array (similar to packed/fido-u2f attStmt)
	var payload []byte
	payload = append(payload, 0xa3) // map of 3
	payload = append(payload, encodeCBORText("fmt")...)
	payload = append(payload, encodeCBORText("packed")...)
	payload = append(payload, encodeCBORText("attStmt")...)
	payload = append(payload, 0xa2) // nested map of 2
	payload = append(payload, encodeCBORText("alg")...)
	payload = append(payload, 0x26) // -7
	payload = append(payload, encodeCBORText("x5c")...)
	payload = append(payload, 0x81) // 1-element array
	payload = append(payload, encodeCBORBytes([]byte{0x30, 0x82, 0x01})...)
	payload = append(payload, 0x20) // negative int key -1
	payload = append(payload, 0xf5) // true

	val, used, err := decodeCBOR(payload)
	if err != nil {
		t.Fatalf("decodeCBOR failed on valid nested attestation: %v", err)
	}
	if used != len(payload) {
		t.Fatalf("expected used=%d, got %d", len(payload), used)
	}
	m, ok := val.(map[any]any)
	if !ok {
		t.Fatalf("expected map[any]any, got %T", val)
	}
	if m["fmt"] != "packed" {
		t.Fatalf("expected fmt=packed, got %v", m["fmt"])
	}
	if m[int64(-1)] != true {
		t.Fatalf("expected key -1 to be true, got %v", m[int64(-1)])
	}
}
