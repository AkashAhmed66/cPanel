package docker

import (
	"errors"
	"strings"
	"testing"
)

func TestUpdaterSpecOnALinuxHost(t *testing.T) {
	self := selfInfo{Image: "cpanel-agent", Project: "cpanel", Dir: "/opt/panel"}
	cfg, host, err := updaterSpec(self, UpdaterRequest{Action: "apply", Ref: "v1.2.0", Actor: "u1"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Image != "cpanel-agent" || cfg.WorkingDir != "/opt/panel" || len(cfg.Entrypoint) != 0 {
		t.Errorf("image/workdir/entrypoint: %+v", cfg)
	}
	// the folder is shared at the same path, so compose's relative paths mean the same thing to the daemon
	if len(host.Binds) != 2 || host.Binds[0] != "/var/run/docker.sock:/var/run/docker.sock" || host.Binds[1] != "/opt/panel:/opt/panel" {
		t.Errorf("binds: %v", host.Binds)
	}
	// fixed shell text; the user-controlled words travel only as positional arguments
	if cfg.Cmd[0] != "bash" || cfg.Cmd[1] != "-c" || cfg.Cmd[2] != updaterShell || strings.Join(cfg.Cmd[3:], " ") != "update apply v1.2.0" {
		t.Errorf("cmd: %v", cfg.Cmd)
	}
	for _, e := range cfg.Env {
		if e == "PANEL_HOST_PATH_OK=1" {
			goto ok
		}
	}
	t.Errorf("env: %v", cfg.Env)
ok:
	if cfg.Labels["panel.actor"] != "u1" || cfg.Labels[UpdaterLabel] != "true" || host.RestartPolicy.Name != "no" {
		t.Errorf("labels/restart: %v %v", cfg.Labels, host.RestartPolicy)
	}
	if host.Privileged || host.NetworkMode != "" || len(host.CapAdd) != 0 || host.PidMode != "" {
		t.Errorf("must not be privileged or share namespaces: %+v", host)
	}
}

func TestUpdaterSpecOnAWindowsDevelopmentHost(t *testing.T) {
	cfg, host, err := updaterSpec(selfInfo{Image: "cpanel-agent", Project: "cpanel", Dir: `c:\projects\test\cpanel`}, UpdaterRequest{Action: "check", Actor: "u1"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.WorkingDir != "/project" || host.Binds[1] != `c:\projects\test\cpanel:/project` {
		t.Errorf("workdir/binds: %s %v", cfg.WorkingDir, host.Binds)
	}
	found := false
	for _, e := range cfg.Env {
		if e == "PANEL_HOST_PATH_OK=0" {
			found = true
		}
	}
	if !found {
		t.Errorf("apply must be told it cannot share the folder: %v", cfg.Env)
	}
}

func TestUpdaterSpecRefusals(t *testing.T) {
	good := selfInfo{Image: "i", Project: "p", Dir: "/x"}
	if _, _, err := updaterSpec(good, UpdaterRequest{Action: "rm -rf /"}); err == nil {
		t.Error("an unknown action must be refused")
	}
	for _, s := range []selfInfo{{Project: "p", Dir: "/x"}, {Image: "i", Dir: "/x"}, {Image: "i", Project: "p"}} {
		if _, _, err := updaterSpec(s, UpdaterRequest{Action: "check"}); !errors.Is(err, ErrUpdaterUnavailable) {
			t.Errorf("missing self info %+v: %v", s, err)
		}
	}
	cfg, _, _ := updaterSpec(good, UpdaterRequest{Action: "rollback", RestoreDB: true})
	if strings.Join(cfg.Cmd[3:], " ") != "update rollback --restore-db" {
		t.Errorf("cmd: %v", cfg.Cmd)
	}
}
