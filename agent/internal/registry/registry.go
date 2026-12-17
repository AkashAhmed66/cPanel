// Package registry holds credentials for private image registries as they travel to the Docker engine.
package registry

import (
	"errors"
	"regexp"
	"strings"
)

type Auth struct {
	Server   string `json:"server"`
	Username string `json:"username"`
	Password string `json:"password"`
}

var serverRe = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?(:[0-9]{1,5})?$`)

func (a Auth) Validate() error {
	if !serverRe.MatchString(a.Server) {
		return errors.New("invalid registry server")
	}
	if a.Username == "" || a.Password == "" {
		return errors.New("username and password are required")
	}
	return nil
}

// Address is the key the Docker engine expects: Docker Hub has a legacy URL, others use the host.
func (a Auth) Address() string {
	s := strings.ToLower(a.Server)
	if s == "docker.io" || s == "index.docker.io" || s == "registry-1.docker.io" {
		return "https://index.docker.io/v1/"
	}
	return s
}
