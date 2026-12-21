// Package metrics collects host resource metrics.
package metrics

import (
	"context"
	"sync"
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

// maxAge is how long a snapshot is reused. Sampling the CPU used to block for 250 ms on every request, so a dashboard with a few tabs
// open (or a burst of requests) cost a quarter of a second each and piled up; now concurrent and repeated requests share one reading.
const maxAge = time.Second

type Collector struct {
	mu     sync.Mutex
	last   *Snapshot
	at     time.Time
	primed bool
}

func NewCollector() *Collector { return &Collector{} }

func (s *Snapshot) clone() *Snapshot {
	c := *s
	c.Disk = append([]Disk{}, s.Disk...)
	c.Load = append([]float64{}, s.Load...)
	return &c
}

func (c *Collector) Collect(ctx context.Context) (*Snapshot, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.last != nil && time.Since(c.at) < maxAge {
		return c.last.clone(), nil
	}
	s, err := c.collect(ctx)
	if err != nil {
		return nil, err
	}
	c.last, c.at = s, time.Now()
	return s.clone(), nil
}

func (c *Collector) collect(ctx context.Context) (*Snapshot, error) {
	s := &Snapshot{Load: []float64{0, 0, 0}, Disk: []Disk{}}
	// the first reading needs a short sample; later ones are the average since the previous reading, with no waiting
	interval := time.Duration(0)
	if !c.primed {
		interval = 250 * time.Millisecond
	}
	if p, err := cpu.PercentWithContext(ctx, interval, false); err == nil && len(p) > 0 {
		s.CPUPercent = clamp(p[0])
		c.primed = true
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
