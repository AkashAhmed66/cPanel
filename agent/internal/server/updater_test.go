package server

import (
	"context"
	"strings"
	"testing"

	"github.com/panel/agent/internal/docker"
)

type upFake struct {
	*fakeDocker
	got  docker.UpdaterRequest
	err  error
	stat docker.UpdaterStatus
}

func (u *upFake) StartUpdater(ctx context.Context, r docker.UpdaterRequest) error {
	u.got = r
	return u.err
}
func (u *upFake) UpdaterStatus(ctx context.Context, tail int) (*docker.UpdaterStatus, error) {
	u.stat.Log = "tail=" + string(rune('0'+tail/100))
	return &u.stat, nil
}

func TestUpdaterEndpoints(t *testing.T) {
	f := &upFake{fakeDocker: &fakeDocker{}}
	h := New(Config{Token: token}, f, fakeMetrics{})
	for _, p := range []struct{ m, path string }{{"POST", "/v1/updater"}, {"GET", "/v1/updater"}} {
		if w := do(h, p.m, p.path, ""); w.Code != 401 {
			t.Errorf("%s %s without a token = %d", p.m, p.path, w.Code)
		}
	}
	ok := func(body string) int { return call(h, "POST", "/v1/updater", body).Code }
	if c := ok(`{"action":"apply","ref":"v1.2.0","actor":"abc-123"}`); c != 202 || f.got.Action != "apply" || f.got.Ref != "v1.2.0" || f.got.Actor != "abc-123" {
		t.Errorf("valid request: %d %+v", c, f.got)
	}
	for name, body := range map[string]string{
		"unknown action":      `{"action":"exec","actor":"u1"}`,
		"option as ref":       `{"action":"apply","ref":"--upload-pack=x","actor":"u1"}`,
		"shell in ref":        `{"action":"apply","ref":"a;rm -rf /","actor":"u1"}`,
		"path in ref":         `{"action":"apply","ref":"../../x","actor":"u1"}`,
		"missing actor":       `{"action":"check"}`,
		"shell in actor":      `{"action":"check","actor":"a;b"}`,
		"restoreDb on update": `{"action":"apply","restoreDb":true,"actor":"u1"}`,
		"not json":            `nope`,
	} {
		if c := ok(body); c != 400 {
			t.Errorf("%s: %d", name, c)
		}
	}
	f.err = docker.ErrUpdaterBusy
	if c := ok(`{"action":"check","actor":"u1"}`); c != 409 {
		t.Errorf("busy: %d", c)
	}
	f.err = docker.ErrUpdaterUnavailable
	if c := ok(`{"action":"check","actor":"u1"}`); c != 501 {
		t.Errorf("unavailable: %d", c)
	}
	f.stat = docker.UpdaterStatus{State: "exited", ExitCode: 1}
	w := call(h, "GET", "/v1/updater?tail=300", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"state":"exited"`) || !strings.Contains(w.Body.String(), "tail=3") {
		t.Errorf("status: %d %s", w.Code, w.Body.String())
	}
}

func TestUpdaterAbsentOnEnginesWithoutIt(t *testing.T) {
	h := New(Config{Token: token}, &fakeDocker{}, fakeMetrics{})
	if w := call(h, "GET", "/v1/updater", ""); w.Code != 501 {
		t.Errorf("= %d", w.Code)
	}
}
