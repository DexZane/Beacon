package alert

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"beacon/internal/protocol"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestSendPresetTemplates(t *testing.T) {
	ev := protocol.AlertEvent{
		ID:        "evt-1",
		RuleName:  "CPU 高负载",
		NodeID:    "node-1",
		NodeName:  "HK-01",
		Status:    "firing",
		Message:   "CPU 92%",
		StartedAt: 1765180000,
	}

	cases := []struct {
		kind       string
		cfg        protocol.ChannelConfig
		wantHost   string
		checkField string
	}{
		{"bark", protocol.ChannelConfig{WebhookURL: "myDeviceKey"}, "api.day.app", "group"},
		{"feishu", protocol.ChannelConfig{WebhookURL: "https://open.feishu.cn/open-apis/bot/v2/hook/abc", WebhookSecret: "sec"}, "open.feishu.cn", "sign"},
		{"dingtalk", protocol.ChannelConfig{WebhookURL: "https://oapi.dingtalk.com/robot/send?access_token=xyz", WebhookSecret: "sec"}, "oapi.dingtalk.com", "markdown"},
		{"wecom", protocol.ChannelConfig{WebhookURL: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=123"}, "qyapi.weixin.qq.com", "markdown"},
		{"serverchan", protocol.ChannelConfig{WebhookURL: "SCT123456"}, "sctapi.ftqq.com", "desp"},
	}

	for _, tc := range cases {
		var capturedURL string
		var capturedBody map[string]any
		client := &http.Client{
			Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				capturedURL = r.URL.String()
				raw, _ := io.ReadAll(r.Body)
				_ = json.Unmarshal(raw, &capturedBody)
				return &http.Response{
					StatusCode: 200,
					Body:       io.NopCloser(strings.NewReader(`{"code":0}`)),
					Header:     make(http.Header),
				}, nil
			}),
		}

		if err := SendPreset(context.Background(), client, tc.kind, tc.cfg, ev); err != nil {
			t.Fatalf("SendPreset(%s) failed: %v", tc.kind, err)
		}
		if !strings.Contains(capturedURL, tc.wantHost) {
			t.Fatalf("SendPreset(%s): url %q missing host %q", tc.kind, capturedURL, tc.wantHost)
		}
		if _, ok := capturedBody[tc.checkField]; !ok {
			t.Fatalf("SendPreset(%s): body %v missing key %q", tc.kind, capturedBody, tc.checkField)
		}
		if tc.kind == "dingtalk" && !strings.Contains(capturedURL, "sign=") {
			t.Fatalf("dingtalk signed request missing sign query param: %s", capturedURL)
		}
	}
}
