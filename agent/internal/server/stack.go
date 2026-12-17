package server

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/panel/agent/internal/stack"
	"github.com/panel/agent/internal/validate"
)

func (s *srv) stackRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/stacks/validate", s.stackGuard(s.stackValidate))
	mux.HandleFunc("POST /v1/stacks/{name}/up", s.stackGuard(s.stackUp))
	mux.HandleFunc("GET /v1/stacks/{name}", s.stackGuard(s.stackStatus))
	mux.HandleFunc("GET /v1/stacks/{name}/logs", s.stackGuard(s.stackLogs))
	mux.HandleFunc("POST /v1/stacks/{name}/{action}", s.stackGuard(s.stackAction))
	mux.HandleFunc("DELETE /v1/stacks/{name}", s.stackGuard(s.stackDown))
}

func (s *srv) stackGuard(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.st == nil {
			writeErr(w, 501, "compose stacks are not enabled on this agent")
			return
		}
		h(w, r)
	}
}

// stackName only accepts panel-owned projects, so the agent can never touch other compose projects.
func stackName(w http.ResponseWriter, name string) bool {
	if !stack.NameRe.MatchString(name) {
		writeErr(w, 400, "invalid stack name (must look like panel-<name>)")
		return false
	}
	return true
}

func checkSpec(sp *stack.Spec) error {
	if len(sp.Compose) == 0 || len(sp.Compose) > 256<<10 {
		return errors.New("compose file must be between 1 byte and 256 KB")
	}
	if len(sp.Env) > 500 {
		return errors.New("too many environment variables")
	}
	for k := range sp.Env {
		if err := validate.EnvKey(k); err != nil {
			return err
		}
	}
	if len(sp.Registries) > 20 {
		return errors.New("too many registries")
	}
	for _, g := range sp.Registries {
		if err := g.Validate(); err != nil {
			return err
		}
	}
	return nil
}

func (s *srv) stackValidate(w http.ResponseWriter, r *http.Request) {
	var sp stack.Spec
	if !readJSON(w, r, &sp) || !stackName(w, sp.Name) {
		return
	}
	if err := checkSpec(&sp); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	cfg, errs, err := s.st.Validate(r.Context(), sp)
	if err != nil {
		fail(w, err)
		return
	}
	if errs == nil {
		errs = []string{}
	}
	res := map[string]any{"ok": len(errs) == 0, "errors": errs, "services": []stack.ServiceInfo{}}
	if cfg != nil && len(errs) == 0 {
		res["services"] = stack.Summarize(cfg)
	}
	writeJSON(w, 200, res)
}

func (s *srv) stackUp(w http.ResponseWriter, r *http.Request) {
	var sp stack.Spec
	if !readJSON(w, r, &sp) || !stackName(w, r.PathValue("name")) {
		return
	}
	sp.Name = r.PathValue("name")
	if err := checkSpec(&sp); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if !acquire(w) {
		return
	}
	defer release()
	out := stream(w)
	if err := s.st.Up(r.Context(), sp, out); err != nil {
		result(out, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	result(out, map[string]any{"ok": true})
}

func (s *srv) stackStatus(w http.ResponseWriter, r *http.Request) {
	if !stackName(w, r.PathValue("name")) {
		return
	}
	st, err := s.st.Status(r.Context(), r.PathValue("name"))
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, st)
}

func (s *srv) stackAction(w http.ResponseWriter, r *http.Request) {
	if !stackName(w, r.PathValue("name")) {
		return
	}
	a := r.PathValue("action")
	if a != "start" && a != "stop" && a != "restart" {
		writeErr(w, 404, "unknown action")
		return
	}
	if err := s.st.Action(r.Context(), r.PathValue("name"), a); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(204)
}

func (s *srv) stackDown(w http.ResponseWriter, r *http.Request) {
	if !stackName(w, r.PathValue("name")) {
		return
	}
	if err := s.st.Down(r.Context(), r.PathValue("name"), r.URL.Query().Get("volumes") == "true"); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(204)
}

func (s *srv) stackLogs(w http.ResponseWriter, r *http.Request) {
	if !stackName(w, r.PathValue("name")) {
		return
	}
	if _, err := url.ParseQuery(r.URL.RawQuery); err != nil {
		writeErr(w, 400, "malformed query string")
		return
	}
	tail := 200
	if q := r.URL.Query().Get("tail"); q != "" {
		n, err := strconv.Atoi(q)
		if err != nil || n < 0 || n > maxTail {
			writeErr(w, 400, "tail must be an integer between 0 and "+strconv.Itoa(maxTail))
			return
		}
		tail = n
	}
	svc := r.URL.Query().Get("service")
	if svc != "" && !stack.ServiceRe.MatchString(svc) {
		writeErr(w, 400, "invalid service name")
		return
	}
	out, err := s.st.Logs(r.Context(), r.PathValue("name"), svc, tail)
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	fmt.Fprint(w, strings.TrimRight(out, "\n")+"\n")
}
