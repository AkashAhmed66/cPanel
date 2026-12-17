// Package stack runs docker compose projects on behalf of the panel, behind a strict policy.
// User compose files are normalised by `docker compose config` first, then every service is checked
// against the policy below; nothing that could reach the host (bind mounts, privileged mode, host
// namespaces, external volumes/networks) is accepted.
package stack

import (
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

var NameRe = regexp.MustCompile(`^panel-[a-z0-9][a-z0-9-]{0,40}$`)

// AppsNetwork must match docker.AppsNetwork (kept here to avoid an import cycle).
const AppsNetwork = "panel-apps"

var aliasRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)
var ServiceRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$`)

const MaxServices = 20

// keys that are refused outright when present with a non-empty value
var forbidden = map[string]string{
	"build":               "build contexts are not supported for compose deployments yet; use prebuilt images",
	"privileged":          "privileged containers are not allowed",
	"cap_add":             "adding Linux capabilities is not allowed",
	"devices":             "host devices are not allowed",
	"device_cgroup_rules": "device cgroup rules are not allowed",
	"pid":                 "sharing the host PID namespace is not allowed",
	"ipc":                 "sharing IPC namespaces is not allowed",
	"uts":                 "sharing the UTS namespace is not allowed",
	"userns_mode":         "user namespace overrides are not allowed",
	"security_opt":        "security_opt overrides are not allowed",
	"sysctls":             "sysctls are not allowed",
	"cgroup_parent":       "cgroup_parent is not allowed",
	"cgroup":              "cgroup mode is not allowed",
	"network_mode":        "network_mode is not allowed; services join the project network",
	"container_name":      "container_name is not allowed; names are generated per project",
	"volumes_from":        "volumes_from is not allowed",
	"external_links":      "external_links are not allowed",
	"extends":             "extends is not allowed",
	"runtime":             "custom runtimes are not allowed",
	"secrets":             "secrets are not supported; use environment variables",
	"configs":             "configs are not supported; use environment variables",
}

func empty(v any) bool {
	switch t := v.(type) {
	case nil:
		return true
	case bool:
		return !t
	case string:
		return t == ""
	case []any:
		return len(t) == 0
	case map[string]any:
		return len(t) == 0
	}
	return false
}

// Validate returns every policy violation found in a normalised compose config.
func Validate(cfg map[string]any, project string) []string {
	var errs []string
	add := func(f string, a ...any) { errs = append(errs, fmt.Sprintf(f, a...)) }
	prefix := project + "_"

	for _, k := range []string{"secrets", "configs"} {
		if m, ok := cfg[k].(map[string]any); ok && len(m) > 0 {
			add("top-level %s are not supported; use environment variables", k)
		}
	}
	for _, kind := range []string{"volumes", "networks"} {
		m, _ := cfg[kind].(map[string]any)
		for name, v := range m {
			d, _ := v.(map[string]any)
			if ext, _ := d["external"].(bool); ext {
				add("%s %q is external; only project-scoped %s are allowed", kind[:len(kind)-1], name, kind)
			}
			if n, _ := d["name"].(string); n != "" && !strings.HasPrefix(n, prefix) {
				add("%s %q must not override its name (it would point outside this project)", kind[:len(kind)-1], name)
			}
			if kind == "volumes" {
				if do, _ := d["driver_opts"].(map[string]any); len(do) > 0 {
					add("volume %q: driver_opts are not allowed (they can mount host paths)", name)
				}
				if dr, _ := d["driver"].(string); dr != "" && dr != "local" {
					add("volume %q: only the local driver is allowed", name)
				}
			}
		}
	}

	svcs, _ := cfg["services"].(map[string]any)
	if len(svcs) == 0 {
		add("the compose file defines no services")
	}
	if len(svcs) > MaxServices {
		add("too many services (max %d)", MaxServices)
	}
	names := make([]string, 0, len(svcs))
	for n := range svcs {
		names = append(names, n)
	}
	sort.Strings(names)
	topVols, _ := cfg["volumes"].(map[string]any)

	for _, n := range names {
		s, _ := svcs[n].(map[string]any)
		if !ServiceRe.MatchString(n) {
			add("service name %q is invalid", n)
		}
		for k, msg := range forbidden {
			if v, ok := s[k]; ok && !empty(v) {
				add("service %q: %s", n, msg)
			}
		}
		if img, _ := s["image"].(string); img == "" {
			if _, hasBuild := s["build"]; !hasBuild {
				add("service %q has no image", n)
			}
		}
		vols, _ := s["volumes"].([]any)
		for _, rv := range vols {
			v, _ := rv.(map[string]any)
			typ, _ := v["type"].(string)
			switch typ {
			case "tmpfs":
			case "volume":
				src, _ := v["source"].(string)
				if src == "" {
					continue // anonymous volume
				}
				if _, ok := topVols[src]; !ok {
					add("service %q: volume %q is not declared under top-level volumes", n, src)
				}
			default:
				add("service %q: %s mounts of host paths are not allowed (use a named volume)", n, typ)
			}
		}
		ports, _ := s["ports"].([]any)
		for _, rp := range ports {
			p, _ := rp.(map[string]any)
			if pub := fmt.Sprint(p["published"]); p["published"] != nil && pub != "" {
				n2, err := strconv.Atoi(pub)
				if err != nil {
					add("service %q: port range %q is not supported; publish single ports", n, pub)
				} else if n2 < 1024 {
					add("service %q: host port %d is below 1024", n, n2)
				}
			}
		}
	}
	return errs
}

type Port struct {
	Private int `json:"private"`
	Public  int `json:"public,omitempty"`
}
type ServiceInfo struct {
	Name  string `json:"name"`
	Image string `json:"image"`
	Ports []Port `json:"ports"`
}

// Summarize lists services for the UI.
func Summarize(cfg map[string]any) []ServiceInfo {
	svcs, _ := cfg["services"].(map[string]any)
	out := []ServiceInfo{}
	for n, rs := range svcs {
		s, _ := rs.(map[string]any)
		img, _ := s["image"].(string)
		info := ServiceInfo{Name: n, Image: img, Ports: []Port{}}
		ports, _ := s["ports"].([]any)
		for _, rp := range ports {
			p, _ := rp.(map[string]any)
			t, _ := p["target"].(float64)
			pub, _ := strconv.Atoi(fmt.Sprint(p["published"]))
			info.Ports = append(info.Ports, Port{Private: int(t), Public: pub})
		}
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// Overrides builds a compose override file that stamps the panel's labels on every service.
// The user's own file is run as-is (same interpolation as validation), so nothing is re-interpolated
// and no resolved secrets are written to disk by the agent beyond the temporary .env file.
func Overrides(cfg map[string]any, project, appID string, route *Route) ([]byte, error) {
	svcs, _ := cfg["services"].(map[string]any)
	out := map[string]any{}
	for n, rs := range svcs {
		labels := map[string]any{"panel.managed": "true", "panel.stack": project}
		if appID != "" {
			labels["panel.app"] = appID
		}
		svc := map[string]any{"labels": labels}
		if route != nil && route.Service == n {
			if !aliasRe.MatchString(route.Alias) {
				return nil, fmt.Errorf("invalid route alias")
			}
			// a service with no explicit networks lives on the project default network; keep it there
			nets := map[string]any{AppsNetwork: map[string]any{"aliases": []string{route.Alias}}}
			if base, _ := rs.(map[string]any); base != nil {
				if bn, _ := base["networks"].(map[string]any); len(bn) == 0 {
					nets["default"] = nil
				}
			}
			svc["networks"] = nets
		}
		out[n] = svc
	}
	res := map[string]any{"services": out}
	if route != nil {
		res["networks"] = map[string]any{AppsNetwork: map[string]any{"external": true, "name": AppsNetwork}}
	}
	return json.Marshal(res)
}
