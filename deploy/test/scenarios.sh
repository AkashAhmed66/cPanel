#!/usr/bin/env bash
# Runs INSIDE a throwaway Ubuntu container (see ../test-install.sh). Exercises deploy/install.sh with mocked
# system tools (ss, docker, curl, ...) so every branch can be tried without touching a real server.
set -uo pipefail
PASS=0; FAIL=0
t() { # t "name" expected_exit "output regex" -- command...
  local name="$1" want="$2" re="$3"; shift 4
  local out; out="$("$@" 2>&1)"; local rc=$?
  if [ "$rc" = "$want" ] && echo "$out" | grep -Eq -- "$re"; then PASS=$((PASS+1)); echo "ok   - $name"
  else FAIL=$((FAIL+1)); echo "FAIL - $name (exit $rc, wanted $want, pattern: $re)"; echo "$out" | sed 's/^/       | /' | tail -25; fi
}
absent() { # absent "name" "file" "pattern" : the pattern must NOT be in the file
  if grep -Eq -- "$3" "$2" 2>/dev/null; then FAIL=$((FAIL+1)); echo "FAIL - $1"; else PASS=$((PASS+1)); echo "ok   - $1"; fi
}

fresh() { rm -rf /work; mkdir -p /work/deploy; cp /src/deploy/install.sh /src/deploy/gen-env.sh /work/deploy/; cp /src/deploy/install.sh /dev/null; chmod +x /work/deploy/*.sh; : > /work/docker-compose.yml; }

# ---- mocks ---------------------------------------------------------------------------------------
M=/mock/bin; mkdir -p $M; export PATH="$M:$PATH"
cat > $M/ss <<'X'
#!/bin/sh
# MOCK_BUSY="53:127.0.0.53 80" : ports (optionally with the address) that look busy
for spec in $MOCK_BUSY; do p="${spec%%:*}"; a="${spec#*:}"; [ "$a" = "$spec" ] && a="0.0.0.0"
  for arg in "$@"; do case "$arg" in *"= :$p )"*|":$p") echo "LISTEN 0 4096 $a:$p 0.0.0.0:*"; exit 0;; esac; done
done; exit 0
X
cat > $M/curl <<'X'
#!/bin/sh
case "$*" in *registry-1.docker.io*) [ "${MOCK_NO_NET:-0}" = 1 ] && { printf 000; exit 6; }; printf 401; exit 0;; esac
case "$*" in *%{http_code}*) printf 200; exit 0;; esac
exit 0
X
cat > $M/openssl <<'X'
#!/bin/sh
[ "$1" = rand ] && { [ "$2" = -base64 ] && n="$3" || n="$2"; head -c "$n" /dev/urandom | base64 -w0; echo; exit 0; }; exit 1
X
cat > $M/ip <<'X'
#!/bin/sh
echo "1.1.1.1 via 10.0.0.1 dev eth0 src 203.0.113.10 uid 0"
X
cat > $M/sysctl <<'X'
#!/bin/sh
[ "$1" = -n ] && { echo "${MOCK_MAPCOUNT:-262144}"; exit 0; }; echo "sysctl $*" >> /tmp/sysctl.calls; exit 0
X
cat > $M/docker <<'X'
#!/bin/sh
echo "docker $*" >> /tmp/docker.calls
[ "${MOCK_NO_DOCKER:-0}" = 1 ] && exit 127
case "$1 $2" in
  "info "*) exit 0;;
  "compose version") [ "$3" = --short ] && echo 2.29.0 || echo "Docker Compose version v2.29.0"; exit 0;;
  "version --format") echo 27.3.1; exit 0;;
  "compose ps") case "$*" in *"{{.Health}}"*) echo "${MOCK_API_HEALTH:-healthy}";; esac; exit 0;;
  "compose up") exit 0;;
esac; exit 0
X
cat > $M/hostname <<'X'
#!/bin/sh
echo "203.0.113.10"
X
chmod +x $M/*
# the container has no systemd, apt works but must not run for real in these tests
cat > $M/apt-get <<'X'
#!/bin/sh
echo "apt-get $*" >> /tmp/apt.calls; exit 0
X
chmod +x $M/apt-get
export MOCK_BUSY="" MOCK_NO_DOCKER=0
rm -f /tmp/*.calls
NODOCKERBIN() { # a PATH without the docker mock
  mkdir -p /mock/nodocker; for f in $M/*; do [ "$(basename $f)" = docker ] || ln -sf $f /mock/nodocker/$(basename $f); done; echo /mock/nodocker; }

# ---- 1. arguments ----------------------------------------------------------------------------------
fresh; cd /work
t "--help prints usage"                0 "Usage: install.sh" -- ./deploy/install.sh --help
t "unknown option is refused"          1 "unknown option '--wat'" -- ./deploy/install.sh --wat
t "option without a value is refused"  1 "--http-port needs a value" -- ./deploy/install.sh --http-port
t "port must be a number"              1 "HTTP_PORT must be a number" -- ./deploy/install.sh --check --http-port abc
t "port out of range"                  1 "HTTPS_PORT must be a number" -- ./deploy/install.sh --check --https-port 70000
t "http and https ports must differ"   1 "must differ" -- ./deploy/install.sh --check --http-port 80 --https-port 80
t "bad admin email"                    1 "not an email address" -- ./deploy/install.sh --check --admin-email nope
t "bad acme email"                     1 "not an email address" -- ./deploy/install.sh --check --acme-email 'a b@c.d'
t "bad public ip"                      1 "not an IPv4 address" -- ./deploy/install.sh --check --public-ip 999.1.1.1
t "bad mail offset"                    1 "mail port offset" -- ./deploy/install.sh --check --mail-port-offset -5

# ---- 2. the server checks --------------------------------------------------------------------------
. /etc/os-release
t "--check passes on a good server (mocked Docker)"  0 "Nothing was changed" -- ./deploy/install.sh --check
cp /etc/os-release /tmp/os-release.bak
printf 'ID=fedora\nVERSION_ID=40\n' > /etc/os-release
t "unsupported system is refused"      1 "unsupported system 'fedora'" -- ./deploy/install.sh --check
printf 'ID=ubuntu\nVERSION_ID=20.04\n' > /etc/os-release
t "old Ubuntu is refused"              1 "too old" -- ./deploy/install.sh --check
printf 'ID=debian\nVERSION_ID=11\n' > /etc/os-release
t "old Debian is refused"              1 "too old" -- ./deploy/install.sh --check
cp /tmp/os-release.bak /etc/os-release
export MOCK_NO_NET=1
t "no route to the registry is refused" 1 "cannot reach https://registry-1.docker.io" -- ./deploy/install.sh --check
unset MOCK_NO_NET
export MOCK_BUSY="80"
t "busy HTTP port is refused, naming the port" 1 "port 80 \(panel HTTP\) is already in use" -- ./deploy/install.sh --check
export MOCK_BUSY="53:127.0.0.53"
t "port 53 held by systemd-resolved: warning in --check" 0 "systemd-resolved stub listener" -- ./deploy/install.sh --check
t "port 53 held by systemd-resolved: refused without approval" 1 "port 53 is used by systemd-resolved" -- ./deploy/install.sh --dry-run
t "port 53 fix approved: planned in dry run"   0 "resolved.conf.d/panel.conf" -- ./deploy/install.sh --dry-run --fix-resolved
export MOCK_BUSY="53"
t "another program on port 53 is refused"      1 "port 53 \(DNS\) is already in use" -- ./deploy/install.sh --dry-run --yes
t "a different DNS port is accepted"           0 "port 5353 free" -- ./deploy/install.sh --dry-run --yes --dns-port 5353
export MOCK_BUSY="25"
t "busy mail port only warns"                  0 "mail port 25 is in use" -- ./deploy/install.sh --check
t "mail port offset moves the check"           0 "Nothing was changed" -- bash -c 'o=$(./deploy/install.sh --check --mail-port-offset 10000); echo "$o" | grep -q "mail port 25 is in use" && exit 9; echo "$o"'
export MOCK_BUSY=""
export MOCK_MAPCOUNT=65530
t "low vm.max_map_count warns"                 0 "vm.max_map_count is 65530" -- ./deploy/install.sh --check
t "vm.max_map_count fix is planned when approved" 0 "sysctl -w vm.max_map_count=262144" -- ./deploy/install.sh --dry-run --fix-sysctl
unset MOCK_MAPCOUNT

# ---- 3. Docker is only installed with approval ---------------------------------------------------
OLDPATH="$PATH"; export PATH="$(NODOCKERBIN):/usr/bin:/bin"
t "missing Docker: --check says it would be installed" 0 "Docker would need to be installed" -- ./deploy/install.sh --check
t "missing Docker without approval is refused"  1 "Docker with Compose v2 is required" -- ./deploy/install.sh --dry-run
t "missing Docker with --install-docker: planned from Docker's apt repository" 0 "download.docker.com/linux/.*/gpg.*|docker-ce docker-ce-cli containerd.io docker-compose-plugin" -- ./deploy/install.sh --dry-run --install-docker
t "Docker install is only a plan in a dry run"  0 "Dry run finished" -- ./deploy/install.sh --dry-run --install-docker
export PATH="$OLDPATH"
[ ! -e /tmp/apt.calls ] && { PASS=$((PASS+1)); echo "ok   - dry run never called apt"; } || { FAIL=$((FAIL+1)); echo "FAIL - dry run called apt: $(cat /tmp/apt.calls)"; }

# ---- 4. dry run changes nothing ----------------------------------------------------------------------
fresh; cd /work
t "dry run plans the configuration"             0 "generate .env with random secrets.*admin ops@example.com" -- ./deploy/install.sh --dry-run --yes --admin-email ops@example.com
[ ! -e .env ] && { PASS=$((PASS+1)); echo "ok   - dry run wrote no .env"; } || { FAIL=$((FAIL+1)); echo "FAIL - dry run wrote .env"; }
[ ! -e install.log ] && { PASS=$((PASS+1)); echo "ok   - dry run wrote no log"; } || { FAIL=$((FAIL+1)); echo "FAIL - dry run wrote a log"; }

# ---- 5. a real install (all tools mocked) --------------------------------------------------------------
fresh; cd /work; rm -f /tmp/docker.calls
OUT="$(./deploy/install.sh --yes --admin-email ops@example.com --http-port 8081 --https-port 8444 --dns-port 5353 --acme-email certs@example.com --mail-port-offset 10000 3>&1 2>&1)"; RC=$?
[ $RC = 0 ] && { PASS=$((PASS+1)); echo "ok   - install finishes"; } || { FAIL=$((FAIL+1)); echo "FAIL - install exit $RC"; echo "$OUT" | tail -20; }
echo "$OUT" | grep -q "The panel is running:  http://203.0.113.10:8081/" && { PASS=$((PASS+1)); echo "ok   - prints the address with the chosen port"; } || { FAIL=$((FAIL+1)); echo "FAIL - address not printed"; echo "$OUT" | tail -15; }
PW="$(grep '^ADMIN_PASSWORD=' .env | cut -d= -f2)"
[ "${#PW}" -ge 20 ] && { PASS=$((PASS+1)); echo "ok   - generated an admin password of ${#PW} characters"; } || { FAIL=$((FAIL+1)); echo "FAIL - weak or missing password '$PW'"; }
echo "$OUT" | grep -qF "$PW" && { PASS=$((PASS+1)); echo "ok   - shows the password to the terminal"; } || { FAIL=$((FAIL+1)); echo "FAIL - password not shown"; }
absent "never writes the password to install.log" install.log "$(printf '%s' "$PW" | sed 's/[][\.*^$/]/\\&/g')"
for k in POSTGRES_PASSWORD SESSION_SECRET MASTER_KEY AGENT_TOKEN PDNS_API_KEY; do grep -Eq "^$k=.{16,}" .env && { PASS=$((PASS+1)); echo "ok   - .env has a generated $k"; } || { FAIL=$((FAIL+1)); echo "FAIL - $k missing or short"; }; done
grep -q '^PANEL_HTTP_PORT=8081' .env && grep -q '^PANEL_HTTPS_PORT=8444' .env && grep -q '^PANEL_DNS_PORT=5353' .env && grep -q '^ACME_EMAIL=certs@example.com' .env && grep -q '^MAIL_PORT_OFFSET=10000' .env && grep -q '^PANEL_PUBLIC_IP=203.0.113.10' .env && { PASS=$((PASS+1)); echo "ok   - .env carries the chosen ports, emails and public address"; } || { FAIL=$((FAIL+1)); echo "FAIL - .env settings"; cat .env | sed 's/=.*/=…/'; }
[ "$(stat -c %a .env)" = 600 ] && { PASS=$((PASS+1)); echo "ok   - .env is readable by root only"; } || { FAIL=$((FAIL+1)); echo "FAIL - .env mode $(stat -c %a .env)"; }
[ "$(stat -c %a install.log)" = 600 ] && { PASS=$((PASS+1)); echo "ok   - install.log is private"; } || { FAIL=$((FAIL+1)); echo "FAIL - install.log mode"; }
grep -q "docker compose up -d --build" /tmp/docker.calls && { PASS=$((PASS+1)); echo "ok   - started the stack"; } || { FAIL=$((FAIL+1)); echo "FAIL - compose up not called"; }

# ---- 6. running it again keeps the secrets -------------------------------------------------------------------
cp .env /tmp/env.before
OUT="$(./deploy/install.sh --yes --admin-email other@example.com --http-port 9999 3>&1 2>&1)"; RC=$?
cmp -s .env /tmp/env.before && { PASS=$((PASS+1)); echo "ok   - re-run leaves .env untouched"; } || { FAIL=$((FAIL+1)); echo "FAIL - .env changed on re-run"; }
echo "$OUT" | grep -q "Existing installation updated" && echo "$OUT" | grep -q ":8081/" && [ $RC = 0 ] && { PASS=$((PASS+1)); echo "ok   - re-run reports an update and uses the stored port"; } || { FAIL=$((FAIL+1)); echo "FAIL - re-run output"; echo "$OUT" | tail -12; }
echo "$OUT" | grep -qF "$PW" && { FAIL=$((FAIL+1)); echo "FAIL - re-run printed the password again"; } || { PASS=$((PASS+1)); echo "ok   - re-run does not print the password"; }

# ---- 7. unhealthy API stops the install with a pointer to the logs ------------------------------------------
fresh; cd /work
sed -i 's/seq 1 120/seq 1 2/; s/sleep 3/sleep 0/' deploy/install.sh
export MOCK_API_HEALTH=unhealthy
t "an API that never gets healthy fails with the log command" 1 "did not become healthy.*docker compose" -- ./deploy/install.sh --yes
unset MOCK_API_HEALTH

echo; echo "$PASS passed, $FAIL failed"; [ "$FAIL" = 0 ]
