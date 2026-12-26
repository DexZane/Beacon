package alert

import (
	"bufio"
	"context"
	"errors"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"beacon/internal/netutil"
	"beacon/internal/protocol"
)

func startMockSMTPServer(t *testing.T) (host string, port int, getData func() string, closeFn func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock smtp: %v", err)
	}
	var mu sync.Mutex
	var captured strings.Builder
	var wg sync.WaitGroup

	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			wg.Add(1)
			go func(c net.Conn) {
				defer wg.Done()
				defer c.Close()
				_ = c.SetDeadline(time.Now().Add(5 * time.Second))
				_, _ = c.Write([]byte("220 mock-smtp.local ESMTP\r\n"))
				r := bufio.NewReader(c)
				for {
					line, err := r.ReadString('\n')
					if err != nil {
						return
					}
					upper := strings.ToUpper(strings.TrimSpace(line))
					switch {
					case strings.HasPrefix(upper, "EHLO"), strings.HasPrefix(upper, "HELO"):
						_, _ = c.Write([]byte("250-mock-smtp.local\r\n250 OK\r\n"))
					case strings.HasPrefix(upper, "MAIL FROM:"):
						_, _ = c.Write([]byte("250 OK\r\n"))
					case strings.HasPrefix(upper, "RCPT TO:"):
						_, _ = c.Write([]byte("250 OK\r\n"))
					case upper == "DATA":
						_, _ = c.Write([]byte("354 End data with <CR><LF>.<CR><LF>\r\n"))
						var msg strings.Builder
						for {
							dataLine, err := r.ReadString('\n')
							if err != nil {
								return
							}
							if dataLine == ".\r\n" || dataLine == ".\n" {
								break
							}
							msg.WriteString(dataLine)
						}
						mu.Lock()
						captured.WriteString(msg.String())
						mu.Unlock()
						_, _ = c.Write([]byte("250 OK\r\n"))
					case upper == "QUIT":
						_, _ = c.Write([]byte("221 Bye\r\n"))
						return
					default:
						_, _ = c.Write([]byte("250 OK\r\n"))
					}
				}
			}(conn)
		}
	}()

	tcpAddr := ln.Addr().(*net.TCPAddr)
	return tcpAddr.IP.String(), tcpAddr.Port, func() string {
			mu.Lock()
			defer mu.Unlock()
			return captured.String()
		}, func() {
			_ = ln.Close()
			wg.Wait()
		}
}

func TestSendEmailBlocksPrivateAndLoopbackByDefault(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "")
	prev := netutil.AllowPrivateWebhooks()
	netutil.SetAllowPrivateWebhooks(false)
	t.Cleanup(func() { netutil.SetAllowPrivateWebhooks(prev) })

	host, port, _, closeSrv := startMockSMTPServer(t)
	defer closeSrv()

	n := NewNotifier()
	ev := protocol.AlertEvent{
		ID:        "evt-ssrf",
		RuleName:  "CPU High",
		NodeID:    "node-1",
		NodeName:  "HK-01",
		Status:    "firing",
		Message:   "CPU 95%",
		StartedAt: 1765180000,
	}

	cases := []struct {
		name string
		host string
		port int
	}{
		{"loopback STARTTLS path", host, port},
		{"loopback port 465 TLS path", "127.0.0.1", 465},
		{"private RFC1918 STARTTLS path", "10.0.0.1", 587},
		{"private RFC1918 port 465 TLS path", "192.168.1.10", 465},
		{"link-local metadata IP", "169.254.169.254", 25},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			err := n.sendEmail(ctx, protocol.ChannelConfig{
				SMTPHost: tc.host,
				SMTPPort: tc.port,
				FromAddr: "alerts@example.com",
				ToAddr:   "ops@example.com",
			}, ev)
			if err == nil {
				t.Fatalf("expected SSRF guard error for %s:%d, got nil", tc.host, tc.port)
			}
			if !strings.Contains(strings.ToLower(err.Error()), "ssrf guard") {
				t.Fatalf("expected ssrf guard error for %s:%d, got: %v", tc.host, tc.port, err)
			}
		})
	}
}

