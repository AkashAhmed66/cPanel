package server

import (
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/panel/agent/internal/dbops"
	"github.com/panel/agent/internal/docker"
)

func (s *srv) dbRoutes(mux *http.ServeMux) {
	g := s.dbGuard
	mux.HandleFunc("POST /v1/db/{id}/op", g(s.dbOp))
	mux.HandleFunc("POST /v1/db/{id}/backup", g(s.dbBackup))
	mux.HandleFunc("POST /v1/db/{id}/restore", g(s.dbRestore))
	mux.HandleFunc("GET /v1/backups/{file}", g(s.backupDownload))
	mux.HandleFunc("DELETE /v1/backups/{file}", g(s.backupDelete))
	mux.HandleFunc("DELETE /v1/volumes/{name}", s.volumeRemove)
	mux.HandleFunc("DELETE /v1/networks/{name}", s.networkRemove)
}

func (s *srv) dbGuard(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.db == nil {
			writeErr(w, 501, "database operations are not enabled on this agent")
			return
		}
		h(w, r)
	}
}

// dbFail maps operation errors: bad input and engine messages are the caller's business (400), a refused target is 403.
func dbFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, docker.ErrNotManaged):
		writeErr(w, 403, "not a panel-managed database")
	case errors.Is(err, docker.ErrNotFound):
		writeErr(w, 404, "not found")
	case errors.Is(err, dbops.ErrUnsupported):
		writeErr(w, 422, err.Error())
	default:
		writeErr(w, 400, err.Error())
	}
}

func (s *srv) dbOp(w http.ResponseWriter, r *http.Request) {
	id, ok := s.id(w, r)
	if !ok {
		return
	}
	var in struct {
		Op   string
		Args dbops.Args
	}
	if !readJSON(w, r, &in) {
		return
	}
	res, err := s.db.Op(r.Context(), id, in.Op, in.Args)
	if err != nil {
		dbFail(w, err)
		return
	}
	writeJSON(w, 200, res)
}

func (s *srv) dbBackup(w http.ResponseWriter, r *http.Request) {
	id, ok := s.id(w, r)
	if !ok {
		return
	}
	b, err := s.db.Backup(r.Context(), id)
	if err != nil {
		dbFail(w, err)
		return
	}
	writeJSON(w, 200, b)
}

func (s *srv) dbRestore(w http.ResponseWriter, r *http.Request) {
	id, ok := s.id(w, r)
	if !ok {
		return
	}
	var in struct{ File string }
	if !readJSON(w, r, &in) {
		return
	}
	if err := s.db.Restore(r.Context(), id, in.File); err != nil {
		dbFail(w, err)
		return
	}
	w.WriteHeader(204)
}

func (s *srv) backupDownload(w http.ResponseWriter, r *http.Request) {
	f, size, err := s.db.Open(r.PathValue("file"))
	if err != nil {
		writeErr(w, 404, "backup not found")
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	_, _ = io.Copy(w, f)
}

func (s *srv) backupDelete(w http.ResponseWriter, r *http.Request) {
	if err := s.db.Delete(r.PathValue("file")); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.WriteHeader(204)
}

func (s *srv) volumeRemove(w http.ResponseWriter, r *http.Request) {
	if err := s.dep.RemoveVolume(r.Context(), r.PathValue("name")); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.WriteHeader(204)
}

func (s *srv) networkRemove(w http.ResponseWriter, r *http.Request) {
	if err := s.dep.RemoveNetwork(r.Context(), r.PathValue("name")); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.WriteHeader(204)
}
