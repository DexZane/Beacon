package collector

import (
	"context"
	"math"
	"os"
	"path"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/shirou/gopsutil/v4/mem"
	gnet "github.com/shirou/gopsutil/v4/net"

	"beacon/internal/protocol"
)

type StaticSpec struct {
	OS        string
	Arch      string
	CPUCores  int
	MemTotal  int64
	DiskTotal int64
}

// Options configures NIC/disk filtering and custom extension collectors for the host collector.
type Options struct {
	NICInclude         []string
	NICExclude         []string
	DiskExclude        []string
	CollectorsDir      string
	CollectorsInterval time.Duration
	Native             NativeOptions
	GPUMode            string
	GPUInterval        time.Duration
}

type nicCounter struct {
	inBytes  uint64
	outBytes uint64
}

const (
	diskCacheTTL            = 15 * time.Second
	nativeCacheTTL          = 10 * time.Second
	netConnsCacheTTL        = 2 * time.Second
	defaultDiskUsageTimeout = 2 * time.Second
)

type Collector struct {
	mu           sync.Mutex
	rootPath     string
	cores        int
	nicInclude   []string
	nicExclude   []string
	diskExclude  []string
	extCollector *ExtCollector
	gpuCollector *GPUCollector
	nativeOpts   NativeOptions

	lastNetIn  uint64
	lastNetOut uint64
	lastNICs   map[string]nicCounter
	lastNetAt  time.Time
	primedNet  bool

	diskRunMu    sync.Mutex
	diskMu       sync.Mutex
	lastDiskAt   time.Time
	cachedDisks  []protocol.DiskStat
	cachedRoot   int64
	hungMountsMu sync.Mutex
	hungMounts   map[string]struct{}
	nativeRunMu  sync.Mutex
	nativeMu     sync.Mutex
	lastNativeAt time.Time
	cachedNative map[string]protocol.ExtMetric
	connsRunMu   sync.Mutex
	connsMu      sync.Mutex
	lastConnsAt  time.Time
	cachedNetConns *protocol.NetConnStat

	// Background stale-while-revalidate refresh lifecycle (active after Start(ctx)).
	bgMu             sync.Mutex
	bgStarted        bool
	bgActive         atomic.Bool
	bgCtx            context.Context
	bgCancel         context.CancelFunc
	bgWg             sync.WaitGroup
	nativeInterval   time.Duration
	diskInterval     time.Duration
	netConnsInterval time.Duration
	diskUsageTimeout time.Duration

	// Injectable hooks for deterministic unit tests.
	nowFn            func() time.Time
	readNICs         func() ([]gnet.IOCountersStat, error)
	readAllNIC       func() ([]gnet.IOCountersStat, error)
	readPartitions   func() ([]disk.PartitionStat, error)
	readDiskUsage    func(path string) (*disk.UsageStat, error)
	collectNativeExt func(ctx context.Context, opts NativeOptions) map[string]protocol.ExtMetric
	collectNetConns  func(ctx context.Context) *protocol.NetConnStat
}

