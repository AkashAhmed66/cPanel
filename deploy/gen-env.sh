#!/usr/bin/env bash
# Generates deploy/.env with fresh secrets (never overwrites). Usage: ./deploy/gen-env.sh [path]
set -euo pipefail
OUT="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/.env}"
[ -e "$OUT" ] && { echo "$OUT exists; keeping it"; exit 0; }
rand() { openssl rand -base64 "$1" | tr -d '\n/+=' | cut -c1-"$2"; }
umask 077
PG="$(rand 32 32)"; TOKEN="$(rand 48 48)"
cat > "$OUT" <<EOF
POSTGRES_PASSWORD=$PG
DATABASE_URL=postgresql://panel:$PG@postgres:5432/panel
REDIS_URL=redis://redis:6379
SESSION_SECRET=$(rand 64 64)
MASTER_KEY=$(openssl rand -base64 32)
AGENT_URL=http://agent:7788
AGENT_TOKEN=$TOKEN
PDNS_API_KEY=$(rand 48 48)
PORT=4000
# Set to true once the panel is served over HTTPS
COOKIE_SECURE=false
EOF
echo "wrote $OUT"
