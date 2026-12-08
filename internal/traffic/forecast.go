package traffic

import (
	"math"
	"time"
)

// Forecast 描述节点当前计费周期的流量消耗速率与耗尽预测。
type Forecast struct {
	CycleStart         int64   `json:"cycle_start"`
	CycleEnd           int64   `json:"cycle_end"`
	DaysElapsed        float64 `json:"days_elapsed"`
	DaysRemaining      float64 `json:"days_remaining"`
	DailyAvgBytes      int64   `json:"daily_avg_bytes"`
	ProjectedBytes     int64   `json:"projected_bytes"`
	ProjectedPct       float64 `json:"projected_pct"`
	DaysUntilExhausted float64 `json:"days_until_exhausted"` // -1 表示不限量或当前速率为 0
	WillExceed         bool    `json:"will_exceed"`
}

// CycleBounds 返回给定时间与重置日所属的计费周期起止时间 [start, end)（UTC）。
func CycleBounds(now time.Time, resetDay int) (time.Time, time.Time) {
	rd := ClampResetDay(resetDay)
	u := now.UTC()
	y, m, d := u.Date()
	var start time.Time
	if d < rd {
		prev := time.Date(y, m, 1, 0, 0, 0, 0, time.UTC).AddDate(0, -1, 0)
		start = time.Date(prev.Year(), prev.Month(), rd, 0, 0, 0, 0, time.UTC)
	} else {
		start = time.Date(y, m, rd, 0, 0, 0, 0, time.UTC)
	}
	end := start.AddDate(0, 1, 0)
	return start, end
}

// ComputeForecast 基于当前周期已用流量与已过时长计算日均速率、月底预计用量与预计耗尽天数。
func ComputeForecast(usedBytes, limitBytes int64, resetDay int, now time.Time) Forecast {
	if usedBytes < 0 {
		usedBytes = 0
	}
	if limitBytes < 0 {
		limitBytes = 0
	}

	start, end := CycleBounds(now, resetDay)
	totalDays := end.Sub(start).Hours() / 24.0
	if totalDays < 1 {
		totalDays = 30
	}

	elapsedHours := now.UTC().Sub(start).Hours()
	if elapsedHours < 0 {
		elapsedHours = 0
	}
	daysElapsed := elapsedHours / 24.0
	daysRemaining := math.Max(0, end.Sub(now.UTC()).Hours()/24.0)

	// 为避免刚过重置日 1 分钟内出现极端抖动，计算日均速率时将分母下限钳位到 1 小时。
	effectiveDays := math.Max(1.0/24.0, daysElapsed)
	dailyAvg := float64(usedBytes) / effectiveDays
	projected := dailyAvg * totalDays

	var projectedPct float64
	daysUntilExhausted := -1.0
	willExceed := false

	if limitBytes > 0 {
		projectedPct = math.Round((projected/float64(limitBytes))*1000) / 10
		willExceed = projected > float64(limitBytes)
		if usedBytes >= limitBytes {
			daysUntilExhausted = 0
		} else if dailyAvg > 0 {
			remaining := float64(limitBytes - usedBytes)
			daysUntilExhausted = math.Round((remaining/dailyAvg)*10) / 10
		}
	}

	return Forecast{
		CycleStart:         start.Unix(),
		CycleEnd:           end.Unix(),
		DaysElapsed:        math.Round(daysElapsed*10) / 10,
		DaysRemaining:      math.Round(daysRemaining*10) / 10,
		DailyAvgBytes:      int64(math.Round(dailyAvg)),
		ProjectedBytes:     int64(math.Round(projected)),
		ProjectedPct:       projectedPct,
		DaysUntilExhausted: daysUntilExhausted,
		WillExceed:         willExceed,
	}
}
