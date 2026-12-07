package themes

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"beacon/internal/protocol"
)

var (
	ErrInvalidThemeID = errors.New("invalid theme id")
	ErrThemeNotFound  = errors.New("theme not found")
	ErrInvalidPath    = errors.New("invalid asset path")
)

var validThemeIDRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

type Manifest struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Version     string `json:"version"`
	Author      string `json:"author"`
	Description string `json:"description"`
	Entry       string `json:"entry"`
}

type ExternalTheme struct {
	Info      protocol.ThemeInfo
	Dir       string // real absolute path to theme directory
	EntryPath string // real absolute path to entry HTML file
}

type Manager struct {
	dir string
}

func NewManager(themesDir string) *Manager {
	return &Manager{dir: themesDir}
}

func BuiltinThemes() []protocol.ThemeInfo {
	return []protocol.ThemeInfo{
		{
			ID:          "minimal",
			Name:        "极简状态页",
			Version:     "builtin",
			Author:      "Beacon",
			Description: "内置极简公开状态视图",
			Entry:       "",
			Builtin:     true,
		},
		{
			ID:          "spatial",
			Name:        "空间玻璃视图",
			Version:     "builtin",
			Author:      "Beacon",
			Description: "内置空间玻璃质感公开看板",
			Entry:       "",
			Builtin:     true,
		},
	}
}

func IsBuiltin(id string) bool {
	return id == "minimal" || id == "spatial"
}

func IsValidID(id string) bool {
	return validThemeIDRe.MatchString(id)
}

func (m *Manager) Dir() string {
	return m.dir
}

// List returns built-in themes followed by all valid external theme packs found in themesDir.
func (m *Manager) List() []protocol.ThemeInfo {
	result := BuiltinThemes()
	if m == nil || strings.TrimSpace(m.dir) == "" {
		return result
	}
	entries, err := os.ReadDir(m.dir)
	if err != nil {
		return result
	}
	var externals []protocol.ThemeInfo
	for _, de := range entries {
		if !de.IsDir() {
			continue
		}
		id := de.Name()
		if !IsValidID(id) || IsBuiltin(id) {
			continue
		}
		ext, err := m.loadExternal(id)
		if err != nil {
			continue
		}
		externals = append(externals, ext.Info)
	}
	sort.Slice(externals, func(i, j int) bool {
		return externals[i].ID < externals[j].ID
	})
	return append(result, externals...)
}

// GetExternal loads and validates a single external theme by ID.
func (m *Manager) GetExternal(id string) (*ExternalTheme, error) {
	if m == nil || strings.TrimSpace(m.dir) == "" {
		return nil, ErrThemeNotFound
	}
	if !IsValidID(id) || IsBuiltin(id) {
		return nil, ErrInvalidThemeID
	}
	return m.loadExternal(id)
}

// IsValidViewMode reports whether mode is a built-in mode or an existing valid external theme ID.
func (m *Manager) IsValidViewMode(mode string) bool {
	if IsBuiltin(mode) {
		return true
	}
	_, err := m.GetExternal(mode)
	return err == nil
}

// ResolveAsset resolves a relative asset path inside a theme directory, rejecting any traversal or symlink escape.
func (m *Manager) ResolveAsset(id, relPath string) (string, error) {
	ext, err := m.GetExternal(id)
	if err != nil {
		return "", err
	}
	return resolveWithinDir(ext.Dir, relPath)
}

func (m *Manager) loadExternal(id string) (*ExternalTheme, error) {
	rootAbs, err := filepath.Abs(m.dir)
	if err != nil {
		return nil, err
	}
	rootReal, err := filepath.EvalSymlinks(rootAbs)
	if err != nil {
		return nil, ErrThemeNotFound
	}

	themeDir := filepath.Join(rootReal, id)
	themeReal, err := filepath.EvalSymlinks(themeDir)
	if err != nil {
		return nil, ErrThemeNotFound
	}
	if !isSubpath(rootReal, themeReal) {
		return nil, ErrInvalidPath
	}
	st, err := os.Stat(themeReal)
	if err != nil || !st.IsDir() {
		return nil, ErrThemeNotFound
	}

	manifestPath, err := resolveWithinDir(themeReal, "theme.json")
	if err != nil {
		return nil, ErrThemeNotFound
	}
	raw, err := os.ReadFile(manifestPath)
	if err != nil {
		return nil, err
	}
	var mf Manifest
	if err := json.Unmarshal(raw, &mf); err != nil {
		return nil, fmt.Errorf("parse theme.json: %w", err)
	}

	mfID := strings.TrimSpace(mf.ID)
	if mfID != "" && mfID != id {
		return nil, ErrInvalidThemeID
	}
	entry := strings.TrimSpace(mf.Entry)
	if entry == "" {
		entry = "index.html"
	}
	entryPath, err := resolveWithinDir(themeReal, entry)
	if err != nil {
		return nil, err
	}

	name := strings.TrimSpace(mf.Name)
	if name == "" {
		name = id
	}
	ver := strings.TrimSpace(mf.Version)
	if ver == "" {
		ver = "1.0.0"
	}

	return &ExternalTheme{
		Info: protocol.ThemeInfo{
			ID:          id,
			Name:        name,
			Version:     ver,
			Author:      strings.TrimSpace(mf.Author),
			Description: strings.TrimSpace(mf.Description),
			Entry:       entry,
			Builtin:     false,
		},
		Dir:       themeReal,
		EntryPath: entryPath,
	}, nil
}

func resolveWithinDir(baseReal, relPath string) (string, error) {
	if strings.ContainsRune(relPath, '\x00') || strings.Contains(relPath, "\\") {
		return "", ErrInvalidPath
	}
	// Reject raw traversal segments before cleaning
	for _, seg := range strings.Split(relPath, "/") {
		if seg == ".." {
			return "", ErrInvalidPath
		}
	}
	cleaned := strings.TrimPrefix(path.Clean("/"+relPath), "/")
	if cleaned == "" || cleaned == "." || strings.HasPrefix(cleaned, "../") {
		return "", ErrInvalidPath
	}
	candidate := filepath.Join(baseReal, filepath.FromSlash(cleaned))
	resolved, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return "", err
	}
	if !isSubpath(baseReal, resolved) {
		return "", ErrInvalidPath
	}
	info, err := os.Stat(resolved)
	if err != nil || info.IsDir() {
		return "", ErrInvalidPath
	}
	return resolved, nil
}

func isSubpath(base, target string) bool {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return false
	}
	return rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
