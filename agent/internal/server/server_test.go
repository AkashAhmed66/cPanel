package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/panel/agent/internal/docker"
	"github.com/panel/agent/internal/metrics"
	reg "github.com/panel/agent/internal/registry"
)

type fakeDocker struct {
	actions    []string
	missing    bool
	ran        []docker.RunSpec
	built      []docker.BuildOpts
	pulled     []string
	pulledAuth []string
}

func (f *fakeDocker) CheckRegistry(ctx context.Context, a reg.Auth) error {
	if a.Password == "bad" {
		return errors.New("unauthorized: incorrect username or password")
	}
	return nil
}
func (f *fakeDocker) Pull(ctx context.Context, ref string, auth *reg.Auth, w io.Writer) error {
	f.pulled = append(f.pulled, ref)
	if auth != nil {
		f.pulledAuth = append(f.pulledAuth, auth.Username+"@"+auth.Server)
	}
	io.WriteString(w, "pulled\n")
	return nil
}
func (f *fakeDocker) Build(ctx context.Context, t io.Reader, o docker.BuildOpts, w io.Writer) error {
	n, _ := io.Copy(io.Discard, t)
	f.built = append(f.built, o)
	io.WriteString(w, "Step 1/1\n")
	_ = n
	return nil
}
func (f *fakeDocker) Run(ctx context.Context, s docker.RunSpec) (*docker.Detail, error) {
	f.ran = append(f.ran, s)
	return &docker.Detail{Container: docker.Container{ID: "cid1", Name: s.Name, State: "running", Ports: []docker.Port{{Private: 3000, Public: 49153, Type: "tcp"}}}}, nil
}
func (f *fakeDocker) AttachNetwork(ctx context.Context, c, n, a string) error {
	if c == "foreign" {
		return docker.ErrNotManaged
	}
	f.actions = append(f.actions, "attach:"+c+":"+n+":"+a)
	return nil
}
func (f *fakeDocker) RemoveVolume(ctx context.Context, n string) error {
	if !docker.ValidDBVolume(n) {
		return errors.New("refusing")
	}
	f.actions = append(f.actions, "rmvol:"+n)
	return nil
}
func (f *fakeDocker) RemoveNetwork(ctx context.Context, n string) error {
	if !docker.ValidDBNetwork(n) {
		return errors.New("refusing")
	}
	f.actions = append(f.actions, "rmnet:"+n)
	return nil
}
func (f *fakeDocker) Remove(ctx context.Context, id string) error {
	if id == "foreign" {
		return docker.ErrNotManaged
	}
	f.actions = append(f.actions, "rm:"+id)
	return nil
}

func (f *fakeDocker) List(ctx context.Context) ([]docker.Container, error) {
	return []docker.Container{{ID: "abc123", Name: "web", Image: "nginx", State: "running"}}, nil
}
func (f *fakeDocker) Inspect(ctx context.Context, id string) (*docker.Detail, error) {
	if f.missing {
		return nil, docker.ErrNotFound
	}
	return &docker.Detail{Container: docker.Container{ID: id, Name: "web"}}, nil
}
func (f *fakeDocker) Action(ctx context.Context, id, action string) error {
	if f.missing {
		return docker.ErrNotFound
	}
	f.actions = append(f.actions, action+":"+id)
	return nil
}
func (f *fakeDocker) Logs(ctx context.Context, id string, tail int) (io.ReadCloser, error) {
	return io.NopCloser(strings.NewReader("line1\nline2\n")), nil
}
func (f *fakeDocker) Stats(ctx context.Context, id string) (*docker.Stats, error) {
	return &docker.Stats{CPUPercent: 1.5, MemUsed: 10, MemLimit: 100}, nil
}

type fakeMetrics struct{}

func (fakeMetrics) Collect(ctx context.Context) (*metrics.Snapshot, error) {
	return &metrics.Snapshot{CPUPercent: 12.5, UptimeSec: 99}, nil
}

const token = "test-token-0123456789"

func newSrv(f *fakeDocker) http.Handler { return New(Config{Token: token}, f, fakeMetrics{}) }

func do(h http.Handler, method, path, tok string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, nil)
	if tok != "" {
		r.Header.Set("Authorization", "Bearer "+tok)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestAuthRequired(t *testing.T) {
	h := newSrv(&fakeDocker{})
	for _, tc := range []struct{ tok string }{{""}, {"wrong"}, {token + "x"}} {
		if w := do(h, "GET", "/v1/health", tc.tok); w.Code != 401 {
			t.Errorf("token %q: got %d want 401", tc.tok, w.Code)
		}
	}
	if w := do(h, "GET", "/v1/health", token); w.Code != 200 {
		t.Errorf("valid token: got %d", w.Code)
	}
}

func TestListContainers(t *testing.T) {
	w := do(newSrv(&fakeDocker{}), "GET", "/v1/containers", token)
	if w.Code != 200 {
		t.Fatalf("got %d", w.Code)
	}
	var out []docker.Container
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || len(out) != 1 || out[0].Name != "web" {
		t.Fatalf("bad body %s (%v)", w.Body.String(), err)
	}
}

func TestActionsValidateAndDispatch(t *testing.T) {
	f := &fakeDocker{}
	h := newSrv(f)
	if w := do(h, "POST", "/v1/containers/web/start", token); w.Code != 204 {
		t.Fatalf("start got %d", w.Code)
	}
	if len(f.actions) != 1 || f.actions[0] != "start:web" {
		t.Fatalf("actions %v", f.actions)
	}
	if w := do(h, "POST", "/v1/containers/a;rm/start", token); w.Code != 400 {
		t.Errorf("injection id got %d want 400", w.Code)
	}
	if w := do(h, "POST", "/v1/containers/web/exec", token); w.Code != 404 && w.Code != 405 {
		t.Errorf("unknown action got %d", w.Code)
	}
	if len(f.actions) != 1 {
		t.Errorf("invalid requests must not reach docker: %v", f.actions)
	}
}

func TestNotFoundMapsTo404(t *testing.T) {
	if w := do(newSrv(&fakeDocker{missing: true}), "POST", "/v1/containers/ghost/stop", token); w.Code != 404 {
		t.Errorf("got %d want 404", w.Code)
	}
}

func TestLogsTailValidation(t *testing.T) {
	h := newSrv(&fakeDocker{})
	if w := do(h, "GET", "/v1/containers/web/logs?tail=50", token); w.Code != 200 || !strings.Contains(w.Body.String(), "line1") {
		t.Errorf("logs: %d %q", w.Code, w.Body.String())
	}
	for _, q := range []string{"tail=-1", "tail=abc", "tail=999999"} {
		if w := do(h, "GET", "/v1/containers/web/logs?"+q, token); w.Code != 400 {
			t.Errorf("%s got %d want 400", q, w.Code)
		}
	}
}

func TestMetricsEndpoint(t *testing.T) {
	w := do(newSrv(&fakeDocker{}), "GET", "/v1/metrics", token)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"cpuPercent":12.5`) {
		t.Errorf("metrics: %d %s", w.Code, w.Body.String())
	}
}
