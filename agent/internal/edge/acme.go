package edge

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net/mail"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/go-acme/lego/v4/certcrypto"
	"github.com/go-acme/lego/v4/certificate"
	"github.com/go-acme/lego/v4/challenge/dns01"
	"github.com/go-acme/lego/v4/lego"
	"github.com/go-acme/lego/v4/providers/dns/pdns"
	"github.com/go-acme/lego/v4/providers/http/webroot"
	"github.com/go-acme/lego/v4/registration"
)

// Account is the ACME account. The panel stores it (encrypted) and passes it back on every call,
// so the agent itself keeps no state.
type Account struct {
	Email        string `json:"email"`
	KeyPEM       string `json:"keyPem"`
	Registration string `json:"registration"` // JSON of the registration resource
}

type IssueRequest struct {
	Domains      []string `json:"domains"`
	Email        string   `json:"email"`
	DirectoryURL string   `json:"directoryUrl"`
	Account      *Account `json:"account"`
	// Challenge is "http-01" (default) or "dns-01". Wildcard names require dns-01, solved through the panel's PowerDNS.
	Challenge string `json:"challenge"`
}
type IssueResult struct {
	Fullchain string  `json:"fullchain"`
	Privkey   string  `json:"privkey"`
	Account   Account `json:"account"`
}

type user struct {
	email string
	reg   *registration.Resource
	key   crypto.PrivateKey
}

func (u *user) GetEmail() string                        { return u.email }
func (u *user) GetRegistration() *registration.Resource { return u.reg }
func (u *user) GetPrivateKey() crypto.PrivateKey        { return u.key }

func (r *IssueRequest) validate() error {
	if len(r.Domains) == 0 || len(r.Domains) > 10 {
		return errors.New("1 to 10 domains required")
	}
	if r.Challenge != "" && r.Challenge != "http-01" && r.Challenge != "dns-01" {
		return errors.New("challenge must be http-01 or dns-01")
	}
	for _, d := range r.Domains {
		base := d
		if strings.HasPrefix(d, "*.") {
			if r.Challenge != "dns-01" {
				return fmt.Errorf("%q is a wildcard name; wildcard certificates need the dns-01 challenge", d)
			}
			base = d[2:]
		}
		if !DomainRe.MatchString(base) || base == "localhost" || strings.HasSuffix(base, ".localhost") || len(d) > 253 {
			return fmt.Errorf("%q cannot be issued a public certificate", d)
		}
	}
	if _, err := mail.ParseAddress(r.Email); err != nil {
		return errors.New("a valid contact email is required")
	}
	u, err := url.Parse(r.DirectoryURL)
	if err != nil || u.Host == "" || (u.Scheme != "https") {
		return errors.New("ACME directory URL must be https")
	}
	return nil
}

func loadUser(email string, acc *Account) (*user, error) {
	if acc == nil || acc.KeyPEM == "" {
		key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return nil, err
		}
		return &user{email: email, key: key}, nil
	}
	blk, _ := pem.Decode([]byte(acc.KeyPEM))
	if blk == nil {
		return nil, errors.New("invalid ACME account key")
	}
	key, err := x509.ParseECPrivateKey(blk.Bytes)
	if err != nil {
		return nil, err
	}
	u := &user{email: acc.Email, key: key}
	if acc.Registration != "" {
		var reg registration.Resource
		if err := json.Unmarshal([]byte(acc.Registration), &reg); err != nil {
			return nil, err
		}
		u.reg = &reg
	}
	return u, nil
}

func (u *user) account() (Account, error) {
	kb, err := x509.MarshalECPrivateKey(u.key.(*ecdsa.PrivateKey))
	if err != nil {
		return Account{}, err
	}
	reg, _ := json.Marshal(u.reg)
	return Account{Email: u.email, KeyPEM: string(pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb})), Registration: string(reg)}, nil
}

// PdnsConfig lets the agent publish dns-01 challenge records in the panel's own PowerDNS.
type PdnsConfig struct {
	URL, Key string
	// Resolvers (host:port) used to check that the challenge record is visible; empty = system resolvers.
	Resolvers []string
}

