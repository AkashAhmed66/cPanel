package stack

import (
	"encoding/json"
	"strings"
	"testing"
)

func cfg(t *testing.T, s string) map[string]any {
	var m map[string]any
	if err := json.Unmarshal([]byte(s), &m); err != nil {
		t.Fatal(err)
	}
	return m
}

const P = "panel-blog"

func TestValidateAcceptsSafeStack(t *testing.T) {
	c := cfg(t, `{"name":"panel-blog","services":{
	  "web":{"image":"wordpress:6","ports":[{"mode":"ingress","target":80,"published":"8081","protocol":"tcp"}],
	         "volumes":[{"type":"volume","source":"data","target":"/var/www/html"},{"type":"tmpfs","target":"/tmp"}],"networks":{"default":null}},
	  "db":{"image":"mariadb:11","volumes":[{"type":"volume","source":"dbdata","target":"/var/lib/mysql"}]}},
	  "networks":{"default":{"name":"panel-blog_default"}},
	  "volumes":{"data":{"name":"panel-blog_data"},"dbdata":{"name":"panel-blog_dbdata"}}}`)
	if errs := Validate(c, P); len(errs) != 0 {
		t.Fatalf("safe stack rejected: %v", errs)
	}
	sum := Summarize(c)
	if len(sum) != 2 || sum[1].Name != "web" || sum[1].Ports[0].Public != 8081 || sum[1].Ports[0].Private != 80 {
		t.Fatalf("summary: %+v", sum)
	}
}

func TestValidateRejectsDangerousConfigs(t *testing.T) {
	cases := map[string]struct{ svc, extra, want string }{
		"bind mount":      {`"image":"x","volumes":[{"type":"bind","source":"/","target":"/host"}]`, "", "host paths"},
		"docker socket":   {`"image":"x","volumes":[{"type":"bind","source":"/var/run/docker.sock","target":"/var/run/docker.sock"}]`, "", "host paths"},
		"relative bind":   {`"image":"x","volumes":[{"type":"bind","source":"/work/data","target":"/d"}]`, "", "host paths"},
		"privileged":      {`"image":"x","privileged":true`, "", "privileged"},
		"cap_add":         {`"image":"x","cap_add":["SYS_ADMIN"]`, "", "capabilities"},
		"devices":         {`"image":"x","devices":["/dev/sda:/dev/sda"]`, "", "devices"},
		"host pid":        {`"image":"x","pid":"host"`, "", "PID"},
		"host network":    {`"image":"x","network_mode":"host"`, "", "network_mode"},
		"security_opt":    {`"image":"x","security_opt":["seccomp=unconfined"]`, "", "security_opt"},
		"container_name":  {`"image":"x","container_name":"cpanel-postgres-1"`, "", "container_name"},
		"volumes_from":    {`"image":"x","volumes_from":["other"]`, "", "volumes_from"},
		"build":           {`"build":{"context":"."}`, "", "build"},
		"no image":        {`"restart":"always"`, "", "no image"},
		"low port":        {`"image":"x","ports":[{"target":80,"published":"80"}]`, "", "below 1024"},
		"port range":      {`"image":"x","ports":[{"target":80,"published":"8000-8010"}]`, "", "range"},
		"undeclared vol":  {`"image":"x","volumes":[{"type":"volume","source":"ghost","target":"/d"}]`, "", "not declared"},
		"external volume": {`"image":"x","volumes":[{"type":"volume","source":"v","target":"/d"}]`, `"volumes":{"v":{"name":"panel-blog_v","external":true}}`, "external"},
		"volume alias":    {`"image":"x","volumes":[{"type":"volume","source":"v","target":"/d"}]`, `"volumes":{"v":{"name":"cpanel_pgdata"}}`, "override its name"},
		"driver opts":     {`"image":"x","volumes":[{"type":"volume","source":"v","target":"/d"}]`, `"volumes":{"v":{"name":"panel-blog_v","driver_opts":{"type":"none","o":"bind","device":"/"}}}`, "driver_opts"},
		"external net":    {`"image":"x"`, `"networks":{"n":{"name":"cpanel_panel","external":true}}`, "external"},
		"secrets":         {`"image":"x","secrets":["s"]`, "", "secrets"},
	}
	for name, c := range cases {
		extra := ""
		if c.extra != "" {
			extra = "," + c.extra
		}
		errs := Validate(cfg(t, `{"services":{"app":{`+c.svc+`}}`+extra+`}`), P)
		if len(errs) == 0 {
			t.Errorf("%s: accepted", name)
			continue
		}
		if !strings.Contains(strings.Join(errs, "|"), c.want) {
			t.Errorf("%s: errors %v lack %q", name, errs, c.want)
		}
	}
}

