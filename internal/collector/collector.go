package collector

import (
	"math"
	"os"
	"runtime"
	"strings"
	"sync"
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

type Collector struct {
	mu         sync.Mutex
	rootPath   string
	cores      int
	lastNetIn  uint64
	lastNetOut uint64
	lastNetAt  time.Time
	primedNet  bool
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

func New() *Collector {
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
		rootPath: defaultDiskRoot(),
		cores:    cores,
	}
	inBytes, outBytes, ok := readExternalNICBytes()
	if ok {
		c.lastNetIn = inBytes
		c.lastNetOut = outBytes
		c.lastNetAt = time.Now()
		c.primedNet = true
	}
	return c
}

func (c *Collector) Static() StaticSpec {
	var memTotal int64
	if vm, err := mem.VirtualMemory(); err == nil && vm != nil {
		memTotal = int64(vm.Total)
	}
	var diskTotal int64
	if du, err := disk.Usage(c.rootPath); err == nil && du != nil {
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
	now := time.Now()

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

	// 4. 真实根分区磁盘已用字节
	var diskUsed int64
	if du, err := disk.Usage(c.rootPath); err == nil && du != nil {
		diskUsed = int64(du.Used)
	}

	// 5. 真实网卡累计字节与区间实时速率（排除回环网卡 lo / lo0）
	var netInBps, netOutBps int64
	var totalIn, totalOut int64
	if inBytes, outBytes, ok := readExternalNICBytes(); ok {
		totalIn = int64(inBytes)
		totalOut = int64(outBytes)

		c.mu.Lock()
		if c.primedNet {
			elapsed := now.Sub(c.lastNetAt).Seconds()
			if elapsed >= 0.2 {
				if inBytes >= c.lastNetIn {
					netInBps = int64(float64(inBytes-c.lastNetIn) / elapsed)
				}
				if outBytes >= c.lastNetOut {
					netOutBps = int64(float64(outBytes-c.lastNetOut) / elapsed)
				}
			}
		}
		c.lastNetIn = inBytes
		c.lastNetOut = outBytes
		c.lastNetAt = now
		c.primedNet = true
		c.mu.Unlock()
	}

	// 6. 真实操作系统运行时长
	var uptimeSec int64
	if up, err := host.Uptime(); err == nil {
		uptimeSec = int64(up)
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
	}
}

func isLoopbackNIC(name string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	return n == "lo" || strings.HasPrefix(n, "lo0") || strings.Contains(n, "loopback")
}

func readExternalNICBytes() (inBytes, outBytes uint64, ok bool) {
	counters, err := gnet.IOCounters(true)
	if err == nil && len(counters) > 0 {
		var matched int
		for _, nic := range counters {
			if isLoopbackNIC(nic.Name) {
				continue
			}
			inBytes += nic.BytesRecv
			outBytes += nic.BytesSent
			matched++
		}
		if matched > 0 {
			return inBytes, outBytes, true
		}
	}
	if all, err := gnet.IOCounters(false); err == nil && len(all) > 0 {
		return all[0].BytesRecv, all[0].BytesSent, true
	}
	return 0, 0, false
}
