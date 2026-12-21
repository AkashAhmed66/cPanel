package server

import (
	"fmt"
	"net/http"
	"os"

	"github.com/panel/agent/internal/build"
	"github.com/panel/agent/internal/docker"
	reg "github.com/panel/agent/internal/registry"
)

const maxCISteps = 4

var ciSem = make(chan struct{}, maxCISteps)

func (s *srv) ciRoutes(mux *http.ServeMux) {
	g := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if s.ci == nil {
				writeErr(w, 501, "CI is not enabled on this agent")
				return
			}
			h(w, r)
		}
	}
	mux.HandleFunc("POST /v1/ci/steps", g(s.ciStep))
	mux.HandleFunc("POST /v1/ci/builds", g(s.ciBuild))
	mux.HandleFunc("POST /v1/ci/runs/{run}/cancel", g(s.ciCancel))
	mux.HandleFunc("DELETE /v1/ci/runs/{run}", g(s.ciRemove))
	mux.HandleFunc("DELETE /v1/ci/caches/{prefix}/{name}", g(s.ciCacheRemove))
}

func (s *srv) ciStep(w http.ResponseWriter, r *http.Request) {
	var spec docker.CIStepSpec
	if !readJSON(w, r, &spec) {
		return
	}
	if err := spec.Validate(); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	select {
	case ciSem <- struct{}{}:
		defer func() { <-ciSem }()
	default:
		writeErr(w, 429, "too many pipeline steps are running; try again shortly")
		return
	}
	out := stream(w)
	res, err := s.ci.RunCIStep(r.Context(), spec, out)
	if err != nil {
		result(out, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	result(out, map[string]any{"ok": true, "exitCode": res.ExitCode, "timedOut": res.TimedOut, "canceled": res.Canceled, "truncated": res.Truncated})
}

// ciBuild turns a run's workspace (or a sub-directory) into an image with the same build pipeline as uploads and git.
func (s *srv) ciBuild(w http.ResponseWriter, r *http.Request) {
	var raw struct {
		Run, Context, Dockerfile, Tag string
		BuildArgs                     map[string]string
		Registries                    []reg.Auth
	}
	if !readJSON(w, r, &raw) {
		return
	}
	req := buildReq{Tag: raw.Tag, Dockerfile: raw.Dockerfile, BuildArgs: raw.BuildArgs, Auths: raw.Registries}
	if err := req.check(); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if !docker.ValidCIRun(raw.Run) {
		writeErr(w, 400, "invalid run id")
		return
	}
	if !acquire(w) {
		return
	}
	defer release()
	tmp, err := os.MkdirTemp("", "panel-ci-build-")
	if err != nil {
		fail(w, err)
		return
	}
	defer os.RemoveAll(tmp)
	out := stream(w)
	fmt.Fprintln(out, "Collecting the workspace...")
	tr, cleanup, err := s.ci.CIWorkspaceTar(r.Context(), raw.Run, raw.Context)
	if err != nil {
		result(out, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	defer cleanup()
	defer tr.Close()
	if err := build.Extract(tr, tmp, build.DefaultLimits); err != nil {
		result(out, map[string]any{"ok": false, "error": "could not read the workspace: " + err.Error()})
		return
	}
	// the workspace is already rooted at the chosen directory, so no extra root is applied
	req.Root = ""
	s.buildDir(r.Context(), out, tmp, req, nil)
}

func (s *srv) ciCancel(w http.ResponseWriter, r *http.Request) {
	if err := s.ci.CICancel(r.Context(), r.PathValue("run")); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.WriteHeader(204)
}

func (s *srv) ciRemove(w http.ResponseWriter, r *http.Request) {
	if err := s.ci.CIRemove(r.Context(), r.PathValue("run")); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.WriteHeader(204)
}

func (s *srv) ciCacheRemove(w http.ResponseWriter, r *http.Request) {
	if err := s.ci.CIRemoveCache(r.Context(), r.PathValue("prefix"), r.PathValue("name")); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.WriteHeader(204)
}
