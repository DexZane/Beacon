package collector

import (
	"bytes"
	"context"
	"encoding/binary"
	"math"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Minimal MMDB v2 binary encoder helpers for unit testing.
func encMMDBTypeSize(buf *bytes.Buffer, typ byte, size int) {
	if typ >= 8 {
		// Extended type: control byte has typ=0, next byte is typ-7.
		var sizeBits byte
		switch {
		case size < 29:
			sizeBits = byte(size)
			buf.WriteByte(sizeBits)
			buf.WriteByte(typ - 7)
		case size < 285:
			buf.WriteByte(29)
			buf.WriteByte(typ - 7)
			buf.WriteByte(byte(size - 29))
		default:
			buf.WriteByte(30)
			buf.WriteByte(typ - 7)
			var b [2]byte
			binary.BigEndian.PutUint16(b[:], uint16(size-285))
			buf.Write(b[:])
		}
		return
	}
	switch {
	case size < 29:
		buf.WriteByte((typ << 5) | byte(size))
	case size < 285:
		buf.WriteByte((typ << 5) | 29)
		buf.WriteByte(byte(size - 29))
	default:
		buf.WriteByte((typ << 5) | 30)
		var b [2]byte
		binary.BigEndian.PutUint16(b[:], uint16(size-285))
		buf.Write(b[:])
	}
}

func encMMDBString(buf *bytes.Buffer, s string) {
	encMMDBTypeSize(buf, 2, len(s))
	buf.WriteString(s)
}

func encMMDBUint16(buf *bytes.Buffer, v uint16) {
	if v == 0 {
		encMMDBTypeSize(buf, 5, 0)
		return
	}
	var b [2]byte
	binary.BigEndian.PutUint16(b[:], v)
	if b[0] == 0 {
		encMMDBTypeSize(buf, 5, 1)
		buf.WriteByte(b[1])
	} else {
		encMMDBTypeSize(buf, 5, 2)
		buf.Write(b[:])
	}
}

func encMMDBUint32(buf *bytes.Buffer, v uint32) {
	if v == 0 {
		encMMDBTypeSize(buf, 6, 0)
		return
	}
	var b [4]byte
	binary.BigEndian.PutUint32(b[:], v)
	start := 0
	for start < 3 && b[start] == 0 {
		start++
	}
	encMMDBTypeSize(buf, 6, 4-start)
	buf.Write(b[start:])
}

func encMMDBDouble(buf *bytes.Buffer, v float64) {
	encMMDBTypeSize(buf, 3, 8)
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], math.Float64bits(v))
	buf.Write(b[:])
}

func encMMDBPointer(buf *bytes.Buffer, offset int) {
	// Size 0 (11-bit pointer, 0..2047)
	buf.WriteByte((1 << 5) | byte((offset>>8)&0x07))
	buf.WriteByte(byte(offset & 0xff))
}

