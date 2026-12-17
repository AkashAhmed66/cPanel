package server

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"

	"github.com/panel/agent/internal/docker"
	"github.com/panel/agent/internal/edge"
)

func (s *srv) edgeRoutes(mux *http.ServeMux) {
	g := s.edgeGuard
	mux.HandleFunc("PUT /v1/nginx/sites", g(s.nginxApply))
	mux.HandleFunc("GET /v1/nginx/sites", g(s.nginxSites))
	mux.HandleFunc("GET /v1/nginx/logs", g(s.nginxLogs))
	mux.HandleFunc("PUT /v1/certs/{domain}", g(s.certPut))
	mux.HandleFunc("DELETE /v1/certs/{domain}", g(s.certDelete))
	mux.HandleFunc("POST /v1/certs/selfsigned", g(s.certSelfSigned))
	mux.HandleFunc("POST /v1/acme/issue", g(s.acmeIssue))
	mux.HandleFunc("POST /v1/acme/revoke", g(s.acmeRevoke))
	mux.HandleFunc("POST /v1/networks/attach", s.networkAttach)
}

func (s *srv) edgeGuard(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.edge == nil {
			writeErr(w, 501, "the edge (nginx/certificates) is not enabled on this agent")
			return
		}
		h(w, r)
	}
}

func (s *srv) nginxApply(w http.ResponseWriter, r *http.Request) {
	var in struct{ Sites map[string]string }
	if !readJSON(w, r, &in) {
		return
	}
	out, err := s.edge.ApplySites(r.Context(), in.Sites)
	var ic *edge.ErrInvalidConfig
	switch {
	case errors.As(err, &ic):
		// 422 with nginx's own diagnostics so the panel can show what is wrong; the previous config is still live
		writeJSON(w, 422, map[string]any{"error": "nginx rejected the configuration", "output": ic.Output})
	case err != nil:
		writeErr(w, 400, err.Error())
	default:
		writeJSON(w, 200, map[string]any{"ok": true, "output": out})
	}
}

func (s *srv) nginxSites(w http.ResponseWriter, r *http.Request) {
	m, err := s.edge.Sites()
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"sites": m})
}

func (s *srv) nginxLogs(w http.ResponseWriter, r *http.Request) {
	if _, err := url.ParseQuery(r.URL.RawQuery); err != nil {
		writeErr(w, 400, "malformed query string")
		return
	}
	n := 200
	if q := r.URL.Query().Get("tail"); q != "" {
		v, err := strconv.Atoi(q)
		if err != nil || v < 0 || v > 2000 {
			writeErr(w, 400, "tail must be an integer between 0 and 2000")
			return
		}
		n = v
	}
	out, err := s.edge.TailLog(r.URL.Query().Get("kind"), r.URL.Query().Get("domain"), n)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	_, _ = w.Write([]byte(out))
}

func (s *srv) certPut(w http.ResponseWriter, r *http.Request) {
	var in struct{ Fullchain, Privkey string }
	if !readJSON(w, r, &in) {
		return
	}
	if err := s.edge.WriteCert(r.PathValue("domain"), in.Fullchain, in.Privkey); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.WriteHeader(204)
}

func (s *srv) certDelete(w http.ResponseWriter, r *http.Request) {
	if err := s.edge.RemoveCert(r.PathValue("domain")); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.WriteHeader(204)
}

func (s *srv) certSelfSigned(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Domains []string
		Days    int
	}
	if !readJSON(w, r, &in) {
		return
	}
	c, err := edge.MakeSelfSigned(in.Domains, in.Days)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, c)
}

func (s *srv) acmeIssue(w http.ResponseWriter, r *http.Request) {
	var in edge.IssueRequest
	if !readJSON(w, r, &in) {
		return
	}
	res, err := s.edge.Issue(in)
	if err != nil {
		// CA messages ("rate limited", "could not validate") are what the operator needs to see
		writeErr(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, res)
}

func (s *srv) acmeRevoke(w http.ResponseWriter, r *http.Request) {
	var in edge.RevokeRequest
	if !readJSON(w, r, &in) {
		return
	}
	if err := s.edge.Revoke(in); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	w.WriteHeader(204)
}

func (s *srv) networkAttach(w http.ResponseWriter, r *http.Request) {
	var in struct{ Container, Network, Alias string }
	if !readJSON(w, r, &in) {
		return
	}
	if !docker.ValidNetwork(in.Network) || !docker.ValidAlias(in.Alias) {
		writeErr(w, 400, "invalid network or alias")
		return
	}
	if err := s.id2(w, in.Container); err != nil {
		return
	}
	if err := s.dep.AttachNetwork(r.Context(), in.Container, in.Network, in.Alias); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(204)
}