func TestValidateEdgeCases(t *testing.T) {
	if errs := Validate(cfg(t, `{"services":{}}`), P); len(errs) == 0 {
		t.Error("empty services accepted")
	}
	if errs := Validate(cfg(t, `{"services":{"app":{"image":"x","privileged":false,"cap_add":[],"pid":""}}}`), P); len(errs) != 0 {
		t.Errorf("false/empty values wrongly rejected: %v", errs)
	}
	many := `{"services":{`
	for i := 0; i < 21; i++ {
		if i > 0 {
			many += ","
		}
		many += `"s` + strings.Repeat("a", i) + `":{"image":"x"}`
	}
	if errs := Validate(cfg(t, many+`}}`), P); len(errs) == 0 {
		t.Error("too many services accepted")
	}
}

func TestOverridesStampLabelsOnlyAndNeverCarryValues(t *testing.T) {
	c := cfg(t, `{"name":"x","services":{"app":{"image":"x","environment":{"PW":"pa$word"},"labels":{"a":"b"}},"db":{"image":"y"}}}`)
	b, err := Overrides(c, P, "app-1", nil)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), "pa$word") || strings.Contains(string(b), "environment") {
		t.Fatalf("override must not carry user values: %s", b)
	}
	var out map[string]map[string]map[string]map[string]string
	json.Unmarshal(b, &out)
	for _, n := range []string{"app", "db"} {
		l := out["services"][n]["labels"]
		if l["panel.managed"] != "true" || l["panel.stack"] != P || l["panel.app"] != "app-1" {
			t.Errorf("%s labels: %v", n, l)
		}
	}
}

func TestNameRe(t *testing.T) {
	for _, ok := range []string{"panel-blog", "panel-a1"} {
		if !NameRe.MatchString(ok) {
			t.Errorf("%s rejected", ok)
		}
	}
	for _, bad := range []string{"cpanel", "blog", "panel-", "panel-Blog", "panel-a b", "panel-a;b", "panel-../x"} {
		if NameRe.MatchString(bad) {
			t.Errorf("%s accepted", bad)
		}
	}
}

func TestParsePSBothFormats(t *testing.T) {
	nd := `{"Name":"p-web-1","Service":"web","State":"running","Health":"","ExitCode":0,"Publishers":[{"TargetPort":80,"PublishedPort":8081},{"TargetPort":80,"PublishedPort":8081},{"TargetPort":443,"PublishedPort":0}]}
{"Name":"p-db-1","Service":"db","State":"exited","ExitCode":0,"Publishers":[]}`
	arr := "[" + strings.ReplaceAll(nd, "}\n{", "},{") + "]"
	for _, in := range []string{nd, arr} {
		got, err := ParsePS([]byte(in))
		if err != nil || len(got) != 2 || got[0].Service != "db" || got[1].Ports[0].Public != 8081 || len(got[1].Ports) != 1 {
			t.Fatalf("%v %+v", err, got)
		}
	}
	if got, err := ParsePS([]byte("")); err != nil || len(got) != 0 {
		t.Error("empty output")
	}
}

func TestEnvFileQuoting(t *testing.T) {
	got := envFile(map[string]string{"B": "it's $x", "A": "1"})
	if got != "A='1'\nB='it'\\''s $x'\n" {
		t.Fatalf("%q", got)
	}
}

func TestOverridesRouteAttachesOneServiceToAppsNetwork(t *testing.T) {
	c := cfg(t, `{"services":{"web":{"image":"x"},"db":{"image":"y"},"api":{"image":"z","networks":{"backend":null}}}}`)
	b, err := Overrides(c, P, "a1", &Route{Service: "web", Alias: "app-blog"})
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	json.Unmarshal(b, &out)
	svcs := out["services"].(map[string]any)
	web := svcs["web"].(map[string]any)["networks"].(map[string]any)
	if _, ok := web["default"]; !ok {
		t.Error("service must keep the project default network")
	}
	if web[AppsNetwork].(map[string]any)["aliases"].([]any)[0] != "app-blog" {
		t.Errorf("alias: %v", web)
	}
	if _, has := svcs["db"].(map[string]any)["networks"]; has {
		t.Error("other services must not join the apps network")
	}
	if n := out["networks"].(map[string]any)[AppsNetwork].(map[string]any); n["external"] != true {
		t.Errorf("apps network must be external: %v", n)
	}
	// a service with its own networks keeps them (merge adds the apps network)
	b2, _ := Overrides(c, P, "a1", &Route{Service: "api", Alias: "app-blog"})
	var o2 map[string]any
	json.Unmarshal(b2, &o2)
	if _, ok := o2["services"].(map[string]any)["api"].(map[string]any)["networks"].(map[string]any)["default"]; ok {
		t.Error("must not force the default network onto a service that declares its own networks")
	}
	if _, err := Overrides(c, P, "a1", &Route{Service: "web", Alias: "Bad Alias"}); err == nil {
		t.Error("bad alias accepted")
	}
	b3, _ := Overrides(c, P, "a1", nil)
	if strings.Contains(string(b3), "panel-apps") {
		t.Error("no route, no network")
	}
}
