package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"time"

	"github.com/gorilla/websocket"

	"github.com/panel/agent/internal/docker"
)

var volRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)

const (
	maxShellSeconds = 3 * 3600
	maxShellMsg     = 64 << 10
)

func (s *srv) adminRoutes(mux *http.ServeMux) {
	need := func(ok bool, h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if !ok {
				writeErr(w, 501, "this operation is not enabled on this agent")
				return
			}
			h(w, r)
		}
	}
	a, f, x := s.admin != nil, s.files != nil, s.execer != nil
	mux.HandleFunc("GET /v1/admin/images", need(a, s.imageList))
	mux.HandleFunc("DELETE /v1/admin/images/{id}", need(a, s.imageRemove))
	mux.HandleFunc("POST /v1/admin/images/prune", need(a, s.imagePrune))
	mux.HandleFunc("GET /v1/admin/volumes", need(a, s.volumeList))
	mux.HandleFunc("DELETE /v1/admin/volumes/{name}", need(a, s.volumeDelete))
	mux.HandleFunc("GET /v1/admin/networks", need(a, s.networkList))
	mux.HandleFunc("DELETE /v1/admin/networks/{id}", need(a, s.networkDelete))
	mux.HandleFunc("GET /v1/containers/{id}/top", need(a, s.top))

	mux.HandleFunc("GET /v1/files/{vol}/access", need(f, s.fileAccess))
	mux.HandleFunc("GET /v1/files/{vol}/list", need(f, s.fileList))
	mux.HandleFunc("GET /v1/files/{vol}/read", need(f, s.fileRead))
	mux.HandleFunc("PUT /v1/files/{vol}/file", need(f, s.fileWrite))
	mux.HandleFunc("POST /v1/files/{vol}/mkdir", need(f, s.fileMkdir))
	mux.HandleFunc("POST /v1/files/{vol}/move", need(f, s.fileMove))
	mux.HandleFunc("POST /v1/files/{vol}/copy", need(f, s.fileCopy))
	mux.HandleFunc("POST /v1/files/{vol}/extract", need(f, s.fileExtract))
	mux.HandleFunc("DELETE /v1/files/{vol}", need(f, s.fileDelete))
	mux.HandleFunc("GET /v1/files/{vol}/search", need(f, s.fileSearch))
	mux.HandleFunc("GET /v1/files/{vol}/download", need(f, s.fileDownload))

	mux.HandleFunc("GET /v1/exec/{id}", need(x, s.exec))
}

// adminFail maps the engine's refusals to HTTP codes; messages that came from our own fixed scripts are safe to show.
func adminFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, docker.ErrNotFound):
		writeErr(w, 404, "not found")
	case errors.Is(err, docker.ErrNotManaged), errors.Is(err, docker.ErrReadOnly):
		writeErr(w, 403, err.Error())
	case errors.Is(err, docker.ErrProtected), errors.Is(err, docker.ErrInUse):
		writeErr(w, 409, err.Error())
	default:
		writeErr(w, 400, err.Error())
	}
}

func (s *srv) imageList(w http.ResponseWriter, r *http.Request) {
	v, err := s.admin.ListImages(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, v)
}
func (s *srv) imageRemove(w http.ResponseWriter, r *http.Request) {
	if err := s.admin.RemoveImage(r.Context(), r.PathValue("id")); err != nil {
		adminFail(w, err)
		return
	}
	w.WriteHeader(204)
}
func (s *srv) imagePrune(w http.ResponseWriter, r *http.Request) {
	n, b, err := s.admin.PruneImages(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"removed": n, "bytes": b})
}
func (s *srv) volumeList(w http.ResponseWriter, r *http.Request) {
	v, err := s.admin.ListVolumes(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, v)
}
func (s *srv) volumeDelete(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !volRe.MatchString(name) {
		writeErr(w, 400, "invalid volume name")
		return
	}
	if err := s.admin.RemoveUnusedVolume(r.Context(), name); err != nil {
		adminFail(w, err)
		return
	}
	w.WriteHeader(204)
}
func (s *srv) networkList(w http.ResponseWriter, r *http.Request) {
	v, err := s.admin.ListNetworks(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, v)
}
func (s *srv) networkDelete(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !regexp.MustCompile(`^[a-f0-9]{12,64}$`).MatchString(id) {
		writeErr(w, 400, "invalid network id")
		return
	}
	if err := s.admin.RemoveUnusedNetwork(r.Context(), id); err != nil {
		adminFail(w, err)
		return
	}
	w.WriteHeader(204)
}
func (s *srv) top(w http.ResponseWriter, r *http.Request) {
	id, ok := s.id(w, r)
	if !ok {
		return
	}
	t, err := s.admin.Top(r.Context(), id)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, t)
}

