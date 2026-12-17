package main

import (
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/panel/agent/internal/dbops"
	"github.com/panel/agent/internal/docker"
	"github.com/panel/agent/internal/edge"
	"github.com/panel/agent/internal/metrics"
	"github.com/panel/agent/internal/server"
	"github.com/panel/agent/internal/stack"
)

func main() {
	token := os.Getenv("AGENT_TOKEN")
	if len(token) < 16 {
		log.Fatal("AGENT_TOKEN must be set (>= 16 chars)")
	}
	addr := os.Getenv("AGENT_ADDR")
	if addr == "" {
		addr = "127.0.0.1:7788" // never bind publicly by default
	}
	eng, err := docker.NewEngine()
	if err != nil {
		log.Fatalf("docker: %v", err)
	}
	mgr := &edge.Manager{
		SitesDir: env("NGINX_SITES_DIR", "/etc/panel-nginx/sites"), CertsDir: env("NGINX_CERTS_DIR", "/etc/panel-nginx/certs"),
		WebrootDir: env("ACME_WEBROOT", "/var/www/acme"), LogDir: env("NGINX_LOG_DIR", "/var/log/nginx"), Nginx: &docker.NginxCtl{E: eng},
		Pdns: &edge.PdnsConfig{URL: os.Getenv("PDNS_API_URL"), Key: os.Getenv("PDNS_API_KEY"), Resolvers: splitList(os.Getenv("ACME_DNS_RESOLVERS"))},
	}
	s := &http.Server{Addr: addr, Handler: server.New(server.Config{Token: token, Stacks: &stack.ExecRunner{}, Edge: mgr, DB: &dbops.Service{Host: eng, BackupDir: env("BACKUP_DIR", "/var/lib/panel/backups"), BackupsVolume: env("BACKUPS_VOLUME", "panel-backups")}}, eng, metrics.NewCollector()), ReadHeaderTimeout: 10 * time.Second}
	log.Printf("agent listening on %s", addr)
	log.Fatal(s.ListenAndServe())
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func splitList(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
