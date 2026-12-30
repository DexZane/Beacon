package collector

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"net"
	"os"
	"strings"
	"sync"
	"time"
)

var mmdbMetadataMarker = []byte("\xab\xcd\xefMaxMind.com")

// mmdbReader is a minimal, zero-dependency, pure-Go MaxMind DB v2 reader
// designed for GeoLite2-City / GeoIP2-City (and compatible ASN) .mmdb files.
type mmdbReader struct {
	data            []byte
	nodeCount       uint32
	recordSize      uint16
	ipVersion       uint16
	nodeByteSize    uint32
	searchTreeSize  uint32
	dataSectionBase uint32
	ipv4StartNode   uint32
}

func openMMDBBytes(data []byte) (*mmdbReader, error) {
	idx := bytes.LastIndex(data, mmdbMetadataMarker)
	if idx < 0 {
		return nil, errors.New("mmdb: metadata marker not found")
	}
	metaStart := idx + len(mmdbMetadataMarker)
	metaVal, _, err := decodeMMDBValue(data[metaStart:], 0, 0)
	if err != nil {
		return nil, fmt.Errorf("mmdb: decode metadata: %w", err)
	}
	meta, ok := metaVal.(map[string]any)
	if !ok {
		return nil, errors.New("mmdb: metadata is not a map")
	}
	major := mmdbUint(meta["binary_format_major_version"])
	if major != 2 {
		return nil, fmt.Errorf("mmdb: unsupported major version %d", major)
	}
	nodeCount := uint32(mmdbUint(meta["node_count"]))
	recordSize := uint16(mmdbUint(meta["record_size"]))
	ipVersion := uint16(mmdbUint(meta["ip_version"]))
	if nodeCount == 0 || (recordSize != 24 && recordSize != 28 && recordSize != 32) {
		return nil, fmt.Errorf("mmdb: invalid node_count=%d record_size=%d", nodeCount, recordSize)
	}
	if ipVersion != 4 && ipVersion != 6 {
		return nil, fmt.Errorf("mmdb: unsupported ip_version=%d", ipVersion)
	}
	nodeByteSize := uint32(recordSize) * 2 / 8
	searchTreeSize := nodeCount * nodeByteSize
	dataSectionBase := searchTreeSize + 16
	if uint32(len(data)) < dataSectionBase {
		return nil, errors.New("mmdb: file truncated before data section")
	}

	r := &mmdbReader{
		data:            data,
		nodeCount:       nodeCount,
		recordSize:      recordSize,
		ipVersion:       ipVersion,
		nodeByteSize:    nodeByteSize,
		searchTreeSize:  searchTreeSize,
		dataSectionBase: dataSectionBase,
	}
	if ipVersion == 6 {
		// Pre-walk the 96 zero bits for ::/96 IPv4-in-IPv6 subtree.
		node := uint32(0)
		for i := 0; i < 96 && node < nodeCount; i++ {
			node = r.readNode(node, 0)
		}
		r.ipv4StartNode = node
	}
	return r, nil
}

func (r *mmdbReader) readNode(nodeIndex uint32, bit byte) uint32 {
	base := nodeIndex * r.nodeByteSize
	switch r.recordSize {
	case 24:
		off := base
		if bit == 1 {
			off += 3
		}
		return uint32(r.data[off])<<16 | uint32(r.data[off+1])<<8 | uint32(r.data[off+2])
	case 28:
		mid := uint32(r.data[base+3])
		if bit == 0 {
			return ((mid & 0xF0) << 20) | uint32(r.data[base])<<16 | uint32(r.data[base+1])<<8 | uint32(r.data[base+2])
		}
		return ((mid & 0x0F) << 24) | uint32(r.data[base+4])<<16 | uint32(r.data[base+5])<<8 | uint32(r.data[base+6])
	case 32:
		off := base
		if bit == 1 {
			off += 4
		}
		return binary.BigEndian.Uint32(r.data[off : off+4])
	default:
		return r.nodeCount
	}
}

