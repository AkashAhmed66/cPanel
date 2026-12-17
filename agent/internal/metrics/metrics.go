// Package metrics collects host resource metrics.
package metrics

import (
	"context"
	"time"

	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/shirou/gopsutil/v4/mem"
	"github.com/shirou/gopsutil/v4/net"
)

type Mem struct {
	Used  uint64 `json:"used"`
	Total uint64 `json:"total"`
}
type Disk struct {
	Mount string `json:"mount"`
	Used  uint64 `json:"used"`
	Total uint64 `json:"total"`
}
type Net struct {
	RxBytes uint64 `json:"rxBytes"`
	TxBytes uint64 `json:"txBytes"`
}
type Snapshot struct {
	CPUPercent float64   `json:"cpuPercent"`
	Mem        Mem       `json:"mem"`
	Disk       []Disk    `json:"disk"`
	Net        Net       `json:"net"`
	Load       []float64 `json:"load"`
	UptimeSec  uint64    `json:"uptimeSec"`
}

type Collector struct{}

func NewCollector() *Collector { return &Collector{} }

func (c *Collector) Collect(ctx context.Context) (*Snapshot, error) {
	s := &Snapshot{Load: []float64{0, 0, 0}, Disk: []Disk{}}
	if p, err := cpu.PercentWithContext(ctx, 250*time.Millisecond, false); err == nil && len(p) > 0 {
		s.CPUPercent = clamp(p[0])
	}
	vm, err := mem.VirtualMemoryWithContext(ctx)
	if err != nil {
		return nil, err
	}
	s.Mem = Mem{Used: vm.Total - vm.Available, Total: vm.Total}
	if parts, err := disk.PartitionsWithContext(ctx, false); err == nil {
		seen := map[string]bool{}
		for _, p := range parts {
			if seen[p.Mountpoint] {
				continue
			}
			seen[p.Mountpoint] = true
			if u, err := disk.UsageWithContext(ctx, p.Mountpoint); err == nil && u.Total > 0 {
				s.Disk = append(s.Disk, Disk{Mount: p.Mountpoint, Used: u.Used, Total: u.Total})
			}
		}
	}
	if io, err := net.IOCountersWithContext(ctx, false); err == nil && len(io) > 0 {
		s.Net = Net{RxBytes: io[0].BytesRecv, TxBytes: io[0].BytesSent}
	}
	if l, err := load.AvgWithContext(ctx); err == nil {
		s.Load = []float64{l.Load1, l.Load5, l.Load15}
	}
	if up, err := host.UptimeWithContext(ctx); err == nil {
		s.UptimeSec = up
	}
	return s, nil
}

func clamp(v float64) float64 {
	if v < 0 {
		return 0
	}
	if v > 100 {
		return 100
	}
	return v
}
