#!/usr/bin/env bash
# Panel installer v0 (all-container). Run as root on Ubuntu/Debian x86-64 from a checkout of the repo.
# Env: ADMIN_EMAIL (default admin@localhost.localdomain), PANEL_HTTP_PORT (default 80)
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

./deploy/gen-env.sh .env
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@localhost.localdomain}"
ADMIN_PASSWORD="$(openssl rand -base64 24 | tr -d '\n/+=' | cut -c1-20)Aa1!"
printf 'ADMIN_EMAIL=%s\nADMIN_PASSWORD=%s\nPANEL_HTTP_PORT=%s\nPANEL_HTTPS_PORT=%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" "$PORT" "${PANEL_HTTPS_PORT:-443}" >> .env
docker compose up -d --build

echo -n "Waiting for API health"
for _ in $(seq 1 90); do
  [ "$(docker compose ps api --format '{{.Health}}')" = healthy ] && { echo " ok"; break; }; echo -n .; sleep 2
done
[ "$(docker compose ps api --format '{{.Health}}')" = healthy ] || die "API not healthy; run: docker compose -f $PWD/docker-compose.yml logs api"

echo; echo "Panel: http://$(hostname -I | awk '{print $1}'):$PORT/"
echo "Login: $ADMIN_EMAIL / $ADMIN_PASSWORD   (shown once; change it and enable 2FA)"