func (r *mmdbReader) lookup(ip net.IP) (map[string]any, error) {
	if ip == nil {
		return nil, nil
	}
	var bytesToWalk []byte
	var node uint32
	if v4 := ip.To4(); v4 != nil {
		bytesToWalk = v4
		if r.ipVersion == 6 {
			node = r.ipv4StartNode
		}
	} else {
		if r.ipVersion == 4 {
			return nil, nil
		}
		bytesToWalk = ip.To16()
	}

	bitCount := len(bytesToWalk) * 8
	for i := 0; i < bitCount && node < r.nodeCount; i++ {
		bit := (bytesToWalk[i>>3] >> uint(7-(i&7))) & 1
		node = r.readNode(node, bit)
	}
	if node == r.nodeCount {
		return nil, nil
	}
	if node < r.nodeCount {
		return nil, nil
	}
	offset := (node - r.nodeCount) - 16
	dataSection := r.data[r.dataSectionBase:]
	if int(offset) >= len(dataSection) {
		return nil, errors.New("mmdb: data offset out of range")
	}
	val, _, err := decodeMMDBValue(dataSection, int(offset), 0)
	if err != nil {
		return nil, err
	}
	m, _ := val.(map[string]any)
	return m, nil
}

func decodeMMDBValue(buf []byte, offset int, depth int) (any, int, error) {
	if depth > 32 {
		return nil, offset, errors.New("mmdb: recursion depth exceeded")
	}
	if offset < 0 || offset >= len(buf) {
		return nil, offset, errors.New("mmdb: unexpected EOF")
	}
	ctrl := buf[offset]
	offset++

	typ := ctrl >> 5
	size := int(ctrl & 0x1f)

	// Pointer (type 1)
	if typ == 1 {
		ptrSize := (ctrl >> 3) & 0x03
		valBits := int(ctrl & 0x07)
		var ptr int
		switch ptrSize {
		case 0:
			if offset >= len(buf) {
				return nil, offset, errors.New("mmdb: truncated pointer")
			}
			ptr = (valBits << 8) | int(buf[offset])
			offset++
		case 1:
			if offset+2 > len(buf) {
				return nil, offset, errors.New("mmdb: truncated pointer")
			}
			ptr = ((valBits << 16) | int(buf[offset])<<8 | int(buf[offset+1])) + 2048
			offset += 2
		case 2:
			if offset+3 > len(buf) {
				return nil, offset, errors.New("mmdb: truncated pointer")
			}
			ptr = ((valBits << 24) | int(buf[offset])<<16 | int(buf[offset+1])<<8 | int(buf[offset+2])) + 526336
			offset += 3
		case 3:
			if offset+4 > len(buf) {
				return nil, offset, errors.New("mmdb: truncated pointer")
			}
			ptr = int(binary.BigEndian.Uint32(buf[offset : offset+4]))
			offset += 4
		}
		val, _, err := decodeMMDBValue(buf, ptr, depth+1)
		return val, offset, err
	}

	// Extended type (type 0)
	if typ == 0 {
		if offset >= len(buf) {
			return nil, offset, errors.New("mmdb: truncated extended type")
		}
		typ = buf[offset] + 7
		offset++
	}

	// Boolean (type 14) encodes value in size bits directly.
	if typ == 14 {
		return size != 0, offset, nil
	}

	// Decode payload size for non-pointer, non-bool types.
	switch size {
	case 29:
		if offset >= len(buf) {
			return nil, offset, errors.New("mmdb: truncated size")
		}
		size = 29 + int(buf[offset])
		offset++
	case 30:
		if offset+2 > len(buf) {
			return nil, offset, errors.New("mmdb: truncated size")
		}
		size = 285 + int(binary.BigEndian.Uint16(buf[offset:offset+2]))
		offset += 2
	case 31:
		if offset+3 > len(buf) {
			return nil, offset, errors.New("mmdb: truncated size")
		}
		size = 65821 + (int(buf[offset])<<16 | int(buf[offset+1])<<8 | int(buf[offset+2]))
		offset += 3
	}

	switch typ {
	case 2: // UTF-8 string
		if offset+size > len(buf) {
			return nil, offset, errors.New("mmdb: truncated utf8 string")
		}
		return string(buf[offset : offset+size]), offset + size, nil
	case 3: // IEEE 754 double (float64)
		if size != 8 || offset+8 > len(buf) {
			return nil, offset, errors.New("mmdb: invalid double")
		}
		bits := binary.BigEndian.Uint64(buf[offset : offset+8])
		return math.Float64frombits(bits), offset + 8, nil
	case 4: // Bytes
		if offset+size > len(buf) {
			return nil, offset, errors.New("mmdb: truncated bytes")
		}
		cp := make([]byte, size)
		copy(cp, buf[offset:offset+size])
		return cp, offset + size, nil
	case 5, 6, 9: // uint16, uint32, uint64
		if size > 8 || offset+size > len(buf) {
			return nil, offset, errors.New("mmdb: invalid uint")
		}
		var v uint64
		for i := 0; i < size; i++ {
			v = (v << 8) | uint64(buf[offset+i])
		}
		return v, offset + size, nil
	case 8: // int32
		if size > 4 || offset+size > len(buf) {
			return nil, offset, errors.New("mmdb: invalid int32")
		}
		var v uint32
		for i := 0; i < size; i++ {
			v = (v << 8) | uint32(buf[offset+i])
		}
		return int32(v), offset + size, nil
	case 10: // uint128 (skip/return raw bytes)
		if size > 16 || offset+size > len(buf) {
			return nil, offset, errors.New("mmdb: invalid uint128")
		}
		return buf[offset : offset+size], offset + size, nil
	case 15: // float32
		if size != 4 || offset+4 > len(buf) {
			return nil, offset, errors.New("mmdb: invalid float32")
		}
		bits := binary.BigEndian.Uint32(buf[offset : offset+4])
		return float64(math.Float32frombits(bits)), offset + 4, nil
	case 7: // Map
		out := make(map[string]any, size)
		for i := 0; i < size; i++ {
			k, nextOff, err := decodeMMDBValue(buf, offset, depth+1)
			if err != nil {
				return nil, nextOff, err
			}
			v, nextOff, err := decodeMMDBValue(buf, nextOff, depth+1)
			if err != nil {
				return nil, nextOff, err
			}
			if ks, ok := k.(string); ok {
				out[ks] = v
			}
			offset = nextOff
		}
		return out, offset, nil
	case 11: // Array
		out := make([]any, 0, size)
		for i := 0; i < size; i++ {
			v, nextOff, err := decodeMMDBValue(buf, offset, depth+1)
			if err != nil {
				return nil, nextOff, err
			}
			out = append(out, v)
			offset = nextOff
		}
		return out, offset, nil
	case 12, 13: // Container / End marker
		return nil, offset, nil
	default:
		return nil, offset, fmt.Errorf("mmdb: unsupported data type %d", typ)
	}
}

