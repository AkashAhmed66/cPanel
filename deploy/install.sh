#!/usr/bin/env bash
# Panel installer v1. Run as root on Ubuntu 22.04+/Debian 12+ (x86-64) from a checkout of the repo.
#
#   sudo ./deploy/install.sh              guided: checks the server, asks what it needs to, installs
#   sudo ./deploy/install.sh --yes ...    unattended: every question answered from flags/environment
#   ./deploy/install.sh --check           only check this server, change nothing
#   ./deploy/install.sh --dry-run ...     print every step that would run, change nothing
#
# Run with --help for the options. Re-running is safe: an existing .env (secrets) is kept and the stack is updated.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# ---------------------------------------------------------------- settings (flags override environment)
YES=0; DRY=0; CHECK_ONLY=0
APPROVE_DOCKER="${PANEL_INSTALL_DOCKER:-}"     # 1 = install Docker if missing without asking
APPROVE_RESOLVED="${PANEL_FIX_RESOLVED:-}"     # 1 = free port 53 from the systemd-resolved stub
APPROVE_SYSCTL="${PANEL_FIX_SYSCTL:-}"         # 1 = raise vm.max_map_count for Elasticsearch/OpenSearch
APPROVE_FIREWALL="${PANEL_OPEN_FIREWALL:-}"    # 1 = open the panel's ports in ufw
ADMIN_EMAIL="${ADMIN_EMAIL:-}"
HTTP_PORT="${PANEL_HTTP_PORT:-80}"; HTTPS_PORT="${PANEL_HTTPS_PORT:-443}"; DNS_PORT="${PANEL_DNS_PORT:-53}"
PUBLIC_IP="${PANEL_PUBLIC_IP:-}"; ACME_EMAIL="${ACME_EMAIL:-}"; MAIL_OFFSET="${MAIL_PORT_OFFSET:-0}"
LOG="$ROOT/install.log"

usage() { cat <<'EOF'
Usage: install.sh [options]

  -y, --yes                 do not ask: approve Docker install, port 53 and sysctl fixes (not the firewall)
      --check               check this server and exit; changes nothing
      --dry-run             show what would be done; changes nothing
      --install-docker      install Docker Engine from Docker's apt repository if it is missing
      --fix-resolved        turn off the systemd-resolved stub listener so the panel's DNS can use port 53
      --fix-sysctl          set vm.max_map_count=262144 (Elasticsearch/OpenSearch databases need it)
      --open-firewall       allow the panel's ports through ufw when ufw is active
      --admin-email EMAIL   the first administrator (default: admin@localhost.localdomain)
      --http-port N         panel HTTP port (default 80)        --https-port N   (default 443)
      --dns-port N          the panel's DNS server (default 53; another port breaks public delegation)
      --public-ip IP        address the panel advertises in DNS records (default: this server's main address)
      --acme-email EMAIL    contact address for Let's Encrypt certificates
      --mail-port-offset N  move the mail ports (25, 465, 587, 993, 995) up by N when the host uses or blocks them
  -h, --help

Every option can also be given as an environment variable of the same name as in .env
(ADMIN_EMAIL, PANEL_HTTP_PORT, PANEL_HTTPS_PORT, PANEL_DNS_PORT, PANEL_PUBLIC_IP, ACME_EMAIL, MAIL_PORT_OFFSET).
EOF
}

die() { echo "ERROR: $*" >&2; exit 1; }
while [ $# -gt 0 ]; do
  need() { [ $# -ge 2 ] || die "$1 needs a value"; }
  case "$1" in
    -y|--yes) YES=1 ;;
    --check) CHECK_ONLY=1 ;;
    --dry-run) DRY=1 ;;
    --install-docker) APPROVE_DOCKER=1 ;;
    --fix-resolved) APPROVE_RESOLVED=1 ;;
    --fix-sysctl) APPROVE_SYSCTL=1 ;;
    --open-firewall) APPROVE_FIREWALL=1 ;;
    --admin-email) need "$@"; ADMIN_EMAIL="$2"; shift ;;
    --http-port) need "$@"; HTTP_PORT="$2"; shift ;;
    --https-port) need "$@"; HTTPS_PORT="$2"; shift ;;
    --dns-port) need "$@"; DNS_PORT="$2"; shift ;;
    --public-ip) need "$@"; PUBLIC_IP="$2"; shift ;;
    --acme-email) need "$@"; ACME_EMAIL="$2"; shift ;;
    --mail-port-offset) need "$@"; MAIL_OFFSET="$2"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "unknown option '$1'" ;;
  esac
  shift
