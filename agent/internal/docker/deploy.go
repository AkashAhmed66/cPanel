package docker

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/docker/docker/api/types/build"
	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/api/types/registry"
	"github.com/docker/go-connections/nat"
	reg "github.com/panel/agent/internal/registry"
	"github.com/panel/agent/internal/validate"
)

const ManagedLabel = "panel.managed"

var ErrNotManaged = errors.New("container is not managed by the panel")

type PortMap struct {
	Container int    `json:"container"`
	Host      int    `json:"host"` // 0 = let Docker pick a free port
	Bind      string `json:"bind"` // "" or "0.0.0.0" = all interfaces, "127.0.0.1" = this machine only
}

// Healthcheck is run by Docker inside the container, so a service is only "healthy" when it really answers.
type Healthcheck struct {
	Test           []string `json:"test"` // ["CMD", ...] or ["CMD-SHELL", "..."]
	IntervalSec    int      `json:"intervalSec"`
	TimeoutSec     int      `json:"timeoutSec"`
	Retries        int      `json:"retries"`
	StartPeriodSec int      `json:"startPeriodSec"`
}
type VolumeMount struct {
	Name   string `json:"name"`
	Target string `json:"target"`
}

// RunSpec is the only way to create a container. Privileged mode, host binds, host networking,
// capabilities and devices cannot be expressed here on purpose.
type RunSpec struct {
	Name     string            `json:"name"`
	Image    string            `json:"image"`
	Env      map[string]string `json:"env"`
	Ports    []PortMap         `json:"ports"`
	Volumes  []VolumeMount     `json:"volumes"`
	Restart  string            `json:"restart"` // no | always | unless-stopped | on-failure
	MemoryMB int64             `json:"memoryMb"`
	CPUs     float64           `json:"cpus"`
	Labels   map[string]string `json:"labels"`
	Network  string            `json:"network"` // optional panel network to join (e.g. panel-apps)
	Aliases  []string          `json:"aliases"`
	// ExtraNetworks are additional panel networks (for example a database's private network) the container also joins.
	ExtraNetworks []string     `json:"extraNetworks"`
	Command       []string     `json:"command"` // optional argv replacing the image's default command (the entrypoint is never replaced)
	Healthcheck   *Healthcheck `json:"healthcheck"`
	Nofile        int          `json:"nofile"` // open-files limit; 0 = Docker's default
}

type BuildOpts struct {
	Tag        string
	Dockerfile string
	BuildArgs  map[string]string
	Auths      []reg.Auth // credentials for private base images
}

// Deployer is the deployment-side surface of the engine.
type Deployer interface {
	Pull(ctx context.Context, ref string, auth *reg.Auth, w io.Writer) error
	CheckRegistry(ctx context.Context, a reg.Auth) error
	Build(ctx context.Context, tarCtx io.Reader, o BuildOpts, w io.Writer) error
	Run(ctx context.Context, s RunSpec) (*Detail, error)
	Remove(ctx context.Context, id string) error
	AttachNetwork(ctx context.Context, containerID, network, alias string) error
	RemoveVolume(ctx context.Context, name string) error
	RemoveNetwork(ctx context.Context, name string) error
}

// MailHostPorts are the only privileged host ports a container may publish, and only when it carries the
// panel.service=mail label: the standard mail protocol ports (SMTP, submission, IMAP, POP3, ManageSieve).
var MailHostPorts = map[int]bool{25: true, 110: true, 143: true, 465: true, 587: true, 993: true, 995: true, 4190: true}

