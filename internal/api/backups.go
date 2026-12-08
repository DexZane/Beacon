package api

import (
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"beacon/internal/protocol"
)

var backupNameRe = regexp.MustCompile(`^beacon-core-[0-9]{8}-[0-9]{6}\.db$`)

func (s *Server) backupsDir() string {
	return filepath.Join(s.core.DataDir(), "backups")
}

func isValidBackupFilename(name string) bool {
	return backupNameRe.MatchString(strings.TrimSpace(name))
}

func (s *Server) listBackupSnapshots() ([]protocol.BackupSnapshotItem, error) {
	dir := s.backupsDir()
	entries, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return []protocol.BackupSnapshotItem{}, nil
	}
	if err != nil {
		return nil, err
	}
	items := make([]protocol.BackupSnapshotItem, 0, len(entries))
	for _, ent := range entries {
		if ent.IsDir() || !isValidBackupFilename(ent.Name()) {
			continue
		}
		info, err := ent.Info()
		if err != nil {
			continue
		}
		items = append(items, protocol.BackupSnapshotItem{
			Name:      ent.Name(),
			Size:      info.Size(),
			CreatedAt: info.ModTime().Unix(),
		})
	}
	sort.Slice(items, func(i, j int) bool {
		return items[i].CreatedAt > items[j].CreatedAt
	})
	return items, nil
}

func (s *Server) createAndRotateBackup(retain int) (protocol.BackupSnapshotItem, error) {
	if retain <= 0 {
		retain = 7
	}
	if retain > 100 {
		retain = 100
	}
	_ = s.hub.FlushDirty()

	dir := s.backupsDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return protocol.BackupSnapshotItem{}, err
	}
	name := fmt.Sprintf("beacon-core-%s.db", time.Now().Format("20060102-150405"))
	outPath := filepath.Join(dir, name)
	if err := s.core.Backup(outPath); err != nil {
		return protocol.BackupSnapshotItem{}, err
	}
	_ = os.Chmod(outPath, 0o600)
	info, err := os.Stat(outPath)
	if err != nil {
		return protocol.BackupSnapshotItem{}, err
	}

	if all, err := s.listBackupSnapshots(); err == nil && len(all) > retain {
		for _, old := range all[retain:] {
			_ = os.Remove(filepath.Join(dir, old.Name))
		}
	}

	return protocol.BackupSnapshotItem{
		Name:      name,
		Size:      info.Size(),
		CreatedAt: info.ModTime().Unix(),
	}, nil
}

func (s *Server) maybeRunScheduledBackup() {
	initOK, err := s.core.IsInitialized()
	if err != nil || !initOK {
		return
	}
	cfg, err := s.core.GetSettings()
	if err != nil || !cfg.BackupEnabled {
		return
	}
	intervalHours := cfg.BackupIntervalHours
	if intervalHours <= 0 {
		intervalHours = 24
	}
	retain := cfg.BackupRetainCount
	if retain <= 0 {
		retain = 7
	}
	existing, err := s.listBackupSnapshots()
	if err != nil {
		return
	}
	if len(existing) > 0 {
		age := time.Since(time.Unix(existing[0].CreatedAt, 0))
		if age < time.Duration(intervalHours)*time.Hour {
			return
		}
	}
	if item, err := s.createAndRotateBackup(retain); err == nil {
		s.recordAudit("system", "system.auto_backup", "system", item.Name, fmt.Sprintf("定时自动备份快照已生成 (%s)", item.Name))
	}
}

func (s *Server) handleListBackups(w http.ResponseWriter, r *http.Request) {
	items, err := s.listBackupSnapshots()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	writeOK(w, http.StatusOK, items)
}

func (s *Server) handleCreateBackup(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	cfg, _ := s.core.GetSettings()
	retain := cfg.BackupRetainCount
	if retain <= 0 {
		retain = 7
	}
	item, err := s.createAndRotateBackup(retain)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, fmt.Sprintf("创建备份快照失败: %v", err))
		return
	}
	s.recordAudit(actor, "system.backup_create", "system", item.Name, fmt.Sprintf("手动创建服务端备份快照 %s", item.Name))
	writeOK(w, http.StatusCreated, item)
}

func (s *Server) handleDownloadBackupFile(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	name := strings.TrimSpace(r.PathValue("name"))
	if !isValidBackupFilename(name) {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "非法的备份文件名")
		return
	}
	fullPath := filepath.Join(s.backupsDir(), name)
	f, err := os.Open(fullPath)
	if os.IsNotExist(err) {
		writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "备份文件不存在")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, err.Error())
		return
	}
	defer f.Close()

	s.recordAudit(actor, "system.backup_download", "system", name, fmt.Sprintf("下载历史备份快照 %s", name))
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename=%q`, name))
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, f)
}
