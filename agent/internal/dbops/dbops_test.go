package dbops

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/panel/agent/internal/docker"
)

type call struct {
	cmd   []string
	stdin string
}

type fakeHost struct {
	engines map[string]string // container -> engine
	stopped map[string]bool
	calls   []call
	out     string
	stderr  string
	code    int
	block   chan struct{}
	vb, vr  []string
	dir     string
	mu      sync.Mutex
}

func (f *fakeHost) DBInfo(ctx context.Context, ref string) (*docker.DBInfo, error) {
	e, ok := f.engines[ref]
	if !ok {
		return nil, docker.ErrNotManaged
	}
	return &docker.DBInfo{ID: "id-" + ref, Name: ref, Engine: e, Running: !f.stopped[ref], DataVolume: "panel-db-" + ref}, nil
}
func (f *fakeHost) ExecIn(ctx context.Context, id string, cmd []string, stdin io.Reader, stdout, stderr io.Writer) (int, error) {
	var in string
	if stdin != nil {
		b, _ := io.ReadAll(stdin)
		in = string(b)
	}
	f.mu.Lock()
	f.calls = append(f.calls, call{cmd, in})
	f.mu.Unlock()
	if f.block != nil {
		<-f.block
	}
	io.WriteString(stdout, f.out)
	io.WriteString(stderr, f.stderr)
	return f.code, nil
}
func (f *fakeHost) VolumeBackup(ctx context.Context, ref, file, vol string) error {
	f.vb = append(f.vb, ref+"|"+file+"|"+vol)
	return os.WriteFile(filepath.Join(f.dir, file), []byte("tar-bytes"), 0o600)
}
func (f *fakeHost) VolumeRestore(ctx context.Context, ref, file, vol string) error {
	f.vr = append(f.vr, ref+"|"+file+"|"+vol)
	return nil
}

func newSvc(t *testing.T, engines map[string]string) (*Service, *fakeHost) {
	d := t.TempDir()
	h := &fakeHost{engines: engines, stopped: map[string]bool{}, dir: d}
	return &Service{Host: h, BackupDir: d, BackupsVolume: "panel-backups"}, h
}

var all = map[string]string{"pg": "postgres", "my": "mysql", "ma": "mariadb", "mo": "mongodb", "ch": "clickhouse", "re": "redis", "va": "valkey", "es": "elasticsearch", "os": "opensearch"}

const goodPw = "Str0ng-Passw0rd.1"

func user(n string) Args {
	return Args{Name: n, Password: goodPw, Database: "appdb", Privilege: "readwrite"}
}

func TestCreateUserScriptsKeepSecretsOffTheCommandLine(t *testing.T) {
	s, h := newSvc(t, all)
	for _, c := range []string{"pg", "my", "ma", "mo", "ch"} {
		h.calls = nil
		if _, err := s.Op(context.Background(), c, "create-user", user("app_blog")); err != nil {
			t.Fatalf("%s: %v", c, err)
		}
		if len(h.calls) != 1 {
			t.Fatalf("%s: calls %d", c, len(h.calls))
		}
		cl := h.calls[0]
		if strings.Contains(strings.Join(cl.cmd, " "), goodPw) {
			t.Errorf("%s: password on the command line: %v", c, cl.cmd)
		}
		if !strings.Contains(cl.stdin, goodPw) || !strings.Contains(cl.stdin, "app_blog") || !strings.Contains(cl.stdin, "appdb") {
			t.Errorf("%s: script lacks user/password/database: %q", c, cl.stdin)
		}
	}
}