done
if [ "$YES" = 1 ]; then APPROVE_DOCKER="${APPROVE_DOCKER:-1}"; APPROVE_RESOLVED="${APPROVE_RESOLVED:-1}"; APPROVE_SYSCTL="${APPROVE_SYSCTL:-1}"; fi

INTERACTIVE=0; [ -t 0 ] && [ -t 1 ] && [ "$YES" = 0 ] && [ "$CHECK_ONLY" = 0 ] && INTERACTIVE=1

# ---------------------------------------------------------------- output helpers
FAILS=(); WARNS=()
say()  { echo "$*"; }
step() { echo; echo "==> $*"; }
ok()   { echo "  ok    $*"; }
warn() { WARNS+=("$*"); echo "  WARN  $*"; }
fail() { FAILS+=("$*"); echo "  FAIL  $*"; }
# Run a command, or only print it with --dry-run.
run() { if [ "$DRY" = 1 ]; then echo "  [dry-run] $*"; else "$@"; fi; }

# ask "question" VARNAME: 1 if approved by flag, else ask when interactive, else no.
ask() {
  local q="$1" v="${!2:-}"
  [ "$v" = 1 ] && return 0
  [ "$INTERACTIVE" = 1 ] || return 1
  local a; read -r -p "$q [y/N] " a || return 1
  case "$a" in y|Y|yes|YES) printf -v "$2" 1; return 0 ;; *) return 1 ;; esac
}
# prompt "question" VARNAME: keep the value if given, otherwise ask (interactive) and keep the default on Enter.
prompt() {
  [ "$INTERACTIVE" = 1 ] || return 0
  local a; read -r -p "$1 [${!2}] " a || return 0
  [ -z "$a" ] || printf -v "$2" '%s' "$a"
}

valid_port() { [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }
valid_email() { [[ "$1" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]; }
valid_ip() { [[ "$1" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] && ! [[ "$1" =~ (^|\.)(25[6-9]|2[6-9][0-9]|[3-9][0-9]{2})(\.|$) ]]; }
port_busy() { ss -ltnuH "( sport = :$1 )" 2>/dev/null | grep -q .; }
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -1)" = "$2" ]; }  # version_ge have want

# ---------------------------------------------------------------- the questions (guided mode only)
if [ "$INTERACTIVE" = 1 ]; then
  echo "Panel installer. Press Enter to accept the value in [brackets]."
  [ -n "$ADMIN_EMAIL" ] || ADMIN_EMAIL="admin@localhost.localdomain"
  prompt "Administrator email" ADMIN_EMAIL
  prompt "HTTP port" HTTP_PORT
  prompt "HTTPS port" HTTPS_PORT
  prompt "Let's Encrypt contact email (empty to set later)" ACME_EMAIL
fi
: "${ADMIN_EMAIL:=admin@localhost.localdomain}"

# ---------------------------------------------------------------- input validation
for pair in "HTTP_PORT:$HTTP_PORT" "HTTPS_PORT:$HTTPS_PORT" "DNS_PORT:$DNS_PORT"; do valid_port "${pair#*:}" || die "${pair%%:*} must be a number from 1 to 65535 (got '${pair#*:}')"; done
[ "$HTTP_PORT" != "$HTTPS_PORT" ] || die "the HTTP and HTTPS ports must differ"
[[ "$MAIL_OFFSET" =~ ^[0-9]+$ ]] && [ "$MAIL_OFFSET" -le 40000 ] || die "mail port offset must be a number from 0 to 40000 (got '$MAIL_OFFSET')"
valid_email "$ADMIN_EMAIL" || die "'$ADMIN_EMAIL' is not an email address"
[ -z "$ACME_EMAIL" ] || valid_email "$ACME_EMAIL" || die "'$ACME_EMAIL' is not an email address"
[ -z "$PUBLIC_IP" ] || valid_ip "$PUBLIC_IP" || die "'$PUBLIC_IP' is not an IPv4 address"

# ---------------------------------------------------------------- 1. this server
step "Checking this server"
[ "$(id -u)" -eq 0 ] && ok "running as root" || { if [ "$CHECK_ONLY" = 1 ] || [ "$DRY" = 1 ]; then warn "not root (needed for a real install)"; else fail "run as root (sudo)"; fi; }

if [ -r /etc/os-release ]; then
  . /etc/os-release
  case "${ID:-}:${VERSION_ID:-0}" in
    ubuntu:*) version_ge "${VERSION_ID:-0}" 22.04 && ok "Ubuntu ${VERSION_ID}" || fail "Ubuntu ${VERSION_ID} is too old (need 22.04 or newer)" ;;
    debian:*) version_ge "${VERSION_ID:-0}" 12 && ok "Debian ${VERSION_ID}" || fail "Debian ${VERSION_ID} is too old (need 12 or newer)" ;;
    *) fail "unsupported system '${ID:-unknown}' (need Ubuntu 22.04+ or Debian 12+)" ;;
  esac
