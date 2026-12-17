package edge

import (
	"context"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// fakeNginx "validates" by rejecting any config containing the word INVALID.
type fakeNginx struct {
	m          *Manager
	tests      int
	reloads    int
	failReload bool
}

func (f *fakeNginx) Test(ctx context.Context) (string, error) {
	f.tests++
	ents, _ := os.ReadDir(f.m.SitesDir)
	for _, e := range ents {
		b, _ := os.ReadFile(filepath.Join(f.m.SitesDir, e.Name()))
		if strings.Contains(string(b), "INVALID") {
			return "nginx: [emerg] unknown directive in " + e.Name(), &ErrInvalidConfig{Output: "nginx: [emerg] unknown directive in " + e.Name()}
		}
	}
	return "syntax is ok", nil
}
func (f *fakeNginx) Reload(ctx context.Context) error {
	f.reloads++
	if f.failReload && f.reloads == 1 {
		return errors.New("signal failed")
	}
	return nil
}

func newMgr(t *testing.T) (*Manager, *fakeNginx) {
	d := t.TempDir()
	m := &Manager{SitesDir: filepath.Join(d, "sites"), CertsDir: filepath.Join(d, "certs"), WebrootDir: filepath.Join(d, "acme"), LogDir: filepath.Join(d, "logs")}
	f := &fakeNginx{m: m}
	m.Nginx = f
	return m, f
}

func TestApplyWritesTestsAndReloads(t *testing.T) {
	m, f := newMgr(t)
	if _, err := m.ApplySites(context.Background(), map[string]string{"a.example.com.conf": "server{}", "b.example.com.conf": "server{}"}); err != nil {
		t.Fatal(err)
	}
	got, _ := m.Sites()
	if len(got) != 2 || f.tests != 1 || f.reloads != 1 {
		t.Fatalf("%v tests=%d reloads=%d", got, f.tests, f.reloads)
	}
	// removing a domain removes its file
	if _, err := m.ApplySites(context.Background(), map[string]string{"a.example.com.conf": "server{}"}); err != nil {
		t.Fatal(err)
	}
	if got, _ := m.Sites(); len(got) != 1 {
		t.Fatalf("stale file kept: %v", got)
	}
}

func TestInvalidConfigIsRolledBackAndNeverReloaded(t *testing.T) {
	m, f := newMgr(t)
	m.ApplySites(context.Background(), map[string]string{"good.example.com.conf": "server{ good }", "keep.example.com.conf": "server{ keep }"})
	reloads := f.reloads
	out, err := m.ApplySites(context.Background(), map[string]string{"good.example.com.conf": "server{ INVALID }", "new.example.com.conf": "server{}"})
	var ic *ErrInvalidConfig
	if !errors.As(err, &ic) || !strings.Contains(out, "unknown directive") {
		t.Fatalf("want invalid config with diagnostics, got %v / %q", err, out)
	}
	got, _ := m.Sites()
	if got["good.example.com.conf"] != "server{ good }" || got["keep.example.com.conf"] != "server{ keep }" {
		t.Fatalf("previous config not restored: %v", got)
	}
	if _, ok := got["new.example.com.conf"]; ok {
		t.Fatal("new file left behind after rollback")
	}
	if f.reloads != reloads {
		t.Fatal("nginx was reloaded with a rejected config")
	}
}

func TestReloadFailureRestoresPreviousConfig(t *testing.T) {
	m, f := newMgr(t)
	m.ApplySites(context.Background(), map[string]string{"a.example.com.conf": "v1"})
	f.failReload = true
	f.reloads = 0
	if _, err := m.ApplySites(context.Background(), map[string]string{"a.example.com.conf": "v2"}); err == nil {
		t.Fatal("reload failure must be reported")
	}
	if got, _ := m.Sites(); got["a.example.com.conf"] != "v1" {
		t.Fatalf("not restored: %v", got)
	}
}

func TestApplyRejectsBadNamesAndContent(t *testing.T) {
	m, f := newMgr(t)
	for _, name := range []string{"../evil.conf", "a/b.conf", "a.txt", ".hidden.conf", "A.conf", "x y.conf", ""} {
		if _, err := m.ApplySites(context.Background(), map[string]string{name: "x"}); err == nil {
			t.Errorf("name %q accepted", name)
		}
	}
	if _, err := m.ApplySites(context.Background(), map[string]string{"a.conf": strings.Repeat("x", MaxSiteBytes+1)}); err == nil {
		t.Error("oversized file accepted")
	}
	if _, err := m.ApplySites(context.Background(), map[string]string{"a.conf": "bin\x00ary"}); err == nil {
		t.Error("binary content accepted")
	}
	if f.tests != 0 {
		t.Error("nginx reached with invalid input")
	}
}

func TestSelfSignedAndCertStorage(t *testing.T) {
	ss, err := MakeSelfSigned([]string{"demo.localhost", "www.demo.localhost"}, 30)
	if err != nil {
		t.Fatal(err)
	}
	c, err := ValidatePair(ss.Fullchain, ss.Privkey)
	if err != nil {
		t.Fatal(err)
	}
	if len(c.DNSNames) != 2 || c.DNSNames[0] != "demo.localhost" || time.Until(c.NotAfter) > 31*24*time.Hour || time.Until(c.NotAfter) < 29*24*time.Hour {
		t.Fatalf("cert: %+v", c)
	}
	m, _ := newMgr(t)
	if err := m.WriteCert("demo.localhost", ss.Fullchain, ss.Privkey); err != nil {
		t.Fatal(err)
	}
	st, _ := os.Stat(filepath.Join(m.CertsDir, "demo.localhost", "privkey.pem"))
	if runtimeGOOS() != "windows" && st.Mode().Perm() != 0o600 {
		t.Errorf("private key mode %v", st.Mode().Perm())
	}
	if err := m.RemoveCert("demo.localhost"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(m.CertsDir, "demo.localhost")); err == nil {
		t.Error("cert dir not removed")
	}
}

func TestCertValidation(t *testing.T) {
	a, _ := MakeSelfSigned([]string{"a.example.com"}, 10)
	b, _ := MakeSelfSigned([]string{"b.example.com"}, 10)
	m, _ := newMgr(t)
	if err := m.WriteCert("a.example.com", a.Fullchain, b.Privkey); err == nil {
		t.Error("mismatched key accepted")
	}
	if err := m.WriteCert("a.example.com", "garbage", "garbage"); err == nil {
		t.Error("garbage accepted")
	}
	for _, d := range []string{"../etc", "a b", "", "x", "UPPER.com", "a..com", "-a.com"} {
		if err := m.WriteCert(d, a.Fullchain, a.Privkey); err == nil {
			t.Errorf("domain %q accepted", d)
		}
	}
	if _, err := MakeSelfSigned([]string{"bad domain"}, 1); err == nil {
		t.Error("bad self-signed domain accepted")
	}
	// the written key's block type must still be a private key
	blk, _ := pem.Decode([]byte(a.Privkey))
	if blk == nil || !strings.Contains(blk.Type, "PRIVATE KEY") {
		t.Error("unexpected key PEM")
	}
	_ = x509.Certificate{}
}

func TestDomainRe(t *testing.T) {
	for _, ok := range []string{"example.com", "a-b.example.co.uk", "demo.localhost", "localhost", "xn--bcher-kva.example"} {
		if !DomainRe.MatchString(ok) {
			t.Errorf("%s rejected", ok)
		}
	}
	for _, bad := range []string{"", "a", "-a.com", "a-.com", "a..com", "a.com/", "a.com;", "*.example.com", "a b.com", "a.c", "1.2.3.4", "a.com\n"} {
		if DomainRe.MatchString(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestTailLog(t *testing.T) {
	m, _ := newMgr(t)
	os.MkdirAll(m.LogDir, 0o755)
	var b strings.Builder
	for i := 1; i <= 50; i++ {
		b.WriteString("line " + string(rune('A'+i%26)) + "\n")
	}
	os.WriteFile(filepath.Join(m.LogDir, "access.log"), []byte(b.String()), 0o644)
	os.WriteFile(filepath.Join(m.LogDir, "demo.example.com.access.log"), []byte("only demo\n"), 0o644)
	out, err := m.TailLog("access", "", 5)
	if err != nil || strings.Count(out, "\n") != 5 {
		t.Fatalf("%q %v", out, err)
	}
	if out, _ := m.TailLog("access", "demo.example.com", 10); out != "only demo\n" {
		t.Errorf("per-domain log: %q", out)
	}
	if out, err := m.TailLog("error", "", 10); out != "" || err != nil {
		t.Errorf("missing log should be empty, got %q %v", out, err)
	}
	for _, c := range [][2]string{{"shadow", ""}, {"access", "../../etc/passwd"}, {"access", "a b"}} {
		if _, err := m.TailLog(c[0], c[1], 5); err == nil {
			t.Errorf("TailLog(%v) accepted", c)
		}
	}
}

func TestIssueRequestValidation(t *testing.T) {
	good := IssueRequest{Domains: []string{"example.com"}, Email: "ops@example.com", DirectoryURL: "https://acme-v02.api.letsencrypt.org/directory"}
	if err := good.validate(); err != nil {
		t.Fatal(err)
	}
	bad := []IssueRequest{
		{Domains: nil, Email: good.Email, DirectoryURL: good.DirectoryURL},
		{Domains: []string{"*.example.com"}, Email: good.Email, DirectoryURL: good.DirectoryURL},
		{Domains: []string{"localhost"}, Email: good.Email, DirectoryURL: good.DirectoryURL},
		{Domains: []string{"demo.localhost"}, Email: "not-an-email", DirectoryURL: good.DirectoryURL},
		{Domains: []string{"example.com"}, Email: good.Email, DirectoryURL: "http://insecure.example/dir"},
		{Domains: []string{"example.com"}, Email: good.Email, DirectoryURL: "file:///etc/passwd"},
	}
	for i, r := range bad {
		if err := r.validate(); err == nil {
			t.Errorf("case %d accepted", i)
		}
	}
}

func TestWildcardNeedsDns01(t *testing.T) {
	base := IssueRequest{Email: "ops@example.com", DirectoryURL: "https://acme-v02.api.letsencrypt.org/directory"}
	cases := []struct {
		domains   []string
		challenge string
		ok        bool
	}{
		{[]string{"*.example.com", "example.com"}, "dns-01", true},
		{[]string{"*.example.com"}, "", false},
		{[]string{"*.example.com"}, "http-01", false},
		{[]string{"*.localhost"}, "dns-01", false},
		{[]string{"*.*.example.com"}, "dns-01", false},
		{[]string{"a*.example.com"}, "dns-01", false},
		{[]string{"example.com"}, "tls-alpn-01", false},
		{[]string{"example.com", "www.example.com"}, "http-01", true},
	}
	for _, c := range cases {
		r := base
		r.Domains, r.Challenge = c.domains, c.challenge
		if err := r.validate(); (err == nil) != c.ok {
			t.Errorf("%v/%q: ok=%v err=%v", c.domains, c.challenge, c.ok, err)
		}
	}
}

func TestDns01WithoutPdnsFailsBeforeAnyNetworkCall(t *testing.T) {
	m, _ := newMgr(t)
	_, err := m.Issue(IssueRequest{Domains: []string{"*.example.com"}, Email: "ops@example.com", DirectoryURL: "https://127.0.0.1:1/dir", Challenge: "dns-01"})
	if err == nil || !strings.Contains(err.Error(), "not configured") {
		t.Fatalf("want a clear configuration error, got %v", err)
	}
}
