package server

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/panel/agent/internal/docker"
)

type adminFake struct {
	*fakeDocker
	removedImage, removedVolume, removedNetwork string
	err                                         error
	wrote                                       struct {
		dir, name string
		body      string
		overwrite bool
	}
	shell    *fakeShell
	shellErr error
}

type fakeShell struct {
	in      chan []byte
	out     chan []byte
	resized chan [2]uint
	closed  chan struct{}
}

func newShell() *fakeShell {
	return &fakeShell{in: make(chan []byte, 8), out: make(chan []byte, 8), resized: make(chan [2]uint, 4), closed: make(chan struct{})}
}
func (f *fakeShell) Read(p []byte) (int, error) {
	select {
	case b := <-f.out:
		return copy(p, b), nil
	case <-f.closed:
		return 0, io.EOF
	}
}
func (f *fakeShell) Write(p []byte) (int, error) {
	f.in <- append([]byte(nil), p...)
	return len(p), nil
}
func (f *fakeShell) Close() error {
	select {
	case <-f.closed:
	default:
		close(f.closed)
	}
	return nil
}
func (f *fakeShell) Resize(ctx context.Context, c, r uint) error {
	f.resized <- [2]uint{c, r}
	return nil
}

func (a *adminFake) ListImages(ctx context.Context) ([]docker.ImageInfo, error) {
	return []docker.ImageInfo{{ID: "sha256:aaaaaaaaaaaa", Tags: []string{"nginx:1"}, UsedBy: []string{}, Removable: true}}, a.err
}
func (a *adminFake) RemoveImage(ctx context.Context, id string) error {
	a.removedImage = id
	return a.err
}
func (a *adminFake) PruneImages(ctx context.Context) (int, int64, error) { return 3, 1000, a.err }
func (a *adminFake) ListVolumes(ctx context.Context) ([]docker.VolumeInfo, error) {
	return []docker.VolumeInfo{{Name: "v1", Kind: docker.KindOther, Removable: true, UsedBy: []string{}}}, a.err
}
func (a *adminFake) RemoveUnusedVolume(ctx context.Context, n string) error {
	a.removedVolume = n
	return a.err
}
func (a *adminFake) ListNetworks(ctx context.Context) ([]docker.NetworkInfo, error) {
	return []docker.NetworkInfo{{ID: "abc", Name: "n"}}, a.err
}
func (a *adminFake) RemoveUnusedNetwork(ctx context.Context, id string) error {
	a.removedNetwork = id
	return a.err
}
func (a *adminFake) Top(ctx context.Context, id string) (*docker.TopInfo, error) {
	return &docker.TopInfo{Titles: []string{"PID", "CMD"}, Processes: [][]string{{"1", "nginx"}}}, a.err
}

func (a *adminFake) FileAccessOf(ctx context.Context, v string) (string, error) {
	if v == "panel-db-x" {
		return "ro", nil
	}
	if v == "foreign" {
		return "", docker.ErrNotManaged
	}
	return "rw", a.err
}
func (a *adminFake) FileList(ctx context.Context, v, p string) ([]docker.FileEntry, error) {
	if v == "foreign" {
		return nil, docker.ErrNotManaged
	}
	return []docker.FileEntry{{Name: "a.txt", Type: "file", Size: 3}}, a.err
}
func (a *adminFake) FileRead(ctx context.Context, v, p string) ([]byte, int64, error) {
	switch p {
	case "bin":
		return []byte{1, 0, 2}, 3, nil
	case "big":
		return []byte(strings.Repeat("x", docker.MaxReadSize+1)), docker.MaxReadSize + 1, nil
	}
	return []byte("hello"), 5, a.err
}
func (a *adminFake) FileWrite(ctx context.Context, v, dir, name string, r io.Reader, size int64, ow bool) error {
	if v == "panel-db-x" {
		return docker.ErrReadOnly
	}
	b, _ := io.ReadAll(r)
	a.wrote.dir, a.wrote.name, a.wrote.body, a.wrote.overwrite = dir, name, string(b), ow
	return a.err
}
func (a *adminFake) FileMkdir(ctx context.Context, v, p string) error      { return a.err }
func (a *adminFake) FileDelete(ctx context.Context, v, p string) error     { return a.err }
func (a *adminFake) FileMove(ctx context.Context, v, f, t string) error    { return a.err }
func (a *adminFake) FileCopy(ctx context.Context, v, f, t string) error    { return a.err }
func (a *adminFake) FileExtract(ctx context.Context, v, f, t string) error { return a.err }
func (a *adminFake) FileSearch(ctx context.Context, v, p, q string) ([]docker.FileEntry, error) {
	return []docker.FileEntry{{Name: "x/" + q, Type: "file"}}, a.err
}
func (a *adminFake) FileDownload(ctx context.Context, v, p string) (io.ReadCloser, string, int64, bool, error) {
	return io.NopCloser(strings.NewReader("file body")), "my file.txt", 9, false, a.err
}
func (a *adminFake) OpenShell(ctx context.Context, id string, c, r uint) (docker.Shell, error) {
	if a.shellErr != nil {
		return nil, a.shellErr
	}
	if a.shell == nil {
		a.shell = newShell()
	}
	if c > 0 {
		a.shell.resized <- [2]uint{c, r}
	}
	return a.shell, nil
}