else fail "cannot read /etc/os-release"; ID=unknown; fi

case "$(uname -m)" in
  x86_64) ok "x86-64 CPU" ;;
  aarch64|arm64) warn "ARM64 is untested; every image is built from source, but expect rough edges" ;;
  *) fail "unsupported CPU $(uname -m)" ;;
esac

MEM_MB="$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)"
if [ "$MEM_MB" -ge 3800 ]; then ok "memory ${MEM_MB} MB"
elif [ "$MEM_MB" -ge 1900 ]; then warn "memory ${MEM_MB} MB is enough to start; 4 GB or more is advised once you run applications and a mail server"
else fail "memory ${MEM_MB} MB (need at least 2 GB)"; fi

DISK_PATH=/; [ -d /var/lib/docker ] && DISK_PATH=/var/lib/docker
DISK_GB="$(df --output=avail -BG "$DISK_PATH" 2>/dev/null | tail -1 | tr -dc 0-9)"; DISK_GB="${DISK_GB:-0}"
if [ "$DISK_GB" -ge 40 ]; then ok "disk ${DISK_GB} GB free on $DISK_PATH"
elif [ "$DISK_GB" -ge 20 ]; then warn "disk ${DISK_GB} GB free on $DISK_PATH is enough to start; images, databases and backups grow quickly"
else fail "disk ${DISK_GB} GB free on $DISK_PATH (need at least 20 GB)"; fi

CPUS="$(nproc 2>/dev/null || echo 1)"; [ "$CPUS" -ge 2 ] && ok "${CPUS} CPU cores" || warn "1 CPU core: builds and deploys will be slow"

for c in curl openssl awk ss; do command -v "$c" >/dev/null 2>&1 && ok "$c found" || { if [ "$DRY" = 1 ] || [ "$CHECK_ONLY" = 1 ]; then warn "$c is missing (the installer would install it)"; else NEED_PKGS=1; warn "$c is missing (will be installed)"; fi; }; done

if command -v timedatectl >/dev/null 2>&1; then
  [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo yes)" = yes ] && ok "clock is synchronised" || warn "the clock is not synchronised; certificates and logins misbehave when the time is wrong (enable systemd-timesyncd or chrony)"
fi

if command -v curl >/dev/null 2>&1; then
  code="$(curl -sS -m 10 -o /dev/null -w '%{http_code}' https://registry-1.docker.io/v2/ 2>/dev/null || true)"
  { [ -n "$code" ] && [ "$code" != 000 ]; } && ok "can reach Docker's image registry" || fail "cannot reach https://registry-1.docker.io (images are pulled from it)"
fi

# ---------------------------------------------------------------- 2. Docker
step "Docker"
HAVE_DOCKER=0
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  if docker compose version >/dev/null 2>&1; then ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null) with Compose $(docker compose version --short 2>/dev/null)"; HAVE_DOCKER=1
  else warn "Docker is installed but Compose v2 (the 'docker compose' plugin) is not"; fi
elif command -v docker >/dev/null 2>&1; then warn "Docker is installed but its service is not running"
else warn "Docker is not installed"; fi

