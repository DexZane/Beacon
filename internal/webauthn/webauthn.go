package webauthn

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"net/url"
	"strings"
)

// ClientData represents the parsed WebAuthn clientDataJSON.
type ClientData struct {
	Type        string `json:"type"`
	Challenge   string `json:"challenge"`
	Origin      string `json:"origin"`
	CrossOrigin bool   `json:"crossOrigin,omitempty"`
}

// RegisteredCredential holds the verified output of a WebAuthn registration ceremony.
type RegisteredCredential struct {
	CredentialID   string // base64url encoded
	PublicKeyCOSE  []byte // raw COSE CBOR key bytes
	SignCount      uint32
	BackupEligible bool
	BackedUp       bool
}

// GenerateChallenge returns a 32-byte cryptographically random base64url challenge.
func GenerateChallenge() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// DecodeBase64URL decodes standard or raw base64url strings.
func DecodeBase64URL(s string) ([]byte, error) {
	s = strings.TrimRight(strings.TrimSpace(s), "=")
	return base64.RawURLEncoding.DecodeString(s)
}

// VerifyRegistration validates a WebAuthn attestation response and extracts the credential ID & COSE public key.
func VerifyRegistration(expectedChallenge, expectedOrigin, expectedRPID string, clientDataJSON, attestationObject []byte) (*RegisteredCredential, error) {
	if err := verifyClientData("webauthn.create", expectedChallenge, expectedOrigin, clientDataJSON); err != nil {
		return nil, err
	}

	attVal, _, err := decodeCBOR(attestationObject)
	if err != nil {
		return nil, fmt.Errorf("decode attestationObject CBOR: %w", err)
	}
	attMap, ok := attVal.(map[any]any)
	if !ok {
		return nil, errors.New("attestationObject is not a CBOR map")
	}
	authData, ok := attMap["authData"].([]byte)
	if !ok || len(authData) < 37 {
		return nil, errors.New("invalid authData in attestationObject")
	}

	rpHash := sha256.Sum256([]byte(expectedRPID))
	if !bytes.Equal(authData[:32], rpHash[:]) {
		return nil, errors.New("RP ID hash mismatch")
	}
	flags := authData[32]
	if flags&0x01 == 0 {
		return nil, errors.New("user present flag not set")
	}
	if flags&0x40 == 0 {
		return nil, errors.New("attested credential data flag not set")
	}
	signCount := binary.BigEndian.Uint32(authData[33:37])

	// Attested credential data starts at byte 37: 16-byte AAGUID + 2-byte credID len + credID + COSE key
	if len(authData) < 55 {
		return nil, errors.New("authData truncated before credential ID length")
	}
	credIDLen := int(binary.BigEndian.Uint16(authData[53:55]))
	if credIDLen == 0 || len(authData) < 55+credIDLen {
		return nil, errors.New("authData truncated in credential ID")
	}
	credID := authData[55 : 55+credIDLen]
	coseKeyBytes := authData[55+credIDLen:]
	if len(coseKeyBytes) == 0 {
		return nil, errors.New("missing COSE public key")
	}
	// Validate that the COSE key is parseable (ES256 or RS256).
	if _, _, err := parseCOSEPublicKey(coseKeyBytes); err != nil {
		return nil, fmt.Errorf("unsupported credential public key: %w", err)
	}

	return &RegisteredCredential{
		CredentialID:   base64.RawURLEncoding.EncodeToString(credID),
		PublicKeyCOSE:  append([]byte(nil), coseKeyBytes...),
		SignCount:      signCount,
		BackupEligible: flags&0x08 != 0,
		BackedUp:       flags&0x10 != 0,
	}, nil
}

