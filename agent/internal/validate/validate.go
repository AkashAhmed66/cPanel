// Package validate holds input validators applied before anything reaches the Docker Engine.
package validate

import (
	"errors"
	"regexp"
)

var containerRef = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)

// ContainerRef accepts a Docker container name or id and rejects anything else.
func ContainerRef(s string) error {
	if !containerRef.MatchString(s) {
		return errors.New("invalid container reference")
	}
	return nil
}