func (s *RunSpec) Validate() error {
	if err := validate.ContainerRef(s.Name); err != nil {
		return err
	}
	if err := validate.ImageRef(s.Image); err != nil {
		return err
	}
	for k := range s.Env {
		if err := validate.EnvKey(k); err != nil {
			return err
		}
	}
	if len(s.Ports) > 20 || len(s.Volumes) > 20 {
		return errors.New("too many ports or volumes")
	}
	for _, p := range s.Ports {
		if p.Container < 1 || p.Container > 65535 {
			return errors.New("invalid port mapping (host ports must be 1024-65535)")
		}
		if p.Host != 0 && (p.Host < 1024 || p.Host > 65535) && !(s.Labels["panel.service"] == "mail" && MailHostPorts[p.Host]) {
			return errors.New("invalid port mapping (host ports must be 1024-65535)")
		}
	}
	for _, v := range s.Volumes {
		if err := validate.VolumeName(v.Name); err != nil {
			return err
		}
		if err := validate.MountTarget(v.Target); err != nil {
			return err
		}
	}
	if s.Network != "" && !ValidNetwork(s.Network) {
		return errors.New("invalid network")
	}
	if len(s.Aliases) > 5 {
		return errors.New("too many aliases")
	}
	for _, a := range s.Aliases {
		if !ValidAlias(a) {
			return errors.New("invalid network alias")
		}
	}
	if len(s.ExtraNetworks) > 4 {
		return errors.New("too many extra networks")
	}
	for _, n := range s.ExtraNetworks {
		if !ValidNetwork(n) {
			return errors.New("invalid extra network")
		}
	}
	if len(s.Command) > 10 {
		return errors.New("command is too long")
	}
	for _, c := range s.Command {
		if len(c) > 800 || strings.ContainsRune(c, 0) {
			return errors.New("invalid command argument")
		}
	}
	if h := s.Healthcheck; h != nil {
		if len(h.Test) < 2 || len(h.Test) > 8 || (h.Test[0] != "CMD" && h.Test[0] != "CMD-SHELL") {
			return errors.New("healthcheck test must be CMD or CMD-SHELL with a command")
		}
		for _, t := range h.Test {
			if len(t) > 800 || strings.ContainsRune(t, 0) {
				return errors.New("invalid healthcheck argument")
			}
		}
		if h.IntervalSec < 1 || h.IntervalSec > 300 || h.TimeoutSec < 1 || h.TimeoutSec > 120 || h.Retries < 1 || h.Retries > 50 || h.StartPeriodSec < 0 || h.StartPeriodSec > 600 {
			return errors.New("healthcheck timings out of range")
		}
	}
	if s.Nofile < 0 || s.Nofile > 1048576 {
		return errors.New("invalid open-files limit")
	}
	for _, p := range s.Ports {
		if p.Bind != "" && p.Bind != "0.0.0.0" && p.Bind != "127.0.0.1" {
			return errors.New("port bind must be 0.0.0.0 or 127.0.0.1")
		}
	}
	switch s.Restart {
	case "", "no", "always", "unless-stopped", "on-failure":
	default:
		return errors.New("invalid restart policy")
	}
	if s.MemoryMB < 0 || s.MemoryMB > 262144 || s.CPUs < 0 || s.CPUs > 256 {
		return errors.New("invalid resource limits")
	}
	return nil
}

// streamJSON copies a Docker JSON progress stream to w as readable lines and returns the first error.
func streamJSON(r io.Reader, w io.Writer) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	last := map[string]string{}
	for sc.Scan() {
		var m struct {
			Stream, Status, ID, Error string
			ProgressDetail            struct{ Current int64 }
		}
		if json.Unmarshal(sc.Bytes(), &m) != nil {
			continue
		}
		if m.Error != "" {
			return errors.New(strings.TrimSpace(m.Error))
		}
		switch {
		case m.Stream != "":
			fmt.Fprint(w, m.Stream)
			if !strings.HasSuffix(m.Stream, "\n") {
				fmt.Fprintln(w)
			}
		case m.Status != "" && m.ProgressDetail.Current == 0 && last[m.ID] != m.Status:
			last[m.ID] = m.Status
			fmt.Fprintln(w, strings.TrimSpace(m.ID+" "+m.Status))
		}
	}
	return sc.Err()
}

func toAuthConfig(a reg.Auth) registry.AuthConfig {
	return registry.AuthConfig{Username: a.Username, Password: a.Password, ServerAddress: a.Address()}
}

// CheckRegistry verifies credentials with the registry itself.
func (e *Engine) CheckRegistry(ctx context.Context, a reg.Auth) error {
	if err := a.Validate(); err != nil {
		return err
	}
	_, err := e.c.RegistryLogin(ctx, toAuthConfig(a))
	return err
}

func (e *Engine) Pull(ctx context.Context, ref string, auth *reg.Auth, w io.Writer) error {
	if err := validate.ImageRef(ref); err != nil {
		return err
	}
	opts := image.PullOptions{}
	if auth != nil {
		if err := auth.Validate(); err != nil {
			return err
		}
		enc, err := registry.EncodeAuthConfig(toAuthConfig(*auth))
		if err != nil {
			return err
		}
		opts.RegistryAuth = enc
	}
	rc, err := e.c.ImagePull(ctx, ref, opts)
	if err != nil {
		return err
	}
	defer rc.Close()
	return streamJSON(rc, w)
}

func (e *Engine) Build(ctx context.Context, tarCtx io.Reader, o BuildOpts, w io.Writer) error {
	args := map[string]*string{}
	for k, v := range o.BuildArgs {
		if err := validate.EnvKey(k); err != nil {
			return err
		}
		v := v
		args[k] = &v
	}
	df := o.Dockerfile
	if df == "" {
		df = "Dockerfile"
	}
	auths := map[string]registry.AuthConfig{}
	for _, a := range o.Auths {
		if err := a.Validate(); err != nil {
			return err
		}
		auths[a.Address()] = toAuthConfig(a)
	}
	res, err := e.c.ImageBuild(ctx, tarCtx, build.ImageBuildOptions{
		Tags: []string{o.Tag}, Dockerfile: df, BuildArgs: args, AuthConfigs: auths, Remove: true, ForceRemove: true,
		Memory: 2 << 30, // cap build memory; builds must not starve the host
	})
	if err != nil {
		return err
	}
	defer res.Body.Close()
	return streamJSON(res.Body, w)
}

