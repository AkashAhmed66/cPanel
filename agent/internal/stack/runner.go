package stack

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/panel/agent/internal/registry"
)

type Spec struct {
	Name       string            `json:"name"`
	Compose    string            `json:"compose"`
	Env        map[string]string `json:"env"`
	AppID      string            `json:"appId"`
	Pull       bool              `json:"pull"`
	Route      *Route            `json:"route"` // optional: attach one service to the shared apps network
	Registries []registry.Auth   `json:"registries"`
}

// Route puts one service on the shared apps network under a stable alias so the public nginx can reach it.
type Route struct {
	Service string `json:"service"`
	Alias   string `json:"alias"`
}

type ServiceStatus struct {
	Service   string `json:"service"`
	Container string `json:"container"`
	State     string `json:"state"`
	Health    string `json:"health,omitempty"`
	ExitCode  int    `json:"exitCode"`
	Ports     []Port `json:"ports"`
}

// Runner is what the HTTP layer may do with stacks.
type Runner interface {
	// Validate resolves the compose file and returns the normalised config plus policy errors.
	Validate(ctx context.Context, s Spec) (map[string]any, []string, error)
	Up(ctx context.Context, s Spec, w io.Writer) error
	Status(ctx context.Context, name string) ([]ServiceStatus, error)
	Action(ctx context.Context, name, action string) error
	Logs(ctx context.Context, name, service string, tail int) (string, error)
	Down(ctx context.Context, name string, volumes bool) error
}

var ErrCompose = errors.New("compose error")

type ExecRunner struct{ Bin string }

func (r *ExecRunner) bin() string {
	if r.Bin != "" {
		return r.Bin
	}
	return "docker"
}

func dockerConfigFor(regs []registry.Auth, dir string) (string, error) {
	if len(regs) == 0 {
		return "", nil
	}
	auths := map[string]map[string]string{}
	for _, g := range regs {
		auths[g.Address()] = map[string]string{"auth": base64.StdEncoding.EncodeToString([]byte(g.Username + ":" + g.Password))}
	}
	b, _ := json.Marshal(map[string]any{"auths": auths})
	d := filepath.Join(dir, "dockercfg")
	if err := os.MkdirAll(d, 0o700); err != nil {
		return "", err
	}
	return d, os.WriteFile(filepath.Join(d, "config.json"), b, 0o600)
}

func envFile(env map[string]string) string {
	keys := make([]string, 0, len(env))
	for k := range env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		// .env syntax: single-quote the value so "$" and spaces stay literal; a value cannot contain "'" safely
		b.WriteString(k + "='" + strings.ReplaceAll(env[k], "'", `'\''`) + "'\n")
	}
	return b.String()
}

func (r *ExecRunner) run(ctx context.Context, timeout time.Duration, dockerCfg string, stdout, stderr io.Writer, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, r.bin(), append([]string{"compose", "--ansi", "never"}, args...)...)
	cmd.Env = os.Environ()
	if dockerCfg != "" {
		cmd.Env = append(cmd.Env, "DOCKER_CONFIG="+dockerCfg)
	}
	cmd.Stdout, cmd.Stderr = stdout, stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return errors.New("docker compose timed out")
		}
		return fmt.Errorf("%w: %v", ErrCompose, err)
	}
	return nil
}

func (r *ExecRunner) normalise(ctx context.Context, s Spec, dir string) (map[string]any, error) {
	if err := os.WriteFile(filepath.Join(dir, "compose.yml"), []byte(s.Compose), 0o600); err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte(envFile(s.Env)), 0o600); err != nil {
		return nil, err
	}
	var out, errb bytes.Buffer
	err := r.run(ctx, 60*time.Second, "", &out, &errb, "-p", s.Name, "--project-directory", dir, "-f", filepath.Join(dir, "compose.yml"), "--env-file", filepath.Join(dir, ".env"), "config", "--format", "json")
	if err != nil {
		msg := strings.TrimSpace(errb.String())
		if msg == "" {
			msg = err.Error()
		}
		return nil, errors.New(msg)
	}
	var cfg map[string]any
	if err := json.Unmarshal(out.Bytes(), &cfg); err != nil {
		return nil, fmt.Errorf("could not read the resolved compose file: %w", err)
	}
	return cfg, nil
}

func (r *ExecRunner) Validate(ctx context.Context, s Spec) (map[string]any, []string, error) {
	dir, err := os.MkdirTemp("", "panel-stack-")
	if err != nil {
		return nil, nil, err
	}
	defer os.RemoveAll(dir)
	cfg, err := r.normalise(ctx, s, dir)
	if err != nil {
		return nil, []string{err.Error()}, nil
	}
	return cfg, Validate(cfg, s.Name), nil
}

