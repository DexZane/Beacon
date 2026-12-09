package api

import (
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"beacon/internal/protocol"
	"beacon/internal/store/core"
)

const maxBrandingUploadBytes = 25 << 20 // 25 MiB

var safeBrandingNameRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`)

var allowedBrandingExts = map[string]bool{
	".png":  true,
	".jpg":  true,
	".jpeg": true,
	".webp": true,
	".gif":  true,
	".mp4":  true,
	".webm": true,
}

func (s *Server) handleUploadBrandingAsset(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	r.Body = http.MaxBytesReader(w, r.Body, maxBrandingUploadBytes)
	if err := r.ParseMultipartForm(maxBrandingUploadBytes); err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "上传文件过大（最大 25 MiB）或表单格式无效")
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	file, header, err := r.FormFile("file")
	if err != nil {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "缺少 file 上传字段", "file")
		return
	}
	defer file.Close()

	ext := strings.ToLower(filepath.Ext(header.Filename))
	if !allowedBrandingExts[ext] {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "仅支持 png/jpg/jpeg/webp/gif/mp4/webm 格式文件", "file")
		return
	}

	brandingDir := filepath.Join(s.core.DataDir(), "branding")
	if err := os.MkdirAll(brandingDir, 0o700); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "创建品牌资源目录失败")
		return
	}

	filename := fmt.Sprintf("upload-%s%s", core.RandomHex(6), ext)
	dstPath := filepath.Join(brandingDir, filename)
	dst, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "保存上传文件失败")
		return
	}

	written, copyErr := io.Copy(dst, io.LimitReader(file, maxBrandingUploadBytes+1))
	closeErr := dst.Close()
	if copyErr != nil || closeErr != nil || written > maxBrandingUploadBytes {
		_ = os.Remove(dstPath)
		if written > maxBrandingUploadBytes {
			writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "上传文件超过 25 MiB 上限", "file")
			return
		}
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "写入品牌资源文件失败")
		return
	}

	s.recordAudit(actor, "branding.upload", "branding", filename, fmt.Sprintf("上传品牌视觉资源 %s (%d B)", filename, written))
	writeOK(w, http.StatusCreated, map[string]any{
		"url":      "/branding/" + filename,
		"filename": filename,
		"size":     written,
	})
}

func (s *Server) handleServeBrandingAsset(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimSpace(r.PathValue("name"))
	if name == "" || !safeBrandingNameRe.MatchString(name) || strings.Contains(name, "..") {
		http.NotFound(w, r)
		return
	}

	w.Header().Set("Cache-Control", "public, max-age=3600")

	// 1. 优先从 <dataDir>/branding/ 提供管理员上传资源
	uploadedPath := filepath.Join(s.core.DataDir(), "branding", name)
	if info, err := os.Stat(uploadedPath); err == nil && !info.IsDir() {
		http.ServeFile(w, r, uploadedPath)
		return
	}

	// 2. 其次从本地 webDir/branding/ 提供
	if s.webDir != "" {
		webPath := filepath.Join(s.webDir, "branding", name)
		if info, err := os.Stat(webPath); err == nil && !info.IsDir() {
			http.ServeFile(w, r, webPath)
			return
		}
	}

	// 3. 最后回退内嵌 embed.FS 中的 branding/<name>
	if s.embeddedWeb != nil {
		embPath := "branding/" + name
		if stat, err := fs.Stat(s.embeddedWeb, embPath); err == nil && !stat.IsDir() {
			serveEmbeddedFile(w, r, s.embeddedWeb, embPath)
			return
		}
	}

	http.NotFound(w, r)
}
