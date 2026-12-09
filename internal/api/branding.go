package api

import (
	"bytes"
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

const (
	maxBrandingUploadBytes = 25 << 20 // 25 MiB
	maxBrandingMemoryBytes = 4 << 20  // 4 MiB 内存缓冲上限，超出自动落盘到临时文件
)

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

func validateBrandingMagic(ext string, head []byte) bool {
	if len(head) < 4 {
		return false
	}
	switch ext {
	case ".png":
		return len(head) >= 8 && bytes.Equal(head[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'})
	case ".jpg", ".jpeg":
		return head[0] == 0xff && head[1] == 0xd8 && head[2] == 0xff
	case ".gif":
		return len(head) >= 6 && (bytes.Equal(head[:6], []byte("GIF87a")) || bytes.Equal(head[:6], []byte("GIF89a")))
	case ".webp":
		return len(head) >= 12 && bytes.Equal(head[:4], []byte("RIFF")) && bytes.Equal(head[8:12], []byte("WEBP"))
	case ".mp4":
		return len(head) >= 8 && bytes.Equal(head[4:8], []byte("ftyp"))
	case ".webm":
		return bytes.Equal(head[:4], []byte{0x1a, 0x45, 0xdf, 0xa3})
	default:
		return false
	}
}

func (s *Server) handleUploadBrandingAsset(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	r.Body = http.MaxBytesReader(w, r.Body, maxBrandingUploadBytes)
	if err := r.ParseMultipartForm(maxBrandingMemoryBytes); err != nil {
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

	var headBuf [512]byte
	nHead, readErr := io.ReadFull(file, headBuf[:])
	if readErr != nil && readErr != io.EOF && readErr != io.ErrUnexpectedEOF {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "读取上传文件失败", "file")
		return
	}
	head := headBuf[:nHead]
	if !validateBrandingMagic(ext, head) {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "文件内容与扩展名不匹配，请上传合法的图片或视频文件", "file")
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

	combined := io.MultiReader(bytes.NewReader(head), file)
	written, copyErr := io.Copy(dst, io.LimitReader(combined, maxBrandingUploadBytes+1))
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

type brandingAssetItem struct {
	Filename   string `json:"filename"`
	URL        string `json:"url"`
	Size       int64  `json:"size"`
	ModifiedAt int64  `json:"modified_at"`
}

func (s *Server) handleListBrandingAssets(w http.ResponseWriter, r *http.Request) {
	brandingDir := filepath.Join(s.core.DataDir(), "branding")
	entries, err := os.ReadDir(brandingDir)
	if err != nil {
		if os.IsNotExist(err) {
			writeOK(w, http.StatusOK, []brandingAssetItem{})
			return
		}
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "读取品牌资源目录失败")
		return
	}
	items := make([]brandingAssetItem, 0, len(entries))
	for _, ent := range entries {
		if ent.IsDir() || !safeBrandingNameRe.MatchString(ent.Name()) {
			continue
		}
		info, err := ent.Info()
		if err != nil {
			continue
		}
		items = append(items, brandingAssetItem{
			Filename:   ent.Name(),
			URL:        "/branding/" + ent.Name(),
			Size:       info.Size(),
			ModifiedAt: info.ModTime().Unix(),
		})
	}
	for i := 0; i < len(items); i++ {
		for j := i + 1; j < len(items); j++ {
			if items[j].ModifiedAt > items[i].ModifiedAt {
				items[i], items[j] = items[j], items[i]
			}
		}
	}
	writeOK(w, http.StatusOK, items)
}

func (s *Server) handleDeleteBrandingAsset(w http.ResponseWriter, r *http.Request) {
	actor, _ := s.currentActor(r)
	name := strings.TrimSpace(r.PathValue("name"))
	if name == "" || !safeBrandingNameRe.MatchString(name) || strings.Contains(name, "..") {
		writeErr(w, http.StatusBadRequest, protocol.ErrInvalidArgument, "非法文件名", "name")
		return
	}
	targetPath := filepath.Join(s.core.DataDir(), "branding", name)
	if _, err := os.Stat(targetPath); err != nil {
		if os.IsNotExist(err) {
			writeErr(w, http.StatusNotFound, protocol.ErrNotFound, "品牌资源不存在")
			return
		}
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "读取文件状态失败")
		return
	}
	if err := os.Remove(targetPath); err != nil {
		writeErr(w, http.StatusInternalServerError, protocol.ErrInternal, "删除品牌资源失败")
		return
	}
	s.recordAudit(actor, "branding.delete", "branding", name, fmt.Sprintf("删除已上传品牌资源 %s", name))
	writeOK(w, http.StatusOK, map[string]string{"deleted": name})
}