// ---------------- files ----------------

func (s *srv) vol(w http.ResponseWriter, r *http.Request) (string, bool) {
	v := r.PathValue("vol")
	if !volRe.MatchString(v) {
		writeErr(w, 400, "invalid volume name")
		return "", false
	}
	return v, true
}

func (s *srv) fileAccess(w http.ResponseWriter, r *http.Request) {
	v, ok := s.vol(w, r)
	if !ok {
		return
	}
	acc, err := s.files.FileAccessOf(r.Context(), v)
	if err != nil {
		adminFail(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"access": acc})
}
func (s *srv) fileList(w http.ResponseWriter, r *http.Request) {
	v, ok := s.vol(w, r)
	if !ok {
		return
	}
	l, err := s.files.FileList(r.Context(), v, r.URL.Query().Get("path"))
	if err != nil {
		adminFail(w, err)
		return
	}
	writeJSON(w, 200, l)
}
func (s *srv) fileRead(w http.ResponseWriter, r *http.Request) {
	v, ok := s.vol(w, r)
	if !ok {
		return
	}
	b, _, err := s.files.FileRead(r.Context(), v, r.URL.Query().Get("path"))
	if err != nil {
		adminFail(w, err)
		return
	}
	truncated := len(b) > docker.MaxReadSize
	if truncated {
		b = b[:docker.MaxReadSize]
	}
	for _, c := range b {
		if c == 0 {
			writeJSON(w, 200, map[string]any{"binary": true, "size": len(b)})
			return
		}
	}
	writeJSON(w, 200, map[string]any{"binary": false, "truncated": truncated, "content": string(b)})
}
func (s *srv) fileWrite(w http.ResponseWriter, r *http.Request) {
	v, ok := s.vol(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	if r.ContentLength < 0 {
		writeErr(w, 411, "Content-Length is required")
		return
	}
	body := http.MaxBytesReader(w, r.Body, docker.MaxUpload)
	if err := s.files.FileWrite(r.Context(), v, q.Get("dir"), q.Get("name"), body, r.ContentLength, q.Get("overwrite") == "true"); err != nil {
		adminFail(w, err)
		return
	}
	w.WriteHeader(204)
}

func (s *srv) pathOp(fn func(ctx context.Context, vol, p string) error, key string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		v, ok := s.vol(w, r)
		if !ok {
			return
		}
		var in map[string]string
		if r.Method == http.MethodDelete {
			in = map[string]string{key: r.URL.Query().Get(key)}
		} else if !readJSON(w, r, &in) {
			return
		}
		if err := fn(r.Context(), v, in[key]); err != nil {
			adminFail(w, err)
			return
		}
		w.WriteHeader(204)
	}
}
func (s *srv) fileMkdir(w http.ResponseWriter, r *http.Request) {
	s.pathOp(func(c context.Context, v, p string) error { return s.files.FileMkdir(c, v, p) }, "path")(w, r)
}
func (s *srv) fileDelete(w http.ResponseWriter, r *http.Request) {
	s.pathOp(func(c context.Context, v, p string) error { return s.files.FileDelete(c, v, p) }, "path")(w, r)
}
func (s *srv) twoPaths(fn func(ctx context.Context, vol, a, b string) error, ka, kb string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		v, ok := s.vol(w, r)
		if !ok {
			return
		}
		var in map[string]string
		if !readJSON(w, r, &in) {
			return
		}
		if err := fn(r.Context(), v, in[ka], in[kb]); err != nil {
			adminFail(w, err)
			return
		}
		w.WriteHeader(204)
	}
}
func (s *srv) fileMove(w http.ResponseWriter, r *http.Request) {
	s.twoPaths(func(c context.Context, v, a, b string) error { return s.files.FileMove(c, v, a, b) }, "from", "to")(w, r)
}
func (s *srv) fileCopy(w http.ResponseWriter, r *http.Request) {
	s.twoPaths(func(c context.Context, v, a, b string) error { return s.files.FileCopy(c, v, a, b) }, "from", "to")(w, r)
}
func (s *srv) fileExtract(w http.ResponseWriter, r *http.Request) {
	s.twoPaths(func(c context.Context, v, a, b string) error { return s.files.FileExtract(c, v, a, b) }, "path", "dest")(w, r)
}
func (s *srv) fileSearch(w http.ResponseWriter, r *http.Request) {
	v, ok := s.vol(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	l, err := s.files.FileSearch(r.Context(), v, q.Get("path"), q.Get("q"))
	if err != nil {
		adminFail(w, err)
		return
	}
	writeJSON(w, 200, l)
}
func (s *srv) fileDownload(w http.ResponseWriter, r *http.Request) {
	v, ok := s.vol(w, r)
	if !ok {
		return
	}
	rc, name, size, isDir, err := s.files.FileDownload(r.Context(), v, r.URL.Query().Get("path"))
	if err != nil {
		adminFail(w, err)
		return
	}
	defer rc.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+url.PathEscape(name))
	if !isDir && size >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	}
	_, _ = io.Copy(w, rc)
}

