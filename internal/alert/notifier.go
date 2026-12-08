package alert

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/smtp"
	"strconv"
	"strings"
	"time"

	"beacon/internal/netutil"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

type Notifier struct {
	client *http.Client
}

func NewNotifier() *Notifier {
	return &Notifier{
		client: netutil.NewSafeHTTPClient(8 * time.Second),
	}
}

func formatAlertText(ev protocol.AlertEvent) (subject string, body string) {
	tag := "[FIRING]"
	if ev.Status == "resolved" {
		tag = "[RESOLVED]"
	}
	ts := ev.StartedAt
	if ev.Status == "resolved" && ev.ResolvedAt > 0 {
		ts = ev.ResolvedAt
	}
	timeStr := time.Unix(ts, 0).Format("2006-01-02 15:04:05")
	subject = fmt.Sprintf("%s %s · %s", tag, ev.NodeName, ev.RuleName)
	body = fmt.Sprintf(
		"%s Beacon 告警通知\n节点: %s (%s)\n规则: %s\n详情: %s\n时间: %s",
		tag, ev.NodeName, ev.NodeID, ev.RuleName, ev.Message, timeStr,
	)
	return subject, body
}

func (n *Notifier) Send(ctx context.Context, ch core.ChannelRecord, ev protocol.AlertEvent) error {
	kind := strings.ToLower(strings.TrimSpace(ch.Kind))
	if IsPresetKind(kind) {
		return SendPreset(ctx, n.client, kind, ch.Config, ev)
	}
	switch kind {
	case "webhook":
		return n.sendWebhook(ctx, ch.Config, ev)
	case "telegram":
		return n.sendTelegram(ctx, ch.Config, ev)
	case "email":
		return n.sendEmail(ctx, ch.Config, ev)
	default:
		return fmt.Errorf("unsupported notification channel kind: %s", ch.Kind)
	}
}

func (n *Notifier) sendWebhook(ctx context.Context, cfg protocol.ChannelConfig, ev protocol.AlertEvent) error {
	u := strings.TrimSpace(cfg.WebhookURL)
	if u == "" {
		return fmt.Errorf("webhook_url 不能为空")
	}
	subject, text := formatAlertText(ev)
	payload := map[string]any{
		"source":  "beacon",
		"subject": subject,
		"text":    text,
		"event":   ev,
		"sent_at": time.Now().Unix(),
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	req.Header.Set("User-Agent", "Beacon-ControlPlane/1.0")
	if secret := strings.TrimSpace(cfg.WebhookSecret); secret != "" {
		mac := hmac.New(sha256.New, []byte(secret))
		_, _ = mac.Write(raw)
		req.Header.Set("X-Beacon-Signature", "sha256="+hex.EncodeToString(mac.Sum(nil)))
	}

	resp, err := n.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode >= 300 {
		return fmt.Errorf("webhook 响应异常 HTTP %d", resp.StatusCode)
	}
	return nil
}

func (n *Notifier) sendTelegram(ctx context.Context, cfg protocol.ChannelConfig, ev protocol.AlertEvent) error {
	token := strings.TrimSpace(cfg.BotToken)
	chatID := strings.TrimSpace(cfg.ChatID)
	if token == "" || chatID == "" {
		return fmt.Errorf("telegram bot_token 与 chat_id 不能为空")
	}
	_, text := formatAlertText(ev)
	apiURL := fmt.Sprintf("https://api.telegram.org/bot%s/sendMessage", token)
	raw, _ := json.Marshal(map[string]any{
		"chat_id":                  chatID,
		"text":                     text,
		"disable_web_page_preview": true,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, apiURL, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	resp, err := n.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode >= 300 {
		return fmt.Errorf("telegram API HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(respBody)))
	}
	return nil
}

func (n *Notifier) sendEmail(ctx context.Context, cfg protocol.ChannelConfig, ev protocol.AlertEvent) error {
	host := strings.TrimSpace(cfg.SMTPHost)
	port := cfg.SMTPPort
	if port <= 0 {
		port = 587
	}
	from := strings.TrimSpace(cfg.FromAddr)
	if from == "" {
		from = strings.TrimSpace(cfg.SMTPUser)
	}
	toRaw := strings.TrimSpace(cfg.ToAddr)
	if host == "" || from == "" || toRaw == "" {
		return fmt.Errorf("smtp_host、from_addr 与 to_addr 不能为空")
	}

	var recipients []string
	for _, part := range strings.Split(toRaw, ",") {
		if addr := strings.TrimSpace(part); addr != "" {
			recipients = append(recipients, addr)
		}
	}
	if len(recipients) == 0 {
		return fmt.Errorf("收件人列表为空")
	}

	subject, body := formatAlertText(ev)
	msg := bytes.NewBuffer(nil)
	fmt.Fprintf(msg, "From: %s\r\n", from)
	fmt.Fprintf(msg, "To: %s\r\n", strings.Join(recipients, ", "))
	fmt.Fprintf(msg, "Subject: %s\r\n", subject)
	fmt.Fprintf(msg, "MIME-Version: 1.0\r\n")
	fmt.Fprintf(msg, "Content-Type: text/plain; charset=UTF-8\r\n\r\n")
	fmt.Fprintf(msg, "%s\r\n", body)

	addr := net.JoinHostPort(host, strconv.Itoa(port))
	var auth smtp.Auth
	if strings.TrimSpace(cfg.SMTPUser) != "" {
		auth = smtp.PlainAuth("", strings.TrimSpace(cfg.SMTPUser), cfg.SMTPPass, host)
	}

	dialer := &net.Dialer{Timeout: 8 * time.Second}
	if port == 465 {
		conn, err := dialer.DialContext(ctx, "tcp", addr)
		if err != nil {
			return err
		}
		tlsConn := tls.Client(conn, &tls.Config{ServerName: host})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = conn.Close()
			return err
		}
		c, err := smtp.NewClient(tlsConn, host)
		if err != nil {
			_ = tlsConn.Close()
			return err
		}
		defer c.Close()
		if auth != nil {
			if err := c.Auth(auth); err != nil {
				return err
			}
		}
		if err := c.Mail(from); err != nil {
			return err
		}
		for _, rcpt := range recipients {
			if err := c.Rcpt(rcpt); err != nil {
				return err
			}
		}
		wc, err := c.Data()
		if err != nil {
			return err
		}
		if _, err := wc.Write(msg.Bytes()); err != nil {
			_ = wc.Close()
			return err
		}
		if err := wc.Close(); err != nil {
			return err
		}
		return c.Quit()
	}

	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return err
	}
	c, err := smtp.NewClient(conn, host)
	if err != nil {
		_ = conn.Close()
		return err
	}
	defer c.Close()
	if ok, _ := c.Extension("STARTTLS"); ok {
		if err := c.StartTLS(&tls.Config{ServerName: host}); err != nil {
			return err
		}
	}
	if auth != nil {
		if err := c.Auth(auth); err != nil {
			return err
		}
	}
	if err := c.Mail(from); err != nil {
		return err
	}
	for _, rcpt := range recipients {
		if err := c.Rcpt(rcpt); err != nil {
			return err
		}
	}
	wc, err := c.Data()
	if err != nil {
		return err
	}
	if _, err := wc.Write(msg.Bytes()); err != nil {
		_ = wc.Close()
		return err
	}
	if err := wc.Close(); err != nil {
		return err
	}
	return c.Quit()
}
