package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"

	"github.com/panel/agent/internal/build"
	"github.com/panel/agent/internal/docker"
	reg "github.com/panel/agent/internal/registry"
	"github.com/panel/agent/internal/validate"
)

const (
	maxUpload   = 512 << 20
	resultMark  = "@@RESULT "
	maxBuilds   = 2
	dockerfileG = "Dockerfile.panel-generated"
)

var tagRe = regexp.MustCompile(`^panel/[a-z0-9][a-z0-9_.-]{0,60}:[A-Za-z0-9_.-]{1,60}$`)
var buildSem = make(chan struct{}, maxBuilds)

type flushWriter struct {
	w http.ResponseWriter
	f http.Flusher
}

func (fw flushWriter) Write(p []byte) (int, error) {
	n, err := fw.w.Write(p)
	if fw.f != nil {
		fw.f.Flush()
	}
	return n, err
}

// stream starts a text/plain response; progress lines follow, then one "@@RESULT {json}" line.
func stream(w http.ResponseWriter) flushWriter {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(200)
	f, _ := w.(http.Flusher)
	return flushWriter{w, f}
}
func result(w io.Writer, v map[string]any) {
	b, _ := json.Marshal(v)
	fmt.Fprintf(w, "\n%s%s\n", resultMark, b)
}
func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(v); err != nil {
		writeErr(w, 400, "invalid JSON body")
		return false
	}
	return true
}

