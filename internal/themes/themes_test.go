package themes

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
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

func TestManagerCacheHitExpiryInvalidationAndEviction(t *testing.T) {
	tmp := t.TempDir()
	themesDir := filepath.Join(tmp, "themes")
	themeDir := filepath.Join(themesDir, "cyber")
	if err := os.MkdirAll(filepath.Join(themeDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	manifestPath := filepath.Join(themeDir, "theme.json")
	writeManifest := func(name, version string) {
		t.Helper()
		content := `{"id":"cyber","name":"` + name + `","version":"` + version + `"}`
		if err := os.WriteFile(manifestPath, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	writeManifest("Cyber v1", "1.0.0")
	if err := os.WriteFile(filepath.Join(themeDir, "index.html"), []byte("<h1>Cyber</h1>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(themeDir, "assets", "style.css"), []byte("body{}"), 0o644); err != nil {
		t.Fatal(err)
	}

	now := time.Unix(1700000000, 0)
	mgr := NewManager(themesDir)
	mgr.ttl = 5 * time.Second
	mgr.now = func() time.Time { return now }

	// 1. Negative lookups are never cached: missing theme created later loads immediately.
	if _, err := mgr.GetExternal("late-theme"); err == nil {
		t.Fatalf("expected missing theme to fail")
	}
	lateDir := filepath.Join(themesDir, "late-theme")
	if err := os.MkdirAll(lateDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(lateDir, "theme.json"), []byte(`{"id":"late-theme","name":"Late"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(lateDir, "index.html"), []byte("<h1>Late</h1>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if ext, err := mgr.GetExternal("late-theme"); err != nil || ext.Info.Name != "Late" {
		t.Fatalf("expected newly added theme to load without waiting for TTL, got %+v err=%v", ext, err)
	}

	// 2. Cache hit reuses metadata without re-reading theme.json and returns a value copy.
	ext1, err := mgr.GetExternal("cyber")
	if err != nil || ext1.Info.Name != "Cyber v1" {
		t.Fatalf("initial GetExternal: %+v err=%v", ext1, err)
	}
	ext1.Info.Name = "mutated-copy"

	// Update manifest on disk while still inside TTL -> should still serve cached v1.
	writeManifest("Cyber v2", "2.0.0")
	ext2, err := mgr.GetExternal("cyber")
	if err != nil || ext2.Info.Name != "Cyber v1" || ext2.Info.Version != "1.0.0" {
		t.Fatalf("expected cached v1 within TTL, got %+v err=%v", ext2, err)
	}

	// 3. TTL expiry refreshes from updated theme.json.
	now = now.Add(6 * time.Second)
	ext3, err := mgr.GetExternal("cyber")
	if err != nil || ext3.Info.Name != "Cyber v2" || ext3.Info.Version != "2.0.0" {
		t.Fatalf("expected refreshed v2 after TTL expiry, got %+v err=%v", ext3, err)
	}

	// 4. Invalidate(id) forces immediate reload.
	writeManifest("Cyber v3", "3.0.0")
	mgr.Invalidate("cyber")
	ext4, err := mgr.GetExternal("cyber")
	if err != nil || ext4.Info.Name != "Cyber v3" {
		t.Fatalf("expected v3 immediately after Invalidate, got %+v err=%v", ext4, err)
	}

	// 5. EvictExpired removes only expired entries (late-theme expired at t+5s, cyber expires at now+5s).
	if removed := mgr.EvictExpired(now.Add(1 * time.Second)); removed != 1 {
		t.Fatalf("expected only expired late-theme to be evicted (1), got %d", removed)
	}
	if removed := mgr.EvictExpired(now.Add(2 * time.Second)); removed != 0 {
		t.Fatalf("expected 0 expired entries before cyber TTL, got %d", removed)
	}
	if removed := mgr.EvictExpired(now.Add(10 * time.Second)); removed != 1 {
		t.Fatalf("expected cyber to be evicted after TTL (1), got %d", removed)
	}

	// 6. Stale entry is deleted when refresh fails.
	if _, err := mgr.GetExternal("cyber"); err != nil {
		t.Fatalf("warm cyber: %v", err)
	}
	if err := os.Remove(manifestPath); err != nil {
		t.Fatal(err)
	}
	now = now.Add(10 * time.Second)
	if _, err := mgr.GetExternal("cyber"); err == nil {
		t.Fatalf("expected error after theme.json removed and TTL expired")
	}
	mgr.mu.RLock()
	_, stillCached := mgr.cache["cyber"]
	mgr.mu.RUnlock()
	if stillCached {
		t.Fatalf("expected stale entry to be deleted on refresh failure")
	}

	// 7. InvalidateAll clears cache and rootReal.
	mgr.InvalidateAll()
	mgr.mu.RLock()
	cacheLen := len(mgr.cache)
	rootReal := mgr.rootReal
	mgr.mu.RUnlock()
	if cacheLen != 0 || rootReal != "" {
		t.Fatalf("expected empty cache and rootReal after InvalidateAll, got len=%d rootReal=%q", cacheLen, rootReal)
	}
}

func TestManagerCacheConcurrentRaceAndTraversal(t *testing.T) {
	tmp := t.TempDir()
	themesDir := filepath.Join(tmp, "themes")
	themeDir := filepath.Join(themesDir, "neon")
	if err := os.MkdirAll(filepath.Join(themeDir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(themeDir, "theme.json"), []byte(`{"id":"neon","name":"Neon"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(themeDir, "index.html"), []byte("<h1>Neon</h1>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(themeDir, "assets", "app.js"), []byte("console.log(1)"), 0o644); err != nil {
		t.Fatal(err)
	}
	secret := filepath.Join(tmp, "secret.txt")
	if err := os.WriteFile(secret, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	_ = os.Symlink(secret, filepath.Join(themeDir, "escape.txt"))

	mgr := NewManager(themesDir)

	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := 0; j < 50; j++ {
				if _, err := mgr.GetExternal("neon"); err != nil {
					t.Errorf("GetExternal failed: %v", err)
					return
				}
				if _, err := mgr.ResolveAsset("neon", "assets/app.js"); err != nil {
					t.Errorf("ResolveAsset failed: %v", err)
					return
				}
				if _, err := mgr.ResolveAsset("neon", "../secret.txt"); err == nil {
					t.Errorf("expected traversal to be rejected")
					return
				}
				if _, err := mgr.ResolveAsset("neon", "escape.txt"); err == nil {
					t.Errorf("expected symlink escape to be rejected")
					return
				}
				if id%4 == 0 && j%10 == 0 {
					mgr.Invalidate("neon")
				}
				if id%4 == 1 && j%15 == 0 {
					mgr.EvictExpired(time.Now())
				}
			}
		}(i)
	}
	wg.Wait()
}

func BenchmarkResolveAssetCachedVsUncached(b *testing.B) {
	tmp := b.TempDir()
	themesDir := filepath.Join(tmp, "themes")
	themeDir := filepath.Join(themesDir, "bench-theme")
	if err := os.MkdirAll(filepath.Join(themeDir, "assets"), 0o755); err != nil {
		b.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(themeDir, "theme.json"), []byte(`{"id":"bench-theme","name":"Bench"}`), 0o644); err != nil {
		b.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(themeDir, "index.html"), []byte("<h1>Bench</h1>"), 0o644); err != nil {
		b.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(themeDir, "assets", "app.css"), []byte("body{color:red}"), 0o644); err != nil {
		b.Fatal(err)
	}

	b.Run("uncached", func(b *testing.B) {
		mgr := NewManager(themesDir)
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			mgr.InvalidateAll()
			if _, err := mgr.ResolveAsset("bench-theme", "assets/app.css"); err != nil {
				b.Fatalf("ResolveAsset: %v", err)
			}
		}
	})

	b.Run("cached", func(b *testing.B) {
		mgr := NewManager(themesDir)
		mgr.ttl = time.Hour
		if _, err := mgr.ResolveAsset("bench-theme", "assets/app.css"); err != nil {
			b.Fatalf("warm ResolveAsset: %v", err)
		}
		b.ReportAllocs()
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			if _, err := mgr.ResolveAsset("bench-theme", "assets/app.css"); err != nil {
				b.Fatalf("ResolveAsset: %v", err)
			}
		}
	})
}
