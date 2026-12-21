package docker

import (
	"testing"

	"github.com/docker/docker/api/types/container"
)

func TestPortsAreListedOnceEvenWhenDockerReportsIPv4AndIPv6(t *testing.T) {
	got := portsOf([]container.Port{
		{IP: "0.0.0.0", PrivatePort: 80, PublicPort: 8080, Type: "tcp"},
		{IP: "::", PrivatePort: 80, PublicPort: 8080, Type: "tcp"},
		{PrivatePort: 5432, Type: "tcp"}, // exposed, not published
		{IP: "0.0.0.0", PrivatePort: 53, PublicPort: 53, Type: "udp"},
		{IP: "0.0.0.0", PrivatePort: 53, PublicPort: 53, Type: "tcp"}, // same number, other protocol: kept
	})
	want := []Port{{Private: 80, Public: 8080, Type: "tcp"}, {Private: 5432, Type: "tcp"}, {Private: 53, Public: 53, Type: "udp"}, {Private: 53, Public: 53, Type: "tcp"}}
	if len(got) != len(want) {
		t.Fatalf("got %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("%d: got %+v want %+v", i, got[i], want[i])
		}
	}
	if len(portsOf(nil)) != 0 || portsOf(nil) == nil {
		t.Error("no ports must be an empty list, not null")
	}
}
