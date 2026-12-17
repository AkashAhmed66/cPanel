package build

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func zipOf(t *testing.T, files map[string]string) *bytes.Reader {
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	for n, c := range files {
		w, _ := zw.Create(n)
		w.Write([]byte(c))
	}
	zw.Close()
	return bytes.NewReader(b.Bytes())
}

func tarOf(t *testing.T, hs []tar.Header, gz bool) *bytes.Reader {
	var b bytes.Buffer
	var tw *tar.Writer
	var gw *gzip.Writer
	if gz {
		gw = gzip.NewWriter(&b)
		tw = tar.NewWriter(gw)
	} else {
		tw = tar.NewWriter(&b)
	}
	for _, h := range hs {
		h := h
		if h.Typeflag == tar.TypeReg {
			h.Size = int64(len("x"))
		}
		tw.WriteHeader(&h)
		if h.Typeflag == tar.TypeReg {
			tw.Write([]byte("x"))
		}
	}
	tw.Close()
	if gw != nil {
		gw.Close()
	}
	return bytes.NewReader(b.Bytes())
}

func TestExtractZipOK(t *testing.T) {
	d := t.TempDir()
	if err := Extract(zipOf(t, map[string]string{"app/index.html": "hi", "app/css/a.css": "b"}), d, Limits{MaxBytes: 1000, MaxFiles: 10}); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(d, "app", "index.html")); string(b) != "hi" {
		t.Fatal("file not extracted")
	}
	root, _ := ContextRoot(d, "")
	if filepath.Base(root) != "app" {
		t.Fatalf("single top folder should be the root, got %s", root)
	}
}

func TestExtractRejectsTraversalAndLinks(t *testing.T) {
	for name, r := range map[string]*bytes.Reader{
		"zip-slip":     zipOf(t, map[string]string{"../evil.txt": "x"}),
		"abs":          zipOf(t, map[string]string{"/etc/passwd": "x"}),
		"tar-slip":     tarOf(t, []tar.Header{{Name: "a/../../evil", Typeflag: tar.TypeReg, Mode: 0o644}}, false),
		"symlink":      tarOf(t, []tar.Header{{Name: "l", Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd"}}, true),
		"hardlink":     tarOf(t, []tar.Header{{Name: "l", Typeflag: tar.TypeLink, Linkname: "x"}}, false),
		"backslash-up": zipOf(t, map[string]string{"..\\evil": "x"}),
	} {
		d := t.TempDir()
		if err := Extract(r, d, Limits{MaxBytes: 1000, MaxFiles: 10}); err == nil {
			t.Errorf("%s: expected error", name)
		}
		if _, err := os.Stat(filepath.Join(filepath.Dir(d), "evil")); err == nil {
			t.Errorf("%s: wrote outside destination", name)
		}
	}
}

func TestExtractLimits(t *testing.T) {
	big := strings.Repeat("a", 2000)
	if err := Extract(zipOf(t, map[string]string{"a": big}), t.TempDir(), Limits{MaxBytes: 1000, MaxFiles: 10}); err == nil {
		t.Error("size limit not enforced")
	}
	files := map[string]string{}
	for i := 0; i < 5; i++ {
		files[string(rune('a'+i))] = "x"
	}
	if err := Extract(zipOf(t, files), t.TempDir(), Limits{MaxBytes: 1000, MaxFiles: 3}); err == nil {
		t.Error("file-count limit not enforced")
	}
	if err := Extract(strings.NewReader("not an archive at all"), t.TempDir(), Limits{MaxBytes: 1000, MaxFiles: 3}); err == nil {
		t.Error("garbage accepted")
	}
}

func TestContextRootSub(t *testing.T) {
	d := t.TempDir()
	os.MkdirAll(filepath.Join(d, "svc"), 0o755)
	if r, err := ContextRoot(d, "svc"); err != nil || filepath.Base(r) != "svc" {
		t.Fatal("sub root")
	}
	if _, err := ContextRoot(d, "../x"); err == nil {
		t.Error("traversal in root accepted")
	}
	if _, err := ContextRoot(d, "missing"); err == nil {
		t.Error("missing root accepted")
	}
}

func write(t *testing.T, d, name, c string) { os.WriteFile(filepath.Join(d, name), []byte(c), 0o644) }

func TestDetect(t *testing.T) {
	cases := []struct {
		files map[string]string
		kind  string
		port  int
	}{
		{map[string]string{"Dockerfile": "FROM x\nEXPOSE 9000/tcp\n", "package.json": "{}"}, "dockerfile", 9000},
		{map[string]string{"package.json": `{"scripts":{"start":"node a.js","build":"x"}}`, "package-lock.json": "{}"}, "node", 3000},
		{map[string]string{"requirements.txt": "flask", "app.py": ""}, "python", 8000},
		{map[string]string{"go.mod": "module x"}, "go", 8080},
		{map[string]string{"composer.json": "{}"}, "php", 80},
		{map[string]string{"index.html": "<p>"}, "static", 80},
	}
	for _, c := range cases {
		d := t.TempDir()
		for n, v := range c.files {
			write(t, d, n, v)
		}
		p, err := Detect(d, "")
		if err != nil || p.Kind != c.kind || p.Port != c.port {
			t.Errorf("%v: got %+v %v", c.files, p, err)
		}
		if c.kind != "dockerfile" && !strings.HasPrefix(p.Dockerfile, "FROM") {
			t.Errorf("%s: no generated Dockerfile", c.kind)
		}
	}
	d := t.TempDir()
	if _, err := Detect(d, ""); err != ErrUndetected {
		t.Error("empty dir should be undetected")
	}
	write(t, d, "package.json", `{"scripts":{}}`)
	if _, err := Detect(d, ""); err == nil {
		t.Error("node without start script should error")
	}
	d2 := t.TempDir()
	write(t, d2, "docker-compose.yml", "services: {}")
	if _, err := Detect(d2, ""); err == nil {
		t.Error("compose should be reported unsupported")
	}
}

func TestValidateGitURL(t *testing.T) {
	good := []string{"https://github.com/user/repo.git", "https://gitlab.com/a/b/c"}
	bad := []string{"http://github.com/a/b", "git@github.com:a/b.git", "https://user:pw@github.com/a/b", "https://localhost/a", "https://127.0.0.1/a", "https://10.0.0.5/a", "https://169.254.169.254/x", "file:///etc", "https://github.com/a b", "https://host.internal/a", "https://github.com/-evil"}
	for _, g := range good {
		if err := ValidateGitURL(g); err != nil {
			t.Errorf("%s rejected: %v", g, err)
		}
	}
	for _, b := range bad {
		if err := ValidateGitURL(b); err == nil {
			t.Errorf("%s accepted", b)
		}
	}
}