install_docker() {
  # Docker's own apt repository, key checked by apt: https://docs.docker.com/engine/install/
  case "${ID:-}" in ubuntu|debian) ;; *) die "Docker install is only automated for Ubuntu and Debian" ;; esac
  run apt-get update -qq
  run apt-get install -y -qq ca-certificates curl gnupg
  run install -m 0755 -d /etc/apt/keyrings
  run curl -fsSL "https://download.docker.com/linux/${ID}/gpg" -o /etc/apt/keyrings/docker.asc
  run chmod a+r /etc/apt/keyrings/docker.asc
  if [ "$DRY" = 1 ]; then echo "  [dry-run] write /etc/apt/sources.list.d/docker.list for ${ID} ${VERSION_CODENAME:-?}"
  else
    printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/%s %s stable\n' "$(dpkg --print-architecture)" "$ID" "${VERSION_CODENAME:?no VERSION_CODENAME in /etc/os-release}" > /etc/apt/sources.list.d/docker.list
  fi
  run apt-get update -qq
  run apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  run systemctl enable --now docker
}
if [ "$HAVE_DOCKER" = 0 ]; then
  if [ "$CHECK_ONLY" = 1 ]; then warn "Docker would need to be installed"
  elif ask "Docker Engine and the Compose plugin are missing. Install them from Docker's official apt repository?" APPROVE_DOCKER; then
    NEED_DOCKER_INSTALL=1
  else fail "Docker with Compose v2 is required (re-run with --install-docker to let the installer add it)"; fi
fi

# ---------------------------------------------------------------- 3. ports
step "Ports"
check_port() { # check_port PORT "what it is for" required(1/0)
  if port_busy "$1"; then
    if [ "$3" = 1 ]; then fail "port $1 ($2) is already in use"; else warn "port $1 ($2) is already in use"; fi
  else ok "port $1 free ($2)"; fi
}
if [ -f .env ] && grep -q '^MASTER_KEY=' .env && command -v docker >/dev/null 2>&1 && docker compose ps -q 2>/dev/null | grep -q .; then
  ok "this panel is already running here; its own ports are not re-checked"; EXISTING_RUNNING=1
else
  EXISTING_RUNNING=0
  check_port "$HTTP_PORT" "panel HTTP" 1
  check_port "$HTTPS_PORT" "panel HTTPS" 1
  if port_busy "$DNS_PORT"; then
    if [ "$DNS_PORT" = 53 ] && ss -lntuH '( sport = :53 )' | grep -q '127.0.0.53'; then
      if [ "$CHECK_ONLY" = 1 ]; then warn "port 53 is held by the systemd-resolved stub listener (the installer can turn it off with your approval)"
      elif ask "Port 53 is held by the systemd-resolved stub listener, which the panel's DNS server needs. Turn the stub off? (the server keeps resolving names)" APPROVE_RESOLVED; then NEED_RESOLVED_FIX=1
      else fail "port 53 is used by systemd-resolved (re-run with --fix-resolved, or choose --dns-port N, but then public DNS delegation will not work)"; fi
    else fail "port $DNS_PORT (DNS) is already in use; free it or choose --dns-port N"; fi
  else ok "port $DNS_PORT free (DNS)"; fi
  # mail is optional (installed later from the panel); only report, because the ports can be shifted
  for p in 25 465 587 993 995; do
    mp=$((p + MAIL_OFFSET))
    port_busy "$mp" && warn "mail port $mp is in use; if you plan to run a mail server, use --mail-port-offset N or free it"
  done
fi

MAP_COUNT="$(sysctl -n vm.max_map_count 2>/dev/null || echo 0)"
if [ "$MAP_COUNT" -ge 262144 ]; then ok "vm.max_map_count $MAP_COUNT"
elif ask "vm.max_map_count is $MAP_COUNT; Elasticsearch/OpenSearch databases need 262144. Raise it?" APPROVE_SYSCTL; then NEED_SYSCTL=1
else warn "vm.max_map_count is $MAP_COUNT: Elasticsearch/OpenSearch databases will not start (the other engines are unaffected; --fix-sysctl raises it)"; fi

# ---------------------------------------------------------------- verdict of the checks
step "Result of the checks"
echo "  ${#FAILS[@]} problem(s), ${#WARNS[@]} warning(s)"
if [ "${#FAILS[@]}" -gt 0 ]; then echo; echo "Fix these and run the installer again:"; for f in "${FAILS[@]}"; do echo "  - $f"; done; exit 1; fi
[ "$CHECK_ONLY" = 1 ] && { echo "Nothing was changed (--check)."; exit 0; }

