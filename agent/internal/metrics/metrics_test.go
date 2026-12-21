package metrics

import (
	"context"
	"testing"
	"time"
)

func TestCollectSanity(t *testing.T) {
	s, err := NewCollector().Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if s.CPUPercent < 0 || s.CPUPercent > 100 {
		t.Errorf("cpu %v out of range", s.CPUPercent)
	}
	if s.Mem.Total == 0 || s.Mem.Used > s.Mem.Total {
		t.Errorf("mem %+v", s.Mem)
	}
	if len(s.Disk) == 0 {
		t.Error("expected at least one disk")
	}
	if len(s.Load) != 3 {
		t.Errorf("load %v", s.Load)
	}
	if s.UptimeSec == 0 {
		t.Error("uptime zero")
	}
}

func TestCollectReusesAFreshSnapshotAndDoesNotBlock(t *testing.T) {
	c := NewCollector()
	a, err := c.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	for i := 0; i < 50; i++ {
		b, err := c.Collect(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		b.Load[0] = 999 // a caller changing its copy must not change what others see
		if b.Mem.Total != a.Mem.Total {
			t.Fatal("snapshot changed between calls within the same second")
		}
	}
	if d := time.Since(start); d > 200*time.Millisecond {
		t.Errorf("50 repeated calls took %v; they should be served from the shared snapshot", d)
	}
	if again, _ := c.Collect(context.Background()); again.Load[0] == 999 {
		t.Error("callers share the snapshot's slices")
	}
}

func TestSecondReadingDoesNotWaitForASample(t *testing.T) {
	c := NewCollector()
	if _, err := c.Collect(context.Background()); err != nil {
		t.Fatal(err)
	}
	time.Sleep(maxAge + 50*time.Millisecond)
	start := time.Now()
	s, err := c.Collect(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > 150*time.Millisecond {
		t.Errorf("a refreshed reading took %v; it must not block on a CPU sample", d)
	}
	if s.CPUPercent < 0 || s.CPUPercent > 100 {
		t.Errorf("cpu %v", s.CPUPercent)
	}
}
