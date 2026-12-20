package docker

import (
	"context"
	"errors"
	"io"

	"github.com/docker/docker/api/types/container"
)

// Volume backups move a volume's files as a tar stream (owners and modes included, which Docker's copy API preserves). Only an
// application's or the mail server's volumes qualify: databases are backed up with their engine's own dump, and the panel's own
// volumes are never touched.
func BackupKind(kind string) bool { return kind == KindApp || kind == KindMail }

func (e *Engine) backupVolume(ctx context.Context, vol string) error {
	v, err := e.c.VolumeInspect(ctx, vol)
	if err != nil {
		return ErrNotFound
	}
	if kind, _ := VolumeKind(v.Name, v.Labels); !BackupKind(kind) {
		return ErrNotManaged
	}
	return nil
}

// BackupVolumeArchive streams the whole volume as tar.
func (e *Engine) BackupVolumeArchive(ctx context.Context, vol string) (io.ReadCloser, func(), error) {
	if err := e.backupVolume(ctx, vol); err != nil {
		return nil, nil, err
	}
	id, err := e.mountedHelper(ctx, vol, true, []string{"true"}, nil)
	if err != nil {
		return nil, nil, err
	}
	rc, _, err := e.c.CopyFromContainer(ctx, id, fileRoot+"/.")
	if err != nil {
		e.rm(id)
		return nil, nil, err
	}
	return rc, func() { e.rm(id) }, nil
}

// BackupVolumeRestore unpacks a tar stream into the volume, first emptying it when wipe is set. The caller stops whatever uses the volume.
func (e *Engine) BackupVolumeRestore(ctx context.Context, vol string, r io.Reader, wipe bool) error {
	if err := e.backupVolume(ctx, vol); err != nil {
		return err
	}
	if wipe {
		if _, _, err := e.runScript(ctx, vol, false, `find /data -mindepth 1 -delete`, nil, 4096); err != nil {
			return errors.New("could not empty the volume: " + err.Error())
		}
	}
	id, err := e.mountedHelper(ctx, vol, false, []string{"true"}, nil)
	if err != nil {
		return err
	}
	defer e.rm(id)
	return e.c.CopyToContainer(ctx, id, fileRoot, r, container.CopyToContainerOptions{})
}

type VolumeBackups interface {
	BackupVolumeArchive(ctx context.Context, vol string) (io.ReadCloser, func(), error)
	BackupVolumeRestore(ctx context.Context, vol string, r io.Reader, wipe bool) error
}
