#!/usr/bin/env bash
# Panel installer v0 (all-container). Run as root on Ubuntu/Debian x86-64 from a checkout of the repo.
# Env: ADMIN_EMAIL (default admin@localhost.localdomain), PANEL_HTTP_PORT (default 80), PANEL_DNS_PORT (default 53), PANEL_FIX_RESOLVED=1, PANEL_FIX_SYSCTL=1
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
die() { echo "ERROR: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "run as root"
. /etc/os-release; case "${ID:-}" in ubuntu|debian) ;; *) die "unsupported OS '${ID:-?}' (need Ubuntu/Debian)";; esac
[ "$(uname -m)" = x86_64 ] || die "unsupported CPU $(uname -m) (need x86-64)"
[ "$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)" -ge 1900 ] || die "need >= 2 GB RAM"
[ "$(df --output=avail -BG / | tail -1 | tr -dc 0-9)" -ge 20 ] || die "need >= 20 GB free disk"
command -v docker >/dev/null || die "Docker not installed"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 not installed"
PORT="${PANEL_HTTP_PORT:-80}"
for p in "$PORT" 443; do ss -ltn "( sport = :$p )" | grep -q LISTEN && die "port $p already in use"; done

# Port 53 (the panel's DNS server). On Ubuntu/Debian, systemd-resolved listens on 127.0.0.53:53, which blocks it.
DNS_PORT="${PANEL_DNS_PORT:-53}"
if ss -lntu "( sport = :$DNS_PORT )" 2>/dev/null | grep -q .; then
  if [ "$DNS_PORT" = 53 ] && ss -lntu "( sport = :53 )" | grep -q '127.0.0.53'; then
    if [ "${PANEL_FIX_RESOLVED:-}" = 1 ]; then
      echo "Disabling the systemd-resolved stub listener so the panel's DNS server can use port 53"
      mkdir -p /etc/systemd/resolved.conf.d && printf '[Resolve]\nDNSStubListener=no\n' > /etc/systemd/resolved.conf.d/panel.conf
      ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf; systemctl restart systemd-resolved
    else
      die "port 53 is used by systemd-resolved. Re-run with PANEL_FIX_RESOLVED=1 to disable its stub listener (the server keeps resolving names), or choose another port with PANEL_DNS_PORT=<port> (then public DNS delegation will not work)."
    fi
  else die "port $DNS_PORT is already in use; free it or set PANEL_DNS_PORT"; fi
fi

# Elasticsearch/OpenSearch need vm.max_map_count >= 262144 on the host. Only a warning: the other engines do not care.
MAP_COUNT="$(sysctl -n vm.max_map_count 2>/dev/null || echo 0)"
if [ "$MAP_COUNT" -lt 262144 ]; then
  if [ "${PANEL_FIX_SYSCTL:-}" = 1 ]; then
    echo "Raising vm.max_map_count to 262144 (needed by Elasticsearch/OpenSearch)"
    sysctl -w vm.max_map_count=262144 >/dev/null && printf 'vm.max_map_count=262144\n' > /etc/sysctl.d/99-panel.conf
  else
    echo "NOTE: vm.max_map_count is $MAP_COUNT. Elasticsearch/OpenSearch databases will not start until it is 262144 or more."
    echo "      Re-run with PANEL_FIX_SYSCTL=1 to set it now and persist it."
  fi
fi

./deploy/gen-env.sh .env
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@localhost.localdomain}"
ADMIN_PASSWORD="$(openssl rand -base64 24 | tr -d '\n/+=' | cut -c1-20)Aa1!"
printf 'ADMIN_EMAIL=%s\nADMIN_PASSWORD=%s\nPANEL_HTTP_PORT=%s\nPANEL_HTTPS_PORT=%s\nPANEL_DNS_PORT=%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" "$PORT" "${PANEL_HTTPS_PORT:-443}" "$DNS_PORT" >> .env
docker compose up -d --build

echo -n "Waiting for API health"
for _ in $(seq 1 90); do
  [ "$(docker compose ps api --format '{{.Health}}')" = healthy ] && { echo " ok"; break; }; echo -n .; sleep 2
done
[ "$(docker compose ps api --format '{{.Health}}')" = healthy ] || die "API not healthy; run: docker compose -f $PWD/docker-compose.yml logs api"

echo; echo "Panel: http://$(hostname -I | awk '{print $1}'):$PORT/"
echo "Login: $ADMIN_EMAIL / $ADMIN_PASSWORD   (shown once; change it and enable 2FA)"