# ---------------------------------------------------------------- from here on, log (but never log the password)
exec 3>&1
if [ "$DRY" = 0 ]; then ( umask 077; : > "$LOG" ); exec > >(tee -a "$LOG") 2>&1; echo "Log: $LOG"; fi

# ---------------------------------------------------------------- 4. prepare the host
step "Preparing the host"
if [ "${NEED_PKGS:-0}" = 1 ]; then run apt-get update -qq; run apt-get install -y -qq curl openssl gawk iproute2 ca-certificates; fi
[ "${NEED_DOCKER_INSTALL:-0}" = 1 ] && install_docker
if [ "${NEED_RESOLVED_FIX:-0}" = 1 ]; then
  echo "Turning off the systemd-resolved stub listener"
  if [ "$DRY" = 1 ]; then echo "  [dry-run] write /etc/systemd/resolved.conf.d/panel.conf, relink /etc/resolv.conf, restart systemd-resolved"
  else mkdir -p /etc/systemd/resolved.conf.d && printf '[Resolve]\nDNSStubListener=no\n' > /etc/systemd/resolved.conf.d/panel.conf
    ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf; systemctl restart systemd-resolved; fi
fi
if [ "${NEED_SYSCTL:-0}" = 1 ]; then
  echo "Raising vm.max_map_count to 262144"
  if [ "$DRY" = 1 ]; then echo "  [dry-run] sysctl -w vm.max_map_count=262144 and persist it in /etc/sysctl.d/99-panel.conf"
  else sysctl -w vm.max_map_count=262144 >/dev/null && printf 'vm.max_map_count=262144\n' > /etc/sysctl.d/99-panel.conf; fi
fi
[ "${NEED_PKGS:-0}${NEED_DOCKER_INSTALL:-0}${NEED_RESOLVED_FIX:-0}${NEED_SYSCTL:-0}" = 0000 ] && ok "nothing to prepare"

# ---------------------------------------------------------------- 5. configuration and secrets
step "Configuration"
NEW_INSTALL=0; ADMIN_PASSWORD=""
if [ -f .env ]; then
  ok "found an existing .env: its secrets and settings are kept (flags for ports and email are not applied; edit .env to change them)"
else
  NEW_INSTALL=1
  if [ -z "$PUBLIC_IP" ]; then
    PUBLIC_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')"
    [ -z "$PUBLIC_IP" ] || echo "  public address for DNS records: $PUBLIC_IP (change PANEL_PUBLIC_IP in .env if this server is behind NAT)"
  fi
  if [ "$DRY" = 1 ]; then echo "  [dry-run] generate .env with random secrets and these settings: admin $ADMIN_EMAIL, ports $HTTP_PORT/$HTTPS_PORT/$DNS_PORT, public IP ${PUBLIC_IP:-unset}, mail offset $MAIL_OFFSET"
  else
    ./deploy/gen-env.sh .env >/dev/null
    ADMIN_PASSWORD="$(openssl rand -base64 24 | tr -d '\n/+=' | cut -c1-20)Aa1!"
    {
      printf 'ADMIN_EMAIL=%s\nADMIN_PASSWORD=%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
      printf 'PANEL_HTTP_PORT=%s\nPANEL_HTTPS_PORT=%s\nPANEL_DNS_PORT=%s\n' "$HTTP_PORT" "$HTTPS_PORT" "$DNS_PORT"
      [ -z "$PUBLIC_IP" ] || printf 'PANEL_PUBLIC_IP=%s\n' "$PUBLIC_IP"
      [ -z "$ACME_EMAIL" ] || printf 'ACME_EMAIL=%s\n' "$ACME_EMAIL"
      [ "$MAIL_OFFSET" = 0 ] || printf 'MAIL_PORT_OFFSET=%s\n' "$MAIL_OFFSET"
    } >> .env
    chmod 600 .env
    ok "wrote .env (readable by root only) with generated secrets"
  fi