func (m *Manager) client(u *user, dir, challenge string) (*lego.Client, error) {
	if challenge == "dns-01" && (m.Pdns == nil || m.Pdns.URL == "" || m.Pdns.Key == "") {
		return nil, errors.New("dns-01 needs the panel's DNS server, which is not configured on this agent")
	}
	cfg := lego.NewConfig(u)
	cfg.CADirURL = dir
	cfg.Certificate.KeyType = certcrypto.EC256
	c, err := lego.NewClient(cfg)
	if err != nil {
		return nil, err
	}
	if challenge == "dns-01" {
		if m.Pdns == nil || m.Pdns.URL == "" || m.Pdns.Key == "" {
			return nil, errors.New("dns-01 needs the panel's DNS server, which is not configured on this agent")
		}
		pu, err := url.Parse(m.Pdns.URL)
		if err != nil {
			return nil, err
		}
		pc := pdns.NewDefaultConfig()
		pc.Host, pc.APIKey, pc.TTL = pu, m.Pdns.Key, 60
		prov, err := pdns.NewDNSProviderConfig(pc)
		if err != nil {
			return nil, err
		}
		// The CA validates through public DNS; locally we only wait until our own server serves the record, so a
		// hairpin to our own public nameserver address is never required.
		opts := []dns01.ChallengeOption{dns01.DisableAuthoritativeNssPropagationRequirement()}
		if len(m.Pdns.Resolvers) > 0 {
			opts = append(opts, dns01.AddRecursiveNameservers(m.Pdns.Resolvers))
		}
		if err := c.Challenge.SetDNS01Provider(prov, opts...); err != nil {
			return nil, err
		}
		return c, nil
	}
	if err := os.MkdirAll(m.WebrootDir, 0o755); err != nil {
		return nil, err
	}
	p, err := webroot.NewHTTPProvider(m.WebrootDir)
	if err != nil {
		return nil, err
	}
	if err := c.Challenge.SetHTTP01Provider(p); err != nil {
		return nil, err
	}
	return c, nil
}

func (m *Manager) register(c *lego.Client, u *user) error {
	if u.reg != nil {
		return nil
	}
	reg, err := c.Registration.Register(registration.RegisterOptions{TermsOfServiceAgreed: true})
	if err != nil {
		return fmt.Errorf("ACME account registration failed: %w", err)
	}
	u.reg = reg
	return nil
}

// Issue obtains a certificate with the HTTP-01 challenge: lego writes the token under the shared webroot,
// the public nginx serves it, and the CA validates it.
func (m *Manager) Issue(r IssueRequest) (*IssueResult, error) {
	if err := r.validate(); err != nil {
		return nil, err
	}
	u, err := loadUser(r.Email, r.Account)
	if err != nil {
		return nil, err
	}
	c, err := m.client(u, r.DirectoryURL, r.Challenge)
	if err != nil {
		return nil, err
	}
	if err := m.register(c, u); err != nil {
		return nil, err
	}
	res, err := c.Certificate.Obtain(certificate.ObtainRequest{Domains: r.Domains, Bundle: true})
	if err != nil {
		return nil, fmt.Errorf("certificate request failed: %w", err)
	}
	acc, err := u.account()
	if err != nil {
		return nil, err
	}
	// leave no challenge tokens behind
	_ = os.RemoveAll(filepath.Join(m.WebrootDir, ".well-known", "acme-challenge"))
	return &IssueResult{Fullchain: string(res.Certificate), Privkey: string(res.PrivateKey), Account: acc}, nil
}

type RevokeRequest struct {
	Fullchain    string   `json:"fullchain"`
	DirectoryURL string   `json:"directoryUrl"`
	Account      *Account `json:"account"`
}

func (m *Manager) Revoke(r RevokeRequest) error {
	if r.Account == nil || r.Account.KeyPEM == "" {
		return errors.New("no ACME account is available to revoke with")
	}
	u, err := loadUser("", r.Account)
	if err != nil {
		return err
	}
	req := IssueRequest{Domains: []string{"example.com"}, Email: "a@b.co", DirectoryURL: r.DirectoryURL}
	if _, err := url.Parse(req.DirectoryURL); err != nil || u.reg == nil {
		return errors.New("invalid revoke request")
	}
	c, err := m.client(u, r.DirectoryURL, "http-01")
	if err != nil {
		return err
	}
	return c.Certificate.Revoke([]byte(r.Fullchain))
}
