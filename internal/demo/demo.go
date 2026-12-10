package demo

import (
	"context"
	"math"
	"math/rand/v2"
	"time"

	"beacon/internal/hub"
	"beacon/internal/protocol"
	"beacon/internal/store/core"
	"beacon/internal/store/ts"
)

type demoNodeSpec struct {
	Name       string
	Group      string
	Tags       []string
	Region     string
	OS         string
	Arch       string
	CPUCores   int
	MemTotal   int64
	DiskTotal  int64
	IPv4       string
	ASN        string
	ISP        string
	GeoCity    string
	GeoLat     float64
	GeoLon     float64
	Provider   string
	Price      float64
	Currency   string
	LimitGB    int64
	UsedGB     int64
	BaseCPU    float64
	BaseRAM    float64
	BaseNetIn  int64
	BaseNetOut int64
	Online     bool
}

var demoFleet = []demoNodeSpec{
	{
		Name: "HK-CN2-GIA-01", Group: "prod", Tags: []string{"cn2-gia", "edge"}, Region: "HK",
		OS: "Debian 12", Arch: "amd64", CPUCores: 4, MemTotal: 8 << 30, DiskTotal: 80 << 30,
		IPv4: "45.125.44.18", ASN: "AS4809", ISP: "China Telecom CN2", GeoCity: "Hong Kong", GeoLat: 22.3193, GeoLon: 114.1694, Provider: "BandwagonHost",
		Price: 49.9, Currency: "USD", LimitGB: 1000, UsedGB: 412, BaseCPU: 24, BaseRAM: 0.42,
		BaseNetIn: 14 << 20, BaseNetOut: 18 << 20, Online: true,
	},
	{
		Name: "JP-Tokyo-SoftBank", Group: "prod", Tags: []string{"asia", "proxy"}, Region: "JP",
		OS: "Ubuntu 24.04", Arch: "amd64", CPUCores: 2, MemTotal: 4 << 30, DiskTotal: 60 << 30,
		IPv4: "103.214.168.92", ASN: "AS17676", ISP: "SoftBank BB", GeoCity: "Tokyo", GeoLat: 35.6762, GeoLon: 139.6503, Provider: "DMIT",
		Price: 36.9, Currency: "USD", LimitGB: 2000, UsedGB: 980, BaseCPU: 31, BaseRAM: 0.56,
		BaseNetIn: 9 << 20, BaseNetOut: 11 << 20, Online: true,
	},
	{
		Name: "US-LA-9929-Core", Group: "prod", Tags: []string{"9929", "us-west"}, Region: "US",
		OS: "Alpine 3.21", Arch: "amd64", CPUCores: 4, MemTotal: 8 << 30, DiskTotal: 120 << 30,
		IPv4: "154.17.229.61", ASN: "AS9929", ISP: "China Unicom 9929", GeoCity: "Los Angeles", GeoLat: 34.0522, GeoLon: -118.2437, Provider: "SpartanHost",
		Price: 16.0, Currency: "USD", LimitGB: 4000, UsedGB: 1640, BaseCPU: 18, BaseRAM: 0.35,
		BaseNetIn: 21 << 20, BaseNetOut: 19 << 20, Online: true,
	},
	{
		Name: "SG-Equinix-01", Group: "edge", Tags: []string{"sea", "cdn"}, Region: "SG",
		OS: "Debian 12", Arch: "arm64", CPUCores: 4, MemTotal: 6 << 30, DiskTotal: 100 << 30,
		IPv4: "139.180.194.20", ASN: "AS20473", ISP: "Vultr Singapore", GeoCity: "Singapore", GeoLat: 1.3521, GeoLon: 103.8198, Provider: "Vultr",
		Price: 24.0, Currency: "USD", LimitGB: 3000, UsedGB: 2380, BaseCPU: 48, BaseRAM: 0.64,
		BaseNetIn: 16 << 20, BaseNetOut: 22 << 20, Online: true,
	},
	{
		Name: "DE-Frankfurt-Hetzner", Group: "storage", Tags: []string{"eu", "backup"}, Region: "DE",
		OS: "Ubuntu 24.04", Arch: "arm64", CPUCores: 8, MemTotal: 16 << 30, DiskTotal: 320 << 30,
		IPv4: "49.13.88.141", ASN: "AS24940", ISP: "Hetzner Online", GeoCity: "Frankfurt", GeoLat: 50.1109, GeoLon: 8.6821, Provider: "Hetzner",
		Price: 12.9, Currency: "EUR", LimitGB: 20000, UsedGB: 4210, BaseCPU: 14, BaseRAM: 0.28,
		BaseNetIn: 5 << 20, BaseNetOut: 8 << 20, Online: true,
	},
	{
		Name: "GB-London-Edge", Group: "edge", Tags: []string{"eu", "canary"}, Region: "GB",
		OS: "Alpine 3.21", Arch: "amd64", CPUCores: 2, MemTotal: 2 << 30, DiskTotal: 40 << 30,
		IPv4: "185.199.110.53", ASN: "AS60781", ISP: "LeaseWeb UK", GeoCity: "London", GeoLat: 51.5074, GeoLon: -0.1278, Provider: "Netcup",
		Price: 6.5, Currency: "EUR", LimitGB: 2000, UsedGB: 310, BaseCPU: 12, BaseRAM: 0.30,
		BaseNetIn: 2 << 20, BaseNetOut: 3 << 20, Online: false,
	},
}

