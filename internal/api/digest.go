package api

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

func formatBytesDigest(b int64) string {
	if b <= 0 {
		return "0 B"
	}
	units := []string{"B", "KiB", "MiB", "GiB", "TiB"}
	v := float64(b)
	idx := 0
	for v >= 1024 && idx < len(units)-1 {
		v /= 1024
		idx++
	}
	return fmt.Sprintf("%.2f %s", v, units[idx])
}

func (s *Server) buildDigestEvent(periodLabel string) (protocol.AlertEvent, error) {
	site, _ := s.core.GetSettings()
	nodes, err := s.hub.SnapshotNodes(false, false, false)
	if err != nil {
		return protocol.AlertEvent{}, err
	}
	uptimes, _ := s.uptimeCache.getOrLoadSummary(7, s.uptimeLoader())
	uptimeMap := make(map[string]float64, len(uptimes))
	for _, u := range uptimes {
		uptimeMap[u.NodeID] = u.Uptime7d
	}

	online := 0
	var totalIn, totalOut int64
	var slaSum float64
	slaCount := 0
	monthlyByCurrency := make(map[string]float64)
	type renewItem struct {
		Name     string
		DaysLeft int
		Price    float64
		Currency string
	}
	var renewals []renewItem
	now := time.Now()

	for _, n := range nodes {
		if n.Status == "online" || n.Status == "grace" {
			online++
		}
		totalIn += n.PeriodIn
		totalOut += n.PeriodOut
		if u, ok := uptimeMap[n.ID]; ok && u >= 0 {
			slaSum += u
			slaCount++
		}
		if n.Price > 0 {
			cur := n.Currency
			if cur == "" {
				cur = "CNY"
			}
			cycle := n.BillingCycle
			if cycle <= 0 {
				cycle = 30
			}
			monthlyByCurrency[cur] += n.Price * (30.0 / float64(cycle))
		}
		if n.ExpiredAt > 0 {
			days := int(math.Ceil(time.Until(time.Unix(n.ExpiredAt, 0)).Hours() / 24.0))
			if days <= 30 {
				renewals = append(renewals, renewItem{
					Name:     n.Name,
					DaysLeft: days,
					Price:    n.Price,
					Currency: n.Currency,
				})
			}
		}
	}

	avgSLA := 100.0
	if slaCount > 0 {
		avgSLA = slaSum / float64(slaCount)
	}

	// Top 3 traffic consumers
	sortedByTraffic := append([]protocol.NodeItem(nil), nodes...)
	sort.Slice(sortedByTraffic, func(i, j int) bool {
		return sortedByTraffic[i].QuotaUsed > sortedByTraffic[j].QuotaUsed
	})

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("【%s · %s运营汇总】(%s)\n", site.SiteName, periodLabel, now.Format("2006-01-02")))
	sb.WriteString(fmt.Sprintf("• 集群在线：%d/%d 台 | 7日平均 SLA：%.2f%%\n", online, len(nodes), avgSLA))
	sb.WriteString(fmt.Sprintf("• 周期总流量：入站 %s / 出站 %s\n", formatBytesDigest(totalIn), formatBytesDigest(totalOut)))

	if len(sortedByTraffic) > 0 && sortedByTraffic[0].QuotaUsed > 0 {
		sb.WriteString("• 流量消耗 Top：\n")
		limit := 3
		if len(sortedByTraffic) < limit {
			limit = len(sortedByTraffic)
		}
		for i := 0; i < limit; i++ {
			n := sortedByTraffic[i]
			if n.QuotaUsed <= 0 {
				break
			}
			sb.WriteString(fmt.Sprintf("  - %s: %s (%.1f%%)\n", n.Name, formatBytesDigest(n.QuotaUsed), n.QuotaPct))
		}
	}

	if len(monthlyByCurrency) > 0 {
		parts := make([]string, 0, len(monthlyByCurrency))
		for cur, amt := range monthlyByCurrency {
			parts = append(parts, fmt.Sprintf("%s %.2f", cur, amt))
		}
		sort.Strings(parts)
		sb.WriteString("• 月度估算账单：" + strings.Join(parts, " + ") + "\n")
	}

	if len(renewals) > 0 {
		sort.Slice(renewals, func(i, j int) bool { return renewals[i].DaysLeft < renewals[j].DaysLeft })
		sb.WriteString(fmt.Sprintf("• 30 天内待续费 (%d 台)：\n", len(renewals)))
		for _, r := range renewals {
			status := fmt.Sprintf("剩余 %d 天", r.DaysLeft)
			if r.DaysLeft < 0 {
				status = fmt.Sprintf("已过期 %d 天", -r.DaysLeft)
			}
			sb.WriteString(fmt.Sprintf("  - %s (%s)\n", r.Name, status))
		}
	}

	return protocol.AlertEvent{
		ID:        "digest-" + core.RandomHex(5),
		RuleID:    "system-digest",
		RuleName:  periodLabel + "巡检汇总",
		NodeID:    "control-plane",
		NodeName:  site.SiteName,
		Status:    "resolved",
		Value:     avgSLA,
		Message:   strings.TrimSpace(sb.String()),
		StartedAt: now.Unix(),
	}, nil
}

const digestSendConcurrency = 4

