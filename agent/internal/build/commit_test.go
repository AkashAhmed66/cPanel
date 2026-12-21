package build

import (
	"context"
	"os"
	"os/exec"
	"strings"
	"testing"
)

func gitRepo(t *testing.T, message string) string {
	t.Helper()
	dir := t.TempDir()
	run := func(args ...string) {
		c := exec.Command("git", append([]string{"-C", dir, "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false"}, args...)...)
		if out, err := c.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	run("init", "-q")
	if err := os.WriteFile(dir+"/f.txt", []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "-A")
	run("commit", "-q", "-m", message)
	return dir
}

func TestHeadCommitReadsTheCheckedOutCommit(t *testing.T) {
	c, err := HeadCommit(context.Background(), gitRepo(t, "Fix the login redirect\n\nLonger explanation that must not appear."))
	if err != nil {
		t.Fatal(err)
	}
	if !shaRe.MatchString(c.SHA) || c.Subject != "Fix the login redirect" {
		t.Errorf("got %+v", c)
	}
}

func TestHeadCommitCleansAndCutsTheSubject(t *testing.T) {
	c, err := HeadCommit(context.Background(), gitRepo(t, "tab\there "+strings.Repeat("é", 300)))
	if err != nil {
		t.Fatal(err)
	}
	if strings.ContainsAny(c.Subject, "\t\x00\x1b") || len([]rune(c.Subject)) != 200 {
		t.Errorf("subject %q (%d runes)", c.Subject, len([]rune(c.Subject)))
	}
}

func TestHeadCommitOfSomethingThatIsNotARepositoryIsAnError(t *testing.T) {
	if _, err := HeadCommit(context.Background(), t.TempDir()); err == nil {
		t.Error("expected an error")
	}
}