func defaultDiskRoot() string {
	if runtime.GOOS == "windows" {
		drive := os.Getenv("SystemDrive")
		if drive == "" {
			drive = "C:"
		}
		return drive + `\`
	}
	return "/"
}

func normalizePatterns(raw []string) []string {
	if len(raw) == 0 {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, s := range raw {
		if trimmed := strings.TrimSpace(s); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func New() *Collector {
	return NewWithOptions(Options{})
}

func NewWithOptions(opts Options) *Collector {
	cores := runtime.NumCPU()
	if c, err := cpu.Counts(true); err == nil && c > 0 {
		cores = c
	}
	if cores < 1 {
		cores = 1
	}
	// 预热 gopsutil CPU 时间片快照，后续 Collect(0) 即可非阻塞返回真实区间 CPU 使用率
	_, _ = cpu.Percent(0, false)

	c := &Collector{
		rootPath:     defaultDiskRoot(),
		cores:        cores,
		nicInclude:   normalizePatterns(opts.NICInclude),
		nicExclude:   normalizePatterns(opts.NICExclude),
		diskExclude:  normalizePatterns(opts.DiskExclude),
		gpuCollector:     NewGPUCollector(opts.GPUMode, opts.GPUInterval),
		nativeOpts:       opts.Native,
		nativeInterval:   nativeCacheTTL,
		diskInterval:     diskCacheTTL,
		netConnsInterval: netConnsCacheTTL,
		diskUsageTimeout: defaultDiskUsageTimeout,
		hungMounts:       make(map[string]struct{}),
		lastNICs:         make(map[string]nicCounter),
		nowFn:            time.Now,
		collectNativeExt: CollectNativeExt,
		collectNetConns: func(ctx context.Context) *protocol.NetConnStat {
			if ctx != nil && ctx.Err() != nil {
				return nil
			}
			return collectNetConnsAdaptive()
		},
		readNICs: func() ([]gnet.IOCountersStat, error) {
			return gnet.IOCounters(true)
		},
		readAllNIC: func() ([]gnet.IOCountersStat, error) {
			return gnet.IOCounters(false)
		},
		readPartitions: func() ([]disk.PartitionStat, error) {
			return disk.Partitions(false)
		},
		readDiskUsage: disk.Usage,
	}

	if dir := strings.TrimSpace(opts.CollectorsDir); dir != "" {
		c.extCollector = NewExtCollector(dir, opts.CollectorsInterval)
	}

	c.primeNICs()
	return c
}

// Start launches independent stale-while-revalidate background refresh loops for
// enabled slow sub-collectors (extCollector, CollectNativeExt, gpuCollector),
// performing a non-blocking warmup pass so SnapshotContext serves cached clones
// without blocking on subprocesses or socket I/O.
func (c *Collector) Start(ctx context.Context) {
	if ctx == nil {
		ctx = context.Background()
	}

	c.bgMu.Lock()
	if c.bgStarted {
		c.bgMu.Unlock()
		return
	}
	bgCtx, bgCancel := context.WithCancel(ctx)
	c.bgCtx = bgCtx
	c.bgCancel = bgCancel
	c.bgStarted = true
	c.bgActive.Store(true)

	if c.extCollector != nil && c.extCollector.dir != "" {
		c.startRefreshLoop(c.extCollector.Interval(), func(rctx context.Context) bool {
			c.extCollector.Refresh(rctx)
			return true
		})
	}
	if c.nativeEnabled() {
		interval := c.nativeInterval
		if interval <= 0 {
			interval = nativeCacheTTL
		}
		c.startRefreshLoop(interval, func(rctx context.Context) bool {
			c.refreshNativeExt(rctx)
			return true
		})
	}
	if c.gpuCollector != nil && c.gpuCollector.Enabled() {
		c.startRefreshLoop(c.gpuCollector.Interval(), func(rctx context.Context) bool {
			return c.gpuCollector.Refresh(rctx)
		})
	}
	diskInterval := c.diskInterval
	if diskInterval <= 0 {
		diskInterval = diskCacheTTL
	}
	c.startRefreshLoop(diskInterval, func(rctx context.Context) bool {
		c.refreshDisks(rctx)
		return true
	})
	netConnsInterval := c.netConnsInterval
	if netConnsInterval <= 0 {
		netConnsInterval = netConnsCacheTTL
	}
	c.startRefreshLoop(netConnsInterval, func(rctx context.Context) bool {
		c.refreshNetConns(rctx)
		return true
	})
	c.bgMu.Unlock()
}

// Close cancels all background refresh loops and in-flight subprocesses,
// and waits for all background goroutines to exit cleanly.
func (c *Collector) Close() {
	c.bgMu.Lock()
	cancel := c.bgCancel
	started := c.bgStarted
	c.bgStarted = false
	c.bgCancel = nil
	c.bgActive.Store(false)
	c.bgMu.Unlock()

	if cancel != nil {
		cancel()
	}
	if started {
		c.bgWg.Wait()
	}
	if c.nativeOpts.EnableDocker {
		closeDockerHTTPClientIdle(c.nativeOpts.DockerSocket)
	}
}

func (c *Collector) startRefreshLoop(interval time.Duration, refresh func(context.Context) bool) {
	if interval <= 0 {
		interval = time.Second
	}
	bgCtx := c.bgCtx
	c.bgWg.Add(1)
	go func() {
		defer c.bgWg.Done()
		if bgCtx.Err() != nil {
			return
		}
		if !refresh(bgCtx) {
			return
		}

		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-bgCtx.Done():
				return
			case <-ticker.C:
				if bgCtx.Err() != nil {
					return
				}
				if !refresh(bgCtx) {
					return
				}
			}
		}
	}()
}

func (c *Collector) nativeEnabled() bool {
	return c.nativeOpts.EnableDocker || len(c.nativeOpts.Services) > 0 || c.nativeOpts.EnableThermal
}

func (c *Collector) primeNICs() {
	now := c.nowFn()
	inBytes, outBytes, perNIC, ok := c.collectNICCounters()
	if !ok {
		return
	}
	c.mu.Lock()
	c.lastNetIn = inBytes
	c.lastNetOut = outBytes
	c.lastNICs = perNIC
	c.lastNetAt = now
	c.primedNet = true
	c.mu.Unlock()
}

func (c *Collector) Static() StaticSpec {
	var memTotal int64
	if vm, err := mem.VirtualMemory(); err == nil && vm != nil {
		memTotal = int64(vm.Total)
	}
	var diskTotal int64
	if du, err := c.readDiskUsageGuarded(context.Background(), c.rootPath); err == nil && du != nil {
		diskTotal = int64(du.Total)
	}
	osName := runtime.GOOS
	if hi, err := host.Info(); err == nil && hi != nil && hi.Platform != "" {
		osName = hi.Platform
		if hi.PlatformVersion != "" {
			osName = hi.Platform + " " + hi.PlatformVersion
		}
	}
	return StaticSpec{
		OS:        osName,
		Arch:      runtime.GOARCH,
		CPUCores:  c.cores,
		MemTotal:  memTotal,
		DiskTotal: diskTotal,
	}
}

func (c *Collector) Snapshot() protocol.LiveSnapshot {
	return c.SnapshotContext(context.Background())
}

func (c *Collector) SnapshotContext(ctx context.Context) protocol.LiveSnapshot {
	now := c.nowFn()

	// 1. 真实 CPU 时间片占用率
	var cpuPct float64
	if pcts, err := cpu.Percent(0, false); err == nil && len(pcts) > 0 {
		cpuPct = math.Max(0, math.Min(100, math.Round(pcts[0]*10)/10))
	}

	// 2. Load1（Windows 无 POSIX loadavg，使用活跃核负载近似）
	var load1 float64
	if avg, err := load.Avg(); err == nil && avg != nil && (runtime.GOOS != "windows" || avg.Load1 > 0) {
		load1 = math.Round(avg.Load1*100) / 100
	} else {
		load1 = math.Round((cpuPct/100.0)*float64(c.cores)*100) / 100
	}

	// 3. 真实物理内存已用字节
	var ramUsed int64
	if vm, err := mem.VirtualMemory(); err == nil && vm != nil {
		ramUsed = int64(vm.Used)
	}

	// 4. 真实网卡累计字节、区间实时速率与按网卡明细
	netInBps, netOutBps, totalIn, totalOut, nics := c.snapshotNICs(now)

	// 5. 根分区与按挂载点磁盘明细（Start 后走异步后台刷新缓存，未 Start 时回退同步采集）
	var diskUsed int64
	var disks []protocol.DiskStat
	if c.bgActive.Load() {
		diskUsed, disks = c.cachedDiskSnapshot()
	} else {
		diskUsed, disks = c.snapshotDisksCachedContext(ctx, now)
	}

	// 6. 真实操作系统运行时长
	var uptimeSec int64
	if up, err := host.Uptime(); err == nil {
		uptimeSec = int64(up)
	}

	// 7. 自定义扩展指标、原生 GPU 与容器/服务/温度采集（Start 后走异步后台刷新缓存，未 Start 时回退同步采集）
	var ext map[string]protocol.ExtMetric
	var nativeExt map[string]protocol.ExtMetric
	var gpus []protocol.GPUStat

	if c.bgActive.Load() {
		if c.extCollector != nil {
			ext = c.extCollector.Cached()
		}
		nativeExt = c.cachedNativeExt()
		if c.gpuCollector != nil {
			gpus = c.gpuCollector.Cached()
		}
	} else {
		if c.extCollector != nil {
			ext = c.extCollector.Collect(ctx)
		}
		nativeExt = c.collectNativeExtCached(ctx, now)
		if c.gpuCollector != nil {
			gpus = c.gpuCollector.Collect(ctx)
		}
	}

	if len(nativeExt) > 0 {
		if ext == nil {
			ext = make(map[string]protocol.ExtMetric, len(nativeExt))
		}
		for k, v := range nativeExt {
			ext[k] = v
		}
	}
	if gpuExt := BuildGPUExtMetrics(gpus); len(gpuExt) > 0 {
		if ext == nil {
			ext = make(map[string]protocol.ExtMetric, len(gpuExt))
		}
		for k, v := range gpuExt {
			if _, exists := ext[k]; !exists {
				ext[k] = v
			}
		}
	}

	var netConns *protocol.NetConnStat
	if c.bgActive.Load() {
		netConns = c.cachedNetConnsSnapshot()
	} else {
		netConns = c.snapshotNetConnsCachedContext(ctx, now)
	}
	var tcpConns, udpConns int
	if netConns != nil {
		tcpConns = netConns.TCPEstablished
		udpConns = netConns.UDPActive
	}

	return protocol.LiveSnapshot{
		TS:          now.Unix(),
		CPU:         cpuPct,
		RAMUsed:     ramUsed,
		DiskUsed:    diskUsed,
		NetInBps:    netInBps,
		NetOutBps:   netOutBps,
		NetTotalIn:  totalIn,
		NetTotalOut: totalOut,
		Load1:       load1,
		Uptime:      uptimeSec,
		TCPConns:    tcpConns,
		UDPConns:    udpConns,
		NetConns:    netConns,
		NICs:        nics,
		Disks:       disks,
		GPUs:        gpus,
		Ext:         ext,
	}
}

func (c *Collector) now() time.Time {
	if c.nowFn != nil {
		return c.nowFn()
	}
	return time.Now()
}

func cloneDisks(in []protocol.DiskStat) []protocol.DiskStat {
	if len(in) == 0 {
		return nil
	}
	out := make([]protocol.DiskStat, len(in))
	copy(out, in)
	return out
}

func cloneNetConnStat(in *protocol.NetConnStat) *protocol.NetConnStat {
	if in == nil {
		return nil
	}
	cp := *in
	return &cp
}

func (c *Collector) cachedNetConnsSnapshot() *protocol.NetConnStat {
	c.connsMu.Lock()
	out := cloneNetConnStat(c.cachedNetConns)
	c.connsMu.Unlock()
	return out
}

func (c *Collector) collectNetConnsGuarded(ctx context.Context) (*protocol.NetConnStat, bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return nil, false
	}
	fn := c.collectNetConns
	if fn == nil {
		fn = func(rctx context.Context) *protocol.NetConnStat {
			if rctx != nil && rctx.Err() != nil {
				return nil
			}
			return collectNetConnsAdaptive()
		}
	}
	ch := make(chan *protocol.NetConnStat, 1)
	go func() {
		ch <- fn(ctx)
	}()
	select {
	case res := <-ch:
		return res, ctx.Err() == nil
	case <-ctx.Done():
		return nil, false
	}
}

func (c *Collector) refreshNetConns(ctx context.Context) *protocol.NetConnStat {
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return c.cachedNetConnsSnapshot()
	}
	c.connsRunMu.Lock()
	defer c.connsRunMu.Unlock()

	if ctx.Err() != nil {
		return c.cachedNetConnsSnapshot()
	}

	fresh, ok := c.collectNetConnsGuarded(ctx)
	if !ok {
		return c.cachedNetConnsSnapshot()
	}
	c.connsMu.Lock()
	c.cachedNetConns = cloneNetConnStat(fresh)
	c.lastConnsAt = c.now()
	out := cloneNetConnStat(c.cachedNetConns)
	c.connsMu.Unlock()
	return out
}

func (c *Collector) snapshotNetConnsCached(now time.Time) *protocol.NetConnStat {
	return c.snapshotNetConnsCachedContext(context.Background(), now)
}

func (c *Collector) snapshotNetConnsCachedContext(ctx context.Context, now time.Time) *protocol.NetConnStat {
	ttl := c.netConnsInterval
	if ttl <= 0 {
		ttl = netConnsCacheTTL
	}
	c.connsMu.Lock()
	if !c.lastConnsAt.IsZero() && now.Sub(c.lastConnsAt) < ttl {
		out := cloneNetConnStat(c.cachedNetConns)
		c.connsMu.Unlock()
		return out
	}
	c.connsMu.Unlock()

	fresh, ok := c.collectNetConnsGuarded(ctx)
	if !ok {
		return c.cachedNetConnsSnapshot()
	}
	c.connsMu.Lock()
	c.cachedNetConns = cloneNetConnStat(fresh)
	c.lastConnsAt = now
	out := cloneNetConnStat(c.cachedNetConns)
	c.connsMu.Unlock()
	return out
}

func (c *Collector) snapshotNICs(now time.Time) (netInBps, netOutBps, totalIn, totalOut int64, stats []protocol.NICStat) {
	inBytes, outBytes, perNIC, ok := c.collectNICCounters()
	if !ok {
		return 0, 0, 0, 0, nil
	}
	totalIn = int64(inBytes)
	totalOut = int64(outBytes)

	names := make([]string, 0, len(perNIC))
	for name := range perNIC {
		names = append(names, name)
	}
	sort.Strings(names)

	c.mu.Lock()
	var elapsed float64
	if c.primedNet {
		elapsed = now.Sub(c.lastNetAt).Seconds()
	}
	if c.primedNet && elapsed >= 0.2 {
		if inBytes >= c.lastNetIn {
			netInBps = int64(float64(inBytes-c.lastNetIn) / elapsed)
		}
		if outBytes >= c.lastNetOut {
			netOutBps = int64(float64(outBytes-c.lastNetOut) / elapsed)
		}
	}

	if len(names) > 0 {
		stats = make([]protocol.NICStat, 0, len(names))
		for _, name := range names {
			cur := perNIC[name]
			var rxBps, txBps int64
			if c.primedNet && elapsed >= 0.2 {
				if prev, exists := c.lastNICs[name]; exists {
					if cur.inBytes >= prev.inBytes {
						rxBps = int64(float64(cur.inBytes-prev.inBytes) / elapsed)
					}
					if cur.outBytes >= prev.outBytes {
						txBps = int64(float64(cur.outBytes-prev.outBytes) / elapsed)
					}
				}
			}
			stats = append(stats, protocol.NICStat{
				Name:    name,
				RxBps:   rxBps,
				TxBps:   txBps,
				TotalRx: int64(cur.inBytes),
				TotalTx: int64(cur.outBytes),
			})
		}
	}

	c.lastNetIn = inBytes
	c.lastNetOut = outBytes
	c.lastNICs = perNIC
	c.lastNetAt = now
	c.primedNet = true
	c.mu.Unlock()

	return netInBps, netOutBps, totalIn, totalOut, stats
}

func (c *Collector) cachedDiskSnapshot() (int64, []protocol.DiskStat) {
	c.diskMu.Lock()
	rootUsed := c.cachedRoot
	disks := cloneDisks(c.cachedDisks)
	c.diskMu.Unlock()
	return rootUsed, disks
}

func (c *Collector) collectDiskSnapshot(ctx context.Context) (int64, []protocol.DiskStat, bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return 0, nil, false
	}
	disks := c.snapshotDisksContext(ctx)
	if ctx.Err() != nil {
		return 0, nil, false
	}
	var rootUsed int64
	foundRoot := false
	for _, d := range disks {
		if d.Mount == c.rootPath {
			rootUsed = d.Used
			foundRoot = true
			break
		}
	}
	if !foundRoot {
		if du, err := c.readDiskUsageGuarded(ctx, c.rootPath); err == nil && du != nil {
			rootUsed = int64(du.Used)
		}
	}
	if ctx.Err() != nil {
		return 0, nil, false
	}
	return rootUsed, disks, true
}

func (c *Collector) refreshDisks(ctx context.Context) (int64, []protocol.DiskStat) {
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return c.cachedDiskSnapshot()
	}
	c.diskRunMu.Lock()
	defer c.diskRunMu.Unlock()

	if ctx.Err() != nil {
		return c.cachedDiskSnapshot()
	}

	rootUsed, disks, ok := c.collectDiskSnapshot(ctx)
	if !ok {
		return c.cachedDiskSnapshot()
	}
	c.diskMu.Lock()
	c.cachedRoot = rootUsed
	c.cachedDisks = cloneDisks(disks)
	c.lastDiskAt = c.now()
	outDisks := cloneDisks(c.cachedDisks)
	c.diskMu.Unlock()
	return rootUsed, outDisks
}

func (c *Collector) snapshotDisksCached(now time.Time) (int64, []protocol.DiskStat) {
	return c.snapshotDisksCachedContext(context.Background(), now)
}

func (c *Collector) snapshotDisksCachedContext(ctx context.Context, now time.Time) (int64, []protocol.DiskStat) {
	ttl := c.diskInterval
	if ttl <= 0 {
		ttl = diskCacheTTL
	}
	c.diskMu.Lock()
	if !c.lastDiskAt.IsZero() && now.Sub(c.lastDiskAt) < ttl {
		rootUsed := c.cachedRoot
		disks := cloneDisks(c.cachedDisks)
		c.diskMu.Unlock()
		return rootUsed, disks
	}
	c.diskMu.Unlock()

	rootUsed, disks, ok := c.collectDiskSnapshot(ctx)
	if !ok {
		return c.cachedDiskSnapshot()
	}
	c.diskMu.Lock()
	c.cachedRoot = rootUsed
	c.cachedDisks = cloneDisks(disks)
	c.lastDiskAt = now
	outDisks := cloneDisks(c.cachedDisks)
	c.diskMu.Unlock()
	return rootUsed, outDisks
}

func (c *Collector) cachedNativeExt() map[string]protocol.ExtMetric {
	if !c.nativeEnabled() {
		return nil
	}
	c.nativeMu.Lock()
	out := cloneExtMap(c.cachedNative)
	c.nativeMu.Unlock()
	return out
}

func (c *Collector) refreshNativeExt(ctx context.Context) map[string]protocol.ExtMetric {
	if !c.nativeEnabled() {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return c.cachedNativeExt()
	}

	c.nativeRunMu.Lock()
	defer c.nativeRunMu.Unlock()

	if ctx.Err() != nil {
		return c.cachedNativeExt()
	}

	fn := c.collectNativeExt
	if fn == nil {
		fn = CollectNativeExt
	}
	fresh := fn(ctx, c.nativeOpts)
	if ctx.Err() != nil {
		return c.cachedNativeExt()
	}

	c.nativeMu.Lock()
	if len(fresh) > 0 {
		c.cachedNative = fresh
	}
	c.lastNativeAt = c.nowFn()
	out := cloneExtMap(c.cachedNative)
	c.nativeMu.Unlock()
	return out
}

func (c *Collector) collectNativeExtCached(ctx context.Context, now time.Time) map[string]protocol.ExtMetric {
	if !c.nativeEnabled() {
		return nil
	}
	ttl := c.nativeInterval
	if ttl <= 0 {
		ttl = nativeCacheTTL
	}
	c.nativeMu.Lock()
	if !c.lastNativeAt.IsZero() && now.Sub(c.lastNativeAt) < ttl {
		out := cloneExtMap(c.cachedNative)
		c.nativeMu.Unlock()
		return out
	}
	c.nativeMu.Unlock()

	c.nativeRunMu.Lock()
	defer c.nativeRunMu.Unlock()

	c.nativeMu.Lock()
	if !c.lastNativeAt.IsZero() && now.Sub(c.lastNativeAt) < ttl {
		out := cloneExtMap(c.cachedNative)
		c.nativeMu.Unlock()
		return out
	}
	c.nativeMu.Unlock()

	fn := c.collectNativeExt
	if fn == nil {
		fn = CollectNativeExt
	}
	fresh := fn(ctx, c.nativeOpts)
	c.nativeMu.Lock()
	if ctx.Err() == nil {
		if len(fresh) > 0 {
			c.cachedNative = fresh
		}
		c.lastNativeAt = now
	}
	out := cloneExtMap(c.cachedNative)
	c.nativeMu.Unlock()
	return out
}

func (c *Collector) readDiskUsageGuarded(ctx context.Context, mount string) (*disk.UsageStat, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	readFn := c.readDiskUsage
	if readFn == nil {
		readFn = disk.Usage
	}

	c.hungMountsMu.Lock()
	if c.hungMounts == nil {
		c.hungMounts = make(map[string]struct{})
	}
	if _, hung := c.hungMounts[mount]; hung {
		c.hungMountsMu.Unlock()
		return nil, context.DeadlineExceeded
	}
	c.hungMounts[mount] = struct{}{}
	c.hungMountsMu.Unlock()

	type usageResult struct {
		du  *disk.UsageStat
		err error
	}
	ch := make(chan usageResult, 1)
	go func() {
		du, err := readFn(mount)
		c.hungMountsMu.Lock()
		delete(c.hungMounts, mount)
		c.hungMountsMu.Unlock()
		ch <- usageResult{du: du, err: err}
	}()

	timeout := c.diskUsageTimeout
	if timeout <= 0 {
		timeout = defaultDiskUsageTimeout
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case res := <-ch:
		return res.du, res.err
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-timer.C:
		return nil, context.DeadlineExceeded
	}
}

func (c *Collector) snapshotDisks() []protocol.DiskStat {
	return c.snapshotDisksContext(context.Background())
}

func (c *Collector) snapshotDisksContext(ctx context.Context) []protocol.DiskStat {
	if ctx == nil {
		ctx = context.Background()
	}
	if ctx.Err() != nil {
		return nil
	}
	readParts := c.readPartitions
	if readParts == nil {
		readParts = func() ([]disk.PartitionStat, error) {
			return disk.Partitions(false)
		}
	}
	parts, err := readParts()
	if err != nil || len(parts) == 0 {
		return nil
	}

	seen := make(map[string]struct{}, len(parts))
	out := make([]protocol.DiskStat, 0, len(parts))
	for _, p := range parts {
		if ctx.Err() != nil {
			return nil
		}
		mount := strings.TrimSpace(p.Mountpoint)
		if mount == "" {
			continue
		}
		if _, dup := seen[mount]; dup {
			continue
		}
		if isPseudoFS(p.Fstype) || isVirtualMount(mount) {
			continue
		}
		if c.shouldExcludeDisk(mount, p.Fstype) {
			continue
		}
		seen[mount] = struct{}{}

		du, err := c.readDiskUsageGuarded(ctx, mount)
		if err != nil || du == nil || du.Total == 0 {
			continue
		}
		pct := du.UsedPercent
		if pct == 0 && du.Used > 0 {
			pct = (float64(du.Used) / float64(du.Total)) * 100
		}
		pct = math.Max(0, math.Min(100, math.Round(pct*10)/10))

		out = append(out, protocol.DiskStat{
			Mount:  mount,
			Device: p.Device,
			FS:     p.Fstype,
			Total:  int64(du.Total),
			Used:   int64(du.Used),
			Pct:    pct,
		})
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].Mount == c.rootPath && out[j].Mount != c.rootPath {
			return true
		}
		if out[j].Mount == c.rootPath && out[i].Mount != c.rootPath {
			return false
		}
		return out[i].Mount < out[j].Mount
	})
	return out
}

func (c *Collector) shouldIncludeNIC(name string) bool {
	if len(c.nicInclude) > 0 {
		if !matchesAny(c.nicInclude, name) {
			return false
		}
	} else if isLoopbackNIC(name) || isVirtualNIC(name) {
		return false
	}
	if matchesAny(c.nicExclude, name) {
		return false
	}
	return true
}

func (c *Collector) shouldExcludeDisk(mount, fstype string) bool {
	if len(c.diskExclude) == 0 {
		return false
	}
	return matchesAny(c.diskExclude, mount) || (fstype != "" && matchesAny(c.diskExclude, fstype))
}

func (c *Collector) collectNICCounters() (inBytes, outBytes uint64, perNIC map[string]nicCounter, ok bool) {
	counters, err := c.readNICs()
	if err == nil && len(counters) > 0 {
		perNIC = make(map[string]nicCounter, len(counters))
		var matched int
		for _, nic := range counters {
			if !c.shouldIncludeNIC(nic.Name) {
				continue
			}
			inBytes += nic.BytesRecv
			outBytes += nic.BytesSent
			existing := perNIC[nic.Name]
			existing.inBytes += nic.BytesRecv
			existing.outBytes += nic.BytesSent
			perNIC[nic.Name] = existing
			matched++
		}
		if matched > 0 {
			return inBytes, outBytes, perNIC, true
		}
		// Explicit filters matched nothing; do not fall back to unfiltered aggregate.
		if len(c.nicInclude) > 0 || len(c.nicExclude) > 0 {
			return 0, 0, perNIC, false
		}
	}
	if all, err := c.readAllNIC(); err == nil && len(all) > 0 {
		return all[0].BytesRecv, all[0].BytesSent, map[string]nicCounter{}, true
	}
	return 0, 0, nil, false
}

func isLoopbackNIC(name string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	return n == "lo" || strings.HasPrefix(n, "lo0") || strings.Contains(n, "loopback")
}

// isVirtualNIC filters container, bridge, tunnel, and overlay interfaces by default
// to avoid double-counting traffic alongside the underlying physical NIC.
// Operators can explicitly opt in any interface via -nic-include.
var (
	virtualNICPrefixes = []string{
		"docker", "veth", "br-", "cni", "flannel", "cali", "cilium",
		"virbr", "podman", "kube", "tun", "tap", "wg", "tailscale",
		"utun", "zt", "dummy", "sit", "ip6tnl", "ifb", "gre", "ip6gre",
		"vxlan", "weave",
	}
	virtualMountPrefixes = []string{"/proc", "/sys", "/dev", "/run"}
)

func isVirtualNIC(name string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	for _, p := range virtualNICPrefixes {
		if strings.HasPrefix(n, p) {
			return true
		}
	}
	return false
}

func isPseudoFS(fstype string) bool {
	switch strings.ToLower(strings.TrimSpace(fstype)) {
	case "tmpfs", "devtmpfs", "devfs", "proc", "sysfs", "cgroup", "cgroup2",
		"overlay", "squashfs", "autofs", "debugfs", "tracefs", "fusectl",
		"mqueue", "hugetlbfs", "pstore", "securityfs", "configfs", "efivarfs",
		"nsfs", "rpc_pipefs", "ramfs", "nullfs", "fdescfs", "binfmt_misc":
		return true
	default:
		return false
	}
}

func isVirtualMount(mount string) bool {
	m := strings.TrimSpace(mount)
	for _, prefix := range virtualMountPrefixes {
		if m == prefix || strings.HasPrefix(m, prefix+"/") {
			return true
		}
	}
	return false
}

func matchesAny(patterns []string, value string) bool {
	for _, p := range patterns {
		if matchPattern(p, value) {
			return true
		}
	}
	return false
}

func matchPattern(pattern, value string) bool {
	p := strings.TrimSpace(pattern)
	if p == "" {
		return false
	}
	if p == value {
		return true
	}
	// Support prefix wildcard (e.g. "/snap*" matching "/snap/core/123" across slashes).
	if strings.HasSuffix(p, "*") && !strings.ContainsAny(p[:len(p)-1], "*?[") {
		return strings.HasPrefix(value, p[:len(p)-1])
	}
	matched, err := path.Match(p, value)
	return err == nil && matched
}
