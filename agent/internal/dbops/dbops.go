// Package dbops is the host agent's catalogue of database operations. A request names an operation and gives
// validated arguments; the agent builds the command itself. There is no way to run an arbitrary command, and every
// target must be a panel-managed database container.
package dbops

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/panel/agent/internal/docker"
)

// Host is what the operations need from Docker.
type Host interface {
	DBInfo(ctx context.Context, ref string) (*docker.DBInfo, error)
	ExecIn(ctx context.Context, id string, cmd []string, stdin io.Reader, stdout, stderr io.Writer) (int, error)
	VolumeBackup(ctx context.Context, ref, file, backupsVol string) error
	VolumeRestore(ctx context.Context, ref, file, backupsVol string) error
}

var (
	ErrUnsupported = errors.New("this operation is not supported by this database engine")
	nameRe         = regexp.MustCompile(`^[a-z][a-z0-9_]{0,30}$`)
	// Passwords are restricted to characters that cannot terminate a quoted SQL/JS string or a shell word.
	passwordRe = regexp.MustCompile(`^[A-Za-z0-9!#%^*()_+=.,:@-]{12,128}$`)
	reserved   = map[string]bool{"root": true, "postgres": true, "admin": true, "default": true, "mysql": true, "system": true, "elastic": true, "public": true, "replication": true}
)

type Args struct {
	Name      string `json:"name"`
	Password  string `json:"password"`
	Database  string `json:"database"`
	Privilege string `json:"privilege"` // readwrite | readonly
}

type Result struct {
	Items []string `json:"items,omitempty"`
	Info  string   `json:"info,omitempty"`
}

// script is a command plus the text fed to its stdin.
type script struct {
	cmd   []string
	stdin string
}

// driver builds the commands for one engine family. A nil script means "not supported".
type driver interface {
	info() *script
	createDatabase(name string) *script
	dropDatabase(name string) *script
	listDatabases() *script
	createUser(a Args) *script
	dropUser(name, database string) *script
	listUsers() *script
	dump() *script
	restore() *script
	// prepareRestore returns an optional script to run before restoring (for example to disconnect clients).
	prepareRestore() *script
	systemDatabases() []string
}

func driverFor(engine string) driver {
	switch engine {
	case "postgres":
		return pgDriver{}
	case "mysql":
		return myDriver{bin: "mysql", pwVar: "MYSQL_ROOT_PASSWORD"}
	case "mariadb":
		return myDriver{bin: "mariadb", pwVar: "MARIADB_ROOT_PASSWORD"}
	case "mongodb":
		return mongoDriver{}
	case "clickhouse":
		return chDriver{}
	case "redis":
		return kvDriver{cli: "redis-cli", pwVar: "REDIS_PASSWORD", versionKey: "redis_version"}
	case "valkey":
		return kvDriver{cli: "valkey-cli", pwVar: "VALKEY_PASSWORD", versionKey: "valkey_version"}
	case "elasticsearch":
		return searchDriver{user: "elastic", pwVar: "ELASTIC_PASSWORD"}
	case "opensearch":
		return searchDriver{user: "admin", pwVar: "OPENSEARCH_INITIAL_ADMIN_PASSWORD"}
	}
	return nil
}

// Logical reports whether an engine is backed up with an online dump (otherwise: a cold copy of its volume).
func Logical(engine string) bool {
	d := driverFor(engine)
	return d != nil && d.dump() != nil
}

type Service struct {
	Host          Host
	BackupDir     string
	BackupsVolume string
	Now           func() time.Time
	locks         sync.Map
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) lock(id string) (func(), error) {
	mu, _ := s.locks.LoadOrStore(id, &sync.Mutex{})
	m := mu.(*sync.Mutex)
	if !m.TryLock() {
		return nil, errors.New("another operation is already running on this database")
	}
	return m.Unlock, nil
}

func validName(kind, v string) error {
	if !nameRe.MatchString(v) {
		return fmt.Errorf("%s must start with a letter and use only lowercase letters, digits and underscores (max 31)", kind)
	}
	return nil
}

