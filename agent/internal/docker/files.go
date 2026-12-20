package docker

import (
	"archive/tar"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/errdefs"
	"github.com/docker/docker/pkg/stdcopy"

	"github.com/panel/agent/internal/build"
)

// The file manager works inside Docker volumes through a throw-away helper container that mounts only that volume. Which volumes
// are reachable is decided here (an application's volumes read-write, a database's read-only, nothing else) and paths are always
// relative to the volume root, so neither a client nor a symlink inside the volume can reach the host.

const (
	fileRoot    = "/data"
	MaxReadSize = 2 << 20
	MaxUpload   = 512 << 20
	maxSearch   = 200
)

var ErrReadOnly = errors.New("this volume is read-only")

type FileEntry struct {
	Name  string `json:"name"`
	Type  string `json:"type"` // file | dir | link | other
	Size  int64  `json:"size"`
	Mtime int64  `json:"mtime"`
	Mode  string `json:"mode"`
}

// CleanRel validates a path inside a volume. "" is the volume root. Anything that could leave the volume is refused.
func CleanRel(p string) (string, error) {
	p = strings.TrimPrefix(strings.ReplaceAll(p, "\\", "/"), "/")
	if p == "" {
		return "", nil
	}
	if len(p) > 1024 || strings.ContainsAny(p, "\x00\r\n") {
		return "", errors.New("invalid path")
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return "", errors.New("invalid path")
		}
	}
	return strings.Trim(path.Clean("/"+p), "/"), nil
}

func abs(rel string) string {
	if rel == "" {
		return fileRoot
	}
	return fileRoot + "/" + rel
}

// volumeAccess resolves what the file manager may do in a volume.
func (e *Engine) volumeAccess(ctx context.Context, name string) (string, error) {
	v, err := e.c.VolumeInspect(ctx, name)
	if err != nil {
		if errdefs.IsNotFound(err) {
			return "", ErrNotFound
		}
		return "", err
	}
	kind, _ := VolumeKind(v.Name, v.Labels)
	acc := FileAccess(kind)
	if acc == "" {
		return "", ErrNotManaged
	}
	return acc, nil
}

func (e *Engine) mountedHelper(ctx context.Context, vol string, ro bool, cmd []string, env []string) (string, error) {
	if err := e.ensureImage(ctx, HelperImage, io.Discard); err != nil {
		return "", err
	}
	created, err := e.c.ContainerCreate(ctx, &container.Config{Image: HelperImage, Cmd: cmd, Env: env, Entrypoint: []string{}, Labels: map[string]string{ManagedLabel: "true", "panel.helper": "true"}},
		&container.HostConfig{NetworkMode: "none", CapDrop: []string{"ALL"}, SecurityOpt: []string{"no-new-privileges"}, Resources: container.Resources{Memory: 256 << 20},
			Mounts: []mount.Mount{{Type: mount.TypeVolume, Source: vol, Target: fileRoot, ReadOnly: ro}}}, nil, nil, "")
	if err != nil {
		return "", err
	}
	return created.ID, nil
}

func (e *Engine) rm(id string) {
	_ = e.c.ContainerRemove(context.Background(), id, container.RemoveOptions{Force: true})
}

