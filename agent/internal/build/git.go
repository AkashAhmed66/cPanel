package build

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

var branchRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$`)

// ValidateGitURL allows https URLs to public hostnames only (no credentials in the URL,
// no IP literals in private ranges, no localhost). DNS rebinding is not covered here.
func ValidateGitURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return errors.New("git URL must be a valid https:// URL")
	}
	if u.User != nil {
		return errors.New("do not put credentials in the git URL; use the access token field")
	}
	h := u.Hostname()
	if strings.EqualFold(h, "localhost") || strings.HasSuffix(strings.ToLower(h), ".local") || strings.HasSuffix(strings.ToLower(h), ".internal") {
		return errors.New("git host is not allowed")
	}
	if ip := net.ParseIP(h); ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified()) {
		return errors.New("git host is not allowed")
	}
	if strings.ContainsAny(u.Path, " \t\n;|&$`'\"\\") || strings.HasPrefix(u.Path, "/-") {
		return errors.New("git URL path contains invalid characters")
	}
	return nil
}

// Commit is what was checked out: the full id and the first line of its message.
type Commit struct {
	SHA     string `json:"commit"`
	Subject string `json:"commitSubject"`
}

var shaRe = regexp.MustCompile(`^[0-9a-f]{40}([0-9a-f]{24})?$`)

// HeadCommit reads the commit a checkout is at. The subject is cut to a line of reasonable length and stripped of control characters.
func HeadCommit(ctx context.Context, dir string) (Commit, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", dir, "log", "-1", "--format=%H%x00%s").Output()
	if err != nil {
		return Commit{}, err
	}
	sha, subject, _ := strings.Cut(strings.TrimRight(string(out), "\r\n"), "\x00")
	if !shaRe.MatchString(sha) {
		return Commit{}, errors.New("unexpected git output")
	}
	subject = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, subject)
	if r := []rune(subject); len(r) > 200 {
		subject = string(r[:200])
	}
	return Commit{SHA: sha, Subject: subject}, nil
}

// Clone does a shallow single-branch clone of an https repository into dest, says which commit it got, and removes .git.
// The access token is passed through the environment, never argv, so it cannot show up in logs.
func Clone(ctx context.Context, rawURL, branch, token, dest string, log io.Writer) (Commit, error) {
	if err := ValidateGitURL(rawURL); err != nil {
		return Commit{}, err
	}
	args := []string{"-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "clone", "--depth", "1", "--single-branch"}
	if branch != "" {
		if !branchRe.MatchString(branch) || strings.Contains(branch, "..") {
			return Commit{}, errors.New("invalid branch name")
		}
		args = append(args, "--branch", branch)
	}
	args = append(args, "--", rawURL, dest)
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", args...)
	env := append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_CONFIG_NOSYSTEM=1")
	if token != "" {
		hdr := "Authorization: Basic " + base64.StdEncoding.EncodeToString([]byte("x-access-token:"+token))
		env = append(env, "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=http.extraHeader", "GIT_CONFIG_VALUE_0="+hdr)
	}
	cmd.Env = env
	cmd.Stdout, cmd.Stderr = log, log
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return Commit{}, errors.New("git clone timed out")
		}
		return Commit{}, fmt.Errorf("git clone failed (check the URL, branch and access token): %w", err)
	}
	c, err := HeadCommit(ctx, dest)
	if err != nil {
		c = Commit{} // not knowing the commit must not fail a deployment
	}
	return c, os.RemoveAll(dest + string(os.PathSeparator) + ".git")
}
