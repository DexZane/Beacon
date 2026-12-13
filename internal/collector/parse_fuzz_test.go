package collector

import (
	"bytes"
	"net"
	"testing"

	"beacon/internal/protocol"
)

func FuzzParseProcNetTCPUDP(f *testing.F) {
	f.Add([]byte("  sl  local_address rem_address   st tx_queue rx_queue\n   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000\n   1: 0100007F:1F90 0200007F:C350 01 00000000:00000000\n"))
	f.Add([]byte("malformed line without hex state\n"))
	f.Add([]byte(""))

	f.Fuzz(func(t *testing.T, data []byte) {
		var st protocol.NetConnStat
		parseProcNetTCP(bytes.NewReader(data), &st, false)
		parseProcNetTCP(bytes.NewReader(data), &st, true)
		parseProcNetUDP(bytes.NewReader(data), &st, false)
		parseProcNetUDP(bytes.NewReader(data), &st, true)
	})
}

func FuzzDecodeMMDBValue(f *testing.F) {
	f.Add([]byte("\x20"))
	f.Add([]byte("\x43abc"))
	f.Add([]byte("\xab\xcd\xefMaxMind.com\xe0"))
	f.Add([]byte{})

	f.Fuzz(func(t *testing.T, data []byte) {
		_, _, _ = decodeMMDBValue(data, 0, 0)
		if reader, err := openMMDBBytes(data); err == nil && reader != nil {
			_, _ = reader.lookup(net.ParseIP("8.8.8.8"))
			_, _ = reader.lookup(net.ParseIP("2001:4860:4860::8888"))
		}
	})
}