// runScript runs a fixed shell script against the volume. Arguments only ever travel as environment variables, never inside the script.
func (e *Engine) runScript(ctx context.Context, vol string, ro bool, script string, env map[string]string, limit int) ([]byte, int, error) {
	var kv []string
	for k, v := range env {
		kv = append(kv, k+"="+v)
	}
	id, err := e.mountedHelper(ctx, vol, ro, []string{"sh", "-c", script}, kv)
	if err != nil {
		return nil, 0, err
	}
	defer e.rm(id)
	tctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if err := e.c.ContainerStart(tctx, id, container.StartOptions{}); err != nil {
		return nil, 0, err
	}
	waitC, errC := e.c.ContainerWait(tctx, id, container.WaitConditionNotRunning)
	code := 0
	select {
	case w := <-waitC:
		code = int(w.StatusCode)
	case err := <-errC:
		return nil, 0, err
	case <-tctx.Done():
		return nil, 0, errors.New("the file operation timed out")
	}
	rc, err := e.c.ContainerLogs(ctx, id, container.LogsOptions{ShowStdout: true, ShowStderr: true})
	if err != nil {
		return nil, code, err
	}
	defer rc.Close()
	var out, errb bytes.Buffer
	_, _ = stdcopy.StdCopy(&limitedBuf{b: &out, max: limit}, &limitedBuf{b: &errb, max: 4096}, rc)
	if code != 0 {
		msg := strings.TrimSpace(errb.String())
		if msg == "" {
			msg = fmt.Sprintf("exit status %d", code)
		}
		return out.Bytes(), code, errors.New(msg)
	}
	return out.Bytes(), 0, nil
}

type limitedBuf struct {
	b   *bytes.Buffer
	max int
}

func (l *limitedBuf) Write(p []byte) (int, error) {
	if room := l.max - l.b.Len(); room > 0 {
		if len(p) > room {
			l.b.Write(p[:room])
		} else {
			l.b.Write(p)
		}
	}
	return len(p), nil
}

func (e *Engine) access(ctx context.Context, vol string, write bool) error {
	acc, err := e.volumeAccess(ctx, vol)
	if err != nil {
		return err
	}
	if write && acc != "rw" {
		return ErrReadOnly
	}
	return nil
}

// FileAccessOf reports "rw", "ro" or an error for a volume.
func (e *Engine) FileAccessOf(ctx context.Context, vol string) (string, error) {
	return e.volumeAccess(ctx, vol)
}

const listScript = `cd "$P" 2>/dev/null || { echo "not a directory" >&2; exit 2; }
r=$(readlink -f "$P"); case "$r" in /data|/data/*) ;; *) echo "outside the volume" >&2; exit 3;; esac
find . -mindepth 1 -maxdepth 1 -exec stat -c '%F|%s|%Y|%a|%n' {} +`

func (e *Engine) FileList(ctx context.Context, vol, rel string) ([]FileEntry, error) {
	rel, err := CleanRel(rel)
	if err != nil {
		return nil, err
	}
	if err := e.access(ctx, vol, false); err != nil {
		return nil, err
	}
	out, _, err := e.runScript(ctx, vol, true, listScript, map[string]string{"P": abs(rel)}, 8<<20)
	if err != nil {
		return nil, err
	}
	return parseStat(string(out)), nil
}

func parseStat(s string) []FileEntry {
	res := []FileEntry{}
	for _, line := range strings.Split(s, "\n") {
		f := strings.SplitN(line, "|", 5)
		if len(f) != 5 {
			continue
		}
		size, _ := strconv.ParseInt(f[1], 10, 64)
		mt, _ := strconv.ParseInt(f[2], 10, 64)
		t := "other"
		switch {
		case strings.HasPrefix(f[0], "regular"):
			t = "file"
		case f[0] == "directory":
			t = "dir"
		case f[0] == "symbolic link":
			t = "link"
		}
		res = append(res, FileEntry{Name: strings.TrimPrefix(f[4], "./"), Type: t, Size: size, Mtime: mt, Mode: f[3]})
	}
	sort.Slice(res, func(i, j int) bool {
		if (res[i].Type == "dir") != (res[j].Type == "dir") {
			return res[i].Type == "dir"
		}
		return strings.ToLower(res[i].Name) < strings.ToLower(res[j].Name)
	})
	return res
}

const readScript = `r=$(readlink -f "$P"); case "$r" in /data/*) ;; *) echo "outside the volume" >&2; exit 3;; esac
[ -f "$r" ] || { echo "not a file" >&2; exit 2; }
head -c "$MAX" "$r"`

