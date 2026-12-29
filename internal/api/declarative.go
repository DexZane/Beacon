package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"beacon/internal/alert"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

type DeclarativeConfig struct {
	Version    int                    `json:"version"`
	ExportedAt int64                  `json:"exported_at"`
	Site       *protocol.SiteSettings `json:"site,omitempty"`
	Probes     []protocol.ProbeTask   `json:"probes,omitempty"`
	AlertRules []protocol.AlertRule   `json:"alert_rules,omitempty"`
}

func (s *Server) handleExportDeclarative(w http.ResponseWriter, r *http.Request) {
	site, err := s.core.GetSettings()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	probes, err := s.core.ListProbes()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	rules, err := s.core.ListAlertRules()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}

	cfg := DeclarativeConfig{
		Version:    1,
		ExportedAt: time.Now().Unix(),
		Site:       &site,
		Probes:     probes,
		AlertRules: rules,
	}

	if r.URL.Query().Get("download") == "1" {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="beacon-declarative-%s.json"`, time.Now().Format("20060102")))
		w.WriteHeader(http.StatusOK)
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		_ = enc.Encode(cfg)
		return
	}
	writeOK(w, http.StatusOK, cfg)
}

func (s *Server) handleImportDeclarative(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var cfg DeclarativeConfig
	if err := json.NewDecoder(r.Body).Decode(&cfg); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "声明式配置 JSON 解析失败")
		return
	}

	siteUpdated := false
	if cfg.Site != nil {
		cur, err := s.core.GetSettings()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
			return
		}
		if strings.TrimSpace(cfg.Site.SiteName) != "" {
			cur.SiteName = strings.TrimSpace(cfg.Site.SiteName)
		}
		cur.Description = cfg.Site.Description
		if s.themes.IsValidViewMode(strings.TrimSpace(cfg.Site.PublicViewMode)) {
			cur.PublicViewMode = strings.TrimSpace(cfg.Site.PublicViewMode)
		}
		if cleaned, ok := validatePrimaryColor(cfg.Site.PrimaryColor); ok {
			cur.PrimaryColor = cleaned
		}
		cur.MaskIPOnPublic = cfg.Site.MaskIPOnPublic
		cur.MaskBillingOnPublic = cfg.Site.MaskBillingOnPublic
		cur.MaskConnsOnPublic = cfg.Site.MaskConnsOnPublic
		if cfg.Site.ReportIntervalMs >= 1000 && cfg.Site.ReportIntervalMs <= 60000 {
			cur.ReportIntervalMs = cfg.Site.ReportIntervalMs
		}
		if cfg.Site.AlertRepeatIntervalSec >= 0 && cfg.Site.AlertRepeatIntervalSec <= 86400 {
			cur.AlertRepeatIntervalSec = cfg.Site.AlertRepeatIntervalSec
		}
		cur.AlertQuietHours = strings.TrimSpace(cfg.Site.AlertQuietHours)
		if err := s.core.SaveSettings(cur); err != nil {
			writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
			return
		}
		s.hub.InvalidateSettingsCache()
		s.invalidateNodesResponseCache()
		siteUpdated = true
	}

	now := time.Now().Unix()
	validProbes := make([]protocol.ProbeTask, 0, len(cfg.Probes))
	for _, p := range cfg.Probes {
		p.Name = strings.TrimSpace(p.Name)
		p.Target = strings.TrimSpace(p.Target)
		if p.Name == "" || p.Target == "" {
			continue
		}
		switch strings.ToLower(p.Kind) {
		case "icmp", "tcp", "http", "tls", "dns", "ws":
			p.Kind = strings.ToLower(p.Kind)
		default:
			p.Kind = "tcp"
		}
		switch strings.ToLower(strings.TrimSpace(p.IPFamily)) {
		case "ipv4", "ipv6":
			p.IPFamily = strings.ToLower(strings.TrimSpace(p.IPFamily))
		default:
			p.IPFamily = "auto"
		}
		if p.IntervalSec <= 0 {
			p.IntervalSec = 60
		}
		if p.TimeoutMs <= 0 {
			p.TimeoutMs = 3000
		}
		if p.ID == "" {
			p.ID = "probe-" + core.RandomHex(5)
		}
		if p.CreatedAt == 0 {
			p.CreatedAt = now
		}
		validProbes = append(validProbes, p)
	}

	validRules := make([]protocol.AlertRule, 0, len(cfg.AlertRules))
	for _, rule := range cfg.AlertRules {
		rule.Name = strings.TrimSpace(rule.Name)
		if rule.Name == "" || !alert.IsValidMetric(rule.Metric) {
			continue
		}
		switch rule.Operator {
		case "gt", "gte", "lt", "lte":
		default:
			rule.Operator = "gte"
		}
		if rule.DurationSec < 0 {
			rule.DurationSec = 0
		}
		if rule.ID == "" {
			rule.ID = "rule-" + core.RandomHex(5)
		}
		validRules = append(validRules, rule)
	}

	probesUpserted, rulesUpserted, err := s.core.BatchUpsertDeclarative(validProbes, validRules)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}

	if probesUpserted > 0 {
		_ = s.core.BumpAllConfigVersions()
		s.hub.InvalidateNodesCache()
		s.invalidateNodesResponseCache()
		s.invalidateProbeReadCaches()
		s.hub.SyncAllAgents()
	}
	if rulesUpserted > 0 {
		s.hub.Alerts().InvalidateRulesCache()
	}

	s.recordAudit(actor, "system.declarative_import", "system", "declarative",
		fmt.Sprintf("应用声明式配置（站点=%v, 探测=%d, 告警规则=%d）", siteUpdated, probesUpserted, rulesUpserted))

	writeOK(w, http.StatusOK, map[string]any{
		"site_updated":    siteUpdated,
		"probes_upserted": probesUpserted,
		"rules_upserted":  rulesUpserted,
	})
}
