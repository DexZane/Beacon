package probe

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"math"
	"net"
	"net/url"
	"strings"
	"time"
)

// CertInfo 描述目标站点的 TLS 证书有效期信息。
type CertInfo struct {
	Valid    bool   `json:"valid"`
	DaysLeft int    `json:"days_left"`
	NotAfter int64  `json:"not_after"`
	Issuer   string `json:"issuer,omitempty"`
	Subject  string `json:"subject,omitempty"`
	Error    string `json:"error,omitempty"`
}

// ParseHostPortFromURL 从 URL 或 host[:port] 提取用于 TLS 握手的主机名和拨号地址。
func ParseHostPortFromURL(raw string) (host, addr string, ok bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", "", false
	}
	if strings.Contains(s, "://") {
		u, err := url.Parse(s)
		if err != nil || u.Hostname() == "" {
			return "", "", false
		}
		h := u.Hostname()
		p := u.Port()
		if p == "" {
			if strings.EqualFold(u.Scheme, "http") {
				return "", "", false
			}
			p = "443"
		}
		return h, net.JoinHostPort(h, p), true
	}
	if h, p, err := net.SplitHostPort(s); err == nil && h != "" && p != "" {
		return h, net.JoinHostPort(h, p), true
	}
	h := strings.Trim(s, "[]")
	if idx := strings.IndexByte(h, '/'); idx >= 0 {
		h = h[:idx]
	}
	if h == "" {
		return "", "", false
	}
	return h, net.JoinHostPort(h, "443"), true
}

// CertInfoFromX509 从 X.509 叶证书计算剩余有效天数与颁发者元数据。
func CertInfoFromX509(cert *x509.Certificate, now time.Time) CertInfo {
	if cert == nil {
		return CertInfo{Valid: false, Error: "empty certificate"}
	}
	diffHours := cert.NotAfter.Sub(now).Hours()
	daysLeft := int(math.Floor(diffHours / 24.0))
	subject := cert.Subject.CommonName
	if subject == "" && len(cert.DNSNames) > 0 {
		subject = cert.DNSNames[0]
	}
	issuer := cert.Issuer.CommonName
	if issuer == "" && len(cert.Issuer.Organization) > 0 {
		issuer = cert.Issuer.Organization[0]
	}
	return CertInfo{
		Valid:    now.Before(cert.NotAfter) && !now.Before(cert.NotBefore),
		DaysLeft: daysLeft,
		NotAfter: cert.NotAfter.Unix(),
		Issuer:   issuer,
		Subject:  subject,
	}
}

// CheckTLS 连接目标 HTTPS/TLS 端口并提取服务端证书到期信息。
func CheckTLS(ctx context.Context, target string, timeout time.Duration) CertInfo {
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	host, addr, ok := ParseHostPortFromURL(target)
	if !ok {
		return CertInfo{Valid: false, Error: "not a TLS/HTTPS target"}
	}
	dialer := &tls.Dialer{
		NetDialer: &net.Dialer{Timeout: timeout},
		Config: &tls.Config{
			ServerName: host,
			MinVersion: tls.VersionTLS12,
		},
	}
	dctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	conn, err := dialer.DialContext(dctx, "tcp", addr)
	if err != nil {
		return CertInfo{Valid: false, Error: fmt.Sprintf("tls dial failed: %v", err)}
	}
	defer conn.Close()

	tlsConn, ok := conn.(*tls.Conn)
	if !ok {
		return CertInfo{Valid: false, Error: "unexpected non-tls connection"}
	}
	state := tlsConn.ConnectionState()
	if len(state.PeerCertificates) == 0 {
		return CertInfo{Valid: false, Error: "no peer certificates presented"}
	}
	return CertInfoFromX509(state.PeerCertificates[0], time.Now())
}
