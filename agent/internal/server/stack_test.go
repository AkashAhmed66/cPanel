package server

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/panel/agent/internal/stack"
)

type fakeStacks struct {
	calls   []string
	errs    []string
	upSpec  stack.Spec
	downVol bool
}

func (f *fakeStacks) Validate(ctx context.Context, s stack.Spec) (map[string]any, []string, error) {
	f.calls = append(f.calls, "validate:"+s.Name)
	return map[string]any{"services": map[string]any{"web": map[string]any{"image": "nginx"}}}, f.errs, nil
}
func (f *fakeStacks) Up(ctx context.Context, s stack.Spec, w io.Writer) error {
	f.calls = append(f.calls, "up:"+s.Name)
	f.upSpec = s
	io.WriteString(w, "Container started\n")
	return nil
}
func (f *fakeStacks) Status(ctx context.Context, n string) ([]stack.ServiceStatus, error) {
	return []stack.ServiceStatus{{Service: "web", State: "running", Ports: []stack.Port{{Private: 80, Public: 8081}}}}, nil
}
func (f *fakeStacks) Action(ctx context.Context, n, a string) error {
	f.calls = append(f.calls, a+":"+n)
	return nil
}
func (f *fakeStacks) Logs(ctx context.Context, n, svc string, tail int) (string, error) {
	return "web  | hello\n", nil
}
func (f *fakeStacks) Down(ctx context.Context, n string, v bool) error {
	f.calls = append(f.calls, "down:"+n)
	f.downVol = v
	return nil
}

func stackSrv(fs *fakeStacks) http.Handler {
	return New(Config{Token: token, Stacks: fs}, &fakeDocker{}, fakeMetrics{})
}

const okBody = `{"name":"panel-blog","compose":"services:\n  web:\n    image: nginx\n","env":{"A":"b"}}`

func TestStackRoutesRequireAuthAndEnablement(t *testing.T) {
	h := stackSrv(&fakeStacks{})
	for _, p := range []struct{ m, path string }{{"POST", "/v1/stacks/validate"}, {"POST", "/v1/stacks/panel-x/up"}, {"GET", "/v1/stacks/panel-x"}, {"DELETE", "/v1/stacks/panel-x"}, {"POST", "/v1/stacks/panel-x/stop"}, {"GET", "/v1/stacks/panel-x/logs"}} {
		if w := do(h, p.m, p.path, ""); w.Code != 401 {
			t.Errorf("%s %s unauthenticated = %d", p.m, p.path, w.Code)
		}
	}
	if w := call(newSrv(&fakeDocker{}), "GET", "/v1/stacks/panel-x", ""); w.Code != 501 {
		t.Errorf("stacks disabled should be 501, got %d", w.Code)
	}
}

func TestStackNamesMustBePanelOwned(t *testing.T) {
	f := &fakeStacks{}
	h := stackSrv(f)
	// the panel's own compose project and arbitrary names can never be addressed
	for _, n := range []string{"cpanel", "blog", "panel-", "panel-A", "panel-a;b"} {
		for _, r := range []struct{ m, path string }{{"GET", "/v1/stacks/" + n}, {"DELETE", "/v1/stacks/" + n}, {"POST", "/v1/stacks/" + n + "/stop"}, {"POST", "/v1/stacks/" + n + "/up"}} {
			if w := call(h, r.m, r.path, okBody); w.Code != 400 {
				t.Errorf("%s %s = %d", r.m, r.path, w.Code)
			}
		}
	}
	if w := call(h, "POST", "/v1/stacks/validate", `{"name":"cpanel","compose":"x"}`); w.Code != 400 {
		t.Errorf("validate with foreign name = %d", w.Code)
	}
	if len(f.calls) != 0 {
		t.Fatalf("runner reached with a bad name: %v", f.calls)
	}
}