func TestSendEmailAllowsPrivateWhenEnabledAndSanitizesSubject(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "")
	prev := netutil.AllowPrivateWebhooks()
	netutil.SetAllowPrivateWebhooks(true)
	t.Cleanup(func() { netutil.SetAllowPrivateWebhooks(prev) })

	host, port, getData, closeSrv := startMockSMTPServer(t)
	defer closeSrv()

	n := NewNotifier()
	ev := protocol.AlertEvent{
		ID:        "evt-crlf",
		RuleName:  "Rule\nX-Injected: yes",
		NodeID:    "node-1",
		NodeName:  "Node-A\r\nBcc: attacker@evil.example",
		Status:    "firing",
		Message:   "Disk 99%",
		StartedAt: 1765180000,
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	err := n.sendEmail(ctx, protocol.ChannelConfig{
		SMTPHost: host,
		SMTPPort: port,
		FromAddr: "alerts@example.com",
		ToAddr:   "ops@example.com, oncall@example.com",
	}, ev)
	if err != nil {
		t.Fatalf("expected sendEmail to succeed when AllowPrivateWebhooks=true, got: %v", err)
	}

	raw := getData()
	if raw == "" {
		t.Fatalf("expected mock SMTP server to capture message data")
	}
	headerSection := strings.SplitN(raw, "\r\n\r\n", 2)[0]
	for _, line := range strings.Split(headerSection, "\r\n") {
		lower := strings.ToLower(strings.TrimSpace(line))
		if strings.HasPrefix(lower, "bcc:") || strings.HasPrefix(lower, "x-injected:") {
			t.Fatalf("CRLF header injection succeeded! injected header line: %q\nfull headers:\n%s", line, headerSection)
		}
	}
	if !strings.Contains(headerSection, "To: ops@example.com, oncall@example.com") {
		t.Fatalf("expected multi-recipient To header, got:\n%s", headerSection)
	}
}

func TestSendEmailRejectsCRLFInHeaderFields(t *testing.T) {
	n := NewNotifier()
	ev := protocol.AlertEvent{
		ID:        "evt-hdr",
		RuleName:  "CPU",
		NodeID:    "node-1",
		NodeName:  "HK-01",
		Status:    "firing",
		Message:   "CPU 90%",
		StartedAt: 1765180000,
	}

	cases := []struct {
		name string
		cfg  protocol.ChannelConfig
	}{
		{
			name: "CRLF in SMTPHost",
			cfg: protocol.ChannelConfig{
				SMTPHost: "smtp.example.com\r\n",
				FromAddr: "alerts@example.com",
				ToAddr:   "ops@example.com",
			},
		},
		{
			name: "CRLF in FromAddr",
			cfg: protocol.ChannelConfig{
				SMTPHost: "smtp.example.com",
				FromAddr: "alerts@example.com\r\nBcc: evil@example.com",
				ToAddr:   "ops@example.com",
			},
		},
		{
			name: "LF in SMTPUser fallback From",
			cfg: protocol.ChannelConfig{
				SMTPHost: "smtp.example.com",
				SMTPUser: "alerts@example.com\nX-Test: 1",
				ToAddr:   "ops@example.com",
			},
		},
		{
			name: "CRLF in single ToAddr",
			cfg: protocol.ChannelConfig{
				SMTPHost: "smtp.example.com",
				FromAddr: "alerts@example.com",
				ToAddr:   "ops@example.com\r\nBcc: evil@example.com",
			},
		},
		{
			name: "LF in second recipient of ToAddr",
			cfg: protocol.ChannelConfig{
				SMTPHost: "smtp.example.com",
				FromAddr: "alerts@example.com",
				ToAddr:   "ops@example.com, oncall@example.com\nBcc: evil@example.com",
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := n.sendEmail(context.Background(), tc.cfg, ev)
			if err == nil {
				t.Fatalf("expected error for %s, got nil", tc.name)
			}
			if !errors.Is(err, ErrInvalidEmailConfig) {
				t.Fatalf("expected ErrInvalidEmailConfig for %s, got: %v", tc.name, err)
			}
		})
	}
}

