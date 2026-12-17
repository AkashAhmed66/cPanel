package server

import (
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/panel/agent/internal/dbops"
	"github.com/panel/agent/internal/docker"
)

type dbHost struct{ dir string }

func (h dbHost) DBInfo(ctx context.Context, ref string) (*docker.DBInfo, error) {
	switch ref {
	case "db-blog":
		return &docker.DBInfo{ID: "i1", Name: "db-blog", Engine: "postgres", Running: true, DataVolume: "panel-db-blog"}, nil
	case "db-cache":
		return &docker.DBInfo{ID: "i2", Name: "db-cache", Engine: "redis", Running: true, DataVolume: "panel-db-cache"}, nil
	}
	return nil, docker.ErrNotManaged
}
func (h dbHost) ExecIn(ctx context.Context, id string, cmd []string, stdin io.Reader, stdout, stderr io.Writer) (int, error) {
	io.WriteString(stdout, "appdb\nother\n")
	return 0, nil
}
func (h dbHost) VolumeBackup(ctx context.Context, ref, file, vol string) error {
	return os.WriteFile(filepath.Join(h.dir, file), []byte("tar"), 0o600)
}
func (h dbHost) VolumeRestore(ctx context.Context, ref, file, vol string) error { return nil }

func dbSrv(t *testing.T) (http.Handler, *fakeDocker, string) {
	d := t.TempDir()
	f := &fakeDocker{}
	return New(Config{Token: token, DB: &dbops.Service{Host: dbHost{d}, BackupDir: d, BackupsVolume: "panel-backups"}}, f, fakeMetrics{}), f, d
}

func TestDBRoutesAuthAndEnablement(t *testing.T) {
	h, _, _ := dbSrv(t)
	for _, p := range []struct{ m, path string }{{"POST", "/v1/db/db-blog/op"}, {"POST", "/v1/db/db-blog/backup"}, {"POST", "/v1/db/db-blog/restore"}, {"GET", "/v1/backups/x.dump.gz"}, {"DELETE", "/v1/backups/x.dump.gz"}, {"DELETE", "/v1/volumes/panel-db-x"}, {"DELETE", "/v1/networks/panel-db-x"}} {
		if w := do(h, p.m, p.path, ""); w.Code != 401 {
			t.Errorf("%s %s unauthenticated = %d", p.m, p.path, w.Code)
		}
	}
	if w := call(newSrv(&fakeDocker{}), "POST", "/v1/db/db-blog/op", `{"op":"info"}`); w.Code != 501 {
		t.Errorf("disabled = %d", w.Code)
	}
}

