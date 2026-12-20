#!/usr/bin/env bash
# Tests deploy/update.sh in a throwaway Ubuntu container: a real git repository, a mocked `docker compose`. Needs Docker and the internet
# (the container installs git and jq); changes nothing on this machine.   ./deploy/test-update.sh [ubuntu:24.04]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export MSYS_NO_PATHCONV=1
exec docker run --rm -v "$HERE:/src/deploy:ro" "${1:-ubuntu:latest}" bash /src/deploy/test/update-scenarios.sh