// VerifyAssertion validates a WebAuthn assertion signature against a stored COSE public key.
func VerifyAssertion(expectedChallenge, expectedOrigin, expectedRPID string, storedCOSEKey []byte, storedSignCount uint32, clientDataJSON, authenticatorData, signature []byte) (uint32, error) {
	if err := verifyClientData("webauthn.get", expectedChallenge, expectedOrigin, clientDataJSON); err != nil {
		return 0, err
	}
	if len(authenticatorData) < 37 {
		return 0, errors.New("authenticatorData too short")
	}
	rpHash := sha256.Sum256([]byte(expectedRPID))
	if !bytes.Equal(authenticatorData[:32], rpHash[:]) {
		return 0, errors.New("RP ID hash mismatch")
	}
	flags := authenticatorData[32]
	if flags&0x01 == 0 {
		return 0, errors.New("user present flag not set")
	}
	newSignCount := binary.BigEndian.Uint32(authenticatorData[33:37])
	if newSignCount > 0 && storedSignCount > 0 && newSignCount <= storedSignCount {
		return 0, errors.New("authenticator sign count did not advance (possible cloned key)")
	}

	pubKey, alg, err := parseCOSEPublicKey(storedCOSEKey)
	if err != nil {
		return 0, fmt.Errorf("parse stored public key: %w", err)
	}

	clientHash := sha256.Sum256(clientDataJSON)
	signedData := make([]byte, len(authenticatorData)+len(clientHash))
	copy(signedData, authenticatorData)
	copy(signedData[len(authenticatorData):], clientHash[:])
	digest := sha256.Sum256(signedData)

	switch alg {
	case -7: // ES256 (ECDSA w/ SHA-256)
		ecPub, ok := pubKey.(*ecdsa.PublicKey)
		if !ok {
			return 0, errors.New("invalid ECDSA public key")
		}
		if !ecdsa.VerifyASN1(ecPub, digest[:], signature) {
			return 0, errors.New("ES256 signature verification failed")
		}
	case -257: // RS256 (RSASSA-PKCS1-v1_5 w/ SHA-256)
		rsaPub, ok := pubKey.(*rsa.PublicKey)
		if !ok {
			return 0, errors.New("invalid RSA public key")
		}
		if err := rsa.VerifyPKCS1v15(rsaPub, crypto.SHA256, digest[:], signature); err != nil {
			return 0, errors.New("RS256 signature verification failed")
		}
	default:
		return 0, fmt.Errorf("unsupported COSE algorithm: %d", alg)
	}

	return newSignCount, nil
}

func verifyClientData(expectedType, expectedChallenge, expectedOrigin string, raw []byte) error {
	var cd ClientData
	if err := json.Unmarshal(raw, &cd); err != nil {
		return fmt.Errorf("parse clientDataJSON: %w", err)
	}
	if cd.Type != expectedType {
		return fmt.Errorf("unexpected clientData type %q", cd.Type)
	}
	if strings.TrimRight(cd.Challenge, "=") != strings.TrimRight(expectedChallenge, "=") {
		return errors.New("challenge mismatch")
	}
	if !originsMatch(cd.Origin, expectedOrigin) {
		return fmt.Errorf("origin mismatch: got %q, want %q", cd.Origin, expectedOrigin)
	}
	return nil
}

func originsMatch(got, want string) bool {
	if strings.EqualFold(strings.TrimRight(got, "/"), strings.TrimRight(want, "/")) {
		return true
	}
	ug, err1 := url.Parse(got)
	uw, err2 := url.Parse(want)
	if err1 != nil || err2 != nil {
		return false
	}
	return strings.EqualFold(ug.Scheme, uw.Scheme) && strings.EqualFold(ug.Host, uw.Host)
}

func parseCOSEPublicKey(data []byte) (crypto.PublicKey, int64, error) {
	val, _, err := decodeCBOR(data)
	if err != nil {
		return nil, 0, err
	}
	m, ok := val.(map[any]any)
	if !ok {
		return nil, 0, errors.New("COSE key is not a map")
	}
	kty, _ := toInt64(m[int64(1)])
	alg, _ := toInt64(m[int64(3)])

	switch kty {
	case 2: // EC2
		crv, _ := toInt64(m[int64(-1)])
		if crv != 1 { // P-256
			return nil, 0, fmt.Errorf("unsupported EC curve %d", crv)
		}
		xBytes, ok1 := m[int64(-2)].([]byte)
		yBytes, ok2 := m[int64(-3)].([]byte)
		if !ok1 || !ok2 || len(xBytes) == 0 || len(yBytes) == 0 {
			return nil, 0, errors.New("missing EC2 x/y coordinates")
		}
		return &ecdsa.PublicKey{
			Curve: elliptic.P256(),
			X:     new(big.Int).SetBytes(xBytes),
			Y:     new(big.Int).SetBytes(yBytes),
		}, alg, nil
	case 3: // RSA
		nBytes, ok1 := m[int64(-1)].([]byte)
		eBytes, ok2 := m[int64(-2)].([]byte)
		if !ok1 || !ok2 || len(nBytes) == 0 || len(eBytes) == 0 {
			return nil, 0, errors.New("missing RSA n/e parameters")
		}
		eVal := int(new(big.Int).SetBytes(eBytes).Int64())
		return &rsa.PublicKey{
			N: new(big.Int).SetBytes(nBytes),
			E: eVal,
		}, alg, nil
	default:
		return nil, 0, fmt.Errorf("unsupported COSE key type %d", kty)
	}
}

