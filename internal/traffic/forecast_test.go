package traffic

import (
	"math"
	"testing"
	"time"
)

func TestComputeForecastNormalAndExceed(t *testing.T) {
	// 周期 2026-12-01 ~ 2027-01-01 (31 天)，已过 10 天，已用 100GB，限额 200GB
	now := time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)
	gb := int64(1024 * 1024 * 1024)

	fc := ComputeForecast(100*gb, 200*gb, 1, now)
	if fc.DaysElapsed != 10.0 || fc.DaysRemaining != 21.0 {
		t.Fatalf("unexpected elapsed/remaining: %+v", fc)
	}
	if fc.DailyAvgBytes != 10*gb {
		t.Fatalf("expected daily avg 10GB, got %d", fc.DailyAvgBytes)
	}
	if fc.ProjectedBytes != 310*gb {
		t.Fatalf("expected projected 310GB, got %d", fc.ProjectedBytes)
	}
	if !fc.WillExceed {
		t.Fatalf("expected WillExceed=true")
	}
	if math.Abs(fc.DaysUntilExhausted-10.0) > 0.1 {
		t.Fatalf("expected DaysUntilExhausted=10.0, got %.2f", fc.DaysUntilExhausted)
	}
	if fc.ProjectedPct != 155.0 {
		t.Fatalf("expected ProjectedPct=155.0, got %.1f", fc.ProjectedPct)
	}
}

func TestComputeForecastUnlimitedAndZeroUsage(t *testing.T) {
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	gb := int64(1024 * 1024 * 1024)

	unlimited := ComputeForecast(50*gb, 0, 1, now)
	if unlimited.DaysUntilExhausted != -1 || unlimited.WillExceed || unlimited.ProjectedPct != 0 {
		t.Fatalf("unexpected unlimited forecast: %+v", unlimited)
	}

	zero := ComputeForecast(0, 200*gb, 1, now)
	if zero.DaysUntilExhausted != -1 || zero.WillExceed || zero.DailyAvgBytes != 0 {
		t.Fatalf("unexpected zero usage forecast: %+v", zero)
	}

	exhausted := ComputeForecast(250*gb, 200*gb, 1, now)
	if exhausted.DaysUntilExhausted != 0 || !exhausted.WillExceed {
		t.Fatalf("expected exhausted forecast: %+v", exhausted)
	}
}