func (s *srv) pull(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Image string
		Auth  *reg.Auth
	}
	if !readJSON(w, r, &in) {
		return
	}
	if err := validate.ImageRef(in.Image); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if in.Auth != nil {
		if err := in.Auth.Validate(); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
	}
	out := stream(w)
	if err := s.dep.Pull(r.Context(), in.Image, in.Auth, out); err != nil {
		result(out, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	result(out, map[string]any{"ok": true, "image": in.Image})
}

type buildReq struct {
	Tag, Dockerfile, Root string
	BuildArgs             map[string]string
	Auths                 []reg.Auth
}

func (b *buildReq) check() error {
	if !tagRe.MatchString(b.Tag) {
		return fmt.Errorf("tag must look like panel/<name>:<version>")
	}
	if len(b.Auths) > 20 {
		return fmt.Errorf("too many registries")
	}
	for _, a := range b.Auths {
		if err := a.Validate(); err != nil {
			return err
		}
	}
	return nil
}

// acquire limits concurrent builds; callers must release().
func acquire(w http.ResponseWriter) bool {
	select {
	case buildSem <- struct{}{}:
		return true
	default:
		writeErr(w, 429, "too many concurrent builds; try again shortly")
		return false
	}
}
func release() { <-buildSem }

func (s *srv) buildArchive(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	req := buildReq{Tag: q.Get("tag"), Dockerfile: q.Get("dockerfile"), Root: q.Get("root")}
	// credentials travel in a header (base64 JSON) because the request body is the archive itself
	if h := r.Header.Get("X-Panel-Registries"); h != "" {
		raw, err := base64.StdEncoding.DecodeString(h)
		if err != nil || json.Unmarshal(raw, &req.Auths) != nil {
			writeErr(w, 400, "invalid registries header")
			return
		}
	}
	if err := req.check(); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if !acquire(w) {
		return
	}
	defer release()
	tmp, err := os.MkdirTemp("", "panel-build-")
	if err != nil {
		fail(w, err)
		return
	}
	defer os.RemoveAll(tmp)
	// the upload is still being read while progress is streamed back
	if err := http.NewResponseController(w).EnableFullDuplex(); err != nil {
		log.Printf("full duplex unavailable: %v", err)
	}
	out := stream(w)
	fmt.Fprintln(out, "Extracting uploaded archive...")
	if err := build.Extract(http.MaxBytesReader(w, r.Body, maxUpload), tmp, build.DefaultLimits); err != nil {
		result(out, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	s.buildDir(r.Context(), out, tmp, req, nil)
}

func (s *srv) buildGit(w http.ResponseWriter, r *http.Request) {
	var raw struct {
		URL, Branch, Token, Tag, Dockerfile, Root string
		BuildArgs                                 map[string]string
		Registries                                []reg.Auth
	}
	if !readJSON(w, r, &raw) {
		return
	}
	req := buildReq{Tag: raw.Tag, Dockerfile: raw.Dockerfile, Root: raw.Root, BuildArgs: raw.BuildArgs, Auths: raw.Registries}
	if err := req.check(); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if err := build.ValidateGitURL(raw.URL); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if !acquire(w) {
		return
	}
	defer release()
	tmp, err := os.MkdirTemp("", "panel-git-")
	if err != nil {
		fail(w, err)
		return
	}
	defer os.RemoveAll(tmp)
	out := stream(w)
	fmt.Fprintln(out, "Cloning repository…")
	commit, err := build.Clone(r.Context(), raw.URL, raw.Branch, raw.Token, filepath.Join(tmp, "src"), out)
	if err != nil {
		result(out, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if commit.SHA != "" {
		fmt.Fprintf(out, "Building commit %s %s\n", commit.SHA[:8], commit.Subject)
	}
	s.buildDir(r.Context(), out, filepath.Join(tmp, "src"), req, map[string]any{"commit": commit.SHA, "commitSubject": commit.Subject})
}

// extra is added to the final result (for a Git build: which commit was built).
func (s *srv) buildDir(ctx context.Context, out io.Writer, dir string, req buildReq, extra map[string]any) {
	// a failed build still says which commit it was a build of
	failed := func(err error) {
		res := map[string]any{"ok": false, "error": err.Error()}
		for k, v := range extra {
			res[k] = v
		}
		result(out, res)
	}
	if req.Root == "" {
		// archives often wrap everything in one folder; git checkouts are already rooted
		if r, err := build.ContextRoot(dir, ""); err == nil {
			dir = r
		}
	} else {
		r, err := build.ContextRoot(dir, req.Root)
		if err != nil {
			failed(err)
			return
		}
		dir = r
	}
	plan, err := build.Detect(dir, req.Dockerfile)
	if err != nil {
		failed(err)
		return
	}
	dockerfile := req.Dockerfile
	if plan.Kind == "dockerfile" {
		fmt.Fprintln(out, "Using the project's Dockerfile")
	} else {
		fmt.Fprintf(out, "Detected %s project; generating a Dockerfile\n", plan.Kind)
		if err := os.WriteFile(filepath.Join(dir, dockerfileG), []byte(plan.Dockerfile), 0o644); err != nil {
			failed(err)
			return
		}
		dockerfile = dockerfileG
	}
	tarCtx := build.TarDir(dir)
	defer tarCtx.Close()
	if err := s.dep.Build(ctx, tarCtx, docker.BuildOpts{Tag: req.Tag, Dockerfile: dockerfile, BuildArgs: req.BuildArgs, Auths: req.Auths}, out); err != nil {
		failed(err)
		return
	}
	res := map[string]any{"ok": true, "image": req.Tag, "detected": plan.Kind, "port": plan.Port}
	for k, v := range extra {
		res[k] = v
	}
	result(out, res)
}

func (s *srv) run(w http.ResponseWriter, r *http.Request) {
	var spec docker.RunSpec
	if !readJSON(w, r, &spec) {
		return
	}
	if err := spec.Validate(); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	d, err := s.dep.Run(r.Context(), spec)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 201, d)
}

func (s *srv) remove(w http.ResponseWriter, r *http.Request) {
	id, ok := s.id(w, r)
	if !ok {
		return
	}
	if err := s.dep.Remove(r.Context(), id); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(204)
}

func (s *srv) checkRegistry(w http.ResponseWriter, r *http.Request) {
	var a reg.Auth
	if !readJSON(w, r, &a) {
		return
	}
	if err := a.Validate(); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if err := s.dep.CheckRegistry(r.Context(), a); err != nil {
		// the registry's own message ("unauthorized: incorrect username or password") is safe and useful
		writeErr(w, 400, "registry login failed: "+err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