func (r *ExecRunner) Up(ctx context.Context, s Spec, w io.Writer) error {
	dir, err := os.MkdirTemp("", "panel-stack-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir) // holds the .env file with secrets; never leave it behind
	cfg, err := r.normalise(ctx, s, dir)
	if err != nil {
		return err
	}
	if errs := Validate(cfg, s.Name); len(errs) > 0 {
		return errors.New("compose file rejected: " + strings.Join(errs, "; "))
	}
	final, err := Overrides(cfg, s.Name, s.AppID, s.Route)
	if err != nil {
		return err
	}
	override := filepath.Join(dir, "panel-labels.json")
	if err := os.WriteFile(override, final, 0o600); err != nil {
		return err
	}
	dc, err := dockerConfigFor(s.Registries, dir)
	if err != nil {
		return err
	}
	if s.Route != nil {
		// the external apps network must exist before compose can attach a service to it
		if err := exec.CommandContext(ctx, r.bin(), "network", "inspect", AppsNetwork).Run(); err != nil {
			if out, err := exec.CommandContext(ctx, r.bin(), "network", "create", "--label", "panel.managed=true", AppsNetwork).CombinedOutput(); err != nil {
				return fmt.Errorf("could not create the apps network: %s", strings.TrimSpace(string(out)))
			}
		}
	}
	pull := "missing"
	if s.Pull {
		pull = "always"
	}
	return r.run(ctx, 15*time.Minute, dc, w, w, "-p", s.Name, "--project-directory", dir, "-f", filepath.Join(dir, "compose.yml"), "-f", override, "--env-file", filepath.Join(dir, ".env"), "up", "-d", "--remove-orphans", "--pull", pull)
}

func (r *ExecRunner) Status(ctx context.Context, name string) ([]ServiceStatus, error) {
	var out, errb bytes.Buffer
	if err := r.run(ctx, 60*time.Second, "", &out, &errb, "-p", name, "ps", "--all", "--format", "json"); err != nil {
		return nil, fmt.Errorf("%w: %s", ErrCompose, strings.TrimSpace(errb.String()))
	}
	return ParsePS(out.Bytes())
}

// ParsePS accepts both a JSON array and newline-delimited JSON (differs between compose versions).
func ParsePS(b []byte) ([]ServiceStatus, error) {
	type pub struct {
		TargetPort    int
		PublishedPort int
	}
	type row struct {
		Name, Service, State, Health string
		ExitCode                     int
		Publishers                   []pub
	}
	var rows []row
	b = bytes.TrimSpace(b)
	if len(b) > 0 && b[0] == '[' {
		if err := json.Unmarshal(b, &rows); err != nil {
			return nil, err
		}
	} else {
		for _, line := range bytes.Split(b, []byte("\n")) {
			line = bytes.TrimSpace(line)
			if len(line) == 0 {
				continue
			}
			var r row
			if err := json.Unmarshal(line, &r); err != nil {
				return nil, err
			}
			rows = append(rows, r)
		}
	}
	out := []ServiceStatus{}
	for _, r := range rows {
		st := ServiceStatus{Service: r.Service, Container: r.Name, State: r.State, Health: r.Health, ExitCode: r.ExitCode, Ports: []Port{}}
		seen := map[Port]bool{}
		for _, p := range r.Publishers {
			if p.PublishedPort == 0 {
				continue
			}
			x := Port{Private: p.TargetPort, Public: p.PublishedPort}
			if !seen[x] {
				seen[x] = true
				st.Ports = append(st.Ports, x)
			}
		}
		out = append(out, st)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Service < out[j].Service })
	return out, nil
}

func (r *ExecRunner) Action(ctx context.Context, name, action string) error {
	if action != "start" && action != "stop" && action != "restart" {
		return errors.New("unsupported action")
	}
	var errb bytes.Buffer
	if err := r.run(ctx, 3*time.Minute, "", io.Discard, &errb, "-p", name, action); err != nil {
		return fmt.Errorf("%w: %s", ErrCompose, strings.TrimSpace(errb.String()))
	}
	return nil
}

func (r *ExecRunner) Logs(ctx context.Context, name, service string, tail int) (string, error) {
	args := []string{"-p", name, "logs", "--no-color", "--timestamps", "--tail", fmt.Sprint(tail)}
	if service != "" {
		if !ServiceRe.MatchString(service) {
			return "", errors.New("invalid service name")
		}
		args = append(args, service)
	}
	var out, errb bytes.Buffer
	if err := r.run(ctx, 60*time.Second, "", &out, &errb, args...); err != nil {
		return "", fmt.Errorf("%w: %s", ErrCompose, strings.TrimSpace(errb.String()))
	}
	return out.String(), nil
}

func (r *ExecRunner) Down(ctx context.Context, name string, volumes bool) error {
	args := []string{"-p", name, "down", "--remove-orphans"}
	if volumes {
		args = append(args, "-v")
	}
	var errb bytes.Buffer
	if err := r.run(ctx, 5*time.Minute, "", io.Discard, &errb, args...); err != nil {
		return fmt.Errorf("%w: %s", ErrCompose, strings.TrimSpace(errb.String()))
	}
	return nil
}
