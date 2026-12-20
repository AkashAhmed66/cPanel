package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"

	"github.com/panel/agent/internal/docker"
	"github.com/panel/agent/internal/validate"
)

var actorRe = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

func (s *srv) updaterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/updater", func(w http.ResponseWriter, r *http.Request) {
		if s.up == nil {
			writeErr(w, 501, "updates are not enabled on this agent")
			return
		}
		var req docker.UpdaterRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
			writeErr(w, 400, "invalid request")
			return
		}
		if req.Ref != "" {
			if err := validate.GitRef(req.Ref); err != nil {
				writeErr(w, 400, err.Error())
				return
			}
		}
		if !actorRe.MatchString(req.Actor) {
			writeErr(w, 400, "invalid actor")
			return
		}
		if req.Action != "apply" && req.Action != "check" && req.Action != "rollback" {
			writeErr(w, 400, "action must be check, apply or rollback")
			return
		}
		if req.RestoreDB && req.Action != "rollback" {
			writeErr(w, 400, "restoreDb only applies to a rollback")
			return
		}
		switch err := s.up.StartUpdater(r.Context(), req); {
		case err == nil:
			writeJSON(w, 202, map[string]string{"status": "started"})
		case errors.Is(err, docker.ErrUpdaterBusy):
			writeErr(w, 409, err.Error())
		case errors.Is(err, docker.ErrUpdaterUnavailable):
			writeErr(w, 501, err.Error())
		default:
			writeErr(w, 400, err.Error())
		}
	})
	mux.HandleFunc("GET /v1/updater", func(w http.ResponseWriter, r *http.Request) {
		if s.up == nil {
			writeErr(w, 501, "updates are not enabled on this agent")
			return
		}
		tail := 400
		if v, err := strconv.Atoi(r.URL.Query().Get("tail")); err == nil && v > 0 && v <= maxTail {
			tail = v
		}
		st, err := s.up.UpdaterStatus(r.Context(), tail)
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, st)
	})
}
