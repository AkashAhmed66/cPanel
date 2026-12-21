// Package docker wraps the Docker Engine API behind a narrow, allowlisted interface.
// Nothing here executes arbitrary commands inside containers.
package docker

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/client"
	"github.com/docker/docker/errdefs"
	"github.com/docker/docker/pkg/stdcopy"
)

var ErrNotFound = errors.New("not found")
var ErrBadAction = errors.New("unsupported action")

type Port struct {
	Private int    `json:"private"`
	Public  int    `json:"public,omitempty"`
	Type    string `json:"type"`
}
type Container struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Image   string `json:"image"`
	State   string `json:"state"`
	Status  string `json:"status"`
	Created int64  `json:"created"`
	Ports   []Port `json:"ports"`
	// Labels are only the panel's own (panel.*) and the Compose project, enough to tell what a container belongs to. Other labels can carry secrets.
	Labels map[string]string `json:"labels"`
}
type Mount struct {
	Type, Source, Destination string
	RW                        bool
}
type Detail struct {
	Container
	RestartCount int      `json:"restartCount"`
	Health       string   `json:"health,omitempty"`
	Mounts       []Mount  `json:"mounts"`
	Networks     []string `json:"networks"`
}
type Stats struct {
	CPUPercent float64 `json:"cpuPercent"`
	MemUsed    uint64  `json:"memUsed"`
	MemLimit   uint64  `json:"memLimit"`
}

// API is what the HTTP layer may do with Docker. Env vars are deliberately never returned.
type API interface {
	List(ctx context.Context) ([]Container, error)
	Inspect(ctx context.Context, id string) (*Detail, error)
	Action(ctx context.Context, id, action string) error
	Logs(ctx context.Context, id string, tail int) (io.ReadCloser, error)
	Stats(ctx context.Context, id string) (*Stats, error)
}

type Engine struct{ c *client.Client }

func NewEngine() (*Engine, error) {
	c, err := client.NewClientWithOpts(client.FromEnv, client.WithAPIVersionNegotiation())
	if err != nil {
		return nil, err
	}
	return &Engine{c: c}, nil
}

func mapErr(err error) error {
	if err != nil && errdefs.IsNotFound(err) {
		return ErrNotFound
	}
	return err
}

// portsOf lists a container's ports once each. Docker reports a published port twice, once for IPv4 and once for IPv6, which made one
// container look as if it claimed the same host port as another.
func portsOf(in []container.Port) []Port {
	out := []Port{}
	seen := map[Port]bool{}
	for _, p := range in {
		q := Port{Private: int(p.PrivatePort), Public: int(p.PublicPort), Type: p.Type}
		if !seen[q] {
			seen[q] = true
			out = append(out, q)
		}
	}
	return out
}

func (e *Engine) List(ctx context.Context) ([]Container, error) {
	cs, err := e.c.ContainerList(ctx, container.ListOptions{All: true})
	if err != nil {
		return nil, err
	}
	out := make([]Container, 0, len(cs))
	for _, c := range cs {
		name := ""
		if len(c.Names) > 0 {
			name = strings.TrimPrefix(c.Names[0], "/")
		}
		ports := portsOf(c.Ports)
		out = append(out, Container{ID: c.ID, Name: name, Image: c.Image, State: c.State, Status: c.Status, Created: c.Created, Ports: ports, Labels: publicLabels(c.Labels)})
	}
	return out, nil
}

func (e *Engine) Inspect(ctx context.Context, id string) (*Detail, error) {
	r, err := e.c.ContainerInspect(ctx, id)
	if err != nil {
		return nil, mapErr(err)
	}
	d := &Detail{RestartCount: r.RestartCount, Mounts: []Mount{}, Networks: []string{}}
	d.ID, d.Name = r.ID, strings.TrimPrefix(r.Name, "/")
	if r.Config != nil {
		d.Image = r.Config.Image
	}
	if r.State != nil {
		d.State, d.Status = r.State.Status, r.State.Status
		if r.State.Health != nil {
			d.Health = r.State.Health.Status
		}
	}
	for _, m := range r.Mounts {
		d.Mounts = append(d.Mounts, Mount{Type: string(m.Type), Source: m.Source, Destination: m.Destination, RW: m.RW})
	}
	if r.NetworkSettings != nil {
		for n := range r.NetworkSettings.Networks {
			d.Networks = append(d.Networks, n)
		}
	}
	return d, nil
}

func (e *Engine) Action(ctx context.Context, id, action string) error {
	var err error
	switch action {
	case "start":
		err = e.c.ContainerStart(ctx, id, container.StartOptions{})
	case "stop":
		err = e.c.ContainerStop(ctx, id, container.StopOptions{})
	case "restart":
		err = e.c.ContainerRestart(ctx, id, container.StopOptions{})
	default:
		return ErrBadAction
	}
	return mapErr(err)
}

// Logs returns plain text; the Docker multiplexed stream is demultiplexed for non-TTY containers.
func (e *Engine) Logs(ctx context.Context, id string, tail int) (io.ReadCloser, error) {
	info, err := e.c.ContainerInspect(ctx, id)
	if err != nil {
		return nil, mapErr(err)
	}
	rc, err := e.c.ContainerLogs(ctx, id, container.LogsOptions{ShowStdout: true, ShowStderr: true, Tail: itoa(tail), Timestamps: true})
	if err != nil {
		return nil, mapErr(err)
	}
	if info.Config != nil && info.Config.Tty {
		return rc, nil
	}
	pr, pw := io.Pipe()
	go func() {
		_, err := stdcopy.StdCopy(pw, pw, rc)
		rc.Close()
		pw.CloseWithError(err)
	}()
	return pr, nil
}

func (e *Engine) Stats(ctx context.Context, id string) (*Stats, error) {
	r, err := e.c.ContainerStatsOneShot(ctx, id)
	if err != nil {
		return nil, mapErr(err)
	}
	defer r.Body.Close()
	var s container.StatsResponse
	if err := json.NewDecoder(r.Body).Decode(&s); err != nil {
		return nil, err
	}
	out := &Stats{MemLimit: s.MemoryStats.Limit, MemUsed: s.MemoryStats.Usage}
	cpuDelta := float64(s.CPUStats.CPUUsage.TotalUsage) - float64(s.PreCPUStats.CPUUsage.TotalUsage)
	sysDelta := float64(s.CPUStats.SystemUsage) - float64(s.PreCPUStats.SystemUsage)
	if sysDelta > 0 && cpuDelta > 0 {
		n := float64(s.CPUStats.OnlineCPUs)
		if n == 0 {
			n = 1
		}
		out.CPUPercent = cpuDelta / sysDelta * n * 100
	}
	return out, nil
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

func publicLabels(in map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range in {
		if strings.HasPrefix(k, "panel.") || k == "com.docker.compose.project" {
			out[k] = v
		}
	}
	return out
}