func toInt64(v any) (int64, bool) {
	switch x := v.(type) {
	case int64:
		return x, true
	case uint64:
		return int64(x), true
	default:
		return 0, false
	}
}

const (
	maxCBORDepth        = 32
	maxCBORContainerLen = 1024
	maxCBORPrealloc     = 64
)

// Minimal RFC 8949 CBOR decoder covering all types used in WebAuthn attestationObject & COSE keys.
func decodeCBOR(b []byte) (any, int, error) {
	return decodeCBORDepth(b, 0)
}

func decodeCBORDepth(b []byte, depth int) (any, int, error) {
	if depth > maxCBORDepth {
		return nil, 0, ioErr("CBOR nesting depth exceeded")
	}
	if len(b) == 0 {
		return nil, 0, ioErr("empty CBOR input")
	}
	initial := b[0]
	major := initial >> 5
	ai := initial & 0x1f

	val, n, err := readCBORArg(b[1:], ai)
	if err != nil {
		return nil, 0, err
	}
	pos := 1 + n
	remaining := uint64(len(b) - pos)

	switch major {
	case 0: // unsigned int
		return int64(val), pos, nil
	case 1: // negative int
		return -1 - int64(val), pos, nil
	case 2: // byte string
		if val > remaining {
			return nil, 0, ioErr("CBOR byte string truncated")
		}
		length := int(val)
		out := append([]byte(nil), b[pos:pos+length]...)
		return out, pos + length, nil
	case 3: // text string
		if val > remaining {
			return nil, 0, ioErr("CBOR text string truncated")
		}
		length := int(val)
		return string(b[pos : pos+length]), pos + length, nil
	case 4: // array
		if val > remaining {
			return nil, 0, ioErr("CBOR array truncated")
		}
		if val > maxCBORContainerLen {
			return nil, 0, ioErr("CBOR array too large")
		}
		count := int(val)
		arr := make([]any, 0, min(count, maxCBORPrealloc))
		for i := 0; i < count; i++ {
			item, used, err := decodeCBORDepth(b[pos:], depth+1)
			if err != nil {
				return nil, 0, err
			}
			arr = append(arr, item)
			pos += used
		}
		return arr, pos, nil
	case 5: // map
		if val > remaining/2 {
			return nil, 0, ioErr("CBOR map truncated")
		}
		if val > maxCBORContainerLen {
			return nil, 0, ioErr("CBOR map too large")
		}
		count := int(val)
		m := make(map[any]any, min(count, maxCBORPrealloc))
		for i := 0; i < count; i++ {
			k, kUsed, err := decodeCBORDepth(b[pos:], depth+1)
			if err != nil {
				return nil, 0, err
			}
			pos += kUsed
			switch k.(type) {
			case string, int64, uint64, bool:
			default:
				return nil, 0, ioErr("unsupported CBOR map key type")
			}
			v, vUsed, err := decodeCBORDepth(b[pos:], depth+1)
			if err != nil {
				return nil, 0, err
			}
			pos += vUsed
			m[k] = v
		}
		return m, pos, nil
	case 6: // tag — unwrap
		inner, used, err := decodeCBORDepth(b[pos:], depth+1)
		if err != nil {
			return nil, 0, err
		}
		return inner, pos + used, nil
	case 7: // simple / float
		switch ai {
		case 20:
			return false, pos, nil
		case 21:
			return true, pos, nil
		case 22, 23:
			return nil, pos, nil
		default:
			return val, pos, nil
		}
	default:
		return nil, 0, ioErr("unsupported CBOR major type")
	}
}

func readCBORArg(b []byte, ai byte) (uint64, int, error) {
	if ai < 24 {
		return uint64(ai), 0, nil
	}
	switch ai {
	case 24:
		if len(b) < 1 {
			return 0, 0, ioErr("CBOR uint8 truncated")
		}
		return uint64(b[0]), 1, nil
	case 25:
		if len(b) < 2 {
			return 0, 0, ioErr("CBOR uint16 truncated")
		}
		return uint64(binary.BigEndian.Uint16(b[:2])), 2, nil
	case 26:
		if len(b) < 4 {
			return 0, 0, ioErr("CBOR uint32 truncated")
		}
		return uint64(binary.BigEndian.Uint32(b[:4])), 4, nil
	case 27:
		if len(b) < 8 {
			return 0, 0, ioErr("CBOR uint64 truncated")
		}
		return binary.BigEndian.Uint64(b[:8]), 8, nil
	default:
		return 0, 0, ioErr("unsupported CBOR additional info")
	}
}

func ioErr(msg string) error {
	return errors.New(msg)
}
