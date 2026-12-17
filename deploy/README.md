# Server install

`sudo ./deploy/install.sh` on Ubuntu/Debian x86-64 (>= 2 GB RAM, >= 20 GB disk, Docker + Compose v2). It generates random secrets and a random admin password into `.env`, runs `docker compose up -d --build`, waits for health and prints the login once. Untested end to end; needs a clean Linux VM.

For local use just run `docker compose up --build` in the repo root (see `credentials.md`).

Notes: the agent is the only container with the Docker socket. Inside a container it reports container-visible metrics, so the disk list is empty until it is run natively (systemd unit in `agent/deploy/`). Set `COOKIE_SECURE=true` once served over HTTPS (Phase 3).