fi
# the ports the rest of this script uses come from .env when it already existed
if [ "$NEW_INSTALL" = 0 ]; then
  envval() { grep -E "^$1=" .env | tail -1 | cut -d= -f2-; }
  HTTP_PORT="$(envval PANEL_HTTP_PORT)"; HTTP_PORT="${HTTP_PORT:-8080}"
  HTTPS_PORT="$(envval PANEL_HTTPS_PORT)"; HTTPS_PORT="${HTTPS_PORT:-8443}"
  DNS_PORT="$(envval PANEL_DNS_PORT)"; DNS_PORT="${DNS_PORT:-5300}"
fi

# ---------------------------------------------------------------- 6. firewall
step "Firewall"
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
  PORTS=("$HTTP_PORT/tcp" "$HTTPS_PORT/tcp" "$DNS_PORT/tcp" "$DNS_PORT/udp")
  if ask "ufw is active. Allow ${PORTS[*]} through it?" APPROVE_FIREWALL; then for p in "${PORTS[@]}"; do run ufw allow "$p" >/dev/null; done; ok "ports allowed"
  else cmds=""; for p in "${PORTS[@]}"; do cmds="$cmds ufw allow $p;"; done; warn "ufw is active and blocks the panel from outside until you run:$cmds"; fi
else ok "no active ufw firewall found; if your provider has a cloud firewall, open ${HTTP_PORT}, ${HTTPS_PORT} and ${DNS_PORT} (tcp+udp) there"; fi

# ---------------------------------------------------------------- 7. deploy and wait
step "Starting the panel (the first build takes several minutes)"
run docker compose up -d --build
if [ "$DRY" = 1 ]; then
  echo; echo "Dry run finished. Nothing was changed."; exit 0
fi

echo -n "Waiting for the API"
for _ in $(seq 1 120); do [ "$(docker compose ps api --format '{{.Health}}' 2>/dev/null)" = healthy ] && break; echo -n .; sleep 3; done
echo
[ "$(docker compose ps api --format '{{.Health}}' 2>/dev/null)" = healthy ] || die "the API did not become healthy. See: docker compose -f $ROOT/docker-compose.yml logs api"

echo -n "Waiting for the web server"
up=0; for _ in $(seq 1 60); do
  h="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${HTTP_PORT}/api/health" 2>/dev/null || true)"
  w="$(curl -sS -m 5 -o /dev/null -w '%{http_code}' "http://127.0.0.1:${HTTP_PORT}/" 2>/dev/null || true)"
  if [ "$h" = 200 ] && [[ "$w" =~ ^(200|301|302|307|308)$ ]]; then up=1; break; fi
  echo -n .; sleep 2
done
echo
[ "$up" = 1 ] || die "the panel started but does not answer on port ${HTTP_PORT} (API ${h:-none}, pages ${w:-none}). See: docker compose logs nginx web"
ok "the panel answers on port ${HTTP_PORT}"

# ---------------------------------------------------------------- 8. summary (the password goes to the terminal only, never to the log)
HOST="$(hostname -I 2>/dev/null | awk '{print $1}')"; HOST="${PUBLIC_IP:-${HOST:-localhost}}"
SHOW_PORT=""; [ "$HTTP_PORT" = 80 ] || SHOW_PORT=":$HTTP_PORT"
{
  echo
  echo "================================================================"
  echo " The panel is running:  http://${HOST}${SHOW_PORT}/"
  if [ "$NEW_INSTALL" = 1 ]; then
    echo " Sign in with:          ${ADMIN_EMAIL}"
    echo " Password:              ${ADMIN_PASSWORD}"
    echo " (shown once; it is also stored in ${ROOT}/.env, readable by root only)"
  else
    echo " Existing installation updated; sign in with your own account."
  fi
  echo "================================================================"
  echo
  echo "Next steps"
  echo "  1. Sign in, change the password and turn on two-factor sign-in."
  echo "  2. KEEP A COPY OF MASTER_KEY from ${ROOT}/.env somewhere off this server."
  echo "     Backups and every stored secret are encrypted with it and it is in no backup."
  echo "  3. Add the panel's own domain (Domains), get its certificate, then set COOKIE_SECURE=true"
  echo "     in .env and run: docker compose up -d"
  echo "  4. Set up a backup target and schedule (Backups)."
  echo "  5. After you have signed in, delete the ADMIN_PASSWORD line from .env."
  echo "  Checks that passed with warnings: ${#WARNS[@]}. Log: $LOG"
} >&3
