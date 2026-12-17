// Package edge manages what the public NGINX serves: site configs, certificates and ACME challenges.
// Configs are applied transactionally: write, `nginx -t`, reload, and restore the previous set on any failure.
package edge

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Controller drives the running nginx. Only a config test and a graceful reload are ever possible.
type Controller interface {
	Test(ctx context.Context) (string, error)
	Reload(ctx context.Context) error
}

type Manager struct {
	SitesDir, CertsDir, WebrootDir, LogDir string
	Nginx                                  Controller
	Pdns                                   *PdnsConfig
	mu                                     sync.Mutex
}

var (
	SiteNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,200}\.conf$`)
	DomainRe   = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$|^[a-z0-9-]+\.localhost$|^localhost$`)
)

const MaxSiteBytes = 256 << 10

// ErrInvalidConfig carries nginx's own diagnostics so the UI can show what is wrong.
type ErrInvalidConfig struct{ Output string }

func (e *ErrInvalidConfig) Error() string {
	return "nginx rejected the configuration: " + strings.TrimSpace(e.Output)
}

func writeAtomic(path string, data []byte, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Chmod(mode); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func (m *Manager) readSites() (map[string][]byte, error) {
	out := map[string][]byte{}
	ents, err := os.ReadDir(m.SitesDir)
	if errors.Is(err, os.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	for _, e := range ents {
		if e.IsDir() || !SiteNameRe.MatchString(e.Name()) {
			continue
		}
		b, err := os.ReadFile(filepath.Join(m.SitesDir, e.Name()))
		if err != nil {
			return nil, err
		}
		out[e.Name()] = b
	}
	return out, nil
}

// Sites returns the config files currently on disk.
func (m *Manager) Sites() (map[string]string, error) {
	cur, err := m.readSites()
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, len(cur))
	for k, v := range cur {
		out[k] = string(v)
	}
	return out, nil
}

func (m *Manager) restore(old map[string][]byte) {
	cur, _ := m.readSites()
	for n := range cur {
		if _, keep := old[n]; !keep {
			os.Remove(filepath.Join(m.SitesDir, n))
		}
	}
	for n, b := range old {
		_ = writeAtomic(filepath.Join(m.SitesDir, n), b, 0o644)
	}
}

// ApplySites replaces the full set of generated site configs. On any failure the previous set is restored
// and nginx keeps serving it, so a bad config can never take the proxy down.
func (m *Manager) ApplySites(ctx context.Context, files map[string]string) (string, error) {
	if len(files) > 500 {
		return "", errors.New("too many site files")
	}
	for n, c := range files {
		if !SiteNameRe.MatchString(n) {
			return "", fmt.Errorf("invalid site file name %q", n)
		}
		if len(c) > MaxSiteBytes || strings.ContainsRune(c, 0) {
			return "", fmt.Errorf("site file %q is too large or contains binary data", n)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	old, err := m.readSites()
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(m.SitesDir, 0o755); err != nil {
		return "", err
	}
	for n := range old {
		if _, keep := files[n]; !keep {
			if err := os.Remove(filepath.Join(m.SitesDir, n)); err != nil {
				m.restore(old)
				return "", err
			}
		}
	}
	for n, c := range files {
		if err := writeAtomic(filepath.Join(m.SitesDir, n), []byte(c), 0o644); err != nil {
			m.restore(old)
			return "", err
		}
	}
	out, err := m.Nginx.Test(ctx)
	if err != nil {
		m.restore(old)
		var ic *ErrInvalidConfig
		if errors.As(err, &ic) {
			return out, err
		}
		return out, &ErrInvalidConfig{Output: out + " " + err.Error()}
	}
	if err := m.Nginx.Reload(ctx); err != nil {
		m.restore(old)
		_ = m.Nginx.Reload(ctx)
		return out, fmt.Errorf("reload failed, previous configuration restored: %w", err)
	}
	return out, nil
}

// ---- certificates ----

func (m *Manager) certDir(domain string) (string, error) {
	if !DomainRe.MatchString(domain) {
		return "", errors.New("invalid domain")
	}
	return filepath.Join(m.CertsDir, domain), nil
}

// ValidatePair checks the PEMs parse and that the key belongs to the certificate.
func ValidatePair(fullchain, privkey string) (*x509.Certificate, error) {
	pair, err := tls.X509KeyPair([]byte(fullchain), []byte(privkey))
	if err != nil {
		return nil, fmt.Errorf("certificate and private key do not match or are not valid PEM: %w", err)
	}
	return x509.ParseCertificate(pair.Certificate[0])
}

func (m *Manager) WriteCert(domain, fullchain, privkey string) error {
	dir, err := m.certDir(domain)
	if err != nil {
		return err
	}
	if _, err := ValidatePair(fullchain, privkey); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := writeAtomic(filepath.Join(dir, "fullchain.pem"), []byte(fullchain), 0o644); err != nil {
		return err
	}
	return writeAtomic(filepath.Join(dir, "privkey.pem"), []byte(privkey), 0o600)
}

func (m *Manager) RemoveCert(domain string) error {
	dir, err := m.certDir(domain)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return os.RemoveAll(dir)
}

type SelfSigned struct {
	Fullchain string    `json:"fullchain"`
	Privkey   string    `json:"privkey"`
	NotAfter  time.Time `json:"notAfter"`
}

// MakeSelfSigned creates a throwaway certificate for local or pre-DNS testing. Browsers will warn about it.
func MakeSelfSigned(domains []string, days int) (*SelfSigned, error) {
	if len(domains) == 0 || len(domains) > 10 {
		return nil, errors.New("1 to 10 domains required")
	}
	if days <= 0 || days > 825 {
		days = 365
	}
	for _, d := range domains {
		if !DomainRe.MatchString(d) {
			return nil, fmt.Errorf("invalid domain %q", d)
		}
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	serial, _ := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 100))
	now := time.Now()
	tpl := &x509.Certificate{
		SerialNumber: serial, Subject: pkix.Name{CommonName: domains[0], Organization: []string{"Panel self-signed"}},
		NotBefore: now.Add(-time.Hour), NotAfter: now.Add(time.Duration(days) * 24 * time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
	}
	for _, d := range domains {
		if ip := net.ParseIP(d); ip != nil {
			tpl.IPAddresses = append(tpl.IPAddresses, ip)
		} else {
			tpl.DNSNames = append(tpl.DNSNames, d)
		}
	}
	der, err := x509.CreateCertificate(rand.Reader, tpl, tpl, &key.PublicKey, key)
	if err != nil {
		return nil, err
	}
	kb, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return nil, err
	}
	return &SelfSigned{
		Fullchain: string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})),
		Privkey:   string(pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb})),
		NotAfter:  tpl.NotAfter,
	}, nil
}

