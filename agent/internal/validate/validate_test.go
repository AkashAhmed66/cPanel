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
