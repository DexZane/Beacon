package collector

import (
	"context"
	"net"
	"net/http"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"github.com/shirou/gopsutil/v4/disk"
	gnet "github.com/shirou/gopsutil/v4/net"

	"beacon/internal/protocol"
)

func TestCollectorStaticAndSnapshot(t *testing.T) {
	c := New()
	spec := c.Static()
	if spec.CPUCores < 1 {
		t.Fatalf("expected CPUCores >= 1, got %d", spec.CPUCores)
	}
	if spec.MemTotal <= 0 {
		t.Fatalf("expected MemTotal > 0, got %d", spec.MemTotal)
	}
	if spec.DiskTotal <= 0 {
		t.Fatalf("expected DiskTotal > 0, got %d", spec.DiskTotal)
	}

	snap := c.Snapshot()
	if snap.TS <= 0 {
		t.Fatalf("expected valid timestamp, got %d", snap.TS)
	}
	if snap.CPU < 0 || snap.CPU > 100 {
		t.Fatalf("expected CPU in [0,100], got %v", snap.CPU)
	}
	if snap.RAMUsed <= 0 {
		t.Fatalf("expected real RAMUsed > 0, got %d", snap.RAMUsed)
	}
}

func TestCollectorPerNICBreakdownAndRates(t *testing.T) {
	now := time.Unix(1700000000, 0)
	step := 0
	samples := [][]gnet.IOCountersStat{
		{
			{Name: "lo", BytesRecv: 5000, BytesSent: 5000},
			{Name: "eth1", BytesRecv: 1000, BytesSent: 2000},
			{Name: "eth0", BytesRecv: 10000, BytesSent: 20000},
		},
		{
			{Name: "lo", BytesRecv: 9000, BytesSent: 9000},
			{Name: "eth1", BytesRecv: 3000, BytesSent: 6000},
			{Name: "eth0", BytesRecv: 14000, BytesSent: 28000},
		},
	}

	c := &Collector{
		rootPath: "/",
		cores:    2,
		lastNICs: make(map[string]nicCounter),
		nowFn:    func() time.Time { return now },
		readNICs: func() ([]gnet.IOCountersStat, error) {
			return samples[step], nil
		},
		readAllNIC: func() ([]gnet.IOCountersStat, error) { return nil, nil },
	}
	c.primeNICs()

	step = 1
	now = now.Add(2 * time.Second)
	inBps, outBps, totalIn, totalOut, nics := c.snapshotNICs(now)

	if totalIn != 17000 || totalOut != 34000 {
		t.Fatalf("aggregate totals = (%d, %d), want (17000, 34000)", totalIn, totalOut)
	}
	if inBps != 3000 || outBps != 6000 {
		t.Fatalf("aggregate bps = (%d, %d), want (3000, 6000)", inBps, outBps)
	}
	if len(nics) != 2 {
		t.Fatalf("len(nics) = %d, want 2 (lo excluded)", len(nics))
	}
	if nics[0].Name != "eth0" || nics[0].RxBps != 2000 || nics[0].TxBps != 4000 || nics[0].TotalRx != 14000 || nics[0].TotalTx != 28000 {
		t.Fatalf("unexpected eth0 stat: %+v", nics[0])
	}
	if nics[1].Name != "eth1" || nics[1].RxBps != 1000 || nics[1].TxBps != 2000 || nics[1].TotalRx != 3000 || nics[1].TotalTx != 6000 {
		t.Fatalf("unexpected eth1 stat: %+v", nics[1])
	}
}