// FileRead returns up to MaxReadSize bytes of a regular file.
func (e *Engine) FileRead(ctx context.Context, vol, rel string) (data []byte, size int64, err error) {
	rel, err = CleanRel(rel)
	if err != nil || rel == "" {
		return nil, 0, errors.New("invalid path")
	}
	if err := e.access(ctx, vol, false); err != nil {
		return nil, 0, err
	}
	out, _, err := e.runScript(ctx, vol, true, readScript, map[string]string{"P": abs(rel), "MAX": strconv.Itoa(MaxReadSize + 1)}, MaxReadSize+1)
	if err != nil {
		return nil, 0, err
	}
	return out, int64(len(out)), nil
}

func singleFileTar(name string, size int64, r io.Reader, mode int64) io.ReadCloser {
	pr, pw := io.Pipe()
	go func() {
		tw := tar.NewWriter(pw)
		err := tw.WriteHeader(&tar.Header{Name: name, Mode: mode, Size: size, ModTime: time.Now(), Typeflag: tar.TypeReg})
		if err == nil {
			_, err = io.CopyN(tw, r, size)
		}
		if err == nil {
			err = tw.Close()
		}
		pw.CloseWithError(err)
	}()
	return pr
}

// FileWrite creates or replaces a file (parent directories must exist). The size must be known up front.
func (e *Engine) FileWrite(ctx context.Context, vol, dir, name string, r io.Reader, size int64, overwrite bool) error {
	dir, err := CleanRel(dir)
	if err != nil {
		return err
	}
	if name == "" || strings.ContainsAny(name, "/\\\x00\r\n") || name == "." || name == ".." || len(name) > 255 {
		return errors.New("invalid file name")
	}
	if size < 0 || size > MaxUpload {
		return errors.New("file too large")
	}
	if err := e.access(ctx, vol, true); err != nil {
		return err
	}
	if !overwrite {
		if _, _, err := e.runScript(ctx, vol, true, `[ ! -e "$P" ] || { echo "a file with that name already exists" >&2; exit 17; }`, map[string]string{"P": abs(path.Join(dir, name))}, 1024); err != nil {
			return err
		}
	}
	id, err := e.mountedHelper(ctx, vol, false, []string{"true"}, nil)
	if err != nil {
		return err
	}
	defer e.rm(id)
	// make sure the destination directory really is inside the volume and a directory
	if _, _, err := e.runScript(ctx, vol, true, `r=$(readlink -f "$P"); case "$r" in /data|/data/*) ;; *) echo "outside the volume" >&2; exit 3;; esac; [ -d "$r" ] || { echo "the destination folder does not exist" >&2; exit 2; }`, map[string]string{"P": abs(dir)}, 1024); err != nil {
		return err
	}
	return e.c.CopyToContainer(ctx, id, abs(dir), singleFileTar(name, size, r, 0o644), container.CopyToContainerOptions{})
}

func (e *Engine) simple(ctx context.Context, vol, script string, env map[string]string) error {
	if err := e.access(ctx, vol, true); err != nil {
		return err
	}
	_, _, err := e.runScript(ctx, vol, false, script, env, 4096)
	return err
}

func (e *Engine) FileMkdir(ctx context.Context, vol, rel string) error {
	rel, err := CleanRel(rel)
	if err != nil || rel == "" {
		return errors.New("invalid path")
	}
	return e.simple(ctx, vol, `r=$(readlink -f "$(dirname "$P")"); case "$r" in /data|/data/*) ;; *) echo "outside the volume" >&2; exit 3;; esac; [ ! -e "$P" ] || { echo "already exists" >&2; exit 17; }; mkdir "$P"`, map[string]string{"P": abs(rel)})
}

func (e *Engine) FileDelete(ctx context.Context, vol, rel string) error {
	rel, err := CleanRel(rel)
	if err != nil {
		return err
	}
	if rel == "" {
		return errors.New("the volume root cannot be deleted")
	}
	return e.simple(ctx, vol, `r=$(readlink -f "$(dirname "$P")"); case "$r" in /data|/data/*) ;; *) echo "outside the volume" >&2; exit 3;; esac; [ -e "$P" ] || [ -L "$P" ] || { echo "not found" >&2; exit 2; }; rm -rf "$P"`, map[string]string{"P": abs(rel)})
}

