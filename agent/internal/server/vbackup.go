package server

import (
	"io"
	"net/http"

	"github.com/panel/agent/internal/docker"
)

const maxBackupFile = 50 << 30

func (s *srv) vbackupRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/vbackup/{vol}", func(w http.ResponseWriter, r *http.Request) {
		if s.vb == nil {
			writeErr(w, 501, "volume backups are not enabled on this agent")
			return
		}
		v, ok := s.vol(w, r)
		if !ok {
			return
		}
		rc, done, err := s.vb.BackupVolumeArchive(r.Context(), v)
		if err != nil {
			adminFail(w, err)
			return
		}
		defer done()
		defer rc.Close()
		w.Header().Set("Content-Type", "application/x-tar")
		_, _ = io.Copy(w, rc)
	})
	mux.HandleFunc("PUT /v1/vbackup/{vol}", func(w http.ResponseWriter, r *http.Request) {
		if s.vb == nil {
			writeErr(w, 501, "volume backups are not enabled on this agent")
			return
		}
		v, ok := s.vol(w, r)
		if !ok {
			return
		}
		if err := s.vb.BackupVolumeRestore(r.Context(), v, http.MaxBytesReader(w, r.Body, maxBackupFile), r.URL.Query().Get("wipe") == "true"); err != nil {
			adminFail(w, err)
			return
		}
		w.WriteHeader(204)
	})
	// a database backup file (made earlier, kept off-host) is put back so the engine's restore can read it
	mux.HandleFunc("PUT /v1/backups/{file}", func(w http.ResponseWriter, r *http.Request) {
		if s.db == nil {
			writeErr(w, 501, "database operations are not enabled on this agent")
			return
		}
		if err := s.db.Put(r.PathValue("file"), http.MaxBytesReader(w, r.Body, maxBackupFile)); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		w.WriteHeader(204)
	})
}

var _ = docker.BackupKind