func mmdbUint(v any) uint64 {
	switch n := v.(type) {
	case uint64:
		return n
	case int32:
		if n > 0 {
			return uint64(n)
		}
	}
	return 0
}

func mmdbFloat(v any) float64 {
	if f, ok := v.(float64); ok {
		return f
	}
	return 0
}

func mmdbMap(m map[string]any, key string) map[string]any {
	if m == nil {
		return nil
	}
	sub, _ := m[key].(map[string]any)
	return sub
}

func mmdbString(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	s, _ := m[key].(string)
	return strings.TrimSpace(s)
}

func extractGeoFromMMDBRecord(rec map[string]any) GeoInfo {
	if rec == nil {
		return GeoInfo{}
	}
	var res GeoInfo

	// Country ISO code: prefer country.iso_code, fall back to registered_country.iso_code
	cc := mmdbString(mmdbMap(rec, "country"), "iso_code")
	if cc == "" {
		cc = mmdbString(mmdbMap(rec, "registered_country"), "iso_code")
	}
	res.CountryCode = strings.ToUpper(cc)

	// City name: prefer English, fall back to zh-CN
	cityNames := mmdbMap(mmdbMap(rec, "city"), "names")
	city := mmdbString(cityNames, "en")
	if city == "" {
		city = mmdbString(cityNames, "zh-CN")
	}
	res.City = truncateRunes(city, 64)

	// Coordinates
	loc := mmdbMap(rec, "location")
	if loc != nil {
		res.Lat = mmdbFloat(loc["latitude"])
		res.Lon = mmdbFloat(loc["longitude"])
	}

	// Optional ASN/ISP fields (if database includes ASN metadata)
	if asnNum := mmdbUint(rec["autonomous_system_number"]); asnNum > 0 {
		res.ASN = fmt.Sprintf("AS%d", asnNum)
	}
	if org := mmdbString(rec, "autonomous_system_organization"); org != "" {
		res.ISP = truncateRunes(org, 64)
	}
	return res
}

const mmdbCheckInterval = 30 * time.Second

// Global managed MMDB handle with automatic mtime hot-reload.
type managedMMDB struct {
	reloadMu    sync.Mutex // serializes reload checks & ConfigureGeoIPMMDB; lock order: reloadMu before mu
	mu          sync.RWMutex
	path        string
	modTime     time.Time
	fileSize    int64
	reader      *mmdbReader
	lastChecked time.Time
	loadFile    func(string) (*mmdbReader, os.FileInfo, error) // optional override for tests
}

