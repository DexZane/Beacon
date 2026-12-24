package collector

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"beacon/internal/protocol"
)

const (
	DefaultExtInterval      = 10 * time.Second
	DefaultExtScriptTimeout = 5 * time.Second
	DefaultExtMaxBytes      = 64 * 1024
	defaultExtScriptWorkers = 4
	maxExtKeyLen            = 64
	maxExtMetrics           = 256
	maxExtStderrBytes       = 4096
)

// ExtCollector scans a directory of JSON textfiles and executable scripts
// to collect custom extension metrics for LiveSnapshot.Ext.
type ExtCollector struct {
	dir           string
	minInterval   time.Duration
	scriptTimeout time.Duration
	maxBytes      int64
	maxWorkers    int
	nowFn         func() time.Time
	logf          func(format string, args ...any)

	runMu   sync.Mutex
	mu      sync.Mutex
	lastRun time.Time
	cached  map[string]protocol.ExtMetric
}

// NewExtCollector creates an ExtCollector for dir with the given minimum scan interval.
// If minInterval <= 0, DefaultExtInterval (10s) is used.
func NewExtCollector(dir string, minInterval time.Duration) *ExtCollector {
	if minInterval <= 0 {
		minInterval = DefaultExtInterval
	}
	return &ExtCollector{
		dir:           strings.TrimSpace(dir),
		minInterval:   minInterval,
		scriptTimeout: DefaultExtScriptTimeout,
		maxBytes:      DefaultExtMaxBytes,
		maxWorkers:    defaultExtScriptWorkers,
		nowFn:         time.Now,
		logf:          log.Printf,
	}
}

// Interval returns the configured minimum refresh interval.
func (e *ExtCollector) Interval() time.Duration {
	if e == nil || e.minInterval <= 0 {
		return DefaultExtInterval
	}
	return e.minInterval
}

// Cached returns a defensive clone of the last cached custom metrics map without blocking on I/O or subprocesses.
func (e *ExtCollector) Cached() map[string]protocol.ExtMetric {
	if e == nil || e.dir == "" {
		return nil
	}
	e.mu.Lock()
	out := cloneExtMap(e.cached)
	e.mu.Unlock()
	return out
}

// Refresh performs a single-flight directory scan and updates the cache,
// retaining the last known valid cache on transient failure or cancellation.
func (e *ExtCollector) Refresh(ctx context.Context) {
	if e == nil || e.dir == "" {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return
	}

	e.runMu.Lock()
	defer e.runMu.Unlock()

	if ctx.Err() != nil {
		return
	}
	merged, ok := e.scan(ctx)
	if ctx.Err() != nil {
		return
	}

	e.mu.Lock()
	if ok {
		e.cached = merged
	}
	e.lastRun = e.nowFn()
	e.mu.Unlock()
}

// Collect returns the latest custom metrics map, honoring minInterval between scans.
// Returns nil when no custom metrics are available.
func (e *ExtCollector) Collect(ctx context.Context) map[string]protocol.ExtMetric {
	if e == nil || e.dir == "" {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}

	now := e.nowFn()
	e.mu.Lock()
	if !e.lastRun.IsZero() && e.minInterval > 0 && now.Sub(e.lastRun) < e.minInterval {
		out := cloneExtMap(e.cached)
		e.mu.Unlock()
		return out
	}
	e.mu.Unlock()

	e.runMu.Lock()
	defer e.runMu.Unlock()

	// Re-check after acquiring runMu in case another goroutine just refreshed.
	now = e.nowFn()
	e.mu.Lock()
	if !e.lastRun.IsZero() && e.minInterval > 0 && now.Sub(e.lastRun) < e.minInterval {
		out := cloneExtMap(e.cached)
		e.mu.Unlock()
		return out
	}
	e.mu.Unlock()

	merged, ok := e.scan(ctx)

	e.mu.Lock()
	if ok {
		e.cached = merged
	}
	if ctx.Err() == nil {
		e.lastRun = e.nowFn()
	}
	out := cloneExtMap(e.cached)
	e.mu.Unlock()

	return out
}

type extScanTask struct {
	name     string
	fullPath string
	isJSON   bool
	metrics  map[string]protocol.ExtMetric
	err      error
}

