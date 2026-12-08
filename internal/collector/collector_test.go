package collector

import (
	"testing"
	"time"

	"github.com/shirou/gopsutil/v4/disk"
	gnet "github.com/shirou/gopsutil/v4/net"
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
