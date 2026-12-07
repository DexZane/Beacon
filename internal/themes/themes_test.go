package themes

import (
	"os"
	"path/filepath"
	"testing"
)

func TestManagerScanAndTraversalGuard(t *testing.T) {
	tmp := t.TempDir()
	themesDir := filepath.Join(tmp, "themes")
	if err := os.MkdirAll(themesDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// Secret file outside themes dir for traversal tests
	secretFile := filepath.Join(tmp, "secret.txt")
	if err := os.WriteFile(secretFile, []byte("top-secret"), 0o600); err != nil {
		t.Fatal(err)
	}

	// 1. Valid external theme
	validDir := filepath.Join(themesDir, "neon-dark")
	if err := os.MkdirAll(filepath.Join(validDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(validDir, "theme.json"), []byte(`{
		"id": "neon-dark",
		"name": "Neon Dark",
		"version": "1.2.0",
		"author": "Beacon",
		"description": "Cyberpunk theme"
	}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(validDir, "index.html"), []byte("<h1>Neon</h1>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(validDir, "assets", "app.css"), []byte("body{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Symlink inside valid theme pointing outside
	_ = os.Symlink(secretFile, filepath.Join(validDir, "escape.txt"))

	// 2. Theme with traversal in entry
	badEntryDir := filepath.Join(themesDir, "bad-entry")
	if err := os.MkdirAll(badEntryDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(badEntryDir, "theme.json"), []byte(`{
		"id": "bad-entry",
		"name": "Bad Entry",
		"entry": "../../secret.txt"
	}`), 0o644); err != nil {
		t.Fatal(err)
	}

	// 3. Theme attempting to shadow built-in "minimal"
	shadowDir := filepath.Join(themesDir, "minimal")
	if err := os.MkdirAll(shadowDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(shadowDir, "theme.json"), []byte(`{"id":"minimal","name":"Fake"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(shadowDir, "index.html"), []byte("fake"), 0o644); err != nil {
		t.Fatal(err)
	}

	mgr := NewManager(themesDir)
	list := mgr.List()
	if len(list) != 3 {
		t.Fatalf("expected 3 themes (2 builtin + 1 valid external), got %d: %+v", len(list), list)
	}
	if list[0].ID != "minimal" || !list[0].Builtin || list[1].ID != "spatial" || !list[1].Builtin {
		t.Fatalf("unexpected builtin themes: %+v", list[:2])
	}
	if list[2].ID != "neon-dark" || list[2].Builtin || list[2].Entry != "index.html" {
		t.Fatalf("unexpected external theme: %+v", list[2])
	}

	if !mgr.IsValidViewMode("minimal") || !mgr.IsValidViewMode("spatial") || !mgr.IsValidViewMode("neon-dark") {
		t.Fatalf("expected valid view modes to pass")
	}
	if mgr.IsValidViewMode("bad-entry") || mgr.IsValidViewMode("../etc") || mgr.IsValidViewMode("nonexistent") {
		t.Fatalf("expected invalid view modes to fail")
	}

	// Valid asset resolution
	cssPath, err := mgr.ResolveAsset("neon-dark", "assets/app.css")
	if err != nil {
		t.Fatalf("expected valid asset to resolve, got err: %v", err)
	}
	if filepath.Base(cssPath) != "app.css" {
		t.Fatalf("unexpected asset path: %s", cssPath)
	}

	// Path traversal attempts must fail
	for _, bad := range []string{"../secret.txt", "../../secret.txt", "assets/../../secret.txt", "escape.txt", "..\\secret.txt", ""} {
		if p, err := mgr.ResolveAsset("neon-dark", bad); err == nil {
			t.Fatalf("expected traversal %q to be rejected, but resolved to %s", bad, p)
		}
	}

	// Invalid theme IDs must fail
	if _, err := mgr.GetExternal("minimal"); err == nil {
		t.Fatalf("expected builtin id to fail GetExternal")
	}
	if _, err := mgr.GetExternal("../neon-dark"); err == nil {
		t.Fatalf("expected traversal id to fail GetExternal")
	}
}