// ---- logs ----

// TailLog returns the last n lines of a log. kind is "access" or "error"; domain selects a per-site access log.
func (m *Manager) TailLog(kind, domain string, n int) (string, error) {
	var name string
	switch kind {
	case "access":
		name = "access.log"
		if domain != "" {
			if !DomainRe.MatchString(domain) {
				return "", errors.New("invalid domain")
			}
			name = domain + ".access.log"
		}
	case "error":
		name = "error.log"
	default:
		return "", errors.New("kind must be access or error")
	}
	if n <= 0 || n > 2000 {
		n = 200
	}
	f, err := os.Open(filepath.Join(m.LogDir, name))
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return "", err
	}
	const window = 512 << 10 // never read more than 512 KB, however large the log has grown
	off := st.Size() - window
	if off < 0 {
		off = 0
	}
	buf := make([]byte, st.Size()-off)
	if _, err := f.ReadAt(buf, off); err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	lines := bytes.Split(bytes.TrimRight(buf, "\n"), []byte("\n"))
	if off > 0 && len(lines) > 0 {
		lines = lines[1:] // first line may be cut
	}
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return string(bytes.Join(lines, []byte("\n"))) + "\n", nil
}

func SortedKeys(m map[string]string) []string {
	k := make([]string, 0, len(m))
	for n := range m {
		k = append(k, n)
	}
	sort.Strings(k)
	return k
}

var _ = ecdsa.PublicKey{}