// Seed initializes a ready-to-explore Demo control plane with realistic nodes, metrics, probes & incidents.
func Seed(cs *core.Store, tsStore *ts.Store, h *hub.Hub) ([]string, error) {
	if _, _, _, err := cs.SetupInitialSystem(protocol.SetupRequest{
		Username:       "demo",
		Password:       "demo123456",
		SiteName:       "Beacon Global Demo",
		Description:    "只读在线演示站点 — 展示极光玻璃风、全球节点地图与多点拨测",
		PublicViewMode: "spatial",
	}, 24*time.Hour); err != nil {
		return nil, err
	}

	site, err := cs.GetSettings()
	if err == nil {
		site.Announcement = "当前为 Beacon 只读演示模式（Demo Sandbox），数据每 3 秒动态模拟更新，所有写操作已安全拦截。"
		site.AnnouncementTone = "info"
		_ = cs.SaveSettings(site)
	}

	now := time.Now().Unix()
	nodeIDs := make([]string, 0, len(demoFleet))
	probes, _ := cs.ListProbes()

	for idx, spec := range demoFleet {
		node, _, err := cs.EnrollNode(protocol.AgentHello{
			Name:      spec.Name,
			Group:     spec.Group,
			Tags:      spec.Tags,
			Region:    spec.Region,
			OS:        spec.OS,
			Arch:      spec.Arch,
			CPUCores:  spec.CPUCores,
			MemTotal:  spec.MemTotal,
			DiskTotal: spec.DiskTotal,
			IPv4:      spec.IPv4,
			ASN:       spec.ASN,
			ISP:       spec.ISP,
			GeoCity:   spec.GeoCity,
			GeoLat:    spec.GeoLat,
			GeoLon:    spec.GeoLon,
			Version:   "v2.4.0-demo",
		}, spec.IPv4)
		if err != nil {
			continue
		}
		nodeIDs = append(nodeIDs, node.ID)

		limit := spec.LimitGB << 30
		used := spec.UsedGB << 30
		exp := now + int64((15+idx*18)*86400)
		cycle := 30
		price := spec.Price
		cur := spec.Currency
		prov := spec.Provider
		_, _, _ = cs.UpdateNode(node.ID, core.NodePatch{
			TrafficLimit: &limit,
			BillingCycle: &cycle,
			Price:        &price,
			Currency:     &cur,
			ExpiredAt:    &exp,
			Provider:     &prov,
		})
		_ = h.CalibrateTrafficDirectional(node.ID, nil, nil, &used, "sum", 1)

		// Backfill 4 hours of history (every 5 min) so charts & uptime bars look rich immediately.
		for step := 48; step >= 1; step-- {
			t := now - int64(step*300)
			wave := math.Sin(float64(step+idx*3) * 0.4)
			cpu := math.Max(3, math.Min(95, spec.BaseCPU+wave*9))
			ramRatio := math.Max(0.10, math.Min(0.92, spec.BaseRAM+wave*0.05))
			tsStore.EnqueueMetric(ts.MetricRow{
				NodeID:      node.ID,
				TS:          t,
				CPU:         cpu,
				RAMUsed:     int64(float64(spec.MemTotal) * ramRatio),
				DiskUsed:    int64(float64(spec.DiskTotal) * (0.38 + float64(idx)*0.06)),
				NetInBps:    spec.BaseNetIn + int64(wave*float64(spec.BaseNetIn)*0.25),
				NetOutBps:   spec.BaseNetOut + int64(wave*float64(spec.BaseNetOut)*0.25),
				NetTotalIn:  used / 2,
				NetTotalOut: used / 2,
				Load1:       math.Max(0.1, cpu/45.0),
				Uptime:      int64((18+idx*11)*86400 - step*300),
			})
			for pIdx, p := range probes {
				baseLat := 18.0 + float64((idx+pIdx)*14)
				tsStore.EnqueueProbe(ts.ProbeRow{
					NodeID:    node.ID,
					TaskID:    p.ID,
					TS:        t,
					LatencyMs: baseLat + math.Abs(wave)*8,
				})
			}
		}
		_ = tsStore.Flush()

		if spec.Online {
			h.HandleTelemetry(node.ID, protocol.TelemetryReport{
				SyncedVersion: 1,
				Live: protocol.LiveSnapshot{
					TS:          now,
					CPU:         spec.BaseCPU,
					RAMUsed:     int64(float64(spec.MemTotal) * spec.BaseRAM),
					DiskUsed:    int64(float64(spec.DiskTotal) * (0.38 + float64(idx)*0.06)),
					NetInBps:    spec.BaseNetIn,
					NetOutBps:   spec.BaseNetOut,
					NetTotalIn:  used / 2,
					NetTotalOut: used / 2,
					Load1:       spec.BaseCPU / 40.0,
					Uptime:      int64((18 + idx*11) * 86400),
				},
			})
		}
	}

	h.InvalidateNodesCache()
	return nodeIDs, nil
}

