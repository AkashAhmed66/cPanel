package server

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/panel/agent/internal/docker"
)

type vbFake struct {
	*fakeDocker
	restored   string
	wipe       bool
	body       string
	archiveErr error
}

func (v *vbFake) BackupVolumeArchive(ctx context.Context, vol string) (io.ReadCloser, func(), error) {
	if v.archiveErr != nil {
		return nil, nil, v.archiveErr
	}
	return io.NopCloser(strings.NewReader("TARDATA:" + vol)), func() {}, nil
}
func (v *vbFake) BackupVolumeRestore(ctx context.Context, vol string, r io.Reader, wipe bool) error {
	b, _ := io.ReadAll(r)
	v.restored, v.wipe, v.body = vol, wipe, string(b)
	return nil
}

func TestVolumeBackupEndpoints(t *testing.T) {
	f := &vbFake{fakeDocker: &fakeDocker{}}
	h := New(Config{Token: token}, f, fakeMetrics{})
	for _, p := range []struct{ m, path string }{{"GET", "/v1/vbackup/panel-shop_data"}, {"PUT", "/v1/vbackup/panel-shop_data"}, {"PUT", "/v1/backups/x.dump.gz"}} {
		if w := do(h, p.m, p.path, ""); w.Code != 401 {
			t.Errorf("%s %s unauthenticated = %d", p.m, p.path, w.Code)
		}
	}
	if w := call(newSrv(&fakeDocker{}), "GET", "/v1/vbackup/panel-shop_data", ""); w.Code != 501 {
		t.Errorf("disabled = %d", w.Code)
	}
	if w := call(h, "GET", "/v1/vbackup/panel-shop_data", ""); w.Code != 200 || w.Body.String() != "TARDATA:panel-shop_data" || w.Header().Get("Content-Type") != "application/x-tar" {
		t.Errorf("archive %d %q", w.Code, w.Body.String())
	}
	if w := call(h, "GET", "/v1/vbackup/..%2Fx", ""); w.Code == 200 {
		t.Errorf("odd volume accepted")
	}
	f.archiveErr = docker.ErrNotManaged
	if w := call(h, "GET", "/v1/vbackup/cpanel_pgdata", ""); w.Code != 403 {
		t.Errorf("a volume that is not an application's or mail's = %d", w.Code)
	}
	f.archiveErr = errors.New("x")
	if w := call(h, "PUT", "/v1/vbackup/panel-shop_data?wipe=true", "tar bytes"); w.Code != 204 || f.restored != "panel-shop_data" || !f.wipe || f.body != "tar bytes" {
		t.Errorf("restore %d %+v", w.Code, f)
	}
	if w := call(h, "PUT", "/v1/vbackup/panel-shop_data", "more"); w.Code != 204 || f.wipe {
		t.Errorf("restore without wipe %d wipe=%v", w.Code, f.wipe)
	}
}

func TestDatabaseBackupFilesCanBePutBackForRestore(t *testing.T) {
	h, _, dir := dbSrv(t)
	if w := call(h, "PUT", "/v1/backups/blog-1.dump.gz", "dump contents"); w.Code != 204 {
		t.Fatalf("put %d %s", w.Code, w.Body.String())
	}
	if b, err := os.ReadFile(filepath.Join(dir, "blog-1.dump.gz")); err != nil || string(b) != "dump contents" {
		t.Errorf("file %q %v", b, err)
	}
	if w := call(h, "GET", "/v1/backups/blog-1.dump.gz", ""); w.Code != 200 || w.Body.String() != "dump contents" {
		t.Errorf("download %d", w.Code)
	}
	for _, name := range []string{"..%2Fx", "UPPER", "a%2Fb", ".hidden"} {
		if w := call(h, "PUT", "/v1/backups/"+name, "x"); w.Code == 204 {
			t.Errorf("%s accepted", name)
		}
	}
	if left, _ := filepath.Glob(filepath.Join(dir, ".upload-*")); len(left) != 0 {
		t.Errorf("temporary files left behind: %v", left)
	}
}
