package docker

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/errdefs"
)

// ShellCommand is the only thing a terminal ever runs: bash when the image has it, else sh. A client cannot choose or pass a command.
const ShellCommand = "if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi"

// ExecAllowed says which containers may be entered: an application's containers and a database's, never the panel's own services
// (api, agent, nginx, postgres), the mail server or CI steps.
func ExecAllowed(labels map[string]string) bool {
	if labels["panel.app"] != "" {
		return true
	}
	return labels[ManagedLabel] == "true" && labels[DBEngineLabel] != ""
}

// Shell is one interactive session inside a container.
type Shell interface {
	io.ReadWriteCloser
	Resize(ctx context.Context, cols, rows uint) error
}

type execConn struct {
	e    *Engine
	id   string
	conn net.Conn
	r    *bufio.Reader
}

func (x *execConn) Read(p []byte) (int, error)  { return x.r.Read(p) }
func (x *execConn) Write(p []byte) (int, error) { return x.conn.Write(p) }
func (x *execConn) Close() error                { return x.conn.Close() }
func (x *execConn) Resize(ctx context.Context, cols, rows uint) error {
	if cols == 0 || rows == 0 || cols > 500 || rows > 200 {
		return errors.New("invalid terminal size")
	}
	return x.e.c.ContainerExecResize(ctx, x.id, container.ResizeOptions{Width: cols, Height: rows})
}

type Execer interface {
	OpenShell(ctx context.Context, id string, cols, rows uint) (Shell, error)
}

// OpenShell starts an interactive shell in a running, allowed container.
func (e *Engine) OpenShell(ctx context.Context, id string, cols, rows uint) (Shell, error) {
	info, err := e.c.ContainerInspect(ctx, id)
	if err != nil {
		if errdefs.IsNotFound(err) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if info.Config == nil || !ExecAllowed(info.Config.Labels) {
		return nil, ErrNotManaged
	}
	if info.State == nil || !info.State.Running {
		return nil, errors.New("the container is not running")
	}
	created, err := e.c.ContainerExecCreate(ctx, info.ID, container.ExecOptions{
		Cmd: []string{"sh", "-c", ShellCommand}, Tty: true, AttachStdin: true, AttachStdout: true, AttachStderr: true, Env: []string{"TERM=xterm-256color"},
	})
	if err != nil {
		return nil, err
	}
	att, err := e.c.ContainerExecAttach(ctx, created.ID, container.ExecAttachOptions{Tty: true})
	if err != nil {
		return nil, fmt.Errorf("could not open a shell: %w", err)
	}
	x := &execConn{e: e, id: created.ID, conn: att.Conn, r: att.Reader}
	if cols > 0 && rows > 0 {
		_ = x.Resize(ctx, cols, rows)
	}
	return x, nil
}