func TestCollectorNICIncludeExclude(t *testing.T) {
	counters := []gnet.IOCountersStat{
		{Name: "lo", BytesRecv: 100, BytesSent: 100},
		{Name: "eth0", BytesRecv: 1000, BytesSent: 2000},
		{Name: "ens3", BytesRecv: 3000, BytesSent: 4000},
		{Name: "docker0", BytesRecv: 5000, BytesSent: 6000},
		{Name: "veth123", BytesRecv: 7000, BytesSent: 8000},
	}

	c := &Collector{
		nicInclude: normalizePatterns([]string{"eth*", "ens*", "docker*"}),
		nicExclude: normalizePatterns([]string{"docker*"}),
		lastNICs:   make(map[string]nicCounter),
		nowFn:      time.Now,
		readNICs:   func() ([]gnet.IOCountersStat, error) { return counters, nil },
		readAllNIC: func() ([]gnet.IOCountersStat, error) { return nil, nil },
	}

	_, _, totalIn, totalOut, nics := c.snapshotNICs(time.Now())
	if totalIn != 4000 || totalOut != 6000 {
		t.Fatalf("filtered totals = (%d, %d), want (4000, 6000)", totalIn, totalOut)
	}
	if len(nics) != 2 || nics[0].Name != "ens3" || nics[1].Name != "eth0" {
		t.Fatalf("unexpected filtered nics: %+v", nics)
	}
}

func TestCollectorPerDiskBreakdownAndExclude(t *testing.T) {
	parts := []disk.PartitionStat{
		{Device: "/dev/nvme0n1p1", Mountpoint: "/", Fstype: "ext4"},
		{Device: "/dev/nvme0n1p2", Mountpoint: "/data", Fstype: "xfs"},
		{Device: "/dev/nvme0n1p3", Mountpoint: "/boot", Fstype: "ext4"},
		{Device: "/dev/loop0", Mountpoint: "/snap/core/123", Fstype: "ext4"},
		{Device: "tmpfs", Mountpoint: "/tmp", Fstype: "tmpfs"},
		{Device: "proc", Mountpoint: "/proc", Fstype: "proc"},
		{Device: "/dev/nvme0n1p2", Mountpoint: "/data", Fstype: "xfs"}, // duplicate mount
	}
	usages := map[string]*disk.UsageStat{
		"/":              {Total: 1000, Used: 400, UsedPercent: 40.04},
		"/data":          {Total: 2000, Used: 1500, UsedPercent: 75.0},
		"/boot":          {Total: 500, Used: 100, UsedPercent: 20.0},
		"/snap/core/123": {Total: 500, Used: 500, UsedPercent: 100.0},
	}

	c := &Collector{
		rootPath:    "/",
		diskExclude: normalizePatterns([]string{"/boot", "/snap*"}),
		readPartitions: func() ([]disk.PartitionStat, error) {
			return parts, nil
		},
		readDiskUsage: func(p string) (*disk.UsageStat, error) {
			return usages[p], nil
		},
	}

	disks := c.snapshotDisks()
	if len(disks) != 2 {
		t.Fatalf("len(disks) = %d, want 2: %+v", len(disks), disks)
	}
	if disks[0].Mount != "/" || disks[0].FS != "ext4" || disks[0].Total != 1000 || disks[0].Used != 400 || disks[0].Pct != 40.0 {
		t.Fatalf("unexpected root disk: %+v", disks[0])
	}
	if disks[1].Mount != "/data" || disks[1].FS != "xfs" || disks[1].Total != 2000 || disks[1].Used != 1500 || disks[1].Pct != 75.0 {
		t.Fatalf("unexpected /data disk: %+v", disks[1])
	}
}

func TestCollectorExcludesVirtualNICsByDefault(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	readFn := func() ([]gnet.IOCountersStat, error) {
		return []gnet.IOCountersStat{
			{Name: "eth0", BytesRecv: 1000, BytesSent: 2000},
			{Name: "docker0", BytesRecv: 9000, BytesSent: 9000},
			{Name: "veth1a2b3c", BytesRecv: 9000, BytesSent: 9000},
			{Name: "br-abc123", BytesRecv: 5000, BytesSent: 5000},
			{Name: "tailscale0", BytesRecv: 3000, BytesSent: 3000},
			{Name: "wg0", BytesRecv: 3000, BytesSent: 3000},
			{Name: "tun0", BytesRecv: 3000, BytesSent: 3000},
		}, nil
	}

	c := &Collector{
		lastNICs: make(map[string]nicCounter),
		nowFn:    func() time.Time { return now },
		readNICs: readFn,
	}

	_, _, totalIn, totalOut, nics := c.snapshotNICs(now)
	if totalIn != 1000 || totalOut != 2000 {
		t.Fatalf("virtual NICs should be excluded by default: got in=%d out=%d, want 1000/2000", totalIn, totalOut)
	}
	if len(nics) != 1 || nics[0].Name != "eth0" {
		t.Fatalf("unexpected NetNICs: %+v", nics)
	}

	// Explicit -nic-include still overrides virtual NIC exclusion.
	cExplicit := &Collector{
		nicInclude: normalizePatterns([]string{"eth0", "wg0"}),
		lastNICs:   make(map[string]nicCounter),
		nowFn:      func() time.Time { return now },
		readNICs:   readFn,
	}
	_, _, expIn, expOut, _ := cExplicit.snapshotNICs(now)
	if expIn != 4000 || expOut != 5000 {
		t.Fatalf("explicit nic-include failed: got in=%d out=%d, want 4000/5000", expIn, expOut)
	}
}

