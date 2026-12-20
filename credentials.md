# Default credentials (development)

| What | Value |
|---|---|
| Panel URL | http://localhost:8080 |
| Admin email | `admin@example.com` |
| Admin password | `Admin@Panel2026` |
| Role | super_admin (all permissions) |

Created automatically on first `docker compose up` by the `bootstrap` service. It does nothing if a super admin already exists, so changing the password in the UI is safe.

## Infrastructure defaults (internal to Docker, not published)
| Service | Value |
|---|---|
| Postgres | user `panel`, password `panel-dev-password`, db `panel` |
| Redis | no password, internal network only |
| Agent token | `dev-only-agent-token-change-me-0123456789` |
| PowerDNS API key | `dev-only-pdns-api-key-change-me-0123456789` (internal; the DNS server itself is on port `5300` locally, 53 on a server) |

## Change them
Override any of these via environment variables or a `.env` file next to `docker-compose.yml`: `ADMIN_EMAIL`, `ADMIN_PASSWORD` (min 10 chars), `POSTGRES_PASSWORD`, `SESSION_SECRET` (min 32), `MASTER_KEY` (32 bytes base64), `AGENT_TOKEN` (min 16), `PDNS_API_KEY` (min 16), `PANEL_DNS_PORT`, `PANEL_HTTPS_PORT`, `PANEL_PUBLIC_IP`, `ACME_EMAIL`, `ACME_STAGING`, `PANEL_HTTP_PORT`. The admin password only applies on first start; to reset everything: `docker compose down -v`.

**Do not expose these defaults on a public server.** For one, use `deploy/install.sh`, which generates random secrets and a random admin password.

## Keep a copy of the master key

Backups (Backups page, `docs/backups.md`) and every stored secret are encrypted with `MASTER_KEY`. It is not inside any backup. Without it a backup cannot be read, so store a copy of your real `MASTER_KEY` (from `.env`) somewhere other than this server. The development default in `docker-compose.yml` must never be used on a real server.
