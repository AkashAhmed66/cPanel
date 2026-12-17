package server

import (
	"archive/zip"
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func call(h http.Handler, method, path, body string, hdr ...string) *httptest.ResponseRecorder {
	return callBytes(h, method, path, []byte(body), hdr...)
}
func callBytes(h http.Handler, method, path string, body []byte, hdr ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, bytes.NewReader(body))
	r.Header.Set("Authorization", "Bearer "+token)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func zipBytes(files map[string]string) []byte {
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	for n, c := range files {
		w, _ := zw.Create(n)
		w.Write([]byte(c))
	}
	zw.Close()
	return b.Bytes()
}

func TestDeployRoutesRequireAuth(t *testing.T) {
	h := newSrv(&fakeDocker{})
	for _, p := range []struct{ m, path string }{{"POST", "/v1/containers"}, {"DELETE", "/v1/containers/x"}, {"POST", "/v1/images/pull"}, {"POST", "/v1/builds/archive"}, {"POST", "/v1/builds/git"}} {
		if w := do(h, p.m, p.path, ""); w.Code != 401 {
			t.Errorf("%s %s without token = %d", p.m, p.path, w.Code)
		}
	}
}

func TestRunValidatesSpec(t *testing.T) {
	f := &fakeDocker{}
	h := newSrv(f)
	bad := []string{
		`{"name":"a;b","image":"nginx"}`,
		`{"name":"ok","image":"nginx; rm -rf /"}`,
		`{"name":"ok","image":"nginx","env":{"BAD KEY":"x"}}`,
		`{"name":"ok","image":"nginx","ports":[{"container":80,"host":22}]}`,
		`{"name":"ok","image":"nginx","volumes":[{"name":"/etc","target":"/data"}]}`,
		`{"name":"ok","image":"nginx","volumes":[{"name":"panel-v","target":"/../etc"}]}`,
		`{"name":"ok","image":"nginx","restart":"sometimes"}`,
		`{"name":"ok","image":"nginx","memoryMb":-1}`,
		`not json`,
	}
	for _, b := range bad {
		if w := call(h, "POST", "/v1/containers", b); w.Code != 400 {
			t.Errorf("%s -> %d", b, w.Code)
		}
	}
	if len(f.ran) != 0 {
		t.Fatal("engine reached with invalid spec")
	}
	w := call(h, "POST", "/v1/containers", `{"name":"app-x-1","image":"panel/x:1","env":{"A":"b"},"ports":[{"container":3000,"host":0}],"volumes":[{"name":"panel-data","target":"/data"}],"restart":"unless-stopped","memoryMb":256,"cpus":0.5}`)
	if w.Code != 201 || !strings.Contains(w.Body.String(), "49153") || len(f.ran) != 1 {
		t.Fatalf("run = %d %s", w.Code, w.Body.String())
	}
}

func TestRemoveOnlyManaged(t *testing.T) {
	f := &fakeDocker{}
	h := newSrv(f)
	if w := call(h, "DELETE", "/v1/containers/foreign", ""); w.Code != 403 {
		t.Errorf("foreign container = %d", w.Code)
	}
	if w := call(h, "DELETE", "/v1/containers/app-x-1", ""); w.Code != 204 || f.actions[0] != "rm:app-x-1" {
		t.Errorf("managed remove = %d", w.Code)
	}
	if w := call(h, "DELETE", "/v1/containers/a%3Bb", ""); w.Code != 400 {
		t.Errorf("bad id = %d", w.Code)
	}
}

func TestPullStreamsAndReportsResult(t *testing.T) {
	f := &fakeDocker{}
	h := newSrv(f)
	w := call(h, "POST", "/v1/images/pull", `{"image":"nginx:1.27"}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `@@RESULT {"image":"nginx:1.27","ok":true}`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if w := call(h, "POST", "/v1/images/pull", `{"image":"bad image"}`); w.Code != 400 {
		t.Errorf("bad image = %d", w.Code)
	}
}

func TestBuildArchive(t *testing.T) {
	f := &fakeDocker{}
	h := newSrv(f)
	z := zipBytes(map[string]string{"site/index.html": "<h1>hi</h1>"})
	w := callBytes(h, "POST", "/v1/builds/archive?tag=panel/site:1", z)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"detected":"static"`) || len(f.built) != 1 || f.built[0].Dockerfile != dockerfileG {
		t.Fatalf("%d %s %+v", w.Code, w.Body.String(), f.built)
	}
	// no Dockerfile / no framework -> clear failure result, nothing built
	f2 := &fakeDocker{}
	w = callBytes(newSrv(f2), "POST", "/v1/builds/archive?tag=panel/site:1", zipBytes(map[string]string{"notes.txt": "x"}))
	if !strings.Contains(w.Body.String(), `"ok":false`) || len(f2.built) != 0 {
		t.Fatalf("undetected should fail: %s", w.Body.String())
	}
	// zip-slip is refused before any build
	f3 := &fakeDocker{}
	w = callBytes(newSrv(f3), "POST", "/v1/builds/archive?tag=panel/site:1", zipBytes(map[string]string{"../evil": "x"}))
	if !strings.Contains(w.Body.String(), `"ok":false`) || len(f3.built) != 0 {
		t.Fatalf("zip-slip not refused: %s", w.Body.String())
	}
	if w := callBytes(newSrv(f3), "POST", "/v1/builds/archive?tag=evil", z); w.Code != 400 {
		t.Errorf("bad tag = %d", w.Code)
	}
}

func TestBuildGitValidation(t *testing.T) {
	h := newSrv(&fakeDocker{})
	for _, u := range []string{"http://github.com/a/b", "https://127.0.0.1/a", "git@github.com:a/b", "https://u:p@github.com/a/b"} {
		if w := call(h, "POST", "/v1/builds/git", `{"url":"`+u+`","tag":"panel/x:1"}`); w.Code != 400 {
			t.Errorf("%s -> %d", u, w.Code)
		}
	}
}

func TestMailPortsOnlyForMailLabel(t *testing.T) {
	f := &fakeDocker{}
	h := newSrv(f)
	for _, b := range []string{
		`{"name":"m1","image":"stalwartlabs/stalwart:v1","ports":[{"container":25,"host":25}]}`,
		`{"name":"m1","image":"stalwartlabs/stalwart:v1","labels":{"panel.service":"web"},"ports":[{"container":25,"host":25}]}`,
		`{"name":"m1","image":"stalwartlabs/stalwart:v1","labels":{"panel.service":"mail"},"ports":[{"container":22,"host":22}]}`,
		`{"name":"m1","image":"stalwartlabs/stalwart:v1","labels":{"panel.service":"mail"},"ports":[{"container":80,"host":80}]}`,
	} {
		if w := call(h, "POST", "/v1/containers", b); w.Code != 400 {
			t.Errorf("%s -> %d", b, w.Code)
		}
	}
	ok := `{"name":"m1","image":"stalwartlabs/stalwart:v1","labels":{"panel.service":"mail"},"ports":[{"container":25,"host":25},{"container":993,"host":993}]}`
	if w := call(h, "POST", "/v1/containers", ok); w.Code != 201 {
		t.Fatalf("mail ports = %d %s", w.Code, w.Body.String())
	}
}
