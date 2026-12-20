#!/usr/bin/env bash
# Tests deploy/install.sh in a throwaway Ubuntu container with mocked system tools. Needs Docker; no changes to this machine.
#   ./deploy/test-install.sh [ubuntu:24.04]
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="${1:-ubuntu:latest}"
export MSYS_NO_PATHCONV=1
exec docker run --rm -v "$HERE:/src/deploy:ro" "$IMAGE" bash /src/deploy/test/scenarios.sh
