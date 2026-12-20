package docker

import "testing"

func TestVolumeKindSeparatesThePanelsOwnVolumesFromEverythingElse(t *testing.T) {
	cases := []struct {
		name   string
		labels map[string]string
		kind   string
		access string
	}{
		{"cpanel_pgdata", nil, KindPanel, ""},
		{"panel-backups", nil, KindPanel, ""},
		{"panel-local-backups", nil, KindPanel, ""},
		{"panel-db-blog", nil, KindDatabase, "ro"},
		{"panel-mail-data", nil, KindMail, ""},
		{"panel-webmail-db", nil, KindMail, ""},
		{"panel-ci-abc123def", nil, KindCI, ""},
		{"panel-cache-xyz-npm", nil, KindCI, ""},
		{"panel-shop_uploads", map[string]string{composeProject: "panel-shop"}, KindApp, "rw"},
		{"chat-app_pgdata", map[string]string{composeProject: "chat-app"}, KindOther, ""},
		{"0ff041b42c52bfd89721bed947a29f443cbdad2269d0ebd56578ed9b5747ef03", nil, KindOther, ""},
		{"panelish", nil, KindOther, ""},
	}
	for _, c := range cases {
		k, _ := VolumeKind(c.name, c.labels)
		if k != c.kind || FileAccess(k) != c.access {
			t.Errorf("%s: kind %s access %q, want %s %q", c.name, k, FileAccess(k), c.kind, c.access)
		}
	}
	if _, owner := VolumeKind("panel-db-blog", nil); owner != "blog" {
		t.Errorf("owner %q", owner)
	}
	if _, owner := VolumeKind("x", map[string]string{composeProject: "panel-shop"}); owner != "shop" {
		t.Errorf("app owner %q", owner)
	}
}

func TestOnlyForeignVolumesAreEverRemovable(t *testing.T) {
	for _, n := range []string{"cpanel_pgdata", "panel-backups", "panel-db-x", "panel-mail-etc", "panel-ci-abcdef", "panel-cache-a-b"} {
		if k, _ := VolumeKind(n, nil); k == KindOther {
			t.Errorf("%s must be protected", n)
		}
	}
}

func TestNetworkProtection(t *testing.T) {
	for _, n := range []string{"bridge", "host", "none", "panel-apps", "panel-tools", "panel-mail", "panel-db-blog", "cpanel_panel"} {
		if !NetworkProtected(n, nil) {
			t.Errorf("%s must be protected", n)
		}
	}
	if !NetworkProtected("whatever_default", map[string]string{composeProject: "panel-shop"}) || !NetworkProtected("x", map[string]string{composeProject: "cpanel"}) {
		t.Error("compose networks of the panel and its applications are protected")
	}
	if NetworkProtected("chat-app_default", map[string]string{composeProject: "chat-app"}) || NetworkProtected("mynet", nil) {
		t.Error("other projects' networks are not the panel's")
	}
}

func TestExecIsLimitedToApplicationsAndDatabases(t *testing.T) {
	yes := []map[string]string{{"panel.app": "abc"}, {ManagedLabel: "true", DBEngineLabel: "postgres"}}
	no := []map[string]string{nil, {}, {ManagedLabel: "true"}, {ManagedLabel: "true", "panel.service": "mail"}, {ManagedLabel: "true", CILabel: "run1"}, {"panel.role": "nginx"}, {DBEngineLabel: "postgres"}, {"com.docker.compose.project": "cpanel"}}
	for _, l := range yes {
		if !ExecAllowed(l) {
			t.Errorf("%v should be allowed", l)
		}
	}
	for _, l := range no {
		if ExecAllowed(l) {
			t.Errorf("%v must not be allowed", l)
		}
	}
}

func TestCleanRelKeepsEverythingInsideTheVolume(t *testing.T) {
	ok := map[string]string{"": "", "/": "", "a": "a", "/a/b/": "a/b", "a//b": "a/b", "a/./b": "a/b", "a\\b": "a/b", "my file.txt": "my file.txt", ".env": ".env"}
	for in, want := range ok {
		if got, err := CleanRel(in); err != nil || got != want {
			t.Errorf("CleanRel(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{"..", "../x", "a/../../x", "a/..", "x\x00y", "a\nb", string(make([]byte, 2000))} {
		if _, err := CleanRel(in); err == nil {
			t.Errorf("CleanRel(%q) should fail", in)
		}
	}
}

func TestParseStatHandlesNamesAndOrdersFoldersFirst(t *testing.T) {
	out := "regular file|12|1700000000|644|./b.txt\ndirectory|4096|1700000001|755|./Zeta\nregular file|0|1|600|./a|odd name.txt\nsymbolic link|9|2|777|./link\nnoise without fields\nfifo|0|3|600|./pipe\n"
	got := parseStat(out)
	names := []string{}
	for _, e := range got {
		names = append(names, e.Type+":"+e.Name)
	}
	want := []string{"dir:Zeta", "file:a|odd name.txt", "file:b.txt", "link:link", "other:pipe"}
	if len(names) != len(want) {
		t.Fatalf("%v", names)
	}
	for i := range want {
		if names[i] != want[i] {
			t.Errorf("entry %d = %s, want %s", i, names[i], want[i])
		}
	}
}