func TestEngineSpecificGrants(t *testing.T) {
	s, h := newSvc(t, all)
	run := func(c string, a Args) string {
		h.calls = nil
		if _, err := s.Op(context.Background(), c, "create-user", a); err != nil {
			t.Fatal(err)
		}
		return h.calls[0].stdin
	}
	rw, ro := user("app_x"), user("app_x")
	ro.Privilege = "readonly"
	if in := run("pg", rw); !strings.Contains(in, `\c "appdb"`) || !strings.Contains(in, `GRANT ALL ON ALL TABLES`) || !strings.Contains(in, `CREATE ROLE "app_x"`) {
		t.Errorf("pg rw: %s", in)
	}
	if in := run("pg", ro); strings.Contains(in, "GRANT ALL ON ALL TABLES") || !strings.Contains(in, "REVOKE ALL ON ALL TABLES") || !strings.Contains(in, "GRANT SELECT ON ALL TABLES") {
		t.Errorf("pg ro must revoke then grant select only: %s", in)
	}
	if in := run("my", rw); !strings.Contains(in, "GRANT ALL ON `appdb`.* TO 'app_x'@'%'") {
		t.Errorf("mysql rw: %s", in)
	}
	if in := run("my", ro); !strings.Contains(in, "GRANT SELECT, SHOW VIEW ON `appdb`.*") || !strings.Contains(in, "REVOKE ALL PRIVILEGES") {
		t.Errorf("mysql ro: %s", in)
	}
	if in := run("mo", rw); !strings.Contains(in, "role: 'readWrite', db: 'appdb'") || !strings.Contains(in, "PANEL_ERROR") {
		t.Errorf("mongo rw: %s", in)
	}
	if in := run("mo", ro); !strings.Contains(in, "role: 'read'") {
		t.Errorf("mongo ro: %s", in)
	}
	if in := run("ch", ro); !strings.Contains(in, "GRANT SELECT ON `appdb`.*") {
		t.Errorf("clickhouse ro: %s", in)
	}
	// each engine's tool runs with the credentials that live in the container's own environment
	h.calls = nil
	s.Op(context.Background(), "ma", "list-users", Args{})
	s.Op(context.Background(), "my", "list-users", Args{})
	if !strings.Contains(strings.Join(h.calls[0].cmd, " "), `MARIADB_ROOT_PASSWORD`) || !strings.Contains(strings.Join(h.calls[1].cmd, " "), `MYSQL_ROOT_PASSWORD`) {
		t.Errorf("env var references: %v", h.calls)
	}
}

func TestInputValidationRejectsInjectionBeforeAnythingRuns(t *testing.T) {
	s, h := newSvc(t, all)
	bad := []struct {
		op string
		a  Args
	}{
		{"create-database", Args{Name: `x"; DROP DATABASE y; --`}}, {"create-database", Args{Name: "UPPER"}}, {"create-database", Args{Name: "1abc"}}, {"create-database", Args{Name: ""}},
		{"create-database", Args{Name: strings.Repeat("a", 40)}}, {"create-database", Args{Name: "a`b"}},
		{"create-user", Args{Name: "root", Password: goodPw, Database: "d", Privilege: "readwrite"}}, {"create-user", Args{Name: "pg_monitor", Password: goodPw, Database: "d", Privilege: "readwrite"}},
		{"create-user", Args{Name: "a'; DROP USER root; --", Password: goodPw, Database: "d", Privilege: "readwrite"}},
		{"create-user", Args{Name: "ok", Password: "short", Database: "d", Privilege: "readwrite"}}, {"create-user", Args{Name: "ok", Password: "has'quote-12345", Database: "d", Privilege: "readwrite"}},
		{"create-user", Args{Name: "ok", Password: `back\slash-12345`, Database: "d", Privilege: "readwrite"}}, {"create-user", Args{Name: "ok", Password: "with space 12345", Database: "d", Privilege: "readwrite"}},
		{"create-user", Args{Name: "ok", Password: "dollar$(id)-12345", Database: "d", Privilege: "readwrite"}}, {"create-user", Args{Name: "ok", Password: goodPw, Database: "", Privilege: "readwrite"}},
		{"create-user", Args{Name: "ok", Password: goodPw, Database: `d"x`, Privilege: "readwrite"}}, {"create-user", Args{Name: "ok", Password: goodPw, Database: "d", Privilege: "superuser"}},
		{"drop-user", Args{Name: "UPPER"}}, {"drop-user", Args{Name: "ok", Database: "d;x"}},
	}
	for _, b := range bad {
		for _, c := range []string{"pg", "my", "mo", "ch"} {
			if _, err := s.Op(context.Background(), c, b.op, b.a); err == nil {
				t.Errorf("%s %s %+v accepted", c, b.op, b.a)
			}
		}
	}
	if _, err := s.Op(context.Background(), "pg", "run-sql", Args{}); err == nil {
		t.Error("unknown operation accepted")
	}
	if len(h.calls) != 0 {
		t.Fatalf("a command ran despite invalid input: %v", h.calls)
	}
}

func TestSystemDatabasesAreProtectedPerEngine(t *testing.T) {
	s, h := newSvc(t, all)
	for c, name := range map[string]string{"pg": "template0", "my": "sys", "mo": "config", "ch": "system"} {
		if _, err := s.Op(context.Background(), c, "drop-database", Args{Name: name}); err == nil {
			t.Errorf("%s: dropping %s allowed", c, name)
		}
	}
	if len(h.calls) != 0 {
		t.Fatal("ran")
	}
}

func TestListsAreParsed(t *testing.T) {
	s, h := newSvc(t, all)
	h.out = "alpha\n\n beta \n"
	r, err := s.Op(context.Background(), "pg", "list-databases", Args{})
	if err != nil || len(r.Items) != 2 || r.Items[0] != "alpha" || r.Items[1] != "beta" {
		t.Fatalf("%+v %v", r, err)
	}
	h.out = "PostgreSQL 16.4 on x86_64\n"
	if r, _ := s.Op(context.Background(), "pg", "info", Args{}); r.Info != "PostgreSQL 16.4 on x86_64" {
		t.Errorf("info %q", r.Info)
	}
}