func (e *ExtCollector) scan(ctx context.Context) (map[string]protocol.ExtMetric, bool) {
	entries, err := os.ReadDir(e.dir)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			e.warn("ext collector: read dir %s failed: %v", e.dir, err)
			return nil, false
		}
		return nil, true
	}

	tasks := make([]extScanTask, 0, len(entries))
	scriptIndices := make([]int, 0, len(entries))

	for _, entry := range entries {
		if ctx.Err() != nil {
			return nil, false
		}
		name := entry.Name()
		if name == "" || strings.HasPrefix(name, ".") {
			continue
		}

		fullPath := filepath.Join(e.dir, name)
		info, err := os.Lstat(fullPath)
		if err != nil || info.IsDir() || info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			continue
		}

		ext := strings.ToLower(filepath.Ext(name))
		switch ext {
		case ".json":
			metrics, err := e.readJSONFile(fullPath)
			tasks = append(tasks, extScanTask{
				name:     name,
				fullPath: fullPath,
				isJSON:   true,
				metrics:  metrics,
				err:      err,
			})
		case ".md", ".txt", ".disabled":
			continue
		default:
			if !isExecutableFile(name, info) {
				continue
			}
			if err := verifyExtScriptSecurity(fullPath); err != nil {
				e.warn("ext collector: script %s rejected by security check: %v", name, err)
				continue
			}
			scriptIndices = append(scriptIndices, len(tasks))
			tasks = append(tasks, extScanTask{
				name:     name,
				fullPath: fullPath,
			})
		}
	}

	if len(scriptIndices) > 0 {
		workers := e.maxWorkers
		if workers <= 0 {
			workers = defaultExtScriptWorkers
		}
		if workers > len(scriptIndices) {
			workers = len(scriptIndices)
		}

		jobs := make(chan int, len(scriptIndices))
		for _, idx := range scriptIndices {
			jobs <- idx
		}
		close(jobs)

		var wg sync.WaitGroup
		wg.Add(workers)
		for i := 0; i < workers; i++ {
			go func() {
				defer wg.Done()
				for idx := range jobs {
					if ctx.Err() != nil {
						return
					}
					t := &tasks[idx]
					t.metrics, t.err = e.runScript(ctx, t.fullPath, t.name)
				}
			}()
		}
		wg.Wait()
	}

	if ctx.Err() != nil {
		return nil, false
	}

	merged := make(map[string]protocol.ExtMetric)
	hadError := false
	for _, t := range tasks {
		if t.err != nil {
			hadError = true
			if t.isJSON {
				e.warn("ext collector: json file %s skipped: %v", t.name, t.err)
			} else {
				e.warn("ext collector: script %s failed: %v", t.name, t.err)
			}
			continue
		}
		mergeExtMetrics(merged, t.metrics)
	}

	if len(merged) == 0 {
		if hadError {
			return nil, false
		}
		return nil, true
	}
	return merged, true
}

