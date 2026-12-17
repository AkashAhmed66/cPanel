# Spec: Unified Self-Hosted Hosting, Deployment & Infrastructure Control Panel

Source: SRS/PRD supplied by the user (32 sections). This document is my understanding of it, with gaps, risks and proposed decisions called out. Items marked **[DECIDE]** need user confirmation.

## 1. What this is
A self-hosted, single-server platform (Ubuntu/Debian, Docker-based) combining cPanel/Plesk (hosting admin), Coolify (git/Docker deployment), Cloudflare-style DNS, a full mail stack (Stalwart + Roundcube), DB provisioning, CI/CD, web terminal, file manager, monitoring, backups and an API. UI in the style of Linear/Coolify.

## 2. Actors & roles
Super Admin, Administrator, Developer, DB Admin, Email Admin, Viewer. Permissions are configurable (so: permission-based RBAC with roles as default permission sets, not hardcoded role checks). API tokens carry scoped permissions.

## 3. Components
| Component | Tech (per SRS) | Responsibility |
|---|---|---|
| Frontend | Next.js, React, TS, Tailwind, shadcn/ui, TanStack Query, Zustand, xterm.js, Monaco, Recharts | UI |
| Backend API | NestJS, TS, REST + WS, OpenAPI | Auth, RBAC, business logic, orchestration, audit |
| Worker/Scheduler | BullMQ on Redis | Builds, deploys, ACME, backups, DNS sync, monitoring, cleanup |
| Host Agent | Go, systemd service, restricted HTTP/gRPC | Docker, NGINX, firewall, metrics, host services, backups, PTY |
| Data | PostgreSQL, Redis | Platform DB, queue/cache |
| Infra services | NGINX, PowerDNS, Stalwart, Roundcube, Prometheus, Grafana, Loki, ACME client | Managed via service definitions |

## 4. Functional modules (summary of SRS §4–21)
1. **Auth/Users** — login, 2FA (TOTP + recovery codes), password reset/change, sessions, login history, rate limit, audit log.
2. **Deployment engine** — 5 methods: GitHub (OAuth/App, webhooks, PR previews, private repos), generic Git (SSH/HTTPS), manual upload (zip/tar/tar.gz), Dockerfile, Compose, prebuilt image (any OCI registry). Framework detection (suggest + override), env/build args, limits, health checks, restart policy, lifecycle (create/deploy/redeploy/start/stop/restart/suspend/delete/clone/rollback/logs), zero-downtime rolling swap via NGINX upstream.
3. **Docker UI** — containers, images, volumes, networks, Compose stacks, exec terminal, unused-resource cleanup, volume-in-use protection.
4. **NGINX** — generated server blocks, custom config editor, version history, validate, graceful reload, rollback, log viewers, WebSocket, caching, gzip, rate limit.
5. **Domains & DNS** — external-DNS verification and nameserver delegation; PowerDNS authoritative zones/records (A, AAAA, CNAME, MX, TXT, NS, SRV, CAA, PTR, SOA), import/export, propagation checks.
6. **SSL** — Let's Encrypt, HTTP-01 + DNS-01, wildcard, custom/imported certs, auto-renew, expiry monitoring, revoke.
7. **Email** — Stalwart + Roundcube auto-install; domains, mailboxes, quotas, aliases, forwarders, catch-all, DKIM/SPF/DMARC generation from real server state, deliverability checks (MX, rDNS, blacklist, TLS), queue/log views.
8. **Databases** — PostgreSQL, MySQL, MariaDB, MongoDB, Redis, Valkey, SQLite (app-managed), Elasticsearch, OpenSearch, ClickHouse; provisioning, connection strings, optional external access, admin tools (pgAdmin, Adminer, Mongo Express, RedisInsight) as optional services.
9. **CI/CD** — webhook-triggered pipelines, visual builder + YAML, steps (checkout→deps→lint→test→build→image→deploy→health→notify), approvals, schedules, caching, artifacts, secrets, retry, rollback.
10. **Server admin** — web terminal (4 modes), file manager, firewall (ufw/nftables), processes, service installer wizard, centralized logs.
11. **Monitoring/alerts/notifications** — host + app metrics, alert rules, dashboard/email/webhook/Telegram/Discord.
12. **Backups** — apps, compose, env, DB dumps, mail, DNS, SSL metadata, platform config; manual/scheduled/full/incremental; local/SFTP/S3; encrypted; integrity check; restore (incl. full-system).
13. **Public API** — REST, tokens (scoped, expiring, revocable), rate limits, OpenAPI docs, outbound webhooks.
14. **Installer** — host checks, Docker install (with approval), secrets generation, core deploy, health checks, wizard.