func (e *Engine) moveCopy(ctx context.Context, vol, from, to string, cp bool) error {
	from, err := CleanRel(from)
	if err != nil {
		return err
	}
	to, err = CleanRel(to)
	if err != nil {
		return err
	}
	if from == "" || to == "" {
		return errors.New("invalid path")
	}
	if to == from || strings.HasPrefix(to, from+"/") {
		return errors.New("cannot place a folder inside itself")
	}
	op := `mv "$P" "$Q"`
	if cp {
		op = `cp -a "$P" "$Q"`
	}
	script := `for x in "$(dirname "$P")" "$(dirname "$Q")"; do r=$(readlink -f "$x"); case "$r" in /data|/data/*) ;; *) echo "outside the volume" >&2; exit 3;; esac; done
[ -e "$P" ] || [ -L "$P" ] || { echo "not found" >&2; exit 2; }
[ -d "$(dirname "$Q")" ] || { echo "the destination folder does not exist" >&2; exit 2; }
[ ! -e "$Q" ] || { echo "something with that name already exists there" >&2; exit 17; }
` + op
	return e.simple(ctx, vol, script, map[string]string{"P": abs(from), "Q": abs(to)})
}
func (e *Engine) FileMove(ctx context.Context, vol, from, to string) error {
	return e.moveCopy(ctx, vol, from, to, false)
}
func (e *Engine) FileCopy(ctx context.Context, vol, from, to string) error {
	return e.moveCopy(ctx, vol, from, to, true)
}

func (e *Engine) FileSearch(ctx context.Context, vol, rel, query string) ([]FileEntry, error) {
	rel, err := CleanRel(rel)
	if err != nil {
		return nil, err
	}
	query = strings.TrimSpace(query)
	if query == "" || len(query) > 100 || strings.ContainsAny(query, "\x00\r\n") {
		return nil, errors.New("enter something to search for")
	}
	if err := e.access(ctx, vol, false); err != nil {
		return nil, err
	}
	script := `r=$(readlink -f "$P"); case "$r" in /data|/data/*) ;; *) echo "outside the volume" >&2; exit 3;; esac
find "$P" -mindepth 1 -exec stat -c '%F|%s|%Y|%a|%n' {} + 2>/dev/null | grep -i -F -e "$Q" | head -n 2000`
	out, _, err := e.runScript(ctx, vol, true, script, map[string]string{"P": abs(rel), "Q": query}, 4<<20)
	if err != nil {
		return nil, err
	}
	res := []FileEntry{}
	for _, f := range parseStat(string(out)) {
		base := path.Base(f.Name)
		if !strings.Contains(strings.ToLower(base), strings.ToLower(query)) {
			continue
		}
		f.Name = strings.TrimPrefix(strings.TrimPrefix(f.Name, fileRoot), "/")
		res = append(res, f)
		if len(res) >= maxSearch {
			break
		}
	}
	return res, nil
}