func (e *Engine) Run(ctx context.Context, s RunSpec) (*Detail, error) {
	if err := s.Validate(); err != nil {
		return nil, err
	}
	labels := map[string]string{ManagedLabel: "true"}
	for k, v := range s.Labels {
		if strings.HasPrefix(k, "panel.") && k != ManagedLabel {
			labels[k] = v
		}
	}
	env := make([]string, 0, len(s.Env))
	for k, v := range s.Env {
		env = append(env, k+"="+v)
	}
	exposed, bindings := nat.PortSet{}, nat.PortMap{}
	for _, p := range s.Ports {
		np := nat.Port(strconv.Itoa(p.Container) + "/tcp")
		exposed[np] = struct{}{}
		host := ""
		if p.Host != 0 {
			host = strconv.Itoa(p.Host)
		}
		bind := p.Bind
		if bind == "" {
			bind = "0.0.0.0"
		}
		bindings[np] = append(bindings[np], nat.PortBinding{HostIP: bind, HostPort: host})
	}
	mounts := []mount.Mount{}
	for _, v := range s.Volumes {
		mounts = append(mounts, mount.Mount{Type: mount.TypeVolume, Source: v.Name, Target: v.Target})
	}
	rp := container.RestartPolicy{Name: container.RestartPolicyMode(s.Restart)}
	if s.Restart == "" || s.Restart == "no" {
		rp.Name = container.RestartPolicyDisabled
	}
	hc := &container.HostConfig{
		PortBindings: bindings, Mounts: mounts, RestartPolicy: rp,
		Resources:   container.Resources{Memory: s.MemoryMB << 20, NanoCPUs: int64(s.CPUs * 1e9)},
		SecurityOpt: []string{"no-new-privileges:true"},
	}
	cfg := &container.Config{Image: s.Image, Env: env, ExposedPorts: exposed, Labels: labels}
	if len(s.Command) > 0 {
		cfg.Cmd = s.Command
	}
	if h := s.Healthcheck; h != nil {
		cfg.Healthcheck = &container.HealthConfig{Test: h.Test, Interval: time.Duration(h.IntervalSec) * time.Second, Timeout: time.Duration(h.TimeoutSec) * time.Second, Retries: h.Retries, StartPeriod: time.Duration(h.StartPeriodSec) * time.Second}
	}
	if s.Nofile > 0 {
		hc.Resources.Ulimits = []*container.Ulimit{{Name: "nofile", Soft: int64(s.Nofile), Hard: int64(s.Nofile)}}
	}
	nc := &network.NetworkingConfig{}
	if s.Network != "" {
		if err := e.EnsureNetwork(ctx, s.Network); err != nil {
			return nil, err
		}
		hc.NetworkMode = container.NetworkMode(s.Network)
		nc.EndpointsConfig = map[string]*network.EndpointSettings{s.Network: {Aliases: s.Aliases}}
	}
	created, err := e.c.ContainerCreate(ctx, cfg, hc, nc, nil, s.Name)
	if err != nil {
		return nil, err
	}
	for _, n := range s.ExtraNetworks {
		if err := e.EnsureNetwork(ctx, n); err == nil {
			err = e.c.NetworkConnect(ctx, n, created.ID, &network.EndpointSettings{})
		}
		if err != nil {
			_ = e.c.ContainerRemove(ctx, created.ID, container.RemoveOptions{Force: true})
			return nil, err
		}
	}
	if err := e.c.ContainerStart(ctx, created.ID, container.StartOptions{}); err != nil {
		_ = e.c.ContainerRemove(ctx, created.ID, container.RemoveOptions{Force: true})
		return nil, err
	}
	return e.inspectWithPorts(ctx, created.ID)
}

// inspectWithPorts includes the published host ports, which Inspect (a summary view) omits.
func (e *Engine) inspectWithPorts(ctx context.Context, id string) (*Detail, error) {
	d, err := e.Inspect(ctx, id)
	if err != nil {
		return nil, err
	}
	r, err := e.c.ContainerInspect(ctx, id)
	if err != nil {
		return nil, mapErr(err)
	}
	d.Ports = []Port{}
	if r.NetworkSettings != nil {
		for p, bs := range r.NetworkSettings.Ports {
			for _, b := range bs {
				if hp, err := strconv.Atoi(b.HostPort); err == nil && b.HostIP != "::" {
					d.Ports = append(d.Ports, Port{Private: p.Int(), Public: hp, Type: p.Proto()})
				}
			}
		}
	}
	return d, nil
}

// Remove force-removes a container, but only one the panel created.
func (e *Engine) Remove(ctx context.Context, id string) error {
	r, err := e.c.ContainerInspect(ctx, id)
	if err != nil {
		return mapErr(err)
	}
	if r.Config == nil || r.Config.Labels[ManagedLabel] != "true" {
		return ErrNotManaged
	}
	return mapErr(e.c.ContainerRemove(ctx, id, container.RemoveOptions{Force: true}))
}
