package alert

import (
	"testing"
	"time"
)

func TestIsInQuietHours(t *testing.T) {
	// Overnight window 23:00-07:00
	t2330 := time.Date(2026, 4, 15, 23, 30, 0, 0, time.Local)
	t0300 := time.Date(2026, 4, 15, 3, 0, 0, 0, time.Local)
	t1200 := time.Date(2026, 4, 15, 12, 0, 0, 0, time.Local)

	if !IsInQuietHours("23:00-07:00", t2330) {
		t.Fatalf("expected 23:30 to be inside 23:00-07:00")
	}
	if !IsInQuietHours("23:00-07:00", t0300) {
		t.Fatalf("expected 03:00 to be inside 23:00-07:00")
	}
	if IsInQuietHours("23:00-07:00", t1200) {
		t.Fatalf("expected 12:00 to be outside 23:00-07:00")
	}

	// Same-day window 01:00-05:00
	if !IsInQuietHours("01:00-05:00", t0300) {
		t.Fatalf("expected 03:00 to be inside 01:00-05:00")
	}
	if IsInQuietHours("01:00-05:00", t1200) {
		t.Fatalf("expected 12:00 to be outside 01:00-05:00")
	}

	// Empty or malformed returns false
	if IsInQuietHours("", t2330) || IsInQuietHours("invalid", t2330) {
		t.Fatalf("empty/invalid quiet hours should return false")
	}
}