func newAdmin(a *adminFake) http.Handler { return New(Config{Token: token}, a, fakeMetrics{}) }
func newAdminFake() *adminFake           { return &adminFake{fakeDocker: &fakeDocker{}} }

func TestAdminRoutesNeedAuthAndAnEnabledAgent(t *testing.T) {
	h := newAdmin(newAdminFake())
	for _, p := range []struct{ m, path string }{
		{"GET", "/v1/admin/images"}, {"DELETE", "/v1/admin/images/abcdef123456"}, {"POST", "/v1/admin/images/prune"}, {"GET", "/v1/admin/volumes"}, {"DELETE", "/v1/admin/volumes/x"},
		{"GET", "/v1/admin/networks"}, {"DELETE", "/v1/admin/networks/abcdef123456"}, {"GET", "/v1/containers/app-x/top"},
		{"GET", "/v1/files/v/list"}, {"GET", "/v1/files/v/read?path=a"}, {"PUT", "/v1/files/v/file"}, {"POST", "/v1/files/v/mkdir"}, {"POST", "/v1/files/v/move"}, {"POST", "/v1/files/v/copy"},
		{"POST", "/v1/files/v/extract"}, {"DELETE", "/v1/files/v"}, {"GET", "/v1/files/v/search"}, {"GET", "/v1/files/v/download"}, {"GET", "/v1/exec/app-x"},
	} {
		if w := do(h, p.m, p.path, ""); w.Code != 401 {
			t.Errorf("%s %s unauthenticated = %d", p.m, p.path, w.Code)
		}
	}
	plain := newSrv(&fakeDocker{})
	for _, p := range []string{"/v1/admin/images", "/v1/files/v/list", "/v1/exec/app-x"} {
		if w := call(plain, "GET", p, ""); w.Code != 501 {
			t.Errorf("%s on an agent without it = %d", p, w.Code)
		}
	}
}

func TestInventoryEndpointsMapRefusalsToStatusCodes(t *testing.T) {
	f := newAdminFake()
	h := newAdmin(f)
	if w := call(h, "GET", "/v1/admin/images", ""); w.Code != 200 || !strings.Contains(w.Body.String(), "nginx:1") {
		t.Errorf("images %d", w.Code)
	}
	if w := call(h, "POST", "/v1/admin/images/prune", ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"removed":3`) {
		t.Errorf("prune %d %s", w.Code, w.Body.String())
	}
	if w := call(h, "DELETE", "/v1/admin/images/sha256:abcdef123456", ""); w.Code != 204 || f.removedImage != "sha256:abcdef123456" {
		t.Errorf("remove image %d", w.Code)
	}
	for _, c := range []struct {
		err  error
		code int
	}{{docker.ErrProtected, 409}, {docker.ErrInUse, 409}, {docker.ErrNotFound, 404}, {errors.New("boom"), 400}} {
		f.err = c.err
		if w := call(h, "DELETE", "/v1/admin/volumes/some_volume", ""); w.Code != c.code {
			t.Errorf("%v -> %d, want %d", c.err, w.Code, c.code)
		}
	}
	f.err = nil
	for _, p := range []string{"/v1/admin/volumes/-bad", "/v1/admin/volumes/a%2Fb", "/v1/admin/networks/not-an-id", "/v1/admin/networks/ABC"} {
		if w := call(h, "DELETE", p, ""); w.Code != 400 && w.Code != 404 {
			t.Errorf("%s = %d", p, w.Code)
		}
	}
	if w := call(h, "DELETE", "/v1/admin/networks/abcdef123456", ""); w.Code != 204 || f.removedNetwork != "abcdef123456" {
		t.Errorf("network %d", w.Code)
	}
	if w := call(h, "GET", "/v1/containers/app-x-1/top", ""); w.Code != 200 || !strings.Contains(w.Body.String(), "nginx") {
		t.Errorf("top %d", w.Code)
	}
}

func TestFileEndpoints(t *testing.T) {
	f := newAdminFake()
	h := newAdmin(f)
	if w := call(h, "GET", "/v1/files/foreign/list", ""); w.Code != 403 {
		t.Errorf("foreign volume list = %d (files outside applications and databases must be unreachable)", w.Code)
	}
	if w := call(h, "GET", "/v1/files/..%2Fx/list", ""); w.Code == 200 {
		t.Errorf("odd volume name accepted")
	}
	if w := call(h, "GET", "/v1/files/panel-shop_data/list?path=sub", ""); w.Code != 200 || !strings.Contains(w.Body.String(), "a.txt") {
		t.Errorf("list %d", w.Code)
	}
	if w := call(h, "GET", "/v1/files/v/read?path=a", ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"content":"hello"`) {
		t.Errorf("read %s", w.Body.String())
	}
	if w := call(h, "GET", "/v1/files/v/read?path=bin", ""); !strings.Contains(w.Body.String(), `"binary":true`) {
		t.Errorf("binary %s", w.Body.String())
	}
	if w := call(h, "GET", "/v1/files/v/read?path=big", ""); !strings.Contains(w.Body.String(), `"truncated":true`) {
		t.Errorf("truncated %.80s", w.Body.String())
	}
	if w := callBytes(h, "PUT", "/v1/files/v/file?dir=a&name=n.txt&overwrite=true", []byte("new body")); w.Code != 204 || f.wrote.body != "new body" || f.wrote.dir != "a" || f.wrote.name != "n.txt" || !f.wrote.overwrite {
		t.Errorf("write %d %+v", w.Code, f.wrote)
	}
	if w := callBytes(h, "PUT", "/v1/files/panel-db-x/file?dir=&name=n", []byte("x")); w.Code != 403 {
		t.Errorf("writing to a database volume = %d", w.Code)
	}
	for _, p := range []struct{ m, path, body string }{{"POST", "/v1/files/v/mkdir", `{"path":"x"}`}, {"POST", "/v1/files/v/move", `{"from":"a","to":"b"}`}, {"POST", "/v1/files/v/copy", `{"from":"a","to":"b"}`}, {"POST", "/v1/files/v/extract", `{"path":"a.zip","dest":"out"}`}, {"DELETE", "/v1/files/v?path=a", ""}} {
		if w := call(h, p.m, p.path, p.body); w.Code != 204 {
			t.Errorf("%s %s = %d", p.m, p.path, w.Code)
		}
	}
	if w := call(h, "GET", "/v1/files/v/search?q=needle", ""); !strings.Contains(w.Body.String(), "needle") {
		t.Errorf("search %s", w.Body.String())
	}
	w := call(h, "GET", "/v1/files/v/download?path=a", "")
	if w.Code != 200 || w.Body.String() != "file body" || w.Header().Get("Content-Length") != "9" || !strings.Contains(w.Header().Get("Content-Disposition"), "attachment; filename*=UTF-8''my%20file.txt") || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("download %d %v", w.Code, w.Header())
	}
	f.err = errors.New("something went wrong")
	if w := call(h, "POST", "/v1/files/v/mkdir", `{"path":"x"}`); w.Code != 400 || !strings.Contains(w.Body.String(), "something went wrong") {
		t.Errorf("error passthrough %d %s", w.Code, w.Body.String())
	}
}