func (a Args) validate(d driver, op string) error {
	switch op {
	case "create-database", "drop-database":
		if err := validName("database name", a.Name); err != nil {
			return err
		}
		for _, sys := range d.systemDatabases() {
			if strings.EqualFold(sys, a.Name) {
				return fmt.Errorf("%q is a system database", a.Name)
			}
		}
	case "create-user", "drop-user":
		if err := validName("user name", a.Name); err != nil {
			return err
		}
		if reserved[a.Name] || strings.HasPrefix(a.Name, "pg_") {
			return fmt.Errorf("%q is a reserved user name", a.Name)
		}
		if a.Database != "" {
			if err := validName("database name", a.Database); err != nil {
				return err
			}
		}
		if op == "create-user" {
			if a.Database == "" {
				return errors.New("a database is required")
			}
			if !passwordRe.MatchString(a.Password) {
				return errors.New("password must be 12-128 characters from letters, digits and !#%^*()_+=.,:@-")
			}
			if a.Privilege != "readwrite" && a.Privilege != "readonly" {
				return errors.New("privilege must be readwrite or readonly")
			}
		}
	}
	return nil
}

func tail(b []byte) string {
	s := strings.TrimSpace(string(b))
	if len(s) > 600 {
		s = "…" + s[len(s)-600:]
	}
	return s
}

func (s *Service) run(ctx context.Context, info *docker.DBInfo, sc *script, stdin io.Reader, stdout io.Writer) (string, error) {
	var out, errb bytes.Buffer
	if stdin == nil && sc.stdin != "" {
		stdin = strings.NewReader(sc.stdin)
	}
	if stdout == nil {
		stdout = &out
	}
	code, err := s.Host.ExecIn(ctx, info.ID, sc.cmd, stdin, stdout, &errb)
	if err != nil {
		return "", err
	}
	if code != 0 || strings.Contains(out.String(), "PANEL_ERROR:") {
		msg := tail(errb.Bytes())
		if msg == "" {
			msg = tail(out.Bytes())
		}
		return "", fmt.Errorf("command failed (exit %d): %s", code, msg)
	}
	return out.String(), nil
}

// Op runs one catalogue operation against a managed database container.
func (s *Service) Op(ctx context.Context, ref, op string, a Args) (*Result, error) {
	info, err := s.Host.DBInfo(ctx, ref)
	if err != nil {
		return nil, err
	}
	d := driverFor(info.Engine)
	if d == nil {
		return nil, ErrUnsupported
	}
	if !info.Running {
		return nil, errors.New("the database is not running")
	}
	if err := a.validate(d, op); err != nil {
		return nil, err
	}
	var sc *script
	list := false
	switch op {
	case "info":
		sc = d.info()
	case "create-database":
		sc = d.createDatabase(a.Name)
	case "drop-database":
		sc = d.dropDatabase(a.Name)
	case "list-databases":
		sc, list = d.listDatabases(), true
	case "create-user":
		sc = d.createUser(a)
	case "drop-user":
		sc = d.dropUser(a.Name, a.Database)
	case "list-users":
		sc, list = d.listUsers(), true
	default:
		return nil, fmt.Errorf("unknown operation %q", op)
	}
	if sc == nil {
		return nil, ErrUnsupported
	}
	unlock, err := s.lock(info.ID)
	if err != nil {
		return nil, err
	}
	defer unlock()
	out, err := s.run(ctx, info, sc, nil, nil)
	if err != nil {
		return nil, err
	}
	if op == "info" {
		return &Result{Info: firstLine(out)}, nil
	}
	if list {
		items := []string{}
		for _, l := range strings.Split(out, "\n") {
			if l = strings.TrimSpace(l); l != "" {
				items = append(items, l)
			}
		}
		return &Result{Items: items}, nil
	}
	return &Result{}, nil
}

func firstLine(s string) string {
	for _, l := range strings.Split(s, "\n") {
		if l = strings.TrimSpace(l); l != "" {
			return l
		}
	}
	return ""
}

// ---- backups ----

type BackupInfo struct {
	File string `json:"file"`
	Kind string `json:"kind"` // logical | volume
	Size int64  `json:"size"`
}

func (s *Service) path(file string) (string, error) {
	if !docker.ValidBackupFile(file) {
		return "", errors.New("invalid backup file name")
	}
	return filepath.Join(s.BackupDir, file), nil
}

