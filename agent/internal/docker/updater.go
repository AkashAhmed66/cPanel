package docker

import (
	"context"
	"errors"
	"io"
	"os"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/errdefs"
)

// The updater is a throw-away container that runs the project's own deploy/update.sh, so that it outlives the restart of the panel's
// services that an update causes. The agent is the only place that can start it and it can only be started in this one shape: the
// image of the agent itself, the Docker socket, the project folder, a fixed command line, and three validated arguments. It is
// not a way to run arbitrary containers or commands.

const (
	UpdaterName  = "panel-updater"
	UpdaterLabel = "panel.updater"
	dockerSock   = "/var/run/docker.sock"
	updaterMount = "/project"
	// The script is copied before it runs: the update replaces files in the checkout, and bash reads a running script as it goes.
	updaterShell = `cp deploy/update.sh /tmp/update.sh && exec bash /tmp/update.sh "$@"`
)

var ErrUpdaterBusy = errors.New("an update is already running")
var ErrUpdaterUnavailable = errors.New("this agent cannot tell where the panel is installed, so it cannot run updates")

type UpdaterRequest struct {
	Action    string `json:"action"` // check | apply | rollback
	Ref       string `json:"ref"`
	RestoreDB bool   `json:"restoreDb"`
	Actor     string `json:"actor"`
}

type UpdaterProject struct {
	Dir       string `json:"dir"`
	Name      string `json:"name"`
	Mountable bool   `json:"mountable"` // false when the host path is not a Linux path (a development machine): check works, apply does not
}

type UpdaterStatus struct {
	State      string         `json:"state"` // none | running | exited
	ExitCode   int            `json:"exitCode"`
	Action     string         `json:"action"`
	Ref        string         `json:"ref"`
	Actor      string         `json:"actor"`
	StartedAt  string         `json:"startedAt"`
	FinishedAt string         `json:"finishedAt"`
	Log        string         `json:"log"`
	Project    UpdaterProject `json:"project"`
}

type Updater interface {
	StartUpdater(ctx context.Context, r UpdaterRequest) error
	UpdaterStatus(ctx context.Context, tail int) (*UpdaterStatus, error)
}

// selfInfo is what the agent learns from its own container: which image it runs and where the compose project lives on the host.
type selfInfo struct {
	Image   string
	Project string
	Dir     string
}

func (s selfInfo) mountable() bool { return strings.HasPrefix(s.Dir, "/") }

// updaterSpec builds the container for a request. Pure, so it is tested without Docker.
func updaterSpec(s selfInfo, r UpdaterRequest) (*container.Config, *container.HostConfig, error) {
	switch r.Action {
	case "check", "apply", "rollback":
	default:
		return nil, nil, errors.New("action must be check, apply or rollback")
	}
	if s.Image == "" || s.Dir == "" || s.Project == "" {
		return nil, nil, ErrUpdaterUnavailable
	}
	target := s.Dir // the project folder is mounted at the same path as on the host, so compose's relative mounts resolve for the daemon
	hostOK := "1"
	if !s.mountable() {
		target, hostOK = updaterMount, "0"
	}
	args := []string{"update", r.Action}
	if r.Ref != "" {
		args = append(args, r.Ref)
	}
	if r.RestoreDB {
		args = append(args, "--restore-db")
	}
	cfg := &container.Config{
		Image: s.Image, Entrypoint: []string{}, WorkingDir: target,
		Cmd: append([]string{"bash", "-c", updaterShell}, args...),
		Env: []string{"PANEL_PROJECT=" + s.Project, "PANEL_HOST_PATH_OK=" + hostOK, "HOME=/tmp",
			"GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=safe.directory", "GIT_CONFIG_VALUE_0=*", "GIT_TERMINAL_PROMPT=0"},
		Labels: map[string]string{UpdaterLabel: "true", "panel.action": r.Action, "panel.ref": r.Ref, "panel.actor": r.Actor},
	}
	host := &container.HostConfig{Binds: []string{dockerSock + ":" + dockerSock, s.Dir + ":" + target}, RestartPolicy: container.RestartPolicy{Name: "no"}}
	return cfg, host, nil
}

func (e *Engine) self(ctx context.Context) (selfInfo, error) {
	host, err := os.Hostname() // Docker sets it to the container's short id
	if err != nil || host == "" {
		return selfInfo{}, ErrUpdaterUnavailable
	}
	i, err := e.c.ContainerInspect(ctx, host)
	if err != nil || i.Config == nil {
		return selfInfo{}, ErrUpdaterUnavailable
	}
	return selfInfo{Image: i.Config.Image, Project: i.Config.Labels["com.docker.compose.project"], Dir: i.Config.Labels["com.docker.compose.project.working_dir"]}, nil
}

func (e *Engine) StartUpdater(ctx context.Context, r UpdaterRequest) error {
	s, err := e.self(ctx)
	if err != nil {
		return err
	}
	cfg, host, err := updaterSpec(s, r)
	if err != nil {
		return err
	}
	if old, err := e.c.ContainerInspect(ctx, UpdaterName); err == nil {
		if old.State != nil && old.State.Running {
			return ErrUpdaterBusy
		}
		_ = e.c.ContainerRemove(ctx, UpdaterName, container.RemoveOptions{Force: true})
	}
	c, err := e.c.ContainerCreate(ctx, cfg, host, nil, nil, UpdaterName)
	if err != nil {
		if errdefs.IsConflict(err) {
			return ErrUpdaterBusy
		}
		return err
	}
	return e.c.ContainerStart(ctx, c.ID, container.StartOptions{})
}

func (e *Engine) UpdaterStatus(ctx context.Context, tail int) (*UpdaterStatus, error) {
	st := &UpdaterStatus{State: "none"}
	if s, err := e.self(ctx); err == nil {
		st.Project = UpdaterProject{Dir: s.Dir, Name: s.Project, Mountable: s.mountable()}
	}
	i, err := e.c.ContainerInspect(ctx, UpdaterName)
	if err != nil {
		if errdefs.IsNotFound(err) {
			return st, nil
		}
		return nil, err
	}
	if i.Config != nil {
		st.Action, st.Ref, st.Actor = i.Config.Labels["panel.action"], i.Config.Labels["panel.ref"], i.Config.Labels["panel.actor"]
	}
	if i.State != nil {
		st.State, st.ExitCode, st.StartedAt, st.FinishedAt = "exited", i.State.ExitCode, i.State.StartedAt, i.State.FinishedAt
		if i.State.Running {
			st.State, st.FinishedAt = "running", ""
		}
	}
	if rc, err := e.Logs(ctx, UpdaterName, tail); err == nil {
		defer rc.Close()
		b, _ := io.ReadAll(io.LimitReader(rc, 512<<10))
		st.Log = string(b)
	}
	return st, nil
}