func TestDBOpEndpoint(t *testing.T) {
	h, _, _ := dbSrv(t)
	w := call(h, "POST", "/v1/db/db-blog/op", `{"op":"list-databases"}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"items":["appdb","other"]`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	cases := map[string]struct {
		path, body string
		code       int
	}{
		"invalid name":          {"/v1/db/db-blog/op", `{"op":"create-database","args":{"name":"x\"; drop"}}`, 400},
		"unknown op":            {"/v1/db/db-blog/op", `{"op":"run-sql","args":{}}`, 400},
		"foreign container":     {"/v1/db/cpanel-postgres-1/op", `{"op":"list-users"}`, 403},
		"unsafe container id":   {"/v1/db/a%3Bb/op", `{"op":"info"}`, 400},
		"unsupported engine op": {"/v1/db/db-cache/op", `{"op":"list-users"}`, 422},
		"bad json":              {"/v1/db/db-blog/op", `nope`, 400},
	}
	for n, c := range cases {
		if w := call(h, "POST", c.path, c.body); w.Code != c.code {
			t.Errorf("%s: %d %s", n, w.Code, w.Body.String())
		}
	}
}

func TestBackupRestoreDownloadDelete(t *testing.T) {
	h, _, dir := dbSrv(t)
	w := call(h, "POST", "/v1/db/db-blog/backup", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"kind":"logical"`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	var file string
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		file = e.Name()
	}
	if w := call(h, "GET", "/v1/backups/"+file, ""); w.Code != 200 || w.Header().Get("Content-Type") != "application/gzip" || w.Body.Len() == 0 {
		t.Errorf("download %d", w.Code)
	}
	if w := call(h, "POST", "/v1/db/db-blog/restore", `{"file":"`+file+`"}`); w.Code != 204 {
		t.Errorf("restore %d %s", w.Code, w.Body.String())
	}
	if w := call(h, "POST", "/v1/db/db-blog/restore", `{"file":"../../etc/passwd"}`); w.Code != 400 {
		t.Errorf("traversal restore %d", w.Code)
	}
	if w := call(h, "POST", "/v1/db/cpanel-postgres-1/backup", ""); w.Code != 403 {
		t.Errorf("foreign backup %d", w.Code)
	}
	if w := call(h, "GET", "/v1/backups/missing.dump.gz", ""); w.Code != 404 {
		t.Errorf("missing %d", w.Code)
	}
	if w := call(h, "DELETE", "/v1/backups/"+file, ""); w.Code != 204 {
		t.Errorf("delete %d", w.Code)
	}
	if w := call(h, "DELETE", "/v1/backups/UPPER", ""); w.Code != 400 {
		t.Errorf("unsafe delete %d", w.Code)
	}
}

func TestVolumeAndNetworkRemovalAreRestrictedToDatabaseResources(t *testing.T) {
	h, f, _ := dbSrv(t)
	if w := call(h, "DELETE", "/v1/volumes/panel-db-blog", ""); w.Code != 204 {
		t.Errorf("db volume %d", w.Code)
	}
	if w := call(h, "DELETE", "/v1/networks/panel-db-blog", ""); w.Code != 204 {
		t.Errorf("db network %d", w.Code)
	}
	for _, v := range []string{"panel-mail-etc", "panel-mail-data", "panel-webmail-db"} {
		if w := call(h, "DELETE", "/v1/volumes/"+v, ""); w.Code != 204 {
			t.Errorf("mail volume %s = %d", v, w.Code)
		}
	}
	for _, p := range []string{"/v1/volumes/panel-mail", "/v1/volumes/panel-mail-etc2", "/v1/volumes/mail-data", "/v1/volumes/cpanel_pgdata", "/v1/volumes/panel-backups", "/v1/volumes/panel-compose-demo_html", "/v1/networks/panel-apps", "/v1/networks/bridge", "/v1/networks/cpanel_panel"} {
		if w := call(h, "DELETE", p, ""); w.Code != 400 {
			t.Errorf("%s = %d (the panel's own data must never be removable)", p, w.Code)
		}
	}
	if len(f.actions) != 5 {
		t.Errorf("actions %v", f.actions)
	}
}

func TestRunSpecValidationForDatabaseOptions(t *testing.T) {
	f := &fakeDocker{}
	h := newSrv(f)
	base := func(extra string) string {
		return `{"name":"db-x","image":"postgres:16"` + extra + `}`
	}
	bad := []string{
		`,"healthcheck":{"test":["rm","-rf","/"],"intervalSec":5,"timeoutSec":3,"retries":3,"startPeriodSec":0}`,
		`,"healthcheck":{"test":["CMD"],"intervalSec":5,"timeoutSec":3,"retries":3,"startPeriodSec":0}`,
		`,"healthcheck":{"test":["CMD-SHELL","true"],"intervalSec":0,"timeoutSec":3,"retries":3,"startPeriodSec":0}`,
		`,"healthcheck":{"test":["CMD-SHELL","true"],"intervalSec":5,"timeoutSec":3,"retries":0,"startPeriodSec":0}`,
		`,"extraNetworks":["bridge"]`, `,"extraNetworks":["host"]`, `,"extraNetworks":["panel-db-a","panel-db-b","panel-db-c","panel-db-d","panel-db-e"]`,
		`,"nofile":-1`, `,"nofile":99999999`, `,"ports":[{"container":5432,"host":0,"bind":"8.8.8.8"}]`,
		`,"command":["a","b","c","d","e","f","g","h","i","j","k"]`,
	}
	for _, b := range bad {
		if w := call(h, "POST", "/v1/containers", base(b)); w.Code != 400 {
			t.Errorf("%s -> %d", b, w.Code)
		}
	}
	if len(f.ran) != 0 {
		t.Fatalf("engine reached with an invalid spec")
	}
	ok := base(`,"command":["sh","-c","exec redis-server"],"healthcheck":{"test":["CMD-SHELL","pg_isready"],"intervalSec":10,"timeoutSec":5,"retries":6,"startPeriodSec":20},"extraNetworks":["panel-db-blog"],"nofile":65536,"ports":[{"container":5432,"host":0,"bind":"127.0.0.1"}],"labels":{"panel.db.engine":"postgres"}`)
	if w := call(h, "POST", "/v1/containers", ok); w.Code != 201 || len(f.ran) != 1 || f.ran[0].Healthcheck == nil || f.ran[0].ExtraNetworks[0] != "panel-db-blog" {
		t.Fatalf("valid spec: %d %s", w.Code, w.Body.String())
	}
}