## 5. Non-goals (v1)
Multi-server orchestration, Kubernetes, cloud provisioning, registrar/reseller ops, billing, domain purchasing. Architecture must not block them.

## 6. Gaps, ambiguities and risks found in the SRS
| # | Finding | Impact | Proposed handling |
|---|---|---|---|
| R1 | **NGINX is both "HOST NGINX" (diagram) and a container (§23.1).** | Affects ports 80/443, agent design | **[DECIDE]** D1 below |
| R2 | **Host agent + Docker access = root-equivalent.** Compromise of agent = full server. | Highest security risk | Unix-socket or mTLS-only listener, no TCP exposure, op allowlist, per-op schema validation, audit every call, no generic exec endpoint except PTY gated to Super Admin |
| R3 | **Port 25 outbound is blocked by most VPS/cloud providers**; needs rDNS/PTR and clean IP. | Mail may not deliver | Installer preflight check for port 25 egress + rDNS; prominent warning (SRS §11.7 already requires it) |
| R4 | **Port 53 conflicts with `systemd-resolved` on Ubuntu.** | PowerDNS won't bind | Installer disables the stub listener safely or binds to the public IP only |
| R5 | **Port 80/443 shared** by panel, apps, ACME HTTP-01, Roundcube. | Routing | Single NGINX owns 80/443; everything else behind it |
| R6 | **Scope is enormous** (≈ 10 products). Phases 1–8 are sequential but each is months of work. | Delivery risk | Vertical-slice order, MVP = Phases 1–3 (see plan) |
| R7 | "Full Administrator Terminal" and "Docker Host Terminal" imply host PTY. | Security | PTY lives in agent, Super Admin only, session recording optional, re-auth required |
| R8 | **Self-management paradox**: panel deploys/updates containers that include itself; update mechanism must not kill itself mid-update. | Upgrade safety | Updater runs as a separate one-shot container/agent task |
| R9 | **Build workload on the same server** as production apps. | Resource starvation | Build concurrency limit + cgroup limits on build containers |
| R10 | **Zero-downtime** requires health checks, stateless apps, spare RAM. | Expectations | Per-app opt-in; document caveats (SRS requires this) |
| R11 | "Preserve user Compose files without modifying behavior" conflicts with injecting networks/labels for routing. | Routing for Compose | Inject only via an additive override file (`-f compose.yml -f platform.override.yml`), shown to user |
| R12 | Secrets in env vars vs. backups: backups contain secrets. | Backup security | Encrypted-at-rest backups, key held separately |
| R13 | DB external access (§12.3) + firewall + auth. | Exposure | Off by default; opens firewall port only with explicit confirm |
| R14 | Mail: Stalwart is chosen but SRS also permits swapping to Mailcow. | Abstraction | Define a `MailProvider` interface; Stalwart is first impl |
| R15 | SQLite listed as "database" but is file-based. | UI consistency | Treat as per-app volume feature, not an instance |
| R16 | Windows dev machine, Linux-only target (agent, ufw, systemd). | Dev workflow | Develop agent against Docker Desktop/WSL2; run integration tests in Linux containers/VM |

## 7. Proposed decisions needing confirmation [DECIDE]
- **D1 NGINX placement.** Recommended: NGINX runs as a container with `network_mode: host`, configs in a shared volume; the agent writes configs and runs `nginx -t` / `nginx -s reload` via Docker exec. Alternative: host-installed NGINX (package), agent manages via systemctl. Container keeps install self-contained; host package is closer to the diagram.
- **D2 Repo layout.** Recommended: one monorepo — pnpm workspaces for `apps/web`, `apps/api`, `apps/worker`, `packages/*`; Go module in `agent/`; `deploy/` for Compose + installer.
- **D3 Buildpacks.** Recommended: Dockerfile first, then Railpack/Nixpacks as "auto-build" for non-Dockerfile repos.
- **D4 ACME client.** Recommended: embed `lego` (Go) in the agent for issuance; worker schedules renewals.
- **D5 ORM/migrations.** Recommended: Drizzle or Prisma with versioned SQL migrations. (Prisma is more familiar in NestJS; Drizzle lighter.) Pick Prisma unless you object.
- **D6 Auth.** Recommended: server-side sessions (httpOnly cookie, Redis) for UI; hashed API tokens for API; Argon2id; TOTP.
- **D7 Agent transport.** Recommended: gRPC over mTLS on an internal Docker network port **or** unix socket shared into the API container; no public binding.
- **D8 Milestone target.** Build Phase 1 first, ship a demo, then proceed phase by phase (as the SRS says).
- **D9 License/branding/name.** Not specified; a working name is needed (placeholder: `panel`).

## 8. Acceptance
As in SRS §30 (checklist carried into `tasks.md` as per-phase exit criteria).
