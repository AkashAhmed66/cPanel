package server

import (
	"context"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/panel/agent/internal/docker"
)

type ciFake struct {
	*fakeDocker
	steps    []docker.CIStepSpec
	res      docker.CIStepResult
	canceled []string
	removed  []string
	caches   []string
}

func (c *ciFake) RunCIStep(ctx context.Context, s docker.CIStepSpec, w io.Writer) (*docker.CIStepResult, error) {
	if err := s.Validate(); err != nil {
		return nil, err
	}
	c.steps = append(c.steps, s)
	io.WriteString(w, "hello from the step\n")
	r := c.res
	return &r, nil
}
func (c *ciFake) CIWorkspaceTar(ctx context.Context, run, sub string) (io.ReadCloser, func(), error) {
	return nil, nil, io.ErrUnexpectedEOF
}
func (c *ciFake) CICancel(ctx context.Context, run string) error {
	c.canceled = append(c.canceled, run)
	return nil
}
func (c *ciFake) CIRemove(ctx context.Context, run string) error {
	if !docker.ValidCIRun(run) {
		return io.ErrClosedPipe
	}
	c.removed = append(c.removed, run)
	return nil
}
func (c *ciFake) CIRemoveCache(ctx context.Context, prefix, name string) error {
	c.caches = append(c.caches, prefix+"/"+name)
	return nil
}

func newCISrv(f *ciFake) http.Handler { return New(Config{Token: token}, f, fakeMetrics{}) }

func TestCIEndpointsNeedAuthAndAnEnabledAgent(t *testing.T) {
	h := newCISrv(&ciFake{fakeDocker: &fakeDocker{}})
	for _, p := range []struct{ m, path string }{{"POST", "/v1/ci/steps"}, {"POST", "/v1/ci/builds"}, {"POST", "/v1/ci/runs/abcdef1/cancel"}, {"DELETE", "/v1/ci/runs/abcdef1"}, {"DELETE", "/v1/ci/caches/a/b"}} {
		if w := do(h, p.m, p.path, ""); w.Code != 401 {
			t.Errorf("%s %s unauthenticated = %d", p.m, p.path, w.Code)
		}
	}
	if w := call(newSrv(&fakeDocker{}), "POST", "/v1/ci/steps", `{}`); w.Code != 501 {
		t.Errorf("disabled = %d", w.Code)
	}
}

func TestCIStepSpecIsValidatedBeforeAnythingRuns(t *testing.T) {
	f := &ciFake{fakeDocker: &fakeDocker{}}
	h := newCISrv(f)
	ok := `"run":"abc123def","image":"node:20-alpine","script":"npm test"`
	bad := []string{
		`{"image":"node","script":"x"}`,
		`{"run":"ABC","image":"node","script":"x"}`,
		`{"run":"abc123","image":"node; rm -rf /","script":"x"}`,
		`{"run":"abc123","image":"node","script":"  "}`,
		`{` + ok + `,"env":{"BAD KEY":"x"}}`,
		`{` + ok + `,"workdir":"../etc"}`,
		`{` + ok + `,"workdir":"/etc"}`,
		`{` + ok + `,"memoryMb":99999}`,
		`{` + ok + `,"cpus":64}`,
		`{` + ok + `,"timeoutSec":999999}`,
		`{` + ok + `,"cachePrefix":"p1","caches":[{"name":"npm","path":"../../x"}]}`,
		`{` + ok + `,"cachePrefix":"p1","caches":[{"name":"NPM","path":"node_modules"}]}`,
		`{` + ok + `,"caches":[{"name":"npm","path":"node_modules"}]}`,
		`{` + ok + `,"cachePrefix":"p1","caches":[{"name":"a","path":"x"},{"name":"b","path":"x"}]}`,
		`not json`,
	}
	for _, b := range bad {
		if w := call(h, "POST", "/v1/ci/steps", b); w.Code != 400 {
			t.Errorf("%s -> %d", b, w.Code)
		}
	}
	if len(f.steps) != 0 {
		t.Fatal("a rejected spec reached the engine")
	}
	f.res = docker.CIStepResult{ExitCode: 3}
	w := call(h, "POST", "/v1/ci/steps", `{`+ok+`,"cachePrefix":"p1","caches":[{"name":"npm","path":"node_modules"}],"env":{"A":"b"}}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "hello from the step") || !strings.Contains(w.Body.String(), `"exitCode":3`) || len(f.steps) != 1 {
		t.Fatalf("step = %d %s", w.Code, w.Body.String())
	}
}

func TestCIRunAndCacheManagementIsValidated(t *testing.T) {
	f := &ciFake{fakeDocker: &fakeDocker{}}
	h := newCISrv(f)
	if w := call(h, "POST", "/v1/ci/runs/abc123def/cancel", ""); w.Code != 204 || len(f.canceled) != 1 {
		t.Errorf("cancel %d", w.Code)
	}
	if w := call(h, "DELETE", "/v1/ci/runs/abc123def", ""); w.Code != 204 || len(f.removed) != 1 {
		t.Errorf("remove %d", w.Code)
	}
	if w := call(h, "DELETE", "/v1/ci/runs/..%2Fetc", ""); w.Code == 204 {
		t.Errorf("unsafe run id accepted")
	}
	if w := call(h, "POST", "/v1/ci/builds", `{"run":"x","tag":"panel/x:1"}`); w.Code != 400 {
		t.Errorf("bad run id build = %d", w.Code)
	}
	if w := call(h, "POST", "/v1/ci/builds", `{"run":"abc123def","tag":"evil/x:1"}`); w.Code != 400 {
		t.Errorf("bad tag build = %d", w.Code)
	}
}

func TestCIVolumeNamesCannotReachOtherVolumes(t *testing.T) {
	for _, v := range []string{"panel-ci-abc123def", "panel-cache-p1-npm"} {
		if !docker.ValidCIVolume(v) {
			t.Errorf("%s should be a CI volume", v)
		}
	}
	for _, v := range []string{"panel-ci-", "panel-ci-ABC", "panel-ci-abc/../x", "panel-backups", "panel-db-x", "cpanel_pgdata", "panel-cache-", "panel-cache-A", "panel-mail-data", "panel-ci-ab"} {
		if docker.ValidCIVolume(v) {
			t.Errorf("%s must not be a CI volume", v)
		}
	}
}

func TestCIStepSpecHasNoFieldThatCouldLoosenTheSandbox(t *testing.T) {
	// There is deliberately no field for privileges, capabilities, mounts, devices, networks or the Docker socket.
	want := map[string]bool{"Run": true, "Image": true, "Script": true, "Env": true, "Workdir": true, "MemoryMB": true, "CPUs": true, "TimeoutSec": true, "NoNetwork": true, "CachePrefix": true, "Caches": true}
	typ := reflect.TypeOf(docker.CIStepSpec{})
	for i := 0; i < typ.NumField(); i++ {
		if !want[typ.Field(i).Name] {
			t.Errorf("CIStepSpec gained %q: review the sandbox before adding fields", typ.Field(i).Name)
		}
	}
	if typ.NumField() != len(want) {
		t.Errorf("CIStepSpec fields changed")
	}
}
