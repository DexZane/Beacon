package alert

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"beacon/internal/protocol"
)

// IsPresetKind 判断通知渠道类型是否为内置国内常用推送模板。
func IsPresetKind(kind string) bool {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "bark", "feishu", "dingtalk", "wecom", "serverchan":
		return true
	default:
		return false
	}
}

// DerivePresetHint 生成内置推送模板的脱敏展示摘要。
func DerivePresetHint(kind string, cfg protocol.ChannelConfig) string {
	raw := strings.TrimSpace(cfg.WebhookURL)
	if raw == "" {
		return kind
	}
	if u, err := url.Parse(raw); err == nil && u.Host != "" {
		return u.Scheme + "://" + u.Host + "/..."
	}
	if len(raw) > 8 {
		return raw[:4] + "****" + raw[len(raw)-4:]
	}
	return "****"
}

// SendPreset 发送内置推送模板通知（Bark / 飞书 / 钉钉 / 企业微信 / Server酱）。
func SendPreset(ctx context.Context, client *http.Client, kind string, cfg protocol.ChannelConfig, ev protocol.AlertEvent) error {
	if client == nil {
		client = &http.Client{Timeout: 8 * time.Second}
	}
	subject, body := formatAlertText(ev)
	target := strings.TrimSpace(cfg.WebhookURL)
	secret := strings.TrimSpace(cfg.WebhookSecret)

	var (
		endpoint string
		payload  any
	)

	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "bark":
		if target == "" {
			return fmt.Errorf("bark 推送地址或 Device Key 不能为空")
		}
		if !strings.HasPrefix(target, "http://") && !strings.HasPrefix(target, "https://") {
			endpoint = "https://api.day.app/" + strings.Trim(target, "/")
		} else {
			endpoint = strings.TrimRight(target, "/")
		}
		payload = map[string]any{
			"title": subject,
			"body":  body,
			"group": "Beacon",
		}

	case "feishu":
		if target == "" {
			return fmt.Errorf("飞书 Webhook 地址不能为空")
		}
		endpoint = target
		m := map[string]any{
			"msg_type": "text",
			"content":  map[string]string{"text": body},
		}
		if secret != "" {
			ts := strconv.FormatInt(time.Now().Unix(), 10)
			mac := hmac.New(sha256.New, []byte(ts+"\n"+secret))
			m["timestamp"] = ts
			m["sign"] = base64.StdEncoding.EncodeToString(mac.Sum(nil))
		}
		payload = m

	case "dingtalk":
		if target == "" {
			return fmt.Errorf("钉钉 Webhook 地址不能为空")
		}
		endpoint = target
		if secret != "" {
			tsMs := strconv.FormatInt(time.Now().UnixMilli(), 10)
			mac := hmac.New(sha256.New, []byte(secret))
			_, _ = mac.Write([]byte(tsMs + "\n" + secret))
			sign := url.QueryEscape(base64.StdEncoding.EncodeToString(mac.Sum(nil)))
			sep := "?"
			if strings.Contains(endpoint, "?") {
				sep = "&"
			}
			endpoint = fmt.Sprintf("%s%stimestamp=%s&sign=%s", endpoint, sep, tsMs, sign)
		}
		payload = map[string]any{
			"msgtype": "markdown",
			"markdown": map[string]string{
				"title": subject,
				"text":  fmt.Sprintf("### %s\n\n%s", subject, strings.ReplaceAll(body, "\n", "\n\n")),
			},
		}

	case "wecom":
		if target == "" {
			return fmt.Errorf("企业微信 Webhook 地址不能为空")
		}
		endpoint = target
		payload = map[string]any{
			"msgtype": "markdown",
			"markdown": map[string]string{
				"content": fmt.Sprintf("### %s\n%s", subject, body),
			},
		}

	case "serverchan":
		if target == "" {
			return fmt.Errorf("Server酱 SendKey 或推送地址不能为空")
		}
		if !strings.HasPrefix(target, "http://") && !strings.HasPrefix(target, "https://") {
			endpoint = fmt.Sprintf("https://sctapi.ftqq.com/%s.send", strings.Trim(target, "/"))
		} else {
			endpoint = target
		}
		payload = map[string]any{
			"title": subject,
			"desp":  strings.ReplaceAll(body, "\n", "\n\n"),
		}

	default:
		return fmt.Errorf("不支持的内置推送模板: %s", kind)
	}

	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	req.Header.Set("User-Agent", "Beacon-ControlPlane/1.0")

	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode >= 300 {
		return fmt.Errorf("%s 推送失败 HTTP %d: %s", kind, resp.StatusCode, strings.TrimSpace(string(respBody)))
	}
	return nil
}
