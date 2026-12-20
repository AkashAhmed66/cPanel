# End-to-end tests

These tests drive a **running stack** through its front door (nginx on port 8080), the way a browser or an API script would. They create real containers, so they need Docker and the stack up:

```
docker compose up -d          # the panel at http://localhost:8080
pnpm e2e                      # runs everything in e2e/
pnpm e2e e2e/access           # or one file
```

Settings (all optional): `E2E_BASE_URL` (default `http://localhost:8080`), `E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD` (default: the development login in `credentials.md`).

| File | What it covers |
| --- | --- |
| `e2e/access.e2e.ts` | health, security headers, wrong password and no-session refusals, login/logout, cross-site write refused (CSRF), a viewer can look but not change or raise their own access, administrators cannot create a super administrator, disabled accounts, API tokens (scopes, shown once, session-only routes, revoke, rate limit 429 + Retry-After, highest permissions refused), OpenAPI document |
| `e2e/workloads.e2e.ts` | compose validation, deploy a real application, secret values never returned, stop / start / restart, deployment history, removal; create a real Redis database, take a backup, delete it |
| `e2e/backups.e2e.ts` | local backup target, invalid input refused, encrypted backup of the panel and DNS, verification of the stored copy, restore preview, wrong confirmation and panel-database restore refused, cleanup |

Each file removes only what it created (names carry a random suffix). If a run is killed half way, look for containers and records named `e2e-…`.

## Needs the internet

Creating a database or an application pulls its image from the registry. If the network drops, creation fails with a registry error; the database test retries that case up to three times, and anything else fails the run.

## Not covered here

Mail delivery, certificates from a public CA and DNS from the internet need real domains and open ports, so they are checked by hand (see `docs/email.md`, `docs/domains.md`). The browser UI is covered by the web unit tests, not by a browser driver.
