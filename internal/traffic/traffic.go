package traffic

import (
	"fmt"
	"math"
	"time"
)

// Ledger 记录单节点当前计费月度周期的流量基线与单调累加值。
type Ledger struct {
	PeriodKey   string
	AccIn       int64
	AccOut      int64
	LastRawIn   int64
	LastRawOut  int64
	Initialized bool
}

// ClampResetDay 将每月重置日约束在 [1, 28] 范围内，避免大小月越界。
func ClampResetDay(day int) int {
	if day < 1 {
		return 1
	}
	if day > 28 {
		return 28
	}
	return day
}

// PeriodKey 根据当前时间与每月重置日计算当前流量账单周期标识（如 "2026-12-01"）。
func PeriodKey(now time.Time, resetDay int) string {
	rd := ClampResetDay(resetDay)
	u := now.UTC()
	y, m, d := u.Date()
	if d < rd {
		prev := time.Date(y, m, 1, 0, 0, 0, 0, time.UTC).AddDate(0, -1, 0)
		return fmt.Sprintf("%04d-%02d-%02d", prev.Year(), int(prev.Month()), rd)
	}
	return fmt.Sprintf("%04d-%02d-%02d", y, int(m), rd)
}

// Advance 更新节点月度流量账本：
// 1. 首次接入建立账本时，直接继承系统网卡自开机以来的累计流量（rawIn / rawOut），便于直接预估流量配额消耗；
// 2. 跨越每月重置日进入新计费周期时，重置周期累计值为 0 并以当前网卡计数为新基线；
// 3. 同周期内若 raw >= lastRaw，累加增量 raw - lastRaw；
// 4. 若机器重启或网卡计数归零导致 raw < lastRaw，自动将 raw 作为重启后增量做单调累加补偿，防止已用流量倒退。
func Advance(prev Ledger, rawIn, rawOut int64, resetDay int, now time.Time) Ledger {
	if rawIn < 0 {
		rawIn = 0
	}
	if rawOut < 0 {
		rawOut = 0
	}
	pk := PeriodKey(now, resetDay)
	if !prev.Initialized {
		return Ledger{
			PeriodKey:   pk,
			AccIn:       rawIn,
			AccOut:      rawOut,
			LastRawIn:   rawIn,
			LastRawOut:  rawOut,
			Initialized: true,
		}
	}
	if prev.PeriodKey != pk {
		return Ledger{
			PeriodKey:   pk,
			AccIn:       0,
			AccOut:      0,
			LastRawIn:   rawIn,
			LastRawOut:  rawOut,
			Initialized: true,
		}
	}

	// Ignore transient all-zero reads (e.g. NIC temporarily unreadable) so LastRaw stays intact.
	if rawIn == 0 && rawOut == 0 && (prev.LastRawIn > 0 || prev.LastRawOut > 0) {
		return prev
	}

	deltaIn, nextLastRawIn := advanceCounter(prev.LastRawIn, rawIn)
	deltaOut, nextLastRawOut := advanceCounter(prev.LastRawOut, rawOut)

	return Ledger{
		PeriodKey:   pk,
		AccIn:       prev.AccIn + deltaIn,
		AccOut:      prev.AccOut + deltaOut,
		LastRawIn:   nextLastRawIn,
		LastRawOut:  nextLastRawOut,
		Initialized: true,
	}
}

func advanceCounter(prevLastRaw, raw int64) (delta int64, nextLastRaw int64) {
	if prevLastRaw < 0 {
		// Calibration occurred while offline; capture first observed counter without inflating Acc.
		return 0, raw
	}
	if raw >= prevLastRaw {
		return raw - prevLastRaw, raw
	}
	if raw < prevLastRaw/2 {
		// Sharp drop toward zero indicates host reboot / OS counter reset.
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