// buildSyntheticCityMMDB builds a valid MaxMind DB v2 file (28-bit records, IPv4)
// mapping 1.1.1.0/24 -> AU / Sydney (-33.8688, 151.2093), AS13335 Cloudflare.
func buildSyntheticCityMMDB() []byte {
	// Build a minimal 24-node search tree for 1.1.1.0/24 (24 prefix bits).
	// Each node routes along the bit of 1.1.1.0; the other branch points to nodeCount (not found).
	const nodeCount uint32 = 24
	const recordSize uint16 = 28

	// Data section:
	// First put a string "Sydney" at offset 0 so we also test pointer dereferencing!
	var dataBuf bytes.Buffer
	sydneyOff := dataBuf.Len()
	encMMDBString(&dataBuf, "Sydney")

	recordOff := dataBuf.Len()
	// Map with 5 keys: country, city, location, autonomous_system_number, autonomous_system_organization
	encMMDBTypeSize(&dataBuf, 7, 5)

	encMMDBString(&dataBuf, "country")
	encMMDBTypeSize(&dataBuf, 7, 1)
	encMMDBString(&dataBuf, "iso_code")
	encMMDBString(&dataBuf, "AU")

	encMMDBString(&dataBuf, "city")
	encMMDBTypeSize(&dataBuf, 7, 1)
	encMMDBString(&dataBuf, "names")
	encMMDBTypeSize(&dataBuf, 7, 1)
	encMMDBString(&dataBuf, "en")
	encMMDBPointer(&dataBuf, sydneyOff)

	encMMDBString(&dataBuf, "location")
	encMMDBTypeSize(&dataBuf, 7, 2)
	encMMDBString(&dataBuf, "latitude")
	encMMDBDouble(&dataBuf, -33.8688)
	encMMDBString(&dataBuf, "longitude")
	encMMDBDouble(&dataBuf, 151.2093)

	encMMDBString(&dataBuf, "autonomous_system_number")
	encMMDBUint32(&dataBuf, 13335)

	encMMDBString(&dataBuf, "autonomous_system_organization")
	encMMDBString(&dataBuf, "Cloudflare, Inc.")

	// Encode search tree (28-bit = 7 bytes per node)
	prefix := []byte{1, 1, 1}
	dataPtrRecord := nodeCount + 16 + uint32(recordOff)

	var treeBuf bytes.Buffer
	for i := uint32(0); i < nodeCount; i++ {
		bit := (prefix[i>>3] >> uint(7-(i&7))) & 1
		next := i + 1
		if i == nodeCount-1 {
			next = dataPtrRecord
		}
		left, right := nodeCount, nodeCount
		if bit == 0 {
			left = next
		} else {
			right = next
		}
		var nodeBytes [7]byte
		nodeBytes[0] = byte((left >> 16) & 0xff)
		nodeBytes[1] = byte((left >> 8) & 0xff)
		nodeBytes[2] = byte(left & 0xff)
		nodeBytes[3] = byte(((left >> 20) & 0xf0) | ((right >> 24) & 0x0f))
		nodeBytes[4] = byte((right >> 16) & 0xff)
		nodeBytes[5] = byte((right >> 8) & 0xff)
		nodeBytes[6] = byte(right & 0xff)
		treeBuf.Write(nodeBytes[:])
	}

	// Metadata map
	var metaBuf bytes.Buffer
	encMMDBTypeSize(&metaBuf, 7, 4)
	encMMDBString(&metaBuf, "binary_format_major_version")
	encMMDBUint16(&metaBuf, 2)
	encMMDBString(&metaBuf, "node_count")
	encMMDBUint32(&metaBuf, nodeCount)
	encMMDBString(&metaBuf, "record_size")
	encMMDBUint16(&metaBuf, recordSize)
	encMMDBString(&metaBuf, "ip_version")
	encMMDBUint16(&metaBuf, 4)

	var full bytes.Buffer
	full.Write(treeBuf.Bytes())
	full.Write(make([]byte, 16)) // 16-byte zero separator
	full.Write(dataBuf.Bytes())
	full.Write(mmdbMetadataMarker)
	full.Write(metaBuf.Bytes())
	return full.Bytes()
}

func TestMMDBReaderAndLookupIPGeo(t *testing.T) {
	raw := buildSyntheticCityMMDB()
	tmpPath := filepath.Join(t.TempDir(), "GeoLite2-City.mmdb")
	if err := os.WriteFile(tmpPath, raw, 0o644); err != nil {
		t.Fatalf("write mmdb: %v", err)
	}

	if err := ConfigureGeoIPMMDB(tmpPath); err != nil {
		t.Fatalf("ConfigureGeoIPMMDB: %v", err)
	}
	defer func() { _ = ConfigureGeoIPMMDB("") }()

	// Direct lookup via LookupIPGeo (must hit local MMDB with zero network calls)
	got := LookupIPGeo(context.Background(), "1.1.1.1", 500*time.Millisecond)
	if got.CountryCode != "AU" {
		t.Fatalf("CountryCode = %q, want AU", got.CountryCode)
	}
	if got.City != "Sydney" {
		t.Fatalf("City = %q, want Sydney", got.City)
	}
	if got.ASN != "AS13335" || got.ISP != "Cloudflare, Inc." {
		t.Fatalf("ASN/ISP = (%q, %q), want (AS13335, Cloudflare, Inc.)", got.ASN, got.ISP)
	}
	if !got.HasCoords() || math.Abs(got.Lat-(-33.8688)) > 1e-4 || math.Abs(got.Lon-151.2093) > 1e-4 {
		t.Fatalf("coords = (%v, %v), want (-33.8688, 151.2093)", got.Lat, got.Lon)
	}

	// Non-matching IP returns empty from local MMDB
	miss := lookupIPFromMMDB(net.ParseIP("8.8.8.8"))
	if miss.CountryCode != "" || miss.HasCoords() {
		t.Fatalf("expected miss for 8.8.8.8, got %+v", miss)
	}
}