var defaultMMDB = &managedMMDB{}

func loadMMDBFile(path string) (*mmdbReader, os.FileInfo, error) {
	fi, err := os.Stat(path)
	if err != nil {
		return nil, nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, err
	}
	reader, err := openMMDBBytes(data)
	if err != nil {
		return nil, nil, err
	}
	return reader, fi, nil
}

// ConfigureGeoIPMMDB sets the local MaxMind GeoLite2-City (.mmdb) path and eagerly loads it.
// Pass an empty string to disable local MMDB lookup.
func ConfigureGeoIPMMDB(path string) error {
	clean := strings.TrimSpace(path)
	defaultMMDB.reloadMu.Lock()
	defer defaultMMDB.reloadMu.Unlock()

	if clean == "" {
		defaultMMDB.mu.Lock()
		defaultMMDB.path = ""
		defaultMMDB.reader = nil
		defaultMMDB.modTime = time.Time{}
		defaultMMDB.fileSize = 0
		defaultMMDB.lastChecked = time.Now()
		defaultMMDB.mu.Unlock()
		return nil
	}

	reader, fi, err := loadMMDBFile(clean)
	now := time.Now()
	defaultMMDB.mu.Lock()
	defaultMMDB.path = clean
	defaultMMDB.lastChecked = now
	if err != nil {
		defaultMMDB.reader = nil
		defaultMMDB.modTime = time.Time{}
		defaultMMDB.fileSize = 0
		defaultMMDB.mu.Unlock()
		return err
	}
	defaultMMDB.reader = reader
	defaultMMDB.modTime = fi.ModTime()
	defaultMMDB.fileSize = fi.Size()
	defaultMMDB.mu.Unlock()
	return nil
}

func (m *managedMMDB) getReader() *mmdbReader {
	now := time.Now()

	m.mu.RLock()
	path := m.path
	if path == "" {
		path = strings.TrimSpace(os.Getenv("BEACON_GEOIP_MMDB"))
	}
	if path == "" {
		m.mu.RUnlock()
		return nil
	}
	reader := m.reader
	needCheck := reader == nil || now.Sub(m.lastChecked) > mmdbCheckInterval
	m.mu.RUnlock()

	if !needCheck {
		return reader
	}

	if reader != nil {
		if !m.reloadMu.TryLock() {
			return reader
		}
	} else {
		m.reloadMu.Lock()
	}
	defer m.reloadMu.Unlock()

	now = time.Now()
	m.mu.RLock()
	path = m.path
	fromEnv := false
	if path == "" {
		path = strings.TrimSpace(os.Getenv("BEACON_GEOIP_MMDB"))
		fromEnv = path != ""
	}
	curReader := m.reader
	curModTime := m.modTime
	curFileSize := m.fileSize
	curLastChecked := m.lastChecked
	m.mu.RUnlock()

	if path == "" {
		return nil
	}
	if curReader != nil && now.Sub(curLastChecked) <= mmdbCheckInterval {
		return curReader
	}

	fi, err := os.Stat(path)
	if err != nil {
		m.mu.Lock()
		if fromEnv && m.path == "" {
			m.path = path
		}
		m.lastChecked = now
		res := m.reader
		m.mu.Unlock()
		return res
	}
	if curReader != nil && fi.ModTime().Equal(curModTime) && fi.Size() == curFileSize {
		m.mu.Lock()
		if fromEnv && m.path == "" {
			m.path = path
		}
		m.lastChecked = now
		res := m.reader
		m.mu.Unlock()
		return res
	}

	loader := m.loadFile
	if loader == nil {
		loader = loadMMDBFile
	}
	newReader, newFi, err := loader(path)
	checkedAt := time.Now()
	m.mu.Lock()
	if fromEnv && m.path == "" {
		m.path = path
	}
	m.lastChecked = checkedAt
	if err == nil {
		m.reader = newReader
		m.modTime = newFi.ModTime()
		m.fileSize = newFi.Size()
	}
	res := m.reader
	m.mu.Unlock()
	return res
}

func lookupIPFromMMDB(ip net.IP) GeoInfo {
	reader := defaultMMDB.getReader()
	if reader == nil {
		return GeoInfo{}
	}
	rec, err := reader.lookup(ip)
	if err != nil || rec == nil {
		return GeoInfo{}
	}
	return extractGeoFromMMDBRecord(rec)
}
