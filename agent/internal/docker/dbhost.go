package docker

import (
	"context"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/errdefs"
	"github.com/docker/docker/pkg/stdcopy"
)

const (
	// DBEngineLabel marks a container as a panel-managed database and names its engine. Every database operation
	// refuses a container without it, so these primitives can never act on the panel itself or on other containers.
	DBEngineLabel = "panel.db.engine"
	HelperImage   = "alpine:3.20"
)

var (
	dbVolumeRe = regexp.MustCompile(`^panel-db-[a-z0-9][a-z0-9-]{0,60}$`)
	fileRe     = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,150}$`)
)

// mailVolumes are the only non-database volumes the agent will remove: the mail server's configuration and data, and webmail's
// small database. Exact names, so no other volume (the panel's own, an application's) can ever match.
var mailVolumes = map[string]bool{"panel-mail-etc": true, "panel-mail-data": true, "panel-webmail-db": true}

func ValidDBVolume(s string) bool { return dbVolumeRe.MatchString(s) || mailVolumes[s] }

// ValidDBNetwork is the only kind of network the agent will ever remove: a database's private network.
func ValidDBNetwork(s string) bool {
	return ValidNetwork(s) && strings.HasPrefix(s, "panel-db-") && len(s) > len("panel-db-")
}
func ValidBackupFile(s string) bool {
	return fileRe.MatchString(s) && !strings.Contains(s, "..")
}

// DBInfo is what the operations layer needs to know about a database container.
type DBInfo struct {
	ID, Name, Engine string
	Running          bool
	DataVolume       string
}

// DBInfo returns details of a managed database container, or an error if it is not one.
func (e *Engine) DBInfo(ctx context.Context, ref string) (*DBInfo, error) {
	r, err := e.c.ContainerInspect(ctx, ref)
	if err != nil {
		return nil, mapErr(err)
	}
	if r.Config == nil || r.Config.Labels[ManagedLabel] != "true" || r.Config.Labels[DBEngineLabel] == "" {
		return nil, ErrNotManaged
	}
	info := &DBInfo{ID: r.ID, Name: strings.TrimPrefix(r.Name, "/"), Engine: r.Config.Labels[DBEngineLabel], Running: r.State != nil && r.State.Running}
	for _, m := range r.Mounts {
		if m.Type == mount.TypeVolume && ValidDBVolume(m.Name) {
			info.DataVolume = m.Name
		}
	}
	return info, nil
}

// ExecIn runs a command inside a managed database container. The command is built by the agent's own operation
// catalogue, never taken from a request.
func (e *Engine) ExecIn(ctx context.Context, id string, cmd []string, stdin io.Reader, stdout, stderr io.Writer) (int, error) {
	if _, err := e.DBInfo(ctx, id); err != nil {
		return -1, err
	}
	ex, err := e.c.ContainerExecCreate(ctx, id, container.ExecOptions{Cmd: cmd, AttachStdin: stdin != nil, AttachStdout: true, AttachStderr: true})
	if err != nil {
		return -1, err
	}
	att, err := e.c.ContainerExecAttach(ctx, ex.ID, container.ExecAttachOptions{})
	if err != nil {
		return -1, err
	}
	defer att.Close()
	if stdin != nil {
		go func() {
			_, _ = io.Copy(att.Conn, stdin)
			_ = att.CloseWrite()
		}()
	}
	if _, err := stdcopy.StdCopy(stdout, stderr, att.Reader); err != nil && !errors.Is(err, io.EOF) {
		return -1, err
	}
	for i := 0; i < 50; i++ { // the exit code is available shortly after the streams close
		ins, err := e.c.ContainerExecInspect(ctx, ex.ID)
		if err != nil {
			return -1, err
		}
		if !ins.Running {
			return ins.ExitCode, nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return -1, errors.New("command did not finish")
}

func (e *Engine) removeNamed(ctx context.Context, what, name string, ok func(string) bool, fn func() error) error {
	if !ok(name) {
		return fmt.Errorf("refusing to remove %s %q: only panel database %ss can be removed", what, name, what)
	}
	if err := fn(); err != nil && !errdefs.IsNotFound(err) {
		return err
	}
	return nil
}

func (e *Engine) RemoveVolume(ctx context.Context, name string) error {
	return e.removeNamed(ctx, "volume", name, ValidDBVolume, func() error { return e.c.VolumeRemove(ctx, name, true) })
}

// RemoveNetwork deletes a database's private network. Containers still attached to it (an application that was linked
// earlier and not redeployed since) are disconnected first: the database is gone, so the access goes with it.
func (e *Engine) RemoveNetwork(ctx context.Context, name string) error {
	return e.removeNamed(ctx, "network", name, ValidDBNetwork, func() error {
		n, err := e.c.NetworkInspect(ctx, name, network.InspectOptions{})
		if err != nil {
			return err
		}
		for id := range n.Containers {
			_ = e.c.NetworkDisconnect(ctx, name, id, true)
		}
		return e.c.NetworkRemove(ctx, name)
	})
}

// helper runs a short-lived alpine container with the given mounts and waits for it. Output is returned on failure.
func (e *Engine) helper(ctx context.Context, script string, env []string, mounts []mount.Mount) error {
	if _, err := e.c.ImageInspect(ctx, HelperImage); err != nil {
		rc, perr := e.c.ImagePull(ctx, HelperImage, image.PullOptions{})
		if perr != nil {
			return perr
		}
		_, _ = io.Copy(io.Discard, rc)
		rc.Close()
	}
	created, err := e.c.ContainerCreate(ctx, &container.Config{Image: HelperImage, Cmd: []string{"sh", "-ec", script}, Env: env, Labels: map[string]string{ManagedLabel: "true", "panel.helper": "true"}},
		&container.HostConfig{Mounts: mounts, NetworkMode: "none"}, nil, nil, "")
	if err != nil {
		return err
	}
	defer e.c.ContainerRemove(context.Background(), created.ID, container.RemoveOptions{Force: true})
	if err := e.c.ContainerStart(ctx, created.ID, container.StartOptions{}); err != nil {
		return err
	}
	waitC, errC := e.c.ContainerWait(ctx, created.ID, container.WaitConditionNotRunning)
	select {
	case w := <-waitC:
		if w.StatusCode != 0 {
			rc, _ := e.c.ContainerLogs(ctx, created.ID, container.LogsOptions{ShowStdout: true, ShowStderr: true, Tail: "20"})
			var sb strings.Builder
			if rc != nil {
				_, _ = stdcopy.StdCopy(&sb, &sb, rc)
				rc.Close()
			}
			return fmt.Errorf("helper exited with %d: %s", w.StatusCode, strings.TrimSpace(sb.String()))
		}
	case err := <-errC:
		return err
	}
	return nil
}

// withStopped stops a database container for the duration of fn (a cold copy is the only consistent way to copy
// engines that have no dump tool) and starts it again afterwards, whether or not fn succeeded.
func (e *Engine) withStopped(ctx context.Context, info *DBInfo, fn func() error) error {
	if info.Running {
		to := 120
		if err := e.c.ContainerStop(ctx, info.ID, container.StopOptions{Timeout: &to}); err != nil {
			return err
		}
	}
	ferr := fn()
	if info.Running {
		if serr := e.c.ContainerStart(context.Background(), info.ID, container.StartOptions{}); serr != nil && ferr == nil {
			return serr
		}
	}
	return ferr
}

// BackupsVolume is the named volume shared with the agent where backup files live.
func backupsVolume(name string) string {
	if name == "" {
		return "panel-backups"
	}
	return name
}

// VolumeBackup archives a database's data volume into the backups volume while the container is briefly stopped.
func (e *Engine) VolumeBackup(ctx context.Context, ref, file, backupsVol string) error {
	info, err := e.DBInfo(ctx, ref)
	if err != nil {
		return err
	}
	if info.DataVolume == "" || !ValidBackupFile(file) {
		return errors.New("this container has no panel data volume")
	}
	return e.withStopped(ctx, info, func() error {
		return e.helper(ctx, `tar czf "/backups/$F.partial" -C /data . && mv "/backups/$F.partial" "/backups/$F"`, []string{"F=" + file},
			[]mount.Mount{{Type: mount.TypeVolume, Source: info.DataVolume, Target: "/data", ReadOnly: true}, {Type: mount.TypeVolume, Source: backupsVolume(backupsVol), Target: "/backups"}})
	})
}

// VolumeRestore replaces a database's data volume with the contents of a backup archive.
func (e *Engine) VolumeRestore(ctx context.Context, ref, file, backupsVol string) error {
	info, err := e.DBInfo(ctx, ref)
	if err != nil {
		return err
	}
	if info.DataVolume == "" || !ValidBackupFile(file) {
		return errors.New("this container has no panel data volume")
	}
	return e.withStopped(ctx, info, func() error {
		return e.helper(ctx, `test -f "/backups/$F" && find /data -mindepth 1 -delete && tar xzf "/backups/$F" -C /data`, []string{"F=" + file},
			[]mount.Mount{{Type: mount.TypeVolume, Source: info.DataVolume, Target: "/data"}, {Type: mount.TypeVolume, Source: backupsVolume(backupsVol), Target: "/backups", ReadOnly: true}})
	})
}
