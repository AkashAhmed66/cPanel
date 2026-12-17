package metrics

import (
	"context"
	"testing"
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