func (e *ExtCollector) readJSONFile(path string) (map[string]protocol.ExtMetric, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	raw, err := io.ReadAll(io.LimitReader(f, e.maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > e.maxBytes {
		return nil, errors.New("file exceeds 64KB limit")
	}
	return parseExtMetricsJSON(raw)
}

func (e *ExtCollector) runScript(ctx context.Context, fullPath, name string) (map[string]protocol.ExtMetric, error) {
	timeout := e.scriptTimeout
	if timeout <= 0 {
		timeout = DefaultExtScriptTimeout
	}
	scriptCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	cmd := exec.CommandContext(scriptCtx, fullPath)
	cmd.Dir = e.dir
	configureExtScriptCmd(cmd)

	stdout := &limitedBuffer{limit: e.maxBytes}
	stderr := &limitedBuffer{limit: maxExtStderrBytes}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	err := cmd.Run()
	if errors.Is(scriptCtx.Err(), context.DeadlineExceeded) {
		return nil, errors.New("script timed out")
	}
	if err != nil {
		errText := strings.TrimSpace(stderr.String())
		if errText != "" {
			return nil, errors.New(err.Error() + ": " + errText)
		}
		return nil, err
	}
	if stdout.overflowed {
		return nil, errors.New("script stdout exceeds 64KB limit")
	}
	return parseExtMetricsJSON(stdout.Bytes())
}

func (e *ExtCollector) warn(format string, args ...any) {
	if e.logf != nil {
		e.logf(format, args...)
	}
}

type rawExtMetric struct {
	Value *float64 `json:"value"`
	Unit  string   `json:"unit"`
	Label string   `json:"label"`
	Group string   `json:"group"`
}

func parseExtMetricsJSON(raw []byte) (map[string]protocol.ExtMetric, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return nil, nil
	}

	var rawMap map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &rawMap); err != nil {
		return nil, err
	}
	if len(rawMap) == 0 {
		return nil, nil
	}

	keys := make([]string, 0, len(rawMap))
	for k := range rawMap {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	out := make(map[string]protocol.ExtMetric, len(keys))
	for _, k := range keys {
		safeKey := SanitizeExtKey(k)
		if safeKey == "" {
			continue
		}
		valRaw := bytes.TrimSpace(rawMap[k])
		if len(valRaw) == 0 {
			continue
		}

		var num float64
		if err := json.Unmarshal(valRaw, &num); err == nil {
			if !math.IsNaN(num) && !math.IsInf(num, 0) {
				out[safeKey] = protocol.ExtMetric{Value: num}
			}
			continue
		}

		var rm rawExtMetric
		if err := json.Unmarshal(valRaw, &rm); err == nil && rm.Value != nil {
			if !math.IsNaN(*rm.Value) && !math.IsInf(*rm.Value, 0) {
				out[safeKey] = protocol.ExtMetric{
					Value: *rm.Value,
					Unit:  truncateRunes(strings.TrimSpace(rm.Unit), 32),
					Label: truncateRunes(strings.TrimSpace(rm.Label), 64),
					Group: truncateRunes(strings.TrimSpace(rm.Group), 64),
				}
			}
		}
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// SanitizeExtKey coerces an arbitrary metric key into the safe character set
// [a-zA-Z0-9_.-] (max 64 bytes). Keys without any alphanumeric character are rejected.
func SanitizeExtKey(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	var b strings.Builder
	b.Grow(len(s))
	hasAlphaNum := false
	for _, r := range s {
		if b.Len() >= maxExtKeyLen {
			break
		}
		switch {
		case (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9'):
			b.WriteRune(r)
			hasAlphaNum = true
		case r == '_' || r == '.' || r == '-':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	if !hasAlphaNum {
		return ""
	}
	return b.String()
}

func mergeExtMetrics(dst, src map[string]protocol.ExtMetric) {
	if len(src) == 0 {
		return
	}
	keys := make([]string, 0, len(src))
	for k := range src {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if _, exists := dst[k]; !exists && len(dst) >= maxExtMetrics {
			continue
		}
		dst[k] = src[k]
	}
}

func cloneExtMap(src map[string]protocol.ExtMetric) map[string]protocol.ExtMetric {
	if len(src) == 0 {
		return nil
	}
	dst := make(map[string]protocol.ExtMetric, len(src))
	for k, v := range src {
		dst[k] = v
	}
	return dst
}

func isExecutableFile(name string, info os.FileInfo) bool {
	if runtime.GOOS == "windows" {
		switch strings.ToLower(filepath.Ext(name)) {
		case ".exe", ".bat", ".cmd", ".com":
			return true
		default:
			return false
		}
	}
	return info.Mode().Perm()&0o111 != 0
}

func truncateRunes(s string, maxLen int) string {
	if maxLen <= 0 || len(s) <= maxLen {
		return s
	}
	n := 0
	for i := range s {
		if n == maxLen {
			return s[:i]
		}
		n++
	}
	return s
}

type limitedBuffer struct {
	buf        bytes.Buffer
	limit      int64
	overflowed bool
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	if l.limit <= 0 {
		return len(p), nil
	}
	remain := l.limit - int64(l.buf.Len())
	if remain <= 0 {
		l.overflowed = true
		return len(p), nil
	}
	if int64(len(p)) > remain {
		l.buf.Write(p[:remain])
		l.overflowed = true
		return len(p), nil
	}
	l.buf.Write(p)
	return len(p), nil
}

func (l *limitedBuffer) Bytes() []byte {
	return l.buf.Bytes()
}

func (l *limitedBuffer) String() string {
	return l.buf.String()
}
