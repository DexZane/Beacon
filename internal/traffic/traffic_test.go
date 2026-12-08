package traffic

import (
	"testing"
	"time"
)

func TestComputeQuotaModes(t *testing.T) {
	inB := int64(300)
	outB := int64(700)
	limit := int64(1000)

	cases := []struct {
		mode     string
		wantUsed int64
		wantPct  float64
	}{
		{"sum", 1000, 100.0},
		{"max", 700, 70.0},
		{"min", 300, 30.0},
		{"up", 700, 70.0},
		{"down", 300, 30.0},
	}
	for _, tc := range cases {
		used, pct := ComputeQuota(inB, outB, limit, tc.mode)
		if used != tc.wantUsed || pct != tc.wantPct {
			t.Fatalf("mode %s: got (%d, %.1f), want (%d, %.1f)", tc.mode, used, pct, tc.wantUsed, tc.wantPct)
		}
	}
}

func TestLedgerMonthlyCycleAndRebootCompensation(t *testing.T) {
	resetDay := 15
	t1 := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)

	// 1. 首次接入：自动继承系统网卡自开机以来的历史累计流量
	l := Advance(Ledger{}, 500_000, 300_000, resetDay, t1)
	if l.AccIn != 500_000 || l.AccOut != 300_000 || l.PeriodKey != "2026-12-15" {
		t.Fatalf("initial baseline unexpected: %+v", l)
	}

	// 2. 正常递增：新增 1200 in / 800 out
	l = Advance(l, 501_200, 300_800, resetDay, t1.Add(10*time.Second))
	if l.AccIn != 501_200 || l.AccOut != 300_800 {
		t.Fatalf("normal delta unexpected: %+v", l)
	}

	// 3. 机器重启网卡计数归零后上报 450 in / 200 out：单调累加补偿不倒退
	l = Advance(l, 450, 200, resetDay, t1.Add(30*time.Second))
	if l.AccIn != 501_650 || l.AccOut != 301_000 {
		t.Fatalf("reboot monotonic compensation failed: %+v", l)
	}

	// 4. 次月重置日之前（1月14日）仍属同一账单周期
	beforeReset := time.Date(2027, 1, 14, 23, 59, 0, 0, time.UTC)
	l = Advance(l, 550, 300, resetDay, beforeReset)
	if l.PeriodKey != "2026-12-15" || l.AccIn != 501_750 || l.AccOut != 301_100 {
		t.Fatalf("before reset day should remain in 2026-12-15: %+v", l)
	}

	// 5. 跨过次月15日重置日：自动开启新周期并归零已用配额
	afterReset := time.Date(2027, 1, 15, 0, 1, 0, 0, time.UTC)
	l = Advance(l, 600, 350, resetDay, afterReset)
	if l.PeriodKey != "2027-01-15" || l.AccIn != 0 || l.AccOut != 0 {
		t.Fatalf("after reset day should start fresh period: %+v", l)
	}
}

func TestLedgerGuardsZeroGlitchOfflineCalibrationAndMinorDip(t *testing.T) {
	resetDay := 1
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	pk := PeriodKey(now, resetDay)

	// 1. Offline calibration sets LastRawIn/Out = -1; first reconnect adopts counter without inflating Acc.
	cal := Ledger{
		PeriodKey:   pk,
		AccIn:       10_000,
		AccOut:      20_000,
		LastRawIn:   -1,
		LastRawOut:  -1,
		Initialized: true,
	}
	l := Advance(cal, 500_000, 800_000, resetDay, now)
	if l.AccIn != 10_000 || l.AccOut != 20_000 || l.LastRawIn != 500_000 || l.LastRawOut != 800_000 {
		t.Fatalf("offline calibration baseline leaked boot bytes: %+v", l)
	}

	// 2. Transient all-zero telemetry preserves LastRaw and Acc.
	l = Advance(l, 0, 0, resetDay, now.Add(5*time.Second))
	if l.AccIn != 10_000 || l.AccOut != 20_000 || l.LastRawIn != 500_000 || l.LastRawOut != 800_000 {
		t.Fatalf("transient zero read corrupted ledger: %+v", l)
	}

	// 3. Minor downward dip (>= LastRaw/2, e.g. ephemeral NIC disappeared) must not add raw onto Acc.
	l = Advance(l, 450_000, 750_000, resetDay, now.Add(10*time.Second))
	if l.AccIn != 10_000 || l.AccOut != 20_000 || l.LastRawIn != 450_000 || l.LastRawOut != 750_000 {
		t.Fatalf("minor NIC dip inflated ledger: %+v", l)
	}

	// 4. Subsequent normal increment adds exact delta from new baseline.
	l = Advance(l, 451_500, 752_500, resetDay, now.Add(15*time.Second))
	if l.AccIn != 11_500 || l.AccOut != 22_500 {
		t.Fatalf("post-dip delta mismatch: %+v", l)
	}
}