func TestCollectorAsyncSnapshotNonBlockingWithSlowSubcollectors(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX script + unix socket test skipped on windows")
	}

	origResolve := resolveServiceManagerFn
	origRun := runServiceCmdFn
	t.Cleanup(func() {
		resolveServiceManagerFn = origResolve
		runServiceCmdFn = origRun
	})

	// 1. 3 slow custom scripts (400ms each)
	dir := t.TempDir()
	writeTestFile(t, filepath.Join(dir, "01-a.sh"), "#!/bin/sh\nsleep 0.4\necho '{\"ext_a\": 11, \"gpu.count\": 99, \"service.svc1\": 99}'\n", 0o755)
	writeTestFile(t, filepath.Join(dir, "02-b.sh"), "#!/bin/sh\nsleep 0.4\necho '{\"ext_b\": 22}'\n", 0o755)
	writeTestFile(t, filepath.Join(dir, "03-c.sh"), "#!/bin/sh\nsleep 0.4\necho '{\"ext_c\": 33}'\n", 0o755)

	// 2. Slow mock Docker unix socket (250ms delay)
	sockPath := filepath.Join(t.TempDir(), "docker.sock")
	ln, err := net.Listen("unix", sockPath)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			select {
			case <-r.Context().Done():
				return
			case <-time.After(250 * time.Millisecond):
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[{"Names":["/api"],"State":"running"},{"Names":["/cache"],"State":"exited"}]`))
		}),
	}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() {
		closeDockerHTTPClientIdle(sockPath)
		_ = srv.Close()
	})

	// 3. Slow mock systemctl (150ms delay for 5 services)
	resolveServiceManagerFn = func() (string, string) {
		return "systemd", "/usr/bin/systemctl"
	}
	runServiceCmdFn = func(ctx context.Context, _ string, _ ...string) ([]byte, error) {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(150 * time.Millisecond):
		}
		return []byte("active\nactive\ninactive\nactive\nactive\n"), nil
	}

	c := NewWithOptions(Options{
		CollectorsDir:      dir,
		CollectorsInterval: 10 * time.Second,
		GPUMode:            "on",
		GPUInterval:        5 * time.Second,
		Native: NativeOptions{
			EnableDocker: true,
			DockerSocket: sockPath,
			Services:     []string{"svc1", "svc2", "svc3", "svc4", "svc5"},
		},
	})
	c.extCollector.logf = nil
	// 4. Slow mock nvidia-smi (300ms per query x 2 queries = 600ms)
	c.gpuCollector.lookPathFn = func(string) (string, error) { return "/usr/bin/nvidia-smi", nil }
	c.gpuCollector.runCmdFn = func(ctx context.Context, _ string, args ...string) ([]byte, error) {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(300 * time.Millisecond):
		}
		if len(args) > 0 && args[0] == "--query-gpu=index,name,uuid,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,power.limit" {
			return []byte("0, NVIDIA RTX 4090, GPU-1111, 61, 75, 12288, 24576, 300.0, 450.0\n"), nil
		}
		return []byte("GPU-1111, 4242, /usr/bin/python3, 8192\n"), nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// Prime disk and netconns caches before measuring SnapshotContext latency.
	_, _ = c.snapshotDisksCached(time.Now())
	_ = c.snapshotNetConnsCached(time.Now())

	c.Start(ctx)
	defer c.Close()

	// Immediately while all slow collectors are running, SnapshotContext must return in <50ms.
	for i := 0; i < 3; i++ {
		start := time.Now()
		_ = c.SnapshotContext(ctx)
		if elapsed := time.Since(start); elapsed >= 50*time.Millisecond {
			t.Fatalf("call %d: SnapshotContext stalled for %v (want <50ms)", i, elapsed)
		}
	}

	// Wait for async warmup passes to populate all three sub-collectors.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		snap := c.SnapshotContext(ctx)
		if snap.Ext["ext_a"].Value == 11 &&
			snap.Ext["docker.containers_total"].Value == 2 &&
			len(snap.GPUs) == 1 {
			// Verify merge precedence:
			// extCollector ("ext_a", "gpu.count"=99) -> nativeExt overwrites ("service.svc1"=1) -> gpuExt fills missing only ("gpu.count" stays 99, "gpu.max_temp"=61)
			if snap.Ext["service.svc1"].Value != 1 {
				t.Fatalf("expected nativeExt to override extCollector for service.svc1, got %+v", snap.Ext["service.svc1"])
			}
			if snap.Ext["gpu.count"].Value != 99 {
				t.Fatalf("expected gpuExt not to overwrite existing gpu.count=99, got %+v", snap.Ext["gpu.count"])
			}
			if snap.Ext["gpu.max_temp"].Value != 61 {
				t.Fatalf("expected gpu.max_temp=61, got %+v", snap.Ext["gpu.max_temp"])
			}
			// Verify defensive cloning: mutating returned map/slice must not corrupt cache.
			snap.Ext["ext_a"] = snap.Ext["ext_b"]
			delete(snap.Ext, "ext_a")
			snap.GPUs[0].TempC = 999

			start := time.Now()
			snap2 := c.SnapshotContext(ctx)
			if elapsed := time.Since(start); elapsed >= 50*time.Millisecond {
				t.Fatalf("warmed SnapshotContext stalled for %v (want <50ms)", elapsed)
			}
			if snap2.Ext["ext_a"].Value != 11 || snap2.GPUs[0].TempC != 61 {
				t.Fatalf("cache was mutated by caller: ext_a=%+v gpu=%+v", snap2.Ext["ext_a"], snap2.GPUs[0])
			}
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for background warmup to populate all sub-collectors")
}

func TestCollectorCloseStopsBackgroundGoroutinesCleanly(t *testing.T) {
	// Let any prior test goroutines settle before recording baseline.
	runtime.GC()
	time.Sleep(20 * time.Millisecond)
	before := runtime.NumGoroutine()

	dir := t.TempDir()
	c := NewWithOptions(Options{
		CollectorsDir:      dir,
		CollectorsInterval: 50 * time.Millisecond,
		GPUMode:            "on",
		GPUInterval:        50 * time.Millisecond,
		Native: NativeOptions{
			Services: []string{"nginx"},
		},
	})
	c.nativeInterval = 50 * time.Millisecond

	var started atomic.Int32
	c.collectNativeExt = func(ctx context.Context, _ NativeOptions) map[string]protocol.ExtMetric {
		started.Add(1)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(10 * time.Second):
			return nil
		}
	}
	c.gpuCollector.lookPathFn = func(string) (string, error) { return "/usr/bin/nvidia-smi", nil }
	c.gpuCollector.runCmdFn = func(ctx context.Context, _ string, _ ...string) ([]byte, error) {
		started.Add(1)
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(10 * time.Second):
			return nil, nil
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	c.Start(ctx)
	// Calling Start twice must be idempotent.
	c.Start(ctx)

	deadline := time.Now().Add(time.Second)
	for started.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if started.Load() < 2 {
		t.Fatalf("expected background refresh loops to start, started=%d", started.Load())
	}

	cancel()
	closeStart := time.Now()
	c.Close()
	if elapsed := time.Since(closeStart); elapsed > 500*time.Millisecond {
		t.Fatalf("Close() took too long after context cancel: %v", elapsed)
	}
	// Calling Close twice must be safe.
	c.Close()

	// Wait briefly for runtime to reap exited goroutines.
	leakDeadline := time.Now().Add(time.Second)
	for time.Now().Before(leakDeadline) {
		runtime.GC()
		if runtime.NumGoroutine() <= before {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	after := runtime.NumGoroutine()
	t.Fatalf("goroutine leak detected: before=%d after=%d", before, after)
}

func TestCollectorAsyncDiskAndNetConnsNonBlocking(t *testing.T) {
	hungRelease := make(chan struct{})
	t.Cleanup(func() {
		close(hungRelease)
	})

	c := NewWithOptions(Options{})
	c.rootPath = "/"
	c.diskInterval = 40 * time.Millisecond
	c.netConnsInterval = 40 * time.Millisecond
	c.diskUsageTimeout = 80 * time.Millisecond

	var diskCalls, netConnCalls atomic.Int32
	c.readPartitions = func() ([]disk.PartitionStat, error) {
		return []disk.PartitionStat{
			{Device: "/dev/sda1", Mountpoint: "/", Fstype: "ext4"},
			{Device: "nfs:/export/slow", Mountpoint: "/mnt/slow-nfs", Fstype: "nfs4"},
			{Device: "/dev/sdb1", Mountpoint: "/data", Fstype: "xfs"},
		}, nil
	}
	c.readDiskUsage = func(mount string) (*disk.UsageStat, error) {
		diskCalls.Add(1)
		switch mount {
		case "/mnt/slow-nfs":
			// Simulate a hung NFS mount that stays blocked past diskUsageTimeout.
			<-hungRelease
			return &disk.UsageStat{Total: 1000, Used: 500, UsedPercent: 50}, nil
		case "/":
			return &disk.UsageStat{Total: 10000, Used: 4000, UsedPercent: 40}, nil
		case "/data":
			return &disk.UsageStat{Total: 20000, Used: 5000, UsedPercent: 25}, nil
		default:
			return nil, nil
		}
	}
	c.collectNetConns = func(ctx context.Context) *protocol.NetConnStat {
		netConnCalls.Add(1)
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(250 * time.Millisecond):
		}
		return &protocol.NetConnStat{
			TCPEstablished: 42,
			TCPTotal:       50,
			UDPActive:      7,
			UDPTotal:       7,
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	c.Start(ctx)
	defer c.Close()

	// Immediately while slow disk mount and slow netconn scan are running,
	// SnapshotContext must return in <50ms without blocking.
	for i := 0; i < 3; i++ {
		start := time.Now()
		_ = c.SnapshotContext(ctx)
		if elapsed := time.Since(start); elapsed >= 50*time.Millisecond {
			t.Fatalf("call %d: SnapshotContext stalled for %v (want <50ms)", i, elapsed)
		}
	}

	// Wait for background warmup loops to populate healthy disks (skipping hung mount) and netconns.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		snap := c.SnapshotContext(ctx)
		if snap.DiskUsed == 4000 && len(snap.Disks) == 2 && snap.TCPConns == 42 && snap.UDPConns == 7 {
			// Verify healthy mounts were collected despite /mnt/slow-nfs hanging.
			if snap.Disks[0].Mount != "/" || snap.Disks[1].Mount != "/data" {
				t.Fatalf("unexpected disks: %+v", snap.Disks)
			}
			// Verify defensive cloning of disks and NetConns.
			snap.Disks[0].Used = 999999
			snap.NetConns.TCPEstablished = 999999

			start := time.Now()
			snap2 := c.SnapshotContext(ctx)
			if elapsed := time.Since(start); elapsed >= 50*time.Millisecond {
				t.Fatalf("warmed SnapshotContext stalled for %v (want <50ms)", elapsed)
			}
			if snap2.Disks[0].Used != 4000 || snap2.NetConns.TCPEstablished != 42 {
				t.Fatalf("cache mutated by caller: disk=%+v conns=%+v", snap2.Disks[0], snap2.NetConns)
			}

			// Verify Close() returns promptly even while /mnt/slow-nfs is still blocked.
			cancel()
			closeStart := time.Now()
			c.Close()
			if elapsed := time.Since(closeStart); elapsed > 500*time.Millisecond {
				t.Fatalf("Close() stalled for %v while slow mount hung", elapsed)
			}
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for background disk/netconns warmup (diskCalls=%d netConnCalls=%d)", diskCalls.Load(), netConnCalls.Load())
}