func TestValidateEmailConfig(t *testing.T) {
	validMulti := protocol.ChannelConfig{
		SMTPHost: "smtp.example.com",
		SMTPPort: 587,
		FromAddr: "alerts@example.com",
		ToAddr:   "ops@example.com, oncall@example.com",
	}
	if err := ValidateEmailConfig(validMulti, true); err != nil {
		t.Fatalf("expected valid multi-recipient config to pass, got: %v", err)
	}

	// Partial update with blank host/to should pass when requireRequired=false
	if err := ValidateEmailConfig(protocol.ChannelConfig{}, false); err != nil {
		t.Fatalf("expected blank partial update config to pass, got: %v", err)
	}

	invalidCases := []struct {
		name            string
		cfg             protocol.ChannelConfig
		requireRequired bool
	}{
		{"missing required", protocol.ChannelConfig{}, true},
		{"host with space", protocol.ChannelConfig{SMTPHost: "smtp.example.com bad", ToAddr: "a@example.com"}, true},
		{"host with CR", protocol.ChannelConfig{SMTPHost: "smtp.example.com\r", ToAddr: "a@example.com"}, false},
		{"invalid port negative", protocol.ChannelConfig{SMTPHost: "smtp.example.com", SMTPPort: -1, ToAddr: "a@example.com"}, true},
		{"invalid port too large", protocol.ChannelConfig{SMTPHost: "smtp.example.com", SMTPPort: 70000, ToAddr: "a@example.com"}, true},
		{"invalid from email", protocol.ChannelConfig{SMTPHost: "smtp.example.com", FromAddr: "not-an-email", ToAddr: "a@example.com"}, true},
		{"from display name rejected", protocol.ChannelConfig{SMTPHost: "smtp.example.com", FromAddr: "Beacon <a@example.com>", ToAddr: "a@example.com"}, true},
		{"invalid to email in list", protocol.ChannelConfig{SMTPHost: "smtp.example.com", ToAddr: "ok@example.com, bad-addr"}, true},
		{"only commas in to_addr", protocol.ChannelConfig{SMTPHost: "smtp.example.com", ToAddr: " , , "}, true},
	}

	for _, tc := range invalidCases {
		t.Run(tc.name+"_"+strconv.FormatBool(tc.requireRequired), func(t *testing.T) {
			if err := ValidateEmailConfig(tc.cfg, tc.requireRequired); err == nil {
				t.Fatalf("expected error for %s, got nil", tc.name)
			}
		})
	}
}

func startStalledSMTPServer(t *testing.T) (host string, port int, closeFn func()) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen stalled smtp: %v", err)
	}
	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			wg.Add(1)
			go func(c net.Conn) {
				defer wg.Done()
				defer c.Close()
				// Send greeting, then stall indefinitely without answering EHLO/MAIL.
				_, _ = c.Write([]byte("220 stalled-smtp.local ESMTP\r\n"))
				<-stop
			}(conn)
		}
	}()
	tcpAddr := ln.Addr().(*net.TCPAddr)
	return tcpAddr.IP.String(), tcpAddr.Port, func() {
		close(stop)
		_ = ln.Close()
		wg.Wait()
	}
}

func TestSendEmailEnforcesContextDeadlineOnStalledSMTP(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "")
	prev := netutil.AllowPrivateWebhooks()
	netutil.SetAllowPrivateWebhooks(true)
	t.Cleanup(func() { netutil.SetAllowPrivateWebhooks(prev) })

	host, port, closeSrv := startStalledSMTPServer(t)
	defer closeSrv()

	n := NewNotifier()
	ev := protocol.AlertEvent{
		ID:        "evt-smtp-timeout",
		RuleName:  "CPU High",
		NodeID:    "node-1",
		NodeName:  "HK-01",
		Status:    "firing",
		Message:   "CPU 95%",
		StartedAt: 1765180000,
	}

	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()

	start := time.Now()
	err := n.sendEmail(ctx, protocol.ChannelConfig{
		SMTPHost: host,
		SMTPPort: port,
		FromAddr: "alerts@example.com",
		ToAddr:   "ops@example.com",
	}, ev)
	elapsed := time.Since(start)
	if err == nil {
		t.Fatalf("expected timeout error from stalled SMTP server, got nil")
	}
	if elapsed > 1*time.Second {
		t.Fatalf("sendEmail did not respect 150ms context deadline (took %v, err=%v)", elapsed, err)
	}
}

func TestSendEmailAbortsOnContextCancel(t *testing.T) {
	t.Setenv("BEACON_ALLOW_PRIVATE_WEBHOOKS", "")
	prev := netutil.AllowPrivateWebhooks()
	netutil.SetAllowPrivateWebhooks(true)
	t.Cleanup(func() { netutil.SetAllowPrivateWebhooks(prev) })

	host, port, closeSrv := startStalledSMTPServer(t)
	defer closeSrv()

	n := NewNotifier()
	ev := protocol.AlertEvent{
		ID:        "evt-smtp-cancel",
		RuleName:  "CPU High",
		NodeID:    "node-1",
		NodeName:  "HK-01",
		Status:    "firing",
		Message:   "CPU 95%",
		StartedAt: 1765180000,
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	go func() {
		time.Sleep(80 * time.Millisecond)
		cancel()
	}()

	start := time.Now()
	err := n.sendEmail(ctx, protocol.ChannelConfig{
		SMTPHost: host,
		SMTPPort: port,
		FromAddr: "alerts@example.com",
		ToAddr:   "ops@example.com",
	}, ev)
	elapsed := time.Since(start)
	if err == nil {
		t.Fatalf("expected error on canceled SMTP context, got nil")
	}
	if elapsed > 1*time.Second {
		t.Fatalf("sendEmail did not abort promptly on context cancel (took %v, err=%v)", elapsed, err)
	}
}