func TestUnsupportedOperationsPerEngine(t *testing.T) {
	s, _ := newSvc(t, all)
	for _, c := range []string{"re", "va", "es", "os"} {
		for _, op := range []string{"create-user", "list-users", "create-database", "list-databases", "drop-user", "drop-database"} {
			a := Args{Name: "x", Password: goodPw, Database: "d", Privilege: "readwrite"}
			if _, err := s.Op(context.Background(), c, op, a); !errors.Is(err, ErrUnsupported) {
				t.Errorf("%s %s: %v", c, op, err)
			}
		}
		if _, err := s.Op(context.Background(), c, "info", Args{}); err != nil {
			t.Errorf("%s info should work: %v", c, err)
		}
	}
}

func TestTargetMustBeAManagedRunningDatabase(t *testing.T) {
	s, h := newSvc(t, all)
	if _, err := s.Op(context.Background(), "cpanel-postgres-1", "list-users", Args{}); !errors.Is(err, docker.ErrNotManaged) {
		t.Errorf("foreign container: %v", err)
	}
	h.stopped["pg"] = true
	if _, err := s.Op(context.Background(), "pg", "list-users", Args{}); err == nil || !strings.Contains(err.Error(), "not running") {
		t.Errorf("stopped: %v", err)
	}
	if len(h.calls) != 0 {
		t.Fatal("ran")
	}
}

func TestFailuresSurfaceToolOutput(t *testing.T) {
	s, h := newSvc(t, all)
	h.code, h.stderr = 1, "ERROR:  role \"x\" already exists"
	if _, err := s.Op(context.Background(), "pg", "list-users", Args{}); err == nil || !strings.Contains(err.Error(), "already exists") {
		t.Errorf("exit code: %v", err)
	}
	h.code, h.stderr, h.out = 0, "", "PANEL_ERROR: not authorized on admin"
	if _, err := s.Op(context.Background(), "mo", "list-users", Args{}); err == nil || !strings.Contains(err.Error(), "not authorized") {
		t.Errorf("mongo script error with exit 0: %v", err)
	}
}