// Backup writes a backup file and returns its details: an online dump for engines that have one, otherwise a cold copy
// of the data volume (the database is stopped for the duration and started again).
func (s *Service) Backup(ctx context.Context, ref string) (*BackupInfo, error) {
	info, err := s.Host.DBInfo(ctx, ref)
	if err != nil {
		return nil, err
	}
	d := driverFor(info.Engine)
	if d == nil {
		return nil, ErrUnsupported
	}
	unlock, err := s.lock(info.ID)
	if err != nil {
		return nil, err
	}
	defer unlock()
	if err := os.MkdirAll(s.BackupDir, 0o755); err != nil {
		return nil, err
	}
	stamp := s.now().UTC().Format("20060102-150405")
	if sc := d.dump(); sc != nil {
		if !info.Running {
			return nil, errors.New("start the database before taking a logical backup")
		}
		file := fmt.Sprintf("%s-%s.dump.gz", info.Name, stamp)
		p, err := s.path(file)
		if err != nil {
			return nil, err
		}
		f, err := os.OpenFile(p+".partial", os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			return nil, err
		}
		gz := gzip.NewWriter(f)
		_, err = s.run(ctx, info, sc, nil, gz)
		if cerr := gz.Close(); err == nil {
			err = cerr
		}
		if cerr := f.Close(); err == nil {
			err = cerr
		}
		if err != nil {
			os.Remove(p + ".partial")
			return nil, fmt.Errorf("backup failed: %w", err)
		}
		if err := os.Rename(p+".partial", p); err != nil {
			return nil, err
		}
		st, _ := os.Stat(p)
		return &BackupInfo{File: file, Kind: "logical", Size: st.Size()}, nil
	}
	file := fmt.Sprintf("%s-%s.volume.tar.gz", info.Name, stamp)
	p, err := s.path(file)
	if err != nil {
		return nil, err
	}
	if err := s.Host.VolumeBackup(ctx, ref, file, s.BackupsVolume); err != nil {
		return nil, fmt.Errorf("backup failed: %w", err)
	}
	st, err := os.Stat(p)
	if err != nil {
		return nil, errors.New("backup did not produce a file")
	}
	return &BackupInfo{File: file, Kind: "volume", Size: st.Size()}, nil
}

// Restore replaces the database's contents with a backup. Only a file made for the same kind of engine is accepted.
func (s *Service) Restore(ctx context.Context, ref, file string) error {
	info, err := s.Host.DBInfo(ctx, ref)
	if err != nil {
		return err
	}
	d := driverFor(info.Engine)
	if d == nil {
		return ErrUnsupported
	}
	p, err := s.path(file)
	if err != nil {
		return err
	}
	if _, err := os.Stat(p); err != nil {
		return errors.New("backup file not found")
	}
	unlock, err := s.lock(info.ID)
	if err != nil {
		return err
	}
	defer unlock()
	logical := d.dump() != nil
	if logical != strings.HasSuffix(file, ".dump.gz") {
		return errors.New("this backup was made for a different kind of database")
	}
	if !logical {
		return s.Host.VolumeRestore(ctx, ref, file, s.BackupsVolume)
	}
	if !info.Running {
		return errors.New("start the database before restoring")
	}
	if pre := d.prepareRestore(); pre != nil {
		if _, err := s.run(ctx, info, pre, nil, nil); err != nil {
			return fmt.Errorf("could not prepare the restore: %w", err)
		}
	}
	f, err := os.Open(p)
	if err != nil {
		return err
	}
	defer f.Close()
	gr, err := gzip.NewReader(f)
	if err != nil {
		return errors.New("the backup file is not a valid archive")
	}
	defer gr.Close()
	if _, err := s.run(ctx, info, d.restore(), gr, nil); err != nil {
		return fmt.Errorf("restore failed: %w", err)
	}
	return nil
}

func (s *Service) Open(file string) (*os.File, int64, error) {
	p, err := s.path(file)
	if err != nil {
		return nil, 0, err
	}
	f, err := os.Open(p)
	if err != nil {
		return nil, 0, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, 0, err
	}
	return f, st.Size(), nil
}

func (s *Service) Delete(file string) error {
	p, err := s.path(file)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// Put stores a backup file that was kept elsewhere so Restore can read it. The name is validated like any backup file and the file
// is written aside first, so a failed transfer never leaves a half-written backup behind.
func (s *Service) Put(file string, r io.Reader) error {
	p, err := s.path(file)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(s.BackupDir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(s.BackupDir, ".upload-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := io.Copy(tmp, r); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), p)
}
