package docker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/filters"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/errdefs"
	"github.com/docker/docker/pkg/stdcopy"
	"github.com/panel/agent/internal/edge"
)

// AppsNetwork is the shared network apps join so the public nginx can reach them by a stable alias.
const AppsNetwork = "panel-apps"
const NginxRoleLabel = "panel.role"

var aliasRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
var networkRe = regexp.MustCompile(`^panel-[a-z0-9][a-z0-9-]{0,40}$`)

func ValidAlias(s string) bool   { return aliasRe.MatchString(s) }
func ValidNetwork(s string) bool { return networkRe.MatchString(s) }

func (e *Engine) EnsureNetwork(ctx context.Context, name string) error {
	if !ValidNetwork(name) {
		return errors.New("invalid network name")
	}
	if _, err := e.c.NetworkInspect(ctx, name, network.InspectOptions{}); err == nil {
		return nil
	} else if !errdefs.IsNotFound(err) {
		return err
	}
	_, err := e.c.NetworkCreate(ctx, name, network.CreateOptions{Driver: "bridge", Labels: map[string]string{ManagedLabel: "true"}})
	if err != nil && !errdefs.IsConflict(err) {
		return err
	}
	return nil
}

// AttachNetwork connects a running panel-managed container to a panel network under an alias (idempotent).
func (e *Engine) AttachNetwork(ctx context.Context, containerID, netName, alias string) error {
	if !ValidAlias(alias) {
		return errors.New("invalid alias")
	}
	r, err := e.c.ContainerInspect(ctx, containerID)
	if err != nil {
		return mapErr(err)
	}
	if r.Config == nil || r.Config.Labels[ManagedLabel] != "true" {
		return ErrNotManaged
	}
	if err := e.EnsureNetwork(ctx, netName); err != nil {
		return err
	}
	if r.NetworkSettings != nil {
		if ep, ok := r.NetworkSettings.Networks[netName]; ok {
			for _, a := range ep.Aliases {
				if a == alias {
					return nil
				}
			}
			// already on the network under another alias: reconnect with the right one
			_ = e.c.NetworkDisconnect(ctx, netName, r.ID, true)
		}
	}
	return e.c.NetworkConnect(ctx, netName, r.ID, &network.EndpointSettings{Aliases: []string{alias}})
}

// NginxCtl runs the only two commands the panel may run inside the proxy container.
type NginxCtl struct{ E *Engine }

var _ edge.Controller = (*NginxCtl)(nil)

func (n *NginxCtl) containerID(ctx context.Context) (string, error) {
	cs, err := n.E.c.ContainerList(ctx, container.ListOptions{Filters: filters.NewArgs(filters.Arg("label", NginxRoleLabel+"=nginx"))})
	if err != nil {
		return "", err
	}
	if len(cs) == 0 {
		return "", errors.New("the nginx container was not found (it needs the label panel.role=nginx)")
	}
	return cs[0].ID, nil
}

func (n *NginxCtl) exec(ctx context.Context, cmd ...string) (string, error) {
	id, err := n.containerID(ctx)
	if err != nil {
		return "", err
	}
	ex, err := n.E.c.ContainerExecCreate(ctx, id, container.ExecOptions{Cmd: cmd, AttachStdout: true, AttachStderr: true})
	if err != nil {
		return "", err
	}
	att, err := n.E.c.ContainerExecAttach(ctx, ex.ID, container.ExecAttachOptions{})
	if err != nil {
		return "", err
	}
	defer att.Close()
	var out bytes.Buffer
	if _, err := stdcopy.StdCopy(&out, &out, att.Reader); err != nil {
		return out.String(), err
	}
	ins, err := n.E.c.ContainerExecInspect(ctx, ex.ID)
	if err != nil {
		return out.String(), err
	}
	if ins.ExitCode != 0 {
		return strings.TrimSpace(out.String()), fmt.Errorf("exit code %d", ins.ExitCode)
	}
	return strings.TrimSpace(out.String()), nil
}

func (n *NginxCtl) Test(ctx context.Context) (string, error) {
	out, err := n.exec(ctx, "nginx", "-t")
	if err != nil {
		return out, &edge.ErrInvalidConfig{Output: out}
	}
	return out, nil
}

func (n *NginxCtl) Reload(ctx context.Context) error {
	_, err := n.exec(ctx, "nginx", "-s", "reload")
	return err
}