func TestOperationsOnOneDatabaseDoNotOverlap(t *testing.T) {
	s, h := newSvc(t, all)
	h.block = make(chan struct{})
	done := make(chan struct{})
	go func() { s.Op(context.Background(), "pg", "list-users", Args{}); close(done) }()
	for i := 0; i < 200; i++ { // wait until the first operation is really inside the database
		h.mu.Lock()
		n := len(h.calls)
		h.mu.Unlock()
		if n > 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := s.Op(context.Background(), "pg", "list-databases", Args{}); err == nil || !strings.Contains(err.Error(), "already running") {
		t.Errorf("overlap: %v", err)
	}
	close(h.block)
	<-done
}

func TestLogicalCapabilityPerEngine(t *testing.T) {
	want := map[string]bool{"postgres": true, "mysql": true, "mariadb": true, "mongodb": true, "clickhouse": false, "redis": false, "valkey": false, "elasticsearch": false, "opensearch": false, "nope": false}
	for e, w := range want {
		if Logical(e) != w {
			t.Errorf("%s logical=%v want %v", e, Logical(e), w)
		}
	}
}

func TestLogicalBackupAndRestore(t *testing.T) {
	s, h := newSvc(t, all)
	h.out = "-- dump contents\nCREATE TABLE t();\n"
	b, err := s.Backup(context.Background(), "pg")
	if err != nil || b.Kind != "logical" || !strings.HasPrefix(b.File, "pg-") || !strings.HasSuffix(b.File, ".dump.gz") || b.Size <= 0 {
		t.Fatalf("%+v %v", b, err)
	}
	if strings.Join(h.calls[0].cmd, " ") == "" || !strings.Contains(strings.Join(h.calls[0].cmd, " "), "pg_dump") {
		t.Errorf("dump command: %v", h.calls[0].cmd)
	}
	f, _ := os.Open(filepath.Join(s.BackupDir, b.File))
	defer f.Close()
	zr, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	if body, _ := io.ReadAll(zr); !bytes.Contains(body, []byte("CREATE TABLE t();")) {
		t.Fatalf("archive holds %q", body)
	}
	if entries, _ := os.ReadDir(s.BackupDir); len(entries) != 1 {
		t.Errorf("stray files: %v", entries)
	}
	h.calls = nil
	if err := s.Restore(context.Background(), "pg", b.File); err != nil {
		t.Fatal(err)
	}
	if len(h.calls) != 2 || !strings.Contains(h.calls[0].stdin, "pg_terminate_backend") || !strings.Contains(h.calls[1].stdin, "CREATE TABLE t();") {
		t.Fatalf("restore must disconnect clients, then replay the decompressed dump: %+v", h.calls)
	}
}

func TestFailedDumpLeavesNoFile(t *testing.T) {
	s, h := newSvc(t, all)
	h.code, h.stderr = 2, "pg_dump: error: connection refused"
	if _, err := s.Backup(context.Background(), "pg"); err == nil || !strings.Contains(err.Error(), "connection refused") {
		t.Fatalf("%v", err)
	}
	if entries, _ := os.ReadDir(s.BackupDir); len(entries) != 0 {
		t.Errorf("partial file left behind: %v", entries)
	}
}

func TestVolumeBackupForEnginesWithoutDumpTools(t *testing.T) {
	s, h := newSvc(t, all)
	for _, c := range []string{"re", "va", "ch", "es", "os"} {
		b, err := s.Backup(context.Background(), c)
		if err != nil || b.Kind != "volume" || !strings.HasSuffix(b.File, ".volume.tar.gz") {
			t.Fatalf("%s: %+v %v", c, b, err)
		}
		if err := s.Restore(context.Background(), c, b.File); err != nil {
			t.Fatalf("%s restore: %v", c, err)
		}
	}
	if len(h.vb) != 5 || len(h.vr) != 5 || !strings.HasSuffix(h.vb[0], "|panel-backups") {
		t.Fatalf("vb=%v vr=%v", h.vb, h.vr)
	}
	if len(h.calls) != 0 {
		t.Fatal("volume backups must not exec anything in the database")
	}
}

func TestRestoreRefusesWrongKindMissingAndUnsafeFiles(t *testing.T) {
	s, h := newSvc(t, all)
	h.out = "x"
	pgb, _ := s.Backup(context.Background(), "pg")
	reb, _ := s.Backup(context.Background(), "re")
	if err := s.Restore(context.Background(), "re", pgb.File); err == nil || !strings.Contains(err.Error(), "different kind") {
		t.Errorf("logical dump into redis: %v", err)
	}
	if err := s.Restore(context.Background(), "pg", reb.File); err == nil || !strings.Contains(err.Error(), "different kind") {
		t.Errorf("volume archive into postgres: %v", err)
	}
	for _, f := range []string{"../../etc/passwd", "a/b.dump.gz", "missing.dump.gz", "", "A.dump.gz", ".hidden.dump.gz", "a..b.dump.gz"} {
		if err := s.Restore(context.Background(), "pg", f); err == nil {
			t.Errorf("file %q accepted", f)
		}
		if _, _, err := s.Open(f); err == nil {
			t.Errorf("open %q accepted", f)
		}
	}
	os.WriteFile(filepath.Join(s.BackupDir, "junk.dump.gz"), []byte("not gzip"), 0o600)
	if err := s.Restore(context.Background(), "pg", "junk.dump.gz"); err == nil || !strings.Contains(err.Error(), "valid archive") {
		t.Errorf("corrupt archive: %v", err)
	}
	if err := s.Delete(pgb.File); err != nil {
		t.Fatal(err)
	}
	if err := s.Delete(pgb.File); err != nil {
		t.Errorf("deleting twice should be harmless: %v", err)
	}
	if err := s.Delete("../x"); err == nil {
		t.Error("unsafe delete accepted")
	}
}

func TestLogicalBackupNeedsARunningDatabase(t *testing.T) {
	s, h := newSvc(t, all)
	h.stopped["pg"] = true
	if _, err := s.Backup(context.Background(), "pg"); err == nil || !strings.Contains(err.Error(), "start the database") {
		t.Errorf("%v", err)
	}
	if _, err := s.Backup(context.Background(), "cpanel-api-1"); !errors.Is(err, docker.ErrNotManaged) {
		t.Errorf("foreign: %v", err)
	}
}

func TestRemovableResourceNames(t *testing.T) {
	for _, ok := range []string{"panel-db-blog", "panel-db-a1-b2"} {
		if !docker.ValidDBVolume(ok) || !docker.ValidDBNetwork(ok) {
			t.Errorf("%s should be removable", ok)
		}
	}
	for _, bad := range []string{"panel-backups", "panel-apps", "cpanel_pgdata", "panel-db-", "panel-db-UP", "panel-db-a/b", "panel-compose-x_data", "bridge", "", "panel-db-a;b"} {
		if docker.ValidDBVolume(bad) || docker.ValidDBNetwork(bad) {
			t.Errorf("%q must never be removable", bad)
		}
	}
}
