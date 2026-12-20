package docker

import (
	"context"
	"errors"
	"fmt"
	"io"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/filters"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/volume"
	"github.com/docker/docker/errdefs"
	"github.com/docker/docker/pkg/stdcopy"

	"github.com/panel/agent/internal/validate"
)

// CI steps run user-written commands, which is the one place the agent runs code it did not write. The sandbox is therefore
// fixed here and cannot be loosened by a request: no Docker socket, no host mounts, no privileges, no capabilities, no panel
// network, bounded memory, CPU, processes, time and output. A step sees only its run's workspace volume and its cache volumes.
const (
	CILabel          = "panel.ci.run"
	ciWorkspace      = "/workspace"
	MaxCIStepSeconds = 4 * 3600
	MaxCILogBytes    = 8 << 20
	ciPids           = 1024
)

var (
	ciRunRe   = regexp.MustCompile(`^[a-z0-9]{6,40}$`)
	ciCacheRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,40}$`)
	ciPathRe  = regexp.MustCompile(`^[A-Za-z0-9._][A-Za-z0-9._/-]{0,120}$`)
)

func ValidCIRun(s string) bool   { return ciRunRe.MatchString(s) }
func ciVolume(run string) string { return "panel-ci-" + run }

// ValidCIVolume is what the generic volume-removal endpoint accepts for CI: a run's workspace or a pipeline's cache.
func ValidCIVolume(s string) bool {
	return (strings.HasPrefix(s, "panel-ci-") && ciRunRe.MatchString(strings.TrimPrefix(s, "panel-ci-"))) ||
		(strings.HasPrefix(s, "panel-cache-") && len(s) <= 120 && ciCacheRe.MatchString(strings.TrimPrefix(s, "panel-cache-")))
}

// CIMount mounts one cache volume (named per pipeline) inside the workspace.
type CIMount struct {
	Name string `json:"name"` // cache name, [a-z0-9-]
	Path string `json:"path"` // relative to the workspace
}

type CIStepSpec struct {
	Run         string            `json:"run"`
	Image       string            `json:"image"`
	Script      string            `json:"script"`
	Env         map[string]string `json:"env"`
	Workdir     string            `json:"workdir"` // relative to the workspace
	MemoryMB    int64             `json:"memoryMb"`
	CPUs        float64           `json:"cpus"`
	TimeoutSec  int               `json:"timeoutSec"`
	NoNetwork   bool              `json:"noNetwork"`
	CachePrefix string            `json:"cachePrefix"` // cache volumes are named panel-cache-<prefix>-<name>
	Caches      []CIMount         `json:"caches"`
}

type CIStepResult struct {
	ExitCode  int  `json:"exitCode"`
	TimedOut  bool `json:"timedOut"`
	Canceled  bool `json:"canceled"`
	Truncated bool `json:"truncated"`
}

func relPath(p string) error {
	if p == "" {
		return nil
	}
	if !ciPathRe.MatchString(p) || strings.HasPrefix(p, "/") {
		return errors.New("invalid path")
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return errors.New("invalid path")
		}
	}
	return nil
}

func (s *CIStepSpec) Validate() error {
	if !ValidCIRun(s.Run) {
		return errors.New("invalid run id")
	}
	if err := validate.ImageRef(s.Image); err != nil {
		return err
	}
	if strings.TrimSpace(s.Script) == "" || len(s.Script) > 256<<10 || strings.ContainsRune(s.Script, 0) {
		return errors.New("a script of at most 256 KB is required")
	}
	if len(s.Env) > 200 {
		return errors.New("too many environment variables")
	}
	for k, v := range s.Env {
		if err := validate.EnvKey(k); err != nil {
			return err
		}
		if len(v) > 64<<10 || strings.ContainsRune(v, 0) {
			return errors.New("environment value too large")
		}
	}
	if err := relPath(s.Workdir); err != nil {
		return errors.New("invalid working directory")
	}
	if s.MemoryMB < 0 || s.MemoryMB > 16384 || s.CPUs < 0 || s.CPUs > 16 {
		return errors.New("invalid resource limits")
	}
	if s.TimeoutSec < 0 || s.TimeoutSec > MaxCIStepSeconds {
		return errors.New("invalid timeout")
	}
	if len(s.Caches) > 8 {
		return errors.New("too many caches")
	}
	if len(s.Caches) > 0 && !ciCacheRe.MatchString(s.CachePrefix) {
		return errors.New("invalid cache prefix")
	}
	seen := map[string]bool{}
	for _, c := range s.Caches {
		if !ciCacheRe.MatchString(c.Name) || c.Path == "" || relPath(c.Path) != nil || seen[c.Path] {
			return errors.New("invalid cache")
		}
		seen[c.Path] = true
	}
	return nil
}

func (e *Engine) ensureImage(ctx context.Context, ref string, w io.Writer) error {
	if _, err := e.c.ImageInspect(ctx, ref); err == nil {
		return nil
	}
	fmt.Fprintf(w, "Pulling %s\n", ref)
	rc, err := e.c.ImagePull(ctx, ref, image.PullOptions{})
	if err != nil {
		return err
	}
	defer rc.Close()
	return streamJSON(rc, io.Discard)
}

func (e *Engine) ensureVolume(ctx context.Context, name string, labels map[string]string) error {
	_, err := e.c.VolumeCreate(ctx, volume.CreateOptions{Name: name, Labels: labels})
	return err
}

// limitWriter stops accepting output after max bytes (the step is then killed) so a runaway step cannot fill the disk or the API.
type limitWriter struct {
	w         io.Writer
	left      int
	truncated bool
	onLimit   func()
}

func (l *limitWriter) Write(p []byte) (int, error) {
	if l.left <= 0 {
		return len(p), nil
	}
	n := len(p)
	if n > l.left {
		p = p[:l.left]
	}
	l.left -= len(p)
	_, err := l.w.Write(p)
	if l.left <= 0 && !l.truncated {
		l.truncated = true
		fmt.Fprintf(l.w, "\n[output limit reached, the step was stopped]\n")
		if l.onLimit != nil {
			l.onLimit()
		}
	}
	return n, err
}

// RunCIStep runs one step in a fresh sandboxed container and streams its output. The container is always removed.
func (e *Engine) RunCIStep(ctx context.Context, s CIStepSpec, w io.Writer) (*CIStepResult, error) {
	if err := s.Validate(); err != nil {
		return nil, err
	}
	if err := e.ensureImage(ctx, s.Image, w); err != nil {
		return nil, fmt.Errorf("could not pull %s: %w", s.Image, err)
	}
	if err := e.ensureVolume(ctx, ciVolume(s.Run), map[string]string{ManagedLabel: "true", CILabel: s.Run}); err != nil {
		return nil, err
	}
	mounts := []mount.Mount{{Type: mount.TypeVolume, Source: ciVolume(s.Run), Target: ciWorkspace}}
	for _, c := range s.Caches {
		vol := "panel-cache-" + s.CachePrefix + "-" + c.Name
		if !ValidCIVolume(vol) {
			return nil, errors.New("invalid cache name")
		}
		if err := e.ensureVolume(ctx, vol, map[string]string{ManagedLabel: "true", "panel.ci.cache": s.CachePrefix}); err != nil {
			return nil, err
		}
		mounts = append(mounts, mount.Mount{Type: mount.TypeVolume, Source: vol, Target: path.Join(ciWorkspace, c.Path)})
	}
	env := make([]string, 0, len(s.Env)+2)
	for k, v := range s.Env {
		env = append(env, k+"="+v)
	}
	env = append(env, "CI=true", "PANEL_CI=true")
	mem := s.MemoryMB
	if mem == 0 {
		mem = 2048
	}
	pids := int64(ciPids)
	hc := &container.HostConfig{
		Mounts: mounts, CapDrop: []string{"ALL"}, SecurityOpt: []string{"no-new-privileges"}, Privileged: false,
		Resources:  container.Resources{Memory: mem << 20, MemorySwap: mem << 20, PidsLimit: &pids},
		AutoRemove: false,
	}
	if s.CPUs > 0 {
		hc.Resources.NanoCPUs = int64(s.CPUs * 1e9)
	}
	if s.NoNetwork {
		hc.NetworkMode = "none"
	} else {
		hc.NetworkMode = "bridge" // the default bridge only: never a panel network, so a step cannot reach the panel, databases or mail
	}
	wd := ciWorkspace
	if s.Workdir != "" {
		wd = path.Join(ciWorkspace, s.Workdir)
	}
	cfg := &container.Config{
		Image: s.Image, Cmd: []string{"sh", "-ec", s.Script}, Env: env, WorkingDir: wd,
		Labels: map[string]string{ManagedLabel: "true", CILabel: s.Run}, Entrypoint: []string{},
	}
	created, err := e.c.ContainerCreate(ctx, cfg, hc, nil, nil, "")
	if err != nil {
		return nil, err
	}
	id := created.ID
	defer e.c.ContainerRemove(context.Background(), id, container.RemoveOptions{Force: true, RemoveVolumes: true})

	timeout := s.TimeoutSec
	if timeout == 0 {
		timeout = 3600
	}
	sctx, cancel := context.WithTimeout(ctx, time.Duration(timeout)*time.Second)
	defer cancel()
	res := &CIStepResult{}
	kill := func() { _ = e.c.ContainerKill(context.Background(), id, "KILL") }
	lw := &limitWriter{w: w, left: MaxCILogBytes, onLimit: kill}
	if err := e.c.ContainerStart(ctx, id, container.StartOptions{}); err != nil {
		return nil, err
	}
	logs, lerr := e.c.ContainerLogs(context.Background(), id, container.LogsOptions{ShowStdout: true, ShowStderr: true, Follow: true})
	done := make(chan struct{})
	if lerr == nil {
		go func() {
			defer close(done)
			_, _ = stdcopy.StdCopy(lw, lw, logs)
			logs.Close()
		}()
	} else {
		close(done)
	}
	waitC, errC := e.c.ContainerWait(context.Background(), id, container.WaitConditionNotRunning)
	select {
	case wr := <-waitC:
		res.ExitCode = int(wr.StatusCode)
	case err := <-errC:
		kill()
		return nil, err
	case <-sctx.Done():
		kill()
		if errors.Is(sctx.Err(), context.DeadlineExceeded) {
			res.TimedOut = true
		} else {
			res.Canceled = true
		}
		select {
		case wr := <-waitC:
			res.ExitCode = int(wr.StatusCode)
		case <-time.After(10 * time.Second):
		}
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
	}
	res.Truncated = lw.truncated
	if lw.truncated && res.ExitCode == 0 {
		res.ExitCode = 137
	}
	return res, nil
}

// CIWorkspaceTar returns the workspace (optionally a sub-directory) as a tar archive for use as a Docker build context. A helper
// container that never starts holds the volume read-only and the archive comes from Docker's copy API: container logs are not
// binary-safe, so a tar piped through them arrives corrupted.
func (e *Engine) CIWorkspaceTar(ctx context.Context, run, sub string) (io.ReadCloser, func(), error) {
	if !ValidCIRun(run) {
		return nil, nil, errors.New("invalid run id")
	}
	if err := relPath(sub); err != nil {
		return nil, nil, errors.New("invalid context directory")
	}
	if err := e.ensureImage(ctx, HelperImage, io.Discard); err != nil {
		return nil, nil, err
	}
	dir := ciWorkspace
	if sub != "" {
		dir = path.Join(ciWorkspace, sub)
	}
	created, err := e.c.ContainerCreate(ctx, &container.Config{Image: HelperImage, Cmd: []string{"true"}, Labels: map[string]string{ManagedLabel: "true", CILabel: run, "panel.helper": "true"}},
		&container.HostConfig{NetworkMode: "none", CapDrop: []string{"ALL"}, SecurityOpt: []string{"no-new-privileges"}, Mounts: []mount.Mount{{Type: mount.TypeVolume, Source: ciVolume(run), Target: ciWorkspace, ReadOnly: true}}}, nil, nil, "")
	if err != nil {
		return nil, nil, err
	}
	cleanup := func() {
		_ = e.c.ContainerRemove(context.Background(), created.ID, container.RemoveOptions{Force: true})
	}
	rc, _, err := e.c.CopyFromContainer(ctx, created.ID, dir+"/.")
	if err != nil {
		cleanup()
		return nil, nil, fmt.Errorf("the workspace has no %q directory", strings.TrimPrefix(dir, ciWorkspace+"/"))
	}
	return rc, cleanup, nil
}

// CICancel kills any running step of a run. The step's RunCIStep call then returns with Canceled/non-zero.
func (e *Engine) CICancel(ctx context.Context, run string) error {
	if !ValidCIRun(run) {
		return errors.New("invalid run id")
	}
	list, err := e.c.ContainerList(ctx, container.ListOptions{Filters: filters.NewArgs(filters.Arg("label", CILabel+"="+run))})
	if err != nil {
		return err
	}
	for _, c := range list {
		_ = e.c.ContainerKill(ctx, c.ID, "KILL")
	}
	return nil
}

// CIRemove deletes a run's workspace (cache volumes are kept; they belong to the pipeline).
func (e *Engine) CIRemove(ctx context.Context, run string) error {
	if !ValidCIRun(run) {
		return errors.New("invalid run id")
	}
	_ = e.CICancel(ctx, run)
	list, _ := e.c.ContainerList(ctx, container.ListOptions{All: true, Filters: filters.NewArgs(filters.Arg("label", CILabel+"="+run))})
	for _, c := range list {
		_ = e.c.ContainerRemove(ctx, c.ID, container.RemoveOptions{Force: true})
	}
	if err := e.c.VolumeRemove(ctx, ciVolume(run), true); err != nil && !errdefs.IsNotFound(err) {
		return err
	}
	return nil
}

// CIRemoveCache deletes one pipeline cache volume.
func (e *Engine) CIRemoveCache(ctx context.Context, prefix, name string) error {
	v := "panel-cache-" + prefix + "-" + name
	if !ValidCIVolume(v) || !strings.HasPrefix(v, "panel-cache-") {
		return errors.New("invalid cache")
	}
	if err := e.c.VolumeRemove(ctx, v, true); err != nil && !errdefs.IsNotFound(err) {
		return err
	}
	return nil
}

// CI is the engine's CI surface.
type CI interface {
	RunCIStep(ctx context.Context, s CIStepSpec, w io.Writer) (*CIStepResult, error)
	CIWorkspaceTar(ctx context.Context, run, sub string) (io.ReadCloser, func(), error)
	CICancel(ctx context.Context, run string) error
	CIRemove(ctx context.Context, run string) error
	CIRemoveCache(ctx context.Context, prefix, name string) error
}