func (s *Server) sendDigestChannel(ctx context.Context, ch core.ChannelRecord, ev protocol.AlertEvent) error {
	if s.digestSendFn != nil {
		return s.digestSendFn(ctx, ch, ev)
	}
	return s.hub.Alerts().Notifier().Send(ctx, ch, ev)
}

func (s *Server) sendDigestToChannels(ctx context.Context, periodLabel string, channelIDs []string) (int, error) {
	ev, err := s.buildDigestEvent(periodLabel)
	if err != nil {
		return 0, err
	}
	channels, err := s.core.ListChannelsWithConfig()
	if err != nil {
		return 0, err
	}
	filter := make(map[string]bool, len(channelIDs))
	for _, id := range channelIDs {
		if id = strings.TrimSpace(id); id != "" {
			filter[id] = true
		}
	}

	targets := make([]core.ChannelRecord, 0, len(channels))
	for _, ch := range channels {
		if !ch.Enabled {
			continue
		}
		if len(filter) > 0 && !filter[ch.ID] {
			continue
		}
		targets = append(targets, ch)
	}
	if len(targets) == 0 {
		return 0, nil
	}

	limit := digestSendConcurrency
	if len(targets) < limit {
		limit = len(targets)
	}
	sem := make(chan struct{}, limit)
	results := make([]error, len(targets))
	var wg sync.WaitGroup
	for i, ch := range targets {
		idx := i
		channel := ch
		wg.Add(1)
		go func() {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				results[idx] = ctx.Err()
				return
			}
			defer func() { <-sem }()
			results[idx] = s.sendDigestChannel(ctx, channel, ev)
		}()
	}
	wg.Wait()

	sent := 0
	var lastErr error
	for _, sendErr := range results {
		if sendErr != nil {
			lastErr = sendErr
			continue
		}
		sent++
	}
	if sent == 0 && lastErr != nil {
		return 0, lastErr
	}
	return sent, nil
}

func (s *Server) maybeRunScheduledDigest() {
	s.startScheduledDigest()
}

func (s *Server) startScheduledDigest() bool {
	select {
	case <-s.stopCh:
		return false
	default:
	}
	s.digestMu.Lock()
	if s.digestRunning {
		s.digestMu.Unlock()
		return false
	}
	s.digestRunning = true
	s.digestMu.Unlock()

	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		defer func() {
			s.digestMu.Lock()
			s.digestRunning = false
			s.digestMu.Unlock()
		}()
		if s.scheduledDigestFn != nil {
			s.scheduledDigestFn()
			return
		}
		s.runScheduledDigestPass()
	}()
	return true
}

func (s *Server) runScheduledDigestPass() {
	initOK, err := s.core.IsInitialized()
	if err != nil || !initOK {
		return
	}
	cfg, err := s.core.GetSettings()
	if err != nil || !cfg.DigestEnabled {
		return
	}
	now := time.Now()
	targetHour := cfg.DigestHour
	if targetHour < 0 || targetHour > 23 {
		targetHour = 9
	}
	if now.Hour() != targetHour {
		return
	}
	periodLabel := "周报"
	slotKey := ""
	switch strings.ToLower(strings.TrimSpace(cfg.DigestSchedule)) {
	case "monthly":
		periodLabel = "月报"
		targetDay := cfg.DigestWeekday
		if targetDay < 1 || targetDay > 28 {
			targetDay = 1
		}
		if now.Day() != targetDay {
			return
		}
		slotKey = fmt.Sprintf("monthly-%04d-%02d", now.Year(), int(now.Month()))
	default:
		targetWeekday := cfg.DigestWeekday
		if targetWeekday < 0 || targetWeekday > 6 {
			targetWeekday = 1 // Monday
		}
		if int(now.Weekday()) != targetWeekday {
			return
		}
		year, week := now.ISOWeek()
		slotKey = fmt.Sprintf("weekly-%04d-W%02d", year, week)
	}

	s.digestMu.Lock()
	if s.lastDigestSlot == slotKey {
		s.digestMu.Unlock()
		return
	}
	s.lastDigestSlot = slotKey
	s.digestMu.Unlock()

	ctx, cancel := context.WithTimeout(s.baseContext(), 20*time.Second)
	defer cancel()
	if sent, err := s.sendDigestToChannels(ctx, periodLabel, cfg.DigestChannelIDs); err == nil && sent > 0 {
		s.recordAudit("system", "system.digest_send", "system", slotKey, fmt.Sprintf("自动推送%s运营汇总至 %d 个通知渠道", periodLabel, sent))
	}
}

func (s *Server) handleSendDigestNow(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	cfg, _ := s.core.GetSettings()
	label := "周报"
	if strings.EqualFold(cfg.DigestSchedule, "monthly") {
		label = "月报"
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	sent, err := s.sendDigestToChannels(ctx, label, cfg.DigestChannelIDs)
	if err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, fmt.Sprintf("推送失败: %v", err))
		return
	}
	if sent == 0 {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "未找到已启用的通知渠道，请先在告警中心配置至少一个通知渠道")
		return
	}
	s.recordAudit(actor, "system.digest_send", "system", "manual", fmt.Sprintf("手动发送%s运营汇总至 %d 个通知渠道", label, sent))
	writeOK(w, http.StatusOK, map[string]any{"sent": sent, "period": label})
}
