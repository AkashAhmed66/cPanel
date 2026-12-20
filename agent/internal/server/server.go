// Package server is the agent's authenticated, allowlisted HTTP API.
package server

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strconv"

	"github.com/panel/agent/internal/dbops"
	"github.com/panel/agent/internal/docker"
	"github.com/panel/agent/internal/edge"
	"github.com/panel/agent/internal/metrics"
	"github.com/panel/agent/internal/stack"
	"github.com/panel/agent/internal/validate"
)

type Config struct {
	Token  string
	Stacks stack.Runner   // nil disables compose stack endpoints
	Edge   *edge.Manager  // nil disables nginx/certificate endpoints
	DB     *dbops.Service // nil disables database endpoints
}

type Metrics interface {
	Collect(ctx context.Context) (*metrics.Snapshot, error)
}

const maxTail = 5000

// Docker is everything the HTTP layer may ask of the engine.
type Docker interface {
	docker.API
	docker.Deployer
}

type srv struct {
	d      docker.API
	dep    docker.Deployer
	m      Metrics
	st     stack.Runner
	edge   *edge.Manager
	db     *dbops.Service
	ci     docker.CI // nil when the engine does not support it (tests)
	admin  docker.Admin
	files  docker.Files
	execer docker.Execer
	vb     docker.VolumeBackups
	up     docker.Updater
}

func New(cfg Config, d Docker, m Metrics) http.Handler {
	s := &srv{d: d, dep: d, m: m, st: cfg.Stacks, edge: cfg.Edge, db: cfg.DB}
	if c, ok := any(d).(docker.CI); ok {
		s.ci = c
	}
	if c, ok := any(d).(docker.Admin); ok {
		s.admin = c
	}
	if c, ok := any(d).(docker.Files); ok {
		s.files = c
	}
	if c, ok := any(d).(docker.Execer); ok {
		s.execer = c
	}
	if c, ok := any(d).(docker.VolumeBackups); ok {
		s.vb = c
	}
	if c, ok := any(d).(docker.Updater); ok {
		s.up = c
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/health", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]string{"status": "ok"}) })
	mux.HandleFunc("GET /v1/metrics", s.metrics)
	mux.HandleFunc("GET /v1/containers", s.list)
	mux.HandleFunc("GET /v1/containers/{id}", s.inspect)
	mux.HandleFunc("GET /v1/containers/{id}/logs", s.logs)
	mux.HandleFunc("GET /v1/containers/{id}/stats", s.stats)
	mux.HandleFunc("POST /v1/containers/{id}/{action}", s.action)
	mux.HandleFunc("POST /v1/containers", s.run)
	mux.HandleFunc("DELETE /v1/containers/{id}", s.remove)
	mux.HandleFunc("POST /v1/images/pull", s.pull)
	mux.HandleFunc("POST /v1/builds/archive", s.buildArchive)
	mux.HandleFunc("POST /v1/builds/git", s.buildGit)
	mux.HandleFunc("POST /v1/registries/check", s.checkRegistry)
	s.stackRoutes(mux)
	s.edgeRoutes(mux)
	s.dbRoutes(mux)
	s.ciRoutes(mux)
	s.adminRoutes(mux)
	s.vbackupRoutes(mux)
	s.updaterRoutes(mux)
	return auth(cfg.Token, mux)
}

func auth(token string, next http.Handler) http.Handler {
	want := []byte("Bearer " + token)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got := []byte(r.Header.Get("Authorization"))
		if token == "" || subtle.ConstantTimeCompare(got, want) != 1 {
			writeErr(w, 401, "unauthorized")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}
func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

// fail maps backend errors; internal details are logged, never returned.
func fail(w http.ResponseWriter, err error) {
	if errors.Is(err, docker.ErrNotFound) {
		writeErr(w, 404, "not found")
		return
	}
	if errors.Is(err, docker.ErrNotManaged) {
		writeErr(w, 403, "container is not managed by the panel")
		return
	}
	log.Printf("backend error: %v", err)
	writeErr(w, 502, "backend error")
}

func (s *srv) id(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := r.PathValue("id")
	if err := validate.ContainerRef(id); err != nil {
		writeErr(w, 400, err.Error())
		return "", false
	}
	return id, true
}

func (s *srv) metrics(w http.ResponseWriter, r *http.Request) {
	snap, err := s.m.Collect(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, snap)
}
func (s *srv) list(w http.ResponseWriter, r *http.Request) {
	cs, err := s.d.List(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, cs)
}
func (s *srv) inspect(w http.ResponseWriter, r *http.Request) {
	id, ok := s.id(w, r)
	if !ok {
		return
	}
	d, err := s.d.Inspect(r.Context(), id)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, d)
}
func (s *srv) stats(w http.ResponseWriter, r *http.Request) {
	id, ok := s.id(w, r)
	if !ok {
		return
	}
	st, err := s.d.Stats(r.Context(), id)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, st)
}
func (s *srv) action(w http.ResponseWriter, r *http.Request) {
	id, ok := s.id(w, r)
	if !ok {
		return
	}
	a := r.PathValue("action")
	if a != "start" && a != "stop" && a != "restart" {
		writeErr(w, 404, "unknown action")
		return
	}
	if err := s.d.Action(r.Context(), id, a); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(204)
}
func (s *srv) logs(w http.ResponseWriter, r *http.Request) {
	id, ok := s.id(w, r)
	if !ok {
		return
	}
	tail := 100
	if q := r.URL.Query().Get("tail"); q != "" {
		n, err := strconv.Atoi(q)
		if err != nil || n < 0 || n > maxTail {
			writeErr(w, 400, "tail must be an integer between 0 and "+strconv.Itoa(maxTail))
			return
		}
		tail = n
	}
	rc, err := s.d.Logs(r.Context(), id, tail)
	if err != nil {
		fail(w, err)
		return
	}
	defer rc.Close()
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = io.Copy(w, rc)
}

// id2 validates a container reference passed in a JSON body (path-based ones use s.id).
func (s *srv) id2(w http.ResponseWriter, id string) error {
	if err := validate.ContainerRef(id); err != nil {
		writeErr(w, 400, err.Error())
		return err
	}
	return nil
}
