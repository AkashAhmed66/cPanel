package main

import (
	"log"
	"net/http"
	"os"
	"time"

	"github.com/panel/agent/internal/docker"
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
	s := &http.Server{Addr: addr, Handler: server.New(server.Config{Token: token, Stacks: &stack.ExecRunner{}}, eng, metrics.NewCollector()), ReadHeaderTimeout: 10 * time.Second}
	log.Printf("agent listening on %s", addr)
	log.Fatal(s.ListenAndServe())
}
