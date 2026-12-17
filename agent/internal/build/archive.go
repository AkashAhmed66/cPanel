// Package build prepares build contexts from untrusted inputs (uploaded archives, git repos).
package build

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
)

type Limits struct {
	MaxBytes int64 // total uncompressed bytes written
	MaxFiles int
}

var DefaultLimits = Limits{MaxBytes: 1 << 30, MaxFiles: 50000}

var ErrUnsafe = errors.New("unsafe archive entry")

// safeJoin maps an archive entry name to a path strictly inside dest, or fails.
func safeJoin(dest, name string) (string, error) {
	n := strings.ReplaceAll(name, "\\", "/")
	if n == "" || strings.HasPrefix(n, "/") || (len(n) > 1 && n[1] == ':') {
		return "", fmt.Errorf("%w: absolute path %q", ErrUnsafe, name)
	}
	for _, seg := range strings.Split(n, "/") {
		if seg == ".." {
			return "", fmt.Errorf("%w: path traversal %q", ErrUnsafe, name)
		}
	}
	clean := path.Clean(n)
	if clean == "." {
		return dest, nil
	}
	target := filepath.Join(dest, filepath.FromSlash(clean))
	if target != dest && !strings.HasPrefix(target, dest+string(os.PathSeparator)) {
		return "", fmt.Errorf("%w: %q", ErrUnsafe, name)
	}
	return target, nil
}

type counter struct {
	lim          Limits
	bytes, files int64
}

func (c *counter) file() error {
	c.files++
	if c.files > int64(c.lim.MaxFiles) {
		return errors.New("archive has too many files")
	}
	return nil
}

func (c *counter) write(dst string, r io.Reader, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode.Perm()|0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	remaining := c.lim.MaxBytes - c.bytes
	n, err := io.Copy(f, io.LimitReader(r, remaining+1))
	c.bytes += n
	if err != nil {
		return err
	}
	if c.bytes > c.lim.MaxBytes {
		return errors.New("archive exceeds the maximum extracted size")
	}
	return nil
}

// Extract unpacks a zip, tar or tar.gz stream (detected by content, not by name) into dest.
// Symlinks, hardlinks, devices, absolute paths and ".." segments are rejected.
func Extract(r io.Reader, dest string, lim Limits) error {
	if lim.MaxBytes == 0 {
		lim = DefaultLimits
	}
	dest = filepath.Clean(dest)
	br := bufio.NewReader(r)
	magic, _ := br.Peek(4)
	c := &counter{lim: lim}
	switch {
	case len(magic) >= 4 && string(magic[:2]) == "PK" && magic[2] == 3 && magic[3] == 4:
		return extractZip(br, dest, c)
	case len(magic) >= 2 && magic[0] == 0x1f && magic[1] == 0x8b:
		gz, err := gzip.NewReader(br)
		if err != nil {
			return err
		}
		defer gz.Close()
		return extractTar(gz, dest, c)
	default:
		return extractTar(br, dest, c)
	}
}

func extractZip(r io.Reader, dest string, c *counter) error {
	tmp, err := os.CreateTemp("", "upload-*.zip")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	n, err := io.Copy(tmp, io.LimitReader(r, c.lim.MaxBytes+1))
	if err != nil {
		return err
	}
	if n > c.lim.MaxBytes {
		return errors.New("archive exceeds the maximum size")
	}
	zr, err := zip.NewReader(tmp, n)
	if err != nil {
		return fmt.Errorf("invalid zip: %w", err)
	}
	for _, f := range zr.File {
		target, err := safeJoin(dest, f.Name)
		if err != nil {
			return err
		}
		mode := f.Mode()
		if mode&os.ModeSymlink != 0 || (!mode.IsRegular() && !f.FileInfo().IsDir()) {
			return fmt.Errorf("%w: links and special files are not allowed (%q)", ErrUnsafe, f.Name)
		}
		if f.FileInfo().IsDir() {
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			continue
		}
		if err := c.file(); err != nil {
			return err
		}
		rc, err := f.Open()
		if err != nil {
			return err
		}
		err = c.write(target, rc, mode)
		rc.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func extractTar(r io.Reader, dest string, c *counter) error {
	tr := tar.NewReader(r)
	seen := false
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("invalid tar: %w", err)
		}
		seen = true
		target, err := safeJoin(dest, h.Name)
		if err != nil {
			return err
		}
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := c.file(); err != nil {
				return err
			}
			if err := c.write(target, tr, os.FileMode(h.Mode)); err != nil {
				return err
			}
		case tar.TypeXGlobalHeader:
		default:
			return fmt.Errorf("%w: links and special files are not allowed (%q)", ErrUnsafe, h.Name)
		}
	}
	if !seen {
		return errors.New("archive is empty or not a supported format (zip, tar, tar.gz)")
	}
	return nil
}

// ContextRoot returns the directory to build from: an optional sub-directory, or the single
// top-level folder many archives wrap their content in.
func ContextRoot(dest, sub string) (string, error) {
	if sub != "" {
		p, err := safeJoin(dest, sub)
		if err != nil {
			return "", err
		}
		if st, err := os.Stat(p); err != nil || !st.IsDir() {
			return "", fmt.Errorf("root directory %q not found in the source", sub)
		}
		return p, nil
	}
	ents, err := os.ReadDir(dest)
	if err != nil {
		return "", err
	}
	if len(ents) == 1 && ents[0].IsDir() {
		return filepath.Join(dest, ents[0].Name()), nil
	}
	return dest, nil
}

// TarDir streams dir as an uncompressed tar build context. Only directories and regular files
// are included; symlinks are skipped so a context can never reference files outside itself.
func TarDir(dir string) io.ReadCloser {
	pr, pw := io.Pipe()
	go func() {
		tw := tar.NewWriter(pw)
		err := filepath.Walk(dir, func(p string, info os.FileInfo, err error) error {
			if err != nil {
				return err
			}
			rel, err := filepath.Rel(dir, p)
			if err != nil || rel == "." {
				return err
			}
			if !info.Mode().IsRegular() && !info.IsDir() {
				return nil
			}
			h, err := tar.FileInfoHeader(info, "")
			if err != nil {
				return err
			}
			h.Name = filepath.ToSlash(rel)
			h.Uid, h.Gid, h.Uname, h.Gname = 0, 0, "", ""
			if err := tw.WriteHeader(h); err != nil {
				return err
			}
			if info.IsDir() {
				return nil
			}
			f, err := os.Open(p)
			if err != nil {
				return err
			}
			defer f.Close()
			_, err = io.Copy(tw, f)
			return err
		})
		if err == nil {
			err = tw.Close()
		}
		pw.CloseWithError(err)
	}()
	return pr
}
