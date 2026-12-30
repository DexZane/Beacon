package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"beacon/internal/protocol"
)

func (s *Server) listIncidents(limit int) ([]protocol.IncidentItem, error) {
	if s.listIncidentsFn != nil {
		return s.listIncidentsFn(limit)
	}
	return s.core.ListIncidents(limit)
}

func (s *Server) invalidateIncidentsResponseCache() {
	if s.incidentsResponseCache != nil {
		s.incidentsResponseCache.Invalidate()
	}
}

func (s *Server) handleListIncidents(w http.ResponseWriter, r *http.Request) {
	limit := int(queryInt64(r, "limit", 30))
	if limit <= 0 {
		limit = 30
	}
	if limit > 200 {
		limit = 200
	}
	key := incidentsResponseCacheKey{limit: limit}
	payload, err := s.incidentsResponseCache.getOrLoad(key, func() (gzipResponsePayload, error) {
		items, err := s.listIncidents(limit)
		if err != nil {
			return gzipResponsePayload{}, err
		}
		return encodeGzipResponse(items)
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeCachedJSONResponse(w, r, payload)
}

func (s *Server) handleCreateIncident(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	var body struct {
		Title    string `json:"title"`
		Body     string `json:"body"`
		Status   string `json:"status"`
		Severity string `json:"severity"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	if body.Title == "" {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "事件标题不能为空", "title")
		return
	}
	if len([]rune(body.Title)) > 120 {
		body.Title = string([]rune(body.Title)[:120])
	}
	if len([]rune(body.Body)) > 2000 {
		body.Body = string([]rune(body.Body)[:2000])
	}

	created, err := s.core.CreateIncident(protocol.IncidentItem{
		Title:    body.Title,
		Body:     body.Body,
		Status:   body.Status,
		Severity: body.Severity,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.recordAudit(actor, "incident.create", "incident", created.ID, fmt.Sprintf("发布状态事件「%s」(%s)", created.Title, created.Status))
	writeOK(w, http.StatusCreated, created)
}

func (s *Server) handleUpdateIncident(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := strings.TrimSpace(r.PathValue("id"))
	var body struct {
		Title    *string `json:"title"`
		Body     *string `json:"body"`
		Status   *string `json:"status"`
		Severity *string `json:"severity"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "JSON 解析失败")
		return
	}
	if body.Title != nil && len([]rune(*body.Title)) > 120 {
		t := string([]rune(*body.Title)[:120])
		body.Title = &t
	}
	if body.Body != nil && len([]rune(*body.Body)) > 2000 {
		b := string([]rune(*body.Body)[:2000])
		body.Body = &b
	}

	updated, err := s.core.UpdateIncident(id, body.Title, body.Body, body.Status, body.Severity)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	if updated == nil {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "状态事件不存在")
		return
	}
	s.recordAudit(actor, "incident.update", "incident", id, fmt.Sprintf("更新状态事件「%s」-> %s", updated.Title, updated.Status))
	writeOK(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteIncident(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	id := strings.TrimSpace(r.PathValue("id"))
	if err := s.core.DeleteIncident(id); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	s.recordAudit(actor, "incident.delete", "incident", id, fmt.Sprintf("删除状态事件 %s", id))
	writeOK(w, http.StatusOK, map[string]string{"deleted": id})
}
