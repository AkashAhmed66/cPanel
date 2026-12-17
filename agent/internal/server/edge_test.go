package server

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/panel/agent/internal/edge"
)

type okNginx struct{ bad bool }

func (o *okNginx) Test(ctx context.Context) (string, error) {
	if o.bad {
		return "emerg: bad", &edge.ErrInvalidConfig{Output: "emerg: bad"}
	}
	return "ok", nil
}
func (o *okNginx) Reload(ctx context.Context) error { return nil }

func edgeSrv(t *testing.T, bad bool) (http.Handler, *fakeDocker, *edge.Manager) {
	d := t.TempDir()
	m := &edge.Manager{SitesDir: filepath.Join(d, "s"), CertsDir: filepath.Join(d, "c"), WebrootDir: filepath.Join(d, "w"), LogDir: filepath.Join(d, "l"), Nginx: &okNginx{bad: bad}}
	f := &fakeDocker{}
	return New(Config{Token: token, Edge: m}, f, fakeMetrics{}), f, m
}

func TestEdgeRoutesAuthAndEnablement(t *testing.T) {
	h, _, _ := edgeSrv(t, false)
	for _, p := range []struct{ m, path string }{{"PUT", "/v1/nginx/sites"}, {"GET", "/v1/nginx/sites"}, {"GET", "/v1/nginx/logs"}, {"PUT", "/v1/certs/a.example.com"}, {"DELETE", "/v1/certs/a.example.com"}, {"POST", "/v1/certs/selfsigned"}, {"POST", "/v1/acme/issue"}, {"POST", "/v1/acme/revoke"}, {"POST", "/v1/networks/attach"}} {
		if w := do(h, p.m, p.path, ""); w.Code != 401 {
			t.Errorf("%s %s unauthenticated = %d", p.m, p.path, w.Code)
		}
	}
	if w := call(newSrv(&fakeDocker{}), "GET", "/v1/nginx/sites", ""); w.Code != 501 {
		t.Errorf("edge disabled = %d", w.Code)
	}
}

func TestNginxApplyValidAndInvalid(t *testing.T) {
	h, _, m := edgeSrv(t, false)
	if w := call(h, "PUT", "/v1/nginx/sites", `{"sites":{"a.example.com.conf":"server{}"}}`); w.Code != 200 || !strings.Contains(w.Body.String(), `"ok":true`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if w := call(h, "GET", "/v1/nginx/sites", ""); !strings.Contains(w.Body.String(), "a.example.com.conf") {
		t.Fatalf("sites: %s", w.Body.String())
	}
	if w := call(h, "PUT", "/v1/nginx/sites", `{"sites":{"../x.conf":"y"}}`); w.Code != 400 {
		t.Errorf("bad name = %d", w.Code)
	}
	h2, _, m2 := edgeSrv(t, true)
	w := call(h2, "PUT", "/v1/nginx/sites", `{"sites":{"a.example.com.conf":"server{}"}}`)
	if w.Code != 422 || !strings.Contains(w.Body.String(), "emerg: bad") {
		t.Fatalf("invalid config should be 422 with diagnostics: %d %s", w.Code, w.Body.String())
	}
	if got, _ := m2.Sites(); len(got) != 0 {
		t.Errorf("rejected config left on disk: %v", got)
	}
	_ = m
}

func TestCertsAndSelfSignedEndpoints(t *testing.T) {
	h, _, m := edgeSrv(t, false)
	w := call(h, "POST", "/v1/certs/selfsigned", `{"domains":["demo.localhost"],"days":30}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "BEGIN CERTIFICATE") {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if w := call(h, "POST", "/v1/certs/selfsigned", `{"domains":["bad domain"]}`); w.Code != 400 {
		t.Errorf("bad domain = %d", w.Code)
	}
	if w := call(h, "PUT", "/v1/certs/demo.localhost", `{"fullchain":"x","privkey":"y"}`); w.Code != 400 {
		t.Errorf("garbage pair = %d", w.Code)
	}
	if w := call(h, "PUT", "/v1/certs/..%2Fetc", `{"fullchain":"x","privkey":"y"}`); w.Code == 204 {
		t.Errorf("traversal accepted")
	}
	if _, err := os.Stat(filepath.Join(m.CertsDir)); err == nil {
		t.Error("nothing should have been written for invalid certs")
	}
	if w := call(h, "DELETE", "/v1/certs/demo.localhost", ""); w.Code != 204 {
		t.Errorf("delete = %d", w.Code)
	}
}

func TestAcmeEndpointsValidate(t *testing.T) {
	h, _, _ := edgeSrv(t, false)
	for _, b := range []string{`{"domains":["*.example.com"],"email":"a@b.co","directoryUrl":"https://x.example/dir"}`, `{"domains":["example.com"],"email":"nope","directoryUrl":"https://x.example/dir"}`, `{"domains":["example.com"],"email":"a@b.co","directoryUrl":"http://x.example/dir"}`} {
		if w := call(h, "POST", "/v1/acme/issue", b); w.Code != 400 {
			t.Errorf("%s -> %d", b, w.Code)
		}
	}
	if w := call(h, "POST", "/v1/acme/revoke", `{"fullchain":"x","directoryUrl":"https://x.example/dir"}`); w.Code != 400 {
		t.Errorf("revoke without account = %d", w.Code)
	}
}

func TestNginxLogsEndpoint(t *testing.T) {
	h, _, m := edgeSrv(t, false)
	os.MkdirAll(m.LogDir, 0o755)
	os.WriteFile(filepath.Join(m.LogDir, "error.log"), []byte("oops\n"), 0o644)
	if w := call(h, "GET", "/v1/nginx/logs?kind=error&tail=5", ""); w.Code != 200 || w.Body.String() != "oops\n" {
		t.Errorf("%d %q", w.Code, w.Body.String())
	}
	for _, q := range []string{"kind=shadow", "kind=access&domain=../x", "kind=error&tail=-1", "kind=error&tail=99999", "kind=error;x"} {
		if w := call(h, "GET", "/v1/nginx/logs?"+q, ""); w.Code != 400 {
			t.Errorf("?%s = %d", q, w.Code)
		}
	}
}

func TestNetworkAttach(t *testing.T) {
	h, f, _ := edgeSrv(t, false)
	if w := call(h, "POST", "/v1/networks/attach", `{"container":"app-x-1","network":"panel-apps","alias":"app-x"}`); w.Code != 204 || f.actions[0] != "attach:app-x-1:panel-apps:app-x" {
		t.Fatalf("%d %v", w.Code, f.actions)
	}
	if w := call(h, "POST", "/v1/networks/attach", `{"container":"foreign","network":"panel-apps","alias":"app-x"}`); w.Code != 403 {
		t.Errorf("unmanaged container = %d", w.Code)
	}
	for _, b := range []string{`{"container":"app-x-1","network":"bridge","alias":"a"}`, `{"container":"app-x-1","network":"host","alias":"a"}`, `{"container":"app-x-1","network":"panel-apps","alias":"Bad Alias"}`, `{"container":"a;b","network":"panel-apps","alias":"a"}`} {
		if w := call(h, "POST", "/v1/networks/attach", b); w.Code != 400 {
			t.Errorf("%s -> %d", b, w.Code)
		}
	}
}
