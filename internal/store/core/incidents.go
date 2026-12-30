package core

import (
	"database/sql"
	"errors"
	"strings"
	"time"

	"beacon/internal/protocol"
)

const maxIncidentQueryLimit = 200

func cloneIncidents(src []protocol.IncidentItem, limit int) []protocol.IncidentItem {
	n := len(src)
	if limit >= 0 && limit < n {
		n = limit
	}
	if n == 0 {
		return []protocol.IncidentItem{}
	}
	out := make([]protocol.IncidentItem, n)
	copy(out, src[:n])
	return out
}

func (s *Store) invalidateIncidentsCache() {
	s.incidentsMu.Lock()
	s.incidentsCacheGen++
	s.incidentsLoaded = false
	s.incidentsCache = nil
	s.incidentsMu.Unlock()
}

func (s *Store) queryIncidentsByPhase(query string, limit int, out []protocol.IncidentItem) ([]protocol.IncidentItem, error) {
	rows, err := s.db.Query(query, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var it protocol.IncidentItem
		if err := rows.Scan(&it.ID, &it.Title, &it.Body, &it.Status, &it.Severity, &it.CreatedAt, &it.UpdatedAt, &it.ResolvedAt); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Store) ListIncidents(limit int) ([]protocol.IncidentItem, error) {
	if limit <= 0 {
		limit = 30
	}
	if limit > maxIncidentQueryLimit {
		limit = maxIncidentQueryLimit
	}

	s.incidentsMu.RLock()
	if s.incidentsLoaded {
		cp := cloneIncidents(s.incidentsCache, limit)
		s.incidentsMu.RUnlock()
		return cp, nil
	}
	gen := s.incidentsCacheGen
	s.incidentsMu.RUnlock()

	s.listIncidentsQueries.Add(1)
	all := make([]protocol.IncidentItem, 0, maxIncidentQueryLimit)
	var err error
	all, err = s.queryIncidentsByPhase(`
		SELECT id, title, body, status, severity, created_at, updated_at, resolved_at
		FROM incidents
		WHERE status != 'resolved'
		ORDER BY updated_at DESC
		LIMIT ?
	`, maxIncidentQueryLimit, all)
	if err != nil {
		return nil, err
	}
	if remaining := maxIncidentQueryLimit - len(all); remaining > 0 {
		all, err = s.queryIncidentsByPhase(`
			SELECT id, title, body, status, severity, created_at, updated_at, resolved_at
			FROM incidents
			WHERE status = 'resolved'
			ORDER BY updated_at DESC
			LIMIT ?
		`, remaining, all)
		if err != nil {
			return nil, err
		}
	}

	s.incidentsMu.Lock()
	if s.incidentsCacheGen == gen {
		s.incidentsCache = cloneIncidents(all, maxIncidentQueryLimit)
		s.incidentsLoaded = true
	}
	s.incidentsMu.Unlock()

	return cloneIncidents(all, limit), nil
}

func (s *Store) GetIncident(id string) (*protocol.IncidentItem, error) {
	var it protocol.IncidentItem
	err := s.db.QueryRow(`
		SELECT id, title, body, status, severity, created_at, updated_at, resolved_at
		FROM incidents WHERE id = ?
	`, id).Scan(&it.ID, &it.Title, &it.Body, &it.Status, &it.Severity, &it.CreatedAt, &it.UpdatedAt, &it.ResolvedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &it, nil
}

func (s *Store) CreateIncident(it protocol.IncidentItem) (protocol.IncidentItem, error) {
	now := time.Now().Unix()
	if it.ID == "" {
		it.ID = "inc-" + RandomHex(5)
	}
	it.Title = strings.TrimSpace(it.Title)
	it.Body = strings.TrimSpace(it.Body)
	it.Status = normalizeIncidentStatus(it.Status)
	it.Severity = normalizeIncidentSeverity(it.Severity)
	it.CreatedAt = now
	it.UpdatedAt = now
	if it.Status == "resolved" {
		it.ResolvedAt = now
	}

	s.writeMu.Lock()
	_, err := s.db.Exec(`
		INSERT INTO incidents(id, title, body, status, severity, created_at, updated_at, resolved_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`, it.ID, it.Title, it.Body, it.Status, it.Severity, it.CreatedAt, it.UpdatedAt, it.ResolvedAt)
	if err == nil {
		s.invalidateIncidentsCache()
	}
	s.writeMu.Unlock()
	if err == nil {
		s.notifyIncidentsChanged()
	}
	return it, err
}

func (s *Store) UpdateIncident(id string, title, body, status, severity *string) (*protocol.IncidentItem, error) {
	existing, err := s.GetIncident(id)
	if err != nil || existing == nil {
		return existing, err
	}
	now := time.Now().Unix()
	if title != nil && strings.TrimSpace(*title) != "" {
		existing.Title = strings.TrimSpace(*title)
	}
	if body != nil {
		existing.Body = strings.TrimSpace(*body)
	}
	if status != nil && strings.TrimSpace(*status) != "" {
		existing.Status = normalizeIncidentStatus(*status)
		if existing.Status == "resolved" {
			if existing.ResolvedAt == 0 {
				existing.ResolvedAt = now
			}
		} else {
			existing.ResolvedAt = 0
		}
	}
	if severity != nil && strings.TrimSpace(*severity) != "" {
		existing.Severity = normalizeIncidentSeverity(*severity)
	}
	existing.UpdatedAt = now

	s.writeMu.Lock()
	_, err = s.db.Exec(`
		UPDATE incidents
		SET title = ?, body = ?, status = ?, severity = ?, updated_at = ?, resolved_at = ?
		WHERE id = ?
	`, existing.Title, existing.Body, existing.Status, existing.Severity, existing.UpdatedAt, existing.ResolvedAt, id)
	if err == nil {
		s.invalidateIncidentsCache()
	}
	s.writeMu.Unlock()
	if err != nil {
		return nil, err
	}
	s.notifyIncidentsChanged()
	return existing, nil
}

func (s *Store) DeleteIncident(id string) error {
	s.writeMu.Lock()
	_, err := s.db.Exec(`DELETE FROM incidents WHERE id = ?`, id)
	if err == nil {
		s.invalidateIncidentsCache()
	}
	s.writeMu.Unlock()
	if err == nil {
		s.notifyIncidentsChanged()
	}
	return err
}

func normalizeIncidentStatus(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "investigating", "identified", "monitoring", "resolved":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "investigating"
	}
}

func normalizeIncidentSeverity(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "info", "warning", "critical":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "warning"
	}
}