// FileDownload returns a file's bytes, or (for a folder) a tar archive of it.
func (e *Engine) FileDownload(ctx context.Context, vol, rel string) (rc io.ReadCloser, name string, size int64, isDir bool, err error) {
	rel, err = CleanRel(rel)
	if err != nil {
		return nil, "", 0, false, err
	}
	if err := e.access(ctx, vol, false); err != nil {
		return nil, "", 0, false, err
	}
	if _, _, err := e.runScript(ctx, vol, true, `r=$(readlink -f "$P"); case "$r" in /data|/data/*) ;; *) echo "outside the volume" >&2; exit 3;; esac; [ -e "$r" ] || { echo "not found" >&2; exit 2; }`, map[string]string{"P": abs(rel)}, 1024); err != nil {
		return nil, "", 0, false, err
	}
	id, err := e.mountedHelper(ctx, vol, true, []string{"true"}, nil)
	if err != nil {
		return nil, "", 0, false, err
	}
	cleanup := func() { e.rm(id) }
	src := abs(rel)
	// resolve symlinks inside the volume so a link to a file downloads the file
	if out, _, err := e.runScript(ctx, vol, true, `readlink -f "$P"`, map[string]string{"P": src}, 2048); err == nil && strings.HasPrefix(strings.TrimSpace(string(out)), fileRoot) {
		src = strings.TrimSpace(string(out))
	}
	body, stat, err := e.c.CopyFromContainer(ctx, id, src)
	if err != nil {
		cleanup()
		return nil, "", 0, false, err
	}
	base := path.Base(src)
	if src == fileRoot {
		base = "volume"
	}
	if stat.Mode.IsDir() {
		return &cleanupReader{ReadCloser: body, done: cleanup}, base + ".tar", -1, true, nil
	}
	tr := tar.NewReader(body)
	if _, err := tr.Next(); err != nil {
		body.Close()
		cleanup()
		return nil, "", 0, false, err
	}
	return &cleanupReader{ReadCloser: struct {
		io.Reader
		io.Closer
	}{tr, body}, done: cleanup}, base, stat.Size, false, nil
}

type cleanupReader struct {
	io.ReadCloser
	done func()
}

func (c *cleanupReader) Close() error { err := c.ReadCloser.Close(); c.done(); return err }

// FileExtract unpacks a zip, tar or tar.gz that is already in the volume into a folder of the same volume. Extraction runs in the agent
// with the same archive checks as application uploads (no escaping paths, size and count limits), then the result is copied in.
func (e *Engine) FileExtract(ctx context.Context, vol, rel, destRel string) error {
	rel, err := CleanRel(rel)
	if err != nil || rel == "" {
		return errors.New("invalid path")
	}
	destRel, err = CleanRel(destRel)
	if err != nil {
		return err
	}
	if err := e.access(ctx, vol, true); err != nil {
		return err
	}
	rc, name, size, isDir, err := e.FileDownload(ctx, vol, rel)
	if err != nil {
		return err
	}
	defer rc.Close()
	if isDir {
		return errors.New("choose an archive file, not a folder")
	}
	if size > MaxUpload {
		return errors.New("the archive is too large")
	}
	tmp, err := os.MkdirTemp("", "panel-extract-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err := build.Extract(rc, tmp, build.DefaultLimits); err != nil {
		return fmt.Errorf("could not extract %s: %w", name, err)
	}
	if _, _, err := e.runScript(ctx, vol, false, `r=$(readlink -f "$P"); case "$r" in /data|/data/*) ;; *) echo "outside the volume" >&2; exit 3;; esac; mkdir -p "$P"`, map[string]string{"P": abs(destRel)}, 1024); err != nil {
		return err
	}
	id, err := e.mountedHelper(ctx, vol, false, []string{"true"}, nil)
	if err != nil {
		return err
	}
	defer e.rm(id)
	return e.c.CopyToContainer(ctx, id, abs(destRel), build.TarDir(tmp), container.CopyToContainerOptions{})
}

type Files interface {
	FileAccessOf(ctx context.Context, vol string) (string, error)
	FileList(ctx context.Context, vol, rel string) ([]FileEntry, error)
	FileRead(ctx context.Context, vol, rel string) ([]byte, int64, error)
	FileWrite(ctx context.Context, vol, dir, name string, r io.Reader, size int64, overwrite bool) error
	FileMkdir(ctx context.Context, vol, rel string) error
	FileDelete(ctx context.Context, vol, rel string) error
	FileMove(ctx context.Context, vol, from, to string) error
	FileCopy(ctx context.Context, vol, from, to string) error
	FileSearch(ctx context.Context, vol, rel, query string) ([]FileEntry, error)
	FileDownload(ctx context.Context, vol, rel string) (io.ReadCloser, string, int64, bool, error)
	FileExtract(ctx context.Context, vol, rel, destRel string) error
}