// StartSimulator continuously feeds subtle fluctuating telemetry for online demo nodes.
func StartSimulator(ctx context.Context, h *hub.Hub, nodeIDs []string) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()

	tick := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			tick++
			now := time.Now().Unix()
			for i, id := range nodeIDs {
				if i >= len(demoFleet) || !demoFleet[i].Online {
					continue
				}
				spec := demoFleet[i]
				jitter := (rand.Float64() - 0.5) * 8.0
				cpu := math.Max(4, math.Min(92, spec.BaseCPU+math.Sin(float64(tick+i)*0.3)*6+jitter))
				ramRatio := math.Max(0.15, math.Min(0.90, spec.BaseRAM+(rand.Float64()-0.5)*0.04))
				netFactor := 0.75 + rand.Float64()*0.55
				h.HandleTelemetry(id, protocol.TelemetryReport{
					SyncedVersion: 1,
					Live: protocol.LiveSnapshot{
						TS:          now,
						CPU:         math.Round(cpu*10) / 10,
						RAMUsed:     int64(float64(spec.MemTotal) * ramRatio),
						DiskUsed:    int64(float64(spec.DiskTotal) * (0.38 + float64(i)*0.06)),
						NetInBps:    int64(float64(spec.BaseNetIn) * netFactor),
						NetOutBps:   int64(float64(spec.BaseNetOut) * netFactor),
						NetTotalIn:  (spec.UsedGB << 29) + int64(tick)*spec.BaseNetIn,
						NetTotalOut: (spec.UsedGB << 29) + int64(tick)*spec.BaseNetOut,
						Load1:       math.Round((cpu/42.0)*100) / 100,
						Uptime:      int64((18+i*11)*86400 + tick*3),
					},
				})
			}
		}
	}
}
