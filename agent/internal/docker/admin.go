package docker

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/docker/docker/api/types"
	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/filters"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/api/types/volume"
	"github.com/docker/docker/errdefs"
)

// This file is the Docker UI's view of the host: images, volumes and networks, with what is in use and what the panel protects.
// The host may run other projects too, so removal is limited to things that are unused, and never touches what the panel itself
// depends on (its own stack, databases, mail, CI, backups, applications' volumes).

const (
	composeProject = "com.docker.compose.project"
	KindPanel      = "panel"
	KindApp        = "application"
	KindDatabase   = "database"
	KindMail       = "mail"
	KindCI         = "ci"
	KindOther      = "other"
)

var imageIDRe = regexp.MustCompile(`^(sha256:)?[a-f0-9]{12,64}$`)

var ErrProtected = errors.New("protected")
var ErrInUse = errors.New("in use")

// VolumeKind says whose a volume is. Only "other" volumes can be removed from the Docker page: the panel's own kinds are removed by
// the feature that owns them (deleting the database, the application, the mail server).
func VolumeKind(name string, labels map[string]string) (kind, owner string) {
	switch {
	case strings.HasPrefix(name, "cpanel_") || name == "panel-backups" || name == "panel-local-backups":
		return KindPanel, ""
	case strings.HasPrefix(name, "panel-db-"):
		return KindDatabase, strings.TrimPrefix(name, "panel-db-")
	case strings.HasPrefix(name, "panel-mail-") || strings.HasPrefix(name, "panel-webmail-"):
		return KindMail, ""
	case strings.HasPrefix(name, "panel-ci-") || strings.HasPrefix(name, "panel-cache-"):
		return KindCI, ""
	}
	if p := labels[composeProject]; strings.HasPrefix(p, "panel-") {
		return KindApp, strings.TrimPrefix(p, "panel-")
	}
	return KindOther, ""
}

// FileAccess is what the file manager may do in a volume: "rw" for applications' volumes, "ro" for databases (their files must not be
// edited under a running engine), "" for everything else.
func FileAccess(kind string) string {
	switch kind {
	case KindApp:
		return "rw"
	case KindDatabase:
		return "ro"
	}
	return ""
}

func NetworkProtected(name string, labels map[string]string) bool {
	switch name {
	case "bridge", "host", "none":
		return true
	}
	p := labels[composeProject]
	return strings.HasPrefix(name, "panel-") || strings.HasPrefix(name, "cpanel_") || strings.HasPrefix(p, "panel-") || p == "cpanel"
}

type ImageInfo struct {
	ID        string   `json:"id"`
	Tags      []string `json:"tags"`
	Size      int64    `json:"size"`
	Created   int64    `json:"created"`
	UsedBy    []string `json:"usedBy"`
	Dangling  bool     `json:"dangling"`
	Removable bool     `json:"removable"`
	Reason    string   `json:"reason,omitempty"`
}

type VolumeInfo struct {
	Name      string   `json:"name"`
	Driver    string   `json:"driver"`
	Created   string   `json:"created"`
	Size      int64    `json:"size"` // -1 when Docker has not measured it
	UsedBy    []string `json:"usedBy"`
	Kind      string   `json:"kind"`
	Owner     string   `json:"owner,omitempty"`
	Access    string   `json:"access"` // file manager access: rw | ro | ""
	Removable bool     `json:"removable"`
	Reason    string   `json:"reason,omitempty"`
}

type NetworkInfo struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	Driver     string   `json:"driver"`
	Scope      string   `json:"scope"`
	Containers []string `json:"containers"`
	Protected  bool     `json:"protected"`
	Removable  bool     `json:"removable"`
	Reason     string   `json:"reason,omitempty"`
}

type TopInfo struct {
	Titles    []string   `json:"titles"`
	Processes [][]string `json:"processes"`
}

func cname(names []string) string {
	if len(names) == 0 {
		return ""
	}
	return strings.TrimPrefix(names[0], "/")
}

func (e *Engine) ListImages(ctx context.Context) ([]ImageInfo, error) {
	imgs, err := e.c.ImageList(ctx, image.ListOptions{})
	if err != nil {
		return nil, err
	}
	cs, err := e.c.ContainerList(ctx, container.ListOptions{All: true})
	if err != nil {
		return nil, err
	}
	used := map[string][]string{}
	for _, c := range cs {
		used[c.ImageID] = append(used[c.ImageID], cname(c.Names))
	}
	out := make([]ImageInfo, 0, len(imgs))
	for _, im := range imgs {
		tags := []string{}
		for _, t := range im.RepoTags {
			if t != "<none>:<none>" {
				tags = append(tags, t)
			}
		}
		info := ImageInfo{ID: im.ID, Tags: tags, Size: im.Size, Created: im.Created, UsedBy: used[im.ID], Dangling: len(tags) == 0}
		if info.UsedBy == nil {
			info.UsedBy = []string{}
		}
		info.Removable = len(info.UsedBy) == 0
		if !info.Removable {
			info.Reason = "used by a container"
		}
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Created > out[j].Created })
	return out, nil
}

// RemoveImage deletes an image no container uses. Containers (even stopped ones) keep an image alive.
func (e *Engine) RemoveImage(ctx context.Context, id string) error {
	if !imageIDRe.MatchString(id) {
		return errors.New("invalid image id")
	}
	cs, err := e.c.ContainerList(ctx, container.ListOptions{All: true})
	if err != nil {
		return err
	}
	for _, c := range cs {
		if c.ImageID == id {
			return fmt.Errorf("%w: container %s uses this image", ErrInUse, cname(c.Names))
		}
	}
	_, err = e.c.ImageRemove(ctx, id, image.RemoveOptions{PruneChildren: false})
	if errdefs.IsNotFound(err) {
		return ErrNotFound
	}
	return err
}