func TestStackValidate(t *testing.T) {
	f := &fakeStacks{}
	w := call(stackSrv(f), "POST", "/v1/stacks/validate", okBody)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"ok":true`) || !strings.Contains(w.Body.String(), `"web"`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	f.errs = []string{`service "x": privileged containers are not allowed`}
	w = call(stackSrv(f), "POST", "/v1/stacks/validate", okBody)
	if !strings.Contains(w.Body.String(), `"ok":false`) || !strings.Contains(w.Body.String(), "privileged") {
		t.Fatalf("policy errors not reported: %s", w.Body.String())
	}
	for _, b := range []string{`{"name":"panel-a","compose":""}`, `{"name":"panel-a","compose":"x","env":{"BAD KEY":"1"}}`, `{"name":"panel-a","compose":"x","registries":[{"server":"bad host","username":"u","password":"p"}]}`, `nope`} {
		if w := call(stackSrv(&fakeStacks{}), "POST", "/v1/stacks/validate", b); w.Code != 400 {
			t.Errorf("%s -> %d", b, w.Code)
		}
	}
}

func TestStackUpStreamsAndPassesSpec(t *testing.T) {
	f := &fakeStacks{}
	w := call(stackSrv(f), "POST", "/v1/stacks/panel-blog/up", `{"name":"panel-evil","compose":"x","env":{"A":"b"},"pull":true,"appId":"a1","registries":[{"server":"ghcr.io","username":"u","password":"p"}]}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `@@RESULT {"ok":true}`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if f.upSpec.Name != "panel-blog" || !f.upSpec.Pull || f.upSpec.Registries[0].Server != "ghcr.io" {
		t.Fatalf("path name must win over body name: %+v", f.upSpec)
	}
}

func TestStackLifecycleLogsDown(t *testing.T) {
	f := &fakeStacks{}
	h := stackSrv(f)
	for _, a := range []string{"start", "stop", "restart"} {
		if w := call(h, "POST", "/v1/stacks/panel-blog/"+a, ""); w.Code != 204 {
			t.Errorf("%s = %d", a, w.Code)
		}
	}
	if w := call(h, "POST", "/v1/stacks/panel-blog/exec", ""); w.Code != 404 {
		t.Errorf("unknown action = %d", w.Code)
	}
	if w := call(h, "GET", "/v1/stacks/panel-blog", ""); w.Code != 200 || !strings.Contains(w.Body.String(), "8081") {
		t.Errorf("status = %d %s", w.Code, w.Body.String())
	}
	if w := call(h, "GET", "/v1/stacks/panel-blog/logs?service=web&tail=5", ""); w.Code != 200 || !strings.Contains(w.Body.String(), "hello") {
		t.Errorf("logs = %d", w.Code)
	}
	for _, q := range []string{"tail=-1", "tail=99999", "service=a;b"} {
		if w := call(h, "GET", "/v1/stacks/panel-blog/logs?"+q, ""); w.Code != 400 {
			t.Errorf("logs?%s = %d", q, w.Code)
		}
	}
	if w := call(h, "DELETE", "/v1/stacks/panel-blog?volumes=true", ""); w.Code != 204 || !f.downVol {
		t.Errorf("down volumes = %d %v", w.Code, f.downVol)
	}
	if w := call(h, "DELETE", "/v1/stacks/panel-blog", ""); w.Code != 204 || f.downVol {
		t.Errorf("down must keep volumes by default")
	}
}

func TestRegistryCheckAndAuthenticatedPull(t *testing.T) {
	f := &fakeDocker{}
	h := newSrv(f)
	if w := call(h, "POST", "/v1/registries/check", `{"server":"ghcr.io","username":"u","password":"good"}`); w.Code != 200 {
		t.Errorf("good creds = %d", w.Code)
	}
	w := call(h, "POST", "/v1/registries/check", `{"server":"ghcr.io","username":"u","password":"bad"}`)
	if w.Code != 400 || !strings.Contains(w.Body.String(), "incorrect username or password") {
		t.Errorf("bad creds = %d %s", w.Code, w.Body.String())
	}
	if w.Code == 400 && strings.Contains(w.Body.String(), `"bad"`) {
		t.Error("error echoed the password")
	}
	for _, b := range []string{`{"server":"bad host","username":"u","password":"p"}`, `{"server":"x.io","username":"","password":"p"}`} {
		if w := call(h, "POST", "/v1/registries/check", b); w.Code != 400 {
			t.Errorf("%s = %d", b, w.Code)
		}
	}
	call(h, "POST", "/v1/images/pull", `{"image":"ghcr.io/o/app:1","auth":{"server":"ghcr.io","username":"bot","password":"tok"}}`)
	if len(f.pulledAuth) != 1 || f.pulledAuth[0] != "bot@ghcr.io" {
		t.Errorf("pull did not carry credentials: %v", f.pulledAuth)
	}
	if w := call(h, "POST", "/v1/images/pull", `{"image":"x","auth":{"server":"bad host","username":"u","password":"p"}}`); w.Code != 400 {
		t.Errorf("pull with invalid auth = %d", w.Code)
	}
}

var _ = httptest.NewRecorder
