package traffic

import (
	"math"
	"time"
)

// Ledger 记录单节点当前计费月度周期的流量基线、单调增量与人工校准偏移。
type Ledger struct {
	PeriodKey   string
	AccIn       int64
	AccOut      int64
	OffsetIn    int64
	OffsetOut   int64
	LastRawIn   int64
	LastRawOut  int64
	LastUptime  int64
	Initialized bool
}

// EffectiveIn 返回当前周期生效的入站流量（累计增量 + 校准偏移，下限为 0）。
func (l Ledger) EffectiveIn() int64 {
	v := l.AccIn + l.OffsetIn
	if v < 0 {
		return 0
	}
	return v
}

// EffectiveOut 返回当前周期生效的出站流量（累计增量 + 校准偏移，下限为 0）。
func (l Ledger) EffectiveOut() int64 {
	v := l.AccOut + l.OffsetOut
	if v < 0 {
		return 0
	}
	return v
}

// ClampResetDay 将每月重置日约束在 [1, 31] 范围内。
func ClampResetDay(day int) int {
	if day < 1 {
		return 1
	}
	if day > 31 {
		return 31
	}
	return day
}

func daysInMonth(year int, month time.Month, loc *time.Location) int {
	return time.Date(year, month+1, 0, 0, 0, 0, 0, loc).Day()
}

// PeriodKey 根据当前时间（保留其时区）与每月重置日计算当前流量账单周期标识（如 "2026-12-01"）。
// 对 29/30/31 号重置日在小月自动对齐当月最后一天。
func formatYMD(y, m, d int) string {
	var buf [10]byte
	buf[0] = byte('0' + (y/1000)%10)
	buf[1] = byte('0' + (y/100)%10)
	buf[2] = byte('0' + (y/10)%10)
	buf[3] = byte('0' + y%10)
	buf[4] = '-'
	buf[5] = byte('0' + (m/10)%10)
	buf[6] = byte('0' + m%10)
	buf[7] = '-'
	buf[8] = byte('0' + (d/10)%10)
	buf[9] = byte('0' + d%10)
	return string(buf[:])
}

func PeriodKey(now time.Time, resetDay int) string {
	rd := ClampResetDay(resetDay)
	loc := now.Location()
	y, m, d := now.Date()
	curBoundaryDay := min(rd, daysInMonth(y, m, loc))
	if d < curBoundaryDay {
		prev := time.Date(y, m, 1, 0, 0, 0, 0, loc).AddDate(0, -1, 0)
		prevBoundaryDay := min(rd, daysInMonth(prev.Year(), prev.Month(), loc))
		return formatYMD(prev.Year(), int(prev.Month()), prevBoundaryDay)
	}
	return formatYMD(y, int(m), curBoundaryDay)
}

// Advance 更新节点月度流量账本（无 uptime 信息时回退启发式重启判断）。
func Advance(prev Ledger, rawIn, rawOut int64, resetDay int, now time.Time) Ledger {
	return AdvanceWithUptime(prev, rawIn, rawOut, 0, resetDay, now)
}

// AdvanceWithUptime 更新节点月度流量账本，结合系统 Uptime 精确区分真重启与虚拟网卡抖动：
// 1. 首次接入建立账本时，继承系统网卡自开机以来的累计流量（rawIn / rawOut）；
// 2. 跨越每月重置日进入新计费周期时，清零周期增量与校准偏移，并以当前网卡计数为新基线；
// 3. 同周期内若 raw >= lastRaw，累加增量 raw - lastRaw；
// 4. 若 raw < lastRaw：当检测到 Uptime 明显回落（>5s）时确认为重启并累加 raw；
//    若 Uptime 未回落（或未提供 Uptime 且 raw >= lastRaw/2），视为网卡波动只更新基线不翻倍。
func AdvanceWithUptime(prev Ledger, rawIn, rawOut, uptime int64, resetDay int, now time.Time) Ledger {
	if rawIn < 0 {
		rawIn = 0
	}
	if rawOut < 0 {
		rawOut = 0
	}
	if uptime < 0 {
		uptime = 0
	}
	pk := PeriodKey(now, resetDay)
	if !prev.Initialized {
		return Ledger{
			PeriodKey:   pk,
			AccIn:       rawIn,
			AccOut:      rawOut,
			LastRawIn:   rawIn,
			LastRawOut:  rawOut,
			LastUptime:  uptime,
			Initialized: true,
		}
	}
	if prev.PeriodKey != pk {
		return Ledger{
			PeriodKey:   pk,
			AccIn:       0,
			AccOut:      0,
			OffsetIn:    0,
			OffsetOut:   0,
			LastRawIn:   rawIn,
			LastRawOut:  rawOut,
			LastUptime:  uptime,
			Initialized: true,
		}
	}

	// Ignore transient all-zero reads (e.g. NIC temporarily unreadable) so LastRaw stays intact.
	if rawIn == 0 && rawOut == 0 && (prev.LastRawIn > 0 || prev.LastRawOut > 0) {
		return prev
	}

	deltaIn, nextLastRawIn := advanceCounter(prev.LastRawIn, rawIn, prev.LastUptime, uptime)
	deltaOut, nextLastRawOut := advanceCounter(prev.LastRawOut, rawOut, prev.LastUptime, uptime)
	nextUptime := prev.LastUptime
	if uptime > 0 {
		nextUptime = uptime
	}

	return Ledger{
		PeriodKey:   pk,
		AccIn:       prev.AccIn + deltaIn,
		AccOut:      prev.AccOut + deltaOut,
		OffsetIn:    prev.OffsetIn,
		OffsetOut:   prev.OffsetOut,
		LastRawIn:   nextLastRawIn,
		LastRawOut:  nextLastRawOut,
		LastUptime:  nextUptime,
		Initialized: true,
	}
}

func advanceCounter(prevLastRaw, raw, prevUptime, uptime int64) (delta int64, nextLastRaw int64) {
	if prevLastRaw < 0 {
		// Calibration occurred while offline; capture first observed counter without inflating Acc.
		return 0, raw
	}
	if uptime > 0 && prevUptime > 0 {
		if prevUptime > 5 && uptime < prevUptime-5 {
			// Uptime dropped: confirmed host reboot / OS counter reset.
			return raw, raw
		}
		if raw >= prevLastRaw {
			return raw - prevLastRaw, raw
		}
		// Uptime did not drop: NIC filter change or virtual interface removal; rebase without double-counting.
		return 0, raw
	}
	if raw >= prevLastRaw {
		return raw - prevLastRaw, raw
	}
	if raw < prevLastRaw/2 {
		// Sharp drop toward zero without uptime info indicates host reboot.
		return raw, raw
	}
	// Minor dip (e.g. an ephemeral secondary interface vanished); adjust baseline without doubling usage.
	return 0, raw
}

// ComputeQuota 按五种口径统一计算节点流量配额使用量与使用率。
// limitType: sum | max | min | up | down
func ComputeQuota(totalIn, totalOut, limit int64, limitType string) (used int64, pct float64) {
	if totalIn < 0 {
		totalIn = 0
	}
	if totalOut < 0 {
		totalOut = 0
	}
	switch limitType {
	case "max":
		if totalIn >= totalOut {
			used = totalIn
		} else {
			used = totalOut
		}
	case "min":
		if totalIn <= totalOut {
			used = totalIn
		} else {
			used = totalOut
		}
	case "up":
		used = totalOut
	case "down":
		used = totalIn
	default: // "sum"
		used = totalIn + totalOut
	}
	if limit > 0 {
		pct = math.Round((float64(used)/float64(limit))*1000) / 10
	}
	return used, pct
}