func dialShell(t *testing.T, srv *httptest.Server, id, tok string) (*websocket.Conn, *http.Response, error) {
	u := "ws" + strings.TrimPrefix(srv.URL, "http") + "/v1/exec/" + id + "?cols=100&rows=30"
	hdr := http.Header{}
	if tok != "" {
		hdr.Set("Authorization", "Bearer "+tok)
	}
	return websocket.DefaultDialer.Dial(u, hdr)
}

func TestTerminalSocket(t *testing.T) {
	f := newAdminFake()
	srv := httptest.NewServer(newAdmin(f))
	defer srv.Close()
	if _, resp, err := dialShell(t, srv, "app-x-1", ""); err == nil || resp == nil || resp.StatusCode != 401 {
		t.Fatalf("an unauthenticated socket must be refused (%v)", err)
	}
	f.shellErr = docker.ErrNotManaged
	if _, resp, err := dialShell(t, srv, "cpanel-api-1", token); err == nil || resp == nil || resp.StatusCode != 403 {
		t.Fatalf("a container that is not an application or database must be refused (%v)", err)
	}
	f.shellErr = nil
	c, _, err := dialShell(t, srv, "app-x-1", token)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	if got := <-f.shell.resized; got != [2]uint{100, 30} {
		t.Errorf("initial size %v", got)
	}
	f.shell.out <- []byte("$ ")
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	if mt, b, err := c.ReadMessage(); err != nil || mt != websocket.BinaryMessage || string(b) != "$ " {
		t.Fatalf("output %v %q %v", mt, b, err)
	}
	if err := c.WriteMessage(websocket.BinaryMessage, []byte("ls\r")); err != nil {
		t.Fatal(err)
	}
	select {
	case b := <-f.shell.in:
		if string(b) != "ls\r" {
			t.Errorf("input %q", b)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("input never arrived")
	}
	c.WriteMessage(websocket.TextMessage, []byte(`{"type":"resize","cols":120,"rows":40}`))
	select {
	case r := <-f.shell.resized:
		if r != [2]uint{120, 40} {
			t.Errorf("resize %v", r)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("resize never arrived")
	}
	c.WriteMessage(websocket.TextMessage, []byte(`{"type":"cmd","cols":1}`)) // unknown messages are ignored, never executed
	c.Close()
	select {
	case <-f.shell.closed:
	case <-time.After(3 * time.Second):
		t.Fatal("the shell stays open after the browser leaves")
	}
}
