package validate

import "testing"

func TestContainerRef(t *testing.T) {
	ok := []string{"web", "my-app_1", "a.b-c", "abc123def456", "A"}
	bad := []string{"", "a;rm -rf /", "../etc", "-leading", "a b", "a$(x)", "a\nb", "a/b", string(make([]byte, 200))}
	for _, s := range ok {
		if err := ContainerRef(s); err != nil {
			t.Errorf("ContainerRef(%q) unexpected error: %v", s, err)
		}
	}
	for _, s := range bad {
		if err := ContainerRef(s); err == nil {
			t.Errorf("ContainerRef(%q) expected error", s)
		}
	}
}

func TestGitRef(t *testing.T) {
	for _, ok := range []string{"main", "v1.2.0", "release/2026-12", "feature_x-1"} {
		if err := GitRef(ok); err != nil {
			t.Errorf("%q refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "-rf", "--upload-pack=x", "a b", "a;b", "a$(x)", "a..b", "main/", "x.lock", "a\nb", "`id`", "../etc", "a|b", "a'b"} {
		if err := GitRef(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}