// ---------------- terminal ----------------

var upgrader = websocket.Upgrader{ReadBufferSize: 4096, WriteBufferSize: 4096, CheckOrigin: func(*http.Request) bool { return true }} // callers authenticate with the agent token, not cookies

type resizeMsg struct {
	Type       string `json:"type"`
	Cols, Rows uint
}

func (s *srv) exec(w http.ResponseWriter, r *http.Request) {
	id, ok := s.id(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	cols, _ := strconv.ParseUint(q.Get("cols"), 10, 32)
	rows, _ := strconv.ParseUint(q.Get("rows"), 10, 32)
	sh, err := s.execer.OpenShell(r.Context(), id, uint(cols), uint(rows))
	if err != nil {
		adminFail(w, err)
		return
	}
	defer sh.Close()
	c, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer c.Close()
	c.SetReadLimit(maxShellMsg)
	ctx, cancel := context.WithTimeout(context.Background(), maxShellSeconds*time.Second)
	defer cancel()
	done := make(chan struct{}, 2)
	go func() { // container → browser
		buf := make([]byte, 8192)
		for {
			n, err := sh.Read(buf)
			if n > 0 {
				if werr := c.WriteMessage(websocket.BinaryMessage, buf[:n]); werr != nil {
					break
				}
			}
			if err != nil {
				break
			}
		}
		done <- struct{}{}
	}()
	go func() { // browser → container
		for {
			mt, data, err := c.ReadMessage()
			if err != nil {
				break
			}
			if mt == websocket.TextMessage {
				var m resizeMsg
				if json.Unmarshal(data, &m) == nil && m.Type == "resize" {
					_ = sh.Resize(ctx, m.Cols, m.Rows)
				}
				continue
			}
			if _, err := sh.Write(data); err != nil {
				break
			}
		}
		done <- struct{}{}
	}()
	select {
	case <-done:
	case <-ctx.Done():
	}
	_ = c.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "session ended"), time.Now().Add(time.Second))
	log.Printf("terminal session ended: container=%s", id)
}