// PruneImages removes images with no tag that no container uses (what `docker image prune` does).
func (e *Engine) PruneImages(ctx context.Context) (count int, bytes int64, err error) {
	r, err := e.c.ImagesPrune(ctx, filters.NewArgs(filters.Arg("dangling", "true")))
	if err != nil {
		return 0, 0, err
	}
	return len(r.ImagesDeleted), int64(r.SpaceReclaimed), nil
}

func (e *Engine) ListVolumes(ctx context.Context) ([]VolumeInfo, error) {
	vs, err := e.c.VolumeList(ctx, volume.ListOptions{})
	if err != nil {
		return nil, err
	}
	cs, err := e.c.ContainerList(ctx, container.ListOptions{All: true})
	if err != nil {
		return nil, err
	}
	used := map[string][]string{}
	for _, c := range cs {
		for _, m := range c.Mounts {
			if m.Type == "volume" {
				used[m.Name] = append(used[m.Name], cname(c.Names))
			}
		}
	}
	sizes := map[string]int64{}
	if du, err := e.c.DiskUsage(ctx, types.DiskUsageOptions{Types: []types.DiskUsageObject{types.VolumeObject}}); err == nil {
		for _, v := range du.Volumes {
			if v.UsageData != nil {
				sizes[v.Name] = v.UsageData.Size
			}
		}
	}
	out := make([]VolumeInfo, 0, len(vs.Volumes))
	for _, v := range vs.Volumes {
		kind, owner := VolumeKind(v.Name, v.Labels)
		sz, ok := sizes[v.Name]
		if !ok {
			sz = -1
		}
		info := VolumeInfo{Name: v.Name, Driver: v.Driver, Created: v.CreatedAt, Size: sz, UsedBy: used[v.Name], Kind: kind, Owner: owner, Access: FileAccess(kind)}
		if info.UsedBy == nil {
			info.UsedBy = []string{}
		}
		switch {
		case kind != KindOther:
			info.Reason = "belongs to the panel or one of its features; remove it there"
		case len(info.UsedBy) > 0:
			info.Reason = "used by a container"
		default:
			info.Removable = true
		}
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// RemoveUnusedVolume deletes a volume that is not the panel's and that no container mounts. Data in it is gone for good.
func (e *Engine) RemoveUnusedVolume(ctx context.Context, name string) error {
	v, err := e.c.VolumeInspect(ctx, name)
	if err != nil {
		if errdefs.IsNotFound(err) {
			return ErrNotFound
		}
		return err
	}
	if kind, _ := VolumeKind(v.Name, v.Labels); kind != KindOther {
		return fmt.Errorf("%w: this volume belongs to the panel", ErrProtected)
	}
	cs, err := e.c.ContainerList(ctx, container.ListOptions{All: true, Filters: filters.NewArgs(filters.Arg("volume", name))})
	if err != nil {
		return err
	}
	if len(cs) > 0 {
		return fmt.Errorf("%w: container %s mounts this volume", ErrInUse, cname(cs[0].Names))
	}
	return e.c.VolumeRemove(ctx, name, false)
}

func (e *Engine) ListNetworks(ctx context.Context) ([]NetworkInfo, error) {
	ns, err := e.c.NetworkList(ctx, network.ListOptions{})
	if err != nil {
		return nil, err
	}
	out := make([]NetworkInfo, 0, len(ns))
	for _, n := range ns {
		full, err := e.c.NetworkInspect(ctx, n.ID, network.InspectOptions{})
		if err != nil {
			full = n
		}
		names := []string{}
		for _, c := range full.Containers {
			names = append(names, c.Name)
		}
		sort.Strings(names)
		info := NetworkInfo{ID: n.ID, Name: n.Name, Driver: n.Driver, Scope: n.Scope, Containers: names, Protected: NetworkProtected(n.Name, n.Labels)}
		switch {
		case info.Protected:
			info.Reason = "used by the panel or built in"
		case len(names) > 0:
			info.Reason = "containers are connected"
		default:
			info.Removable = true
		}
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (e *Engine) RemoveUnusedNetwork(ctx context.Context, id string) error {
	n, err := e.c.NetworkInspect(ctx, id, network.InspectOptions{})
	if err != nil {
		if errdefs.IsNotFound(err) {
			return ErrNotFound
		}
		return err
	}
	if NetworkProtected(n.Name, n.Labels) {
		return fmt.Errorf("%w: this network is built in or used by the panel", ErrProtected)
	}
	if len(n.Containers) > 0 {
		return fmt.Errorf("%w: containers are connected to this network", ErrInUse)
	}
	return e.c.NetworkRemove(ctx, n.ID)
}

// Top lists the processes of a running container (read-only).
func (e *Engine) Top(ctx context.Context, id string) (*TopInfo, error) {
	cctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	r, err := e.c.ContainerTop(cctx, id, nil)
	if err != nil {
		return nil, mapErr(err)
	}
	return &TopInfo{Titles: r.Titles, Processes: r.Processes}, nil
}

// Admin is the engine's host-inventory surface.
type Admin interface {
	ListImages(ctx context.Context) ([]ImageInfo, error)
	RemoveImage(ctx context.Context, id string) error
	PruneImages(ctx context.Context) (int, int64, error)
	ListVolumes(ctx context.Context) ([]VolumeInfo, error)
	RemoveUnusedVolume(ctx context.Context, name string) error
	ListNetworks(ctx context.Context) ([]NetworkInfo, error)
	RemoveUnusedNetwork(ctx context.Context, id string) error
	Top(ctx context.Context, id string) (*TopInfo, error)
}
