// Package validate holds input validators applied before anything reaches the Docker Engine.
package validate

import (
	"errors"
	"regexp"
	"strings"
)

var containerRef = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)

// ContainerRef accepts a Docker container name or id and rejects anything else.
func ContainerRef(s string) error {
	if !containerRef.MatchString(s) {
		return errors.New("invalid container reference")
	}
	return nil
}

var (
	imageRef = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.:/@-]{0,254}$`)
	envKey   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.]{0,127}$`) // dots allowed: Elasticsearch/OpenSearch take dotted settings
	volName  = regexp.MustCompile(`^panel-[a-z0-9][a-z0-9_.-]{0,100}$`)
	mountDst = regexp.MustCompile(`^/[A-Za-z0-9_./-]{0,200}$`)
)

// ImageRef accepts registry/repo:tag or @digest references.
func ImageRef(s string) error {
	if !imageRef.MatchString(s) || containsDotDot(s) {
		return errors.New("invalid image reference")
	}
	return nil
}
func EnvKey(s string) error {
	if !envKey.MatchString(s) {
		return errors.New("invalid environment variable name " + s)
	}
	return nil
}

// VolumeName only allows panel-managed named volumes (no host bind mounts, ever).
func VolumeName(s string) error {
	if !volName.MatchString(s) {
		return errors.New("volume names must start with 'panel-' (lowercase letters, digits, . _ -)")
	}
	return nil
}
func MountTarget(s string) error {
	if !mountDst.MatchString(s) || containsDotDot(s) || s == "/" {
		return errors.New("invalid mount path")
	}
	return nil
}
func containsDotDot(s string) bool {
	for i := 0; i+1 < len(s); i++ {
		if s[i] == '.' && s[i+1] == '.' {
			return true
		}
	}
	return false
}

var gitRef = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$`)

// GitRef accepts a branch or tag name for the updater: no leading dash (an option), no "..", no spaces or shell characters.
func GitRef(s string) error {
	if !gitRef.MatchString(s) || containsDotDot(s) || strings.HasSuffix(s, "/") || strings.HasSuffix(s, ".lock") {
		return errors.New("invalid branch or tag name")
	}
	return nil
}
