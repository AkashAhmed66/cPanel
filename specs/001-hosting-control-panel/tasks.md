# Tasks: Hosting Control Panel

Format: `T### [P] [Area] description` — `[P]` = parallelizable with neighbours. Each phase ends with an **Exit gate**. Nothing here is started.

## Phase 0 — Setup
- T001 Confirm decisions D1–D9 (spec.md) and record as ADRs in `docs/adr/`
- T002 Init monorepo: pnpm workspaces, `apps/{web,api,worker}`, `packages/shared`, Go module `agent/`
- T003 [P] TypeScript, ESLint, Prettier, commit hooks config
- T004 [P] CI pipeline (lint, unit tests, Go test, build images)
- T005 [P] Dev `docker-compose.dev.yml` (postgres, redis) + Makefile/scripts for Windows/WSL
- T006 [P] Project docs skeleton (architecture, security model, contributing)

## Phase 1 — Foundation
### Data & backend
- T010 Postgres schema v1 + migrations: users, roles, permissions, sessions, audit_logs, system_settings, api_tokens
- T011 NestJS bootstrap: config, structured logging w/ secret redaction, global error filter, OpenAPI
- T012 Auth: Argon2id login/logout, server sessions (Redis), session expiry, login rate limiting
- T013 Password reset + change flows (email via SMTP setting)
- T014 TOTP 2FA + recovery codes
- T015 Login history + audit log service (redacting)
- T016 RBAC: permission catalog, role CRUD, guards, seed 6 default roles
- T017 Users CRUD + admin bootstrap
- T018 Secret store (envelope encryption, master key loader, rotation hook)
- T019 [P] BullMQ setup, worker app, scheduler skeleton
### Host agent
- T020 Agent skeleton (Go): systemd unit, config, structured logs
- T021 Agent transport + auth (mTLS/unix socket), op allowlist, request validation
- T022 Agent: Docker ops (containers list/inspect/start/stop/restart/logs stream/stats)
- T023 Agent: host metrics (CPU, RAM, disk, I/O, net, load, uptime, processes, ports)
- T024 Shared agent client in `packages/shared` + API integration + health endpoint
- T025 Agent integration tests against real Docker
### Frontend
- T030 Next.js app shell: Tailwind, shadcn/ui, theme (dark/light), sidebar (permission-aware), breadcrumbs, command palette/shortcuts
- T031 Login, 2FA, reset, profile/security pages
- T032 Users & roles pages
- T033 Dashboard: live CPU/RAM/disk/net charts with time range, container counts, events
- T034 Shared UI kit: data tables, toasts, confirm dialogs, skeletons, empty states
### Deployment of the panel itself
- T040 Production `deploy/docker-compose.yml` (web, api, worker, postgres, redis, nginx)
- T041 Installer v0: OS/CPU/RAM/disk/Docker/port checks, secret generation, agent install, compose up, health check
- T042 Basic NGINX for the panel hostname
**Exit gate:** installable via script; admin login + 2FA; RBAC enforced; dashboard live.

## Phase 2 — Application Deployment Engine
**Status (slices 2a + 2b, verified against real Docker):** DONE = T100, T101, T105, T106, T107 (classic builder, 2 GB cap, 2 concurrent), T108 (generated Dockerfiles for Node/Python/Go/PHP/static instead of Railpack), T110 (ports, named volumes, limits, restart), T111 (paste a compose file; policy-checked after `docker compose config`; deploy/update/restore-on-failure, start/stop/restart, per-service logs, delete with optional volume removal; prebuilt images only, no `build:`), T112 (encrypted registry credentials auto-matched by image host, used for pulls, builds and compose; login verified with the registry), T113, T114 (no clone/suspend), T115, T118 (image, upload, git and compose wizards; app detail). PARTIAL = T103 (HTTPS token only, no SSH keys), T116 (polling, not WebSockets; no retention). NOT STARTED = T102 (GitHub App/OAuth), T104 (webhooks), T109, T117 (PR previews), T119 (per-language fixtures); compose from git/upload (with `build:`). Exit gate: image, upload, git, compose and registry deploys all work with logs and rollback; GitHub App, webhooks and PR previews are outside this gate's core and remain open.
- T100 Schema: projects, applications, application_sources, deployments, build_logs, env vars (encrypted)
- T101 Projects & Applications CRUD API + UI (list, create wizard)
- T102 GitHub App/OAuth integration + repo/branch/commit listing, private repo access
- T103 Generic Git (HTTPS token, SSH deploy keys) + key management
- T104 Webhook receiver (signature verified) + push-to-deploy
- T105 Manual upload (zip/tar/tar.gz) with safe extraction (zip-slip, size/limits) + root selection
- T106 Framework detector (package.json, composer.json, requirements, pyproject, pom, gradle, go.mod, Cargo, Gemfile, csproj, mix.exs) → suggestions, overridable
- T107 Build engine: BuildKit via agent, build args, custom Dockerfile/context/tags, cgroup-limited, concurrency cap
- T108 Auto-build for repos without Dockerfile (Railpack/Nixpacks) [per D3]
- T109 Static-site build path
- T110 Container runtime config: ports, volumes, networks, limits, restart policy, healthcheck
- T111 Compose deployment: upload/paste/git, validate (`compose config`), override file, stack lifecycle, per-service logs/update
- T112 Prebuilt image deploy + registries (Docker Hub, GHCR, GitLab, private) with encrypted creds
- T113 Deployment job: build→start→health→swap→retire; failure keeps old version
- T114 Lifecycle: start/stop/restart/suspend/delete/clone/redeploy
- T115 Rollback to previous deployment (retain images/config snapshot)
- T116 Log streaming (build + runtime) via WS, retention
- T117 PR preview deployments
- T118 UI: app detail (overview, deployments, logs, env, settings), deploy wizards for all 5 methods
  - Added later: the sidebar's **Git Repositories** and **Deployment History** pages (they had been greyed-out placeholders since Phase 1): every deployment of every application with filters and paging, and every Git application with the live commit and the latest attempt. Git builds now record the commit that was built (id and subject, also for failed builds, kept on rollbacks); the history links to the build log. Tested with API tests, Go tests for reading the commit, and a live deployment of a public repository on the running stack; the web pages are tested with unit tests and a production build but have not been viewed in a browser against the running stack (its web image could not be rebuilt).
- T119 Tests: each language fixture (Node, PHP, Python, Java, Go, Rust, Ruby, .NET, Elixir, static) deploys
**Exit gate:** all five methods deploy; logs; rollback.

## Phase 3 — NGINX, Domains, DNS, SSL
**Status (slices 3a + 3b, verified against real nginx, Docker, PowerDNS and a Pebble ACME CA):** ALL TASKS DONE for the single-server scope. T200-T205, T210-T212 as in 3a. T201: proxy, WebSocket, headers, gzip, body size, rate limit, HSTS, HTTPS redirect, static-asset cache, custom response headers, redirect-only domains, alternative names; static sites are served by an application (an nginx container built from an uploaded site) behind the proxy rather than from a panel-managed directory (no file manager yet). T206 PowerDNS on Postgres as a compose service with the port-53 installer preflight (systemd-resolved handled with an explicit opt-in). T207 zones/records for A, AAAA, CNAME, MX, TXT, NS, SRV, CAA, PTR and SOA edit, per-type validation, CNAME rules, search/filter, BIND import/export, propagation check against the local server and public resolvers. T208 delegation status, registrar nameserver instructions and glue-record guidance. T209 HTTP-01 and DNS-01 (via PowerDNS), wildcard and multi-name certificates; a wildcard certificate can serve covered subdomains. Also: the panel's own hostname can be served over HTTPS. Not covered: DNSSEC, zone transfers/secondary DNS, DNS-01 for zones hosted elsewhere (provider APIs), and ownership verification by anything other than a TXT record.
- T200 Schema: domains, dns_zones, dns_records, ssl_certificates, nginx config versions
- T201 NGINX generator (templates: proxy, static, WebSocket, headers, limits, gzip, cache, rate limit)
- T202 Apply pipeline: write → `nginx -t` → graceful reload → rollback on failure; config version history
- T203 Custom config editor (Monaco) with backup + explicit approval flow
- T204 Access/error log viewers, proxy health status
- T205 Domains: add/remove, ownership verification, external-DNS record guidance + verification
- T206 PowerDNS deploy via service definition; Postgres backend; port-53 preflight (resolved stub)
- T207 DNS zones/records API+UI (all record types, TTL, search/filter, import/export, validation, propagation check)
- T208 Nameserver delegation flow + glue record guidance
- T209 ACME (lego): HTTP-01 + DNS-01 (via PowerDNS), wildcard, multi-domain
- T210 Renewal scheduler, expiry alerts, manual renew, revoke, custom cert import
- T211 SSL dashboard (never expose private keys)
- T212 Domain→app assignment wizard (verify → nginx → cert → HTTPS redirect → status)
**Exit gate:** domain on HTTPS routes to app; auto-renew tested.

## Phase 4 — Databases
**Status (verified against real Docker with every engine):** DONE = T300 (YAML definitions, strict schema, fail-fast loader, safe `${var}` templating; reusable for Phase 5 services), T301 (PostgreSQL, MySQL, MariaDB, MongoDB, Redis, Valkey, ClickHouse, Elasticsearch, OpenSearch), T302 (version, generated credentials, storage volume, memory/CPU limits, per-database private network, optional external port), T303 (engine health checks that run a real query/API call, polled until healthy), T304 (internal and external connection strings, external-access toggle with an explicit firewall warning), T305 (users and databases for PostgreSQL, MySQL, MariaDB, MongoDB and ClickHouse with enforced read-only/read-write privileges; logs; CPU/memory/version stats), T306 partial (Adminer for PostgreSQL/MySQL/MariaDB, only reachable through the panel login), T307 (online dumps for PostgreSQL/MySQL/MariaDB/MongoDB, cold volume copies for ClickHouse/Redis/Valkey/Elasticsearch/OpenSearch; restore, download, delete), T308 (UI for all of it; linking an app creates its own DB user, joins the database network and injects a connection string). Exit gate met: all nine engines provision, keep their data across a container recreate, and back up/restore. NOT BUILT = pgAdmin, Mongo Express and RedisInsight; user management for Redis/Valkey/Elasticsearch/OpenSearch (single admin credential); root-password rotation; automatic linking of compose apps; offsite backup storage and schedules (Phase 8).
- T300 Service-definition framework (YAML schema, loader, validation, lifecycle)
- T301 Definitions: PostgreSQL, MySQL, MariaDB, MongoDB, Redis, Valkey, Elasticsearch, OpenSearch, ClickHouse
- T302 Provision flow: version, creds, port, storage, limits, network (per-DB network)
- T303 Real health checks per engine (not just container-up)
- T304 Connection strings (internal/external), external access toggle + firewall confirm
- T305 DB users/permissions management; logs; resource stats
- T306 Optional admin tools (pgAdmin, Adminer, Mongo Express, RedisInsight) behind panel auth
- T307 Dump-based DB backup/restore (engine-specific)
- T308 UI for all of the above; link DB to application (injects env)
**Exit gate:** each engine provisions, persists across recreate, backup/restore works.

## Phase 5 — Email
**Status (verified against the real Stalwart v1.3.1 and Roundcube containers, see `docs/email.md`):** DONE = T400 (`MailProvider` + `StalwartProvider` over JMAP; admin credentials generated by the server, stored encrypted, recovery credential dropped by recreating the container), T401 partial (Stalwart and Roundcube are started from code with pinned images, not YAML: the definition schema is database-shaped; preflight covers outbound port 25, ports, PTR, block lists, public IP; the agent allows the mail ports only for `panel.service=mail`), T402 (add, adopt the setup domain, records from the server's own keys, merge-safe publish to PowerDNS or live-checked manual records), T403 (create, quota, usage, password, reset, suspend, delete; the server's admin account is hidden), T404 (aliases, forwarders/lists with external recipients, catch-all), T405 partial (Roundcube on `panel-apps` + `panel-mail`, served on a verified panel domain through nginx; no SSO, self-signed mail certificate), T406 (checker + disclaimer), T407 partial (server log via the panel, queue view/retry/delete; spam policy, size limits and rate limits are Stalwart defaults, not editable; the failed-login ban is a default that was not exercised), T408 (Mail Server, Mail Domains, Mailboxes, Forwarders, Mail Queue pages), T409 (real send/receive between two mailboxes with DKIM headers; the external checklist is in `docs/email.md` and needs a public host). Exit gate met for send/receive, webmail and SPF/DKIM/DMARC checks on a development machine; delivery to and from the public internet is NOT verified. NOT BUILT = mail TLS from the panel's certificates, webmail SSO, editable spam/size/rate policy, mail backups, MTA-STS.
- T400 `MailProvider` interface + Stalwart implementation
- T401 Service definitions: Stalwart, Roundcube; installer preflight (port 25 egress, rDNS, ports)
- T402 Mail domains: add, verify, generate MX/SPF/DKIM/DMARC from live state, auto-publish to PowerDNS or show for external DNS
- T403 Mailboxes: CRUD, suspend, password, quota, usage
- T404 Aliases, forwarders, catch-all, lists (where supported)
- T405 Roundcube config + SSO/IMAP integration, `webmail.<domain>` routing + TLS
- T406 Deliverability checker (MX, SPF, DKIM, DMARC, rDNS, SMTP TLS, hostname, blacklists) + prominent deliverability disclaimer
- T407 Mail logs, queue view, delivery failures, spam policy, size limits, brute-force/rate limits
- T408 UI: Mail servers, domains, mailboxes, aliases, forwarders, logs, webmail
- T409 E2E: send/receive test between two mailboxes + external test checklist
**Exit gate:** SRS §30 Email checklist.

## Phase 6 — CI/CD
**Status (verified against real Docker, a real Git server over HTTP, real GitHub/GitLab-style webhook requests; see `docs/ci-cd.md`):** DONE = T500 (pipelines, runs, steps, secrets), T501 (strict YAML schema with step-level messages), T502 (sandboxed runner: one fresh container per step with no socket, no capabilities, no panel network, memory/process/time/output limits; checkout, run, build-image, deploy-and-wait-healthy, approval, notify), T503 (visual builder that round-trips with the YAML), T504 (GitHub HMAC, GitLab token and generic webhooks with branch filters and duplicate-delivery protection; manual; cron schedules), T505 partial (approvals, retry, cancel, per-pipeline caches kept between runs; no artifact storage), T506 partial (GitLab webhooks and tokens, no merge-request or tag triggers), T507 (secrets encrypted, scoped per step, masked in logs), T508 (run list, step logs, approve/reject/cancel/retry, webhook failure notifications; no email). Exit gate met: push → webhook → build → approval → deploy ran end to end on a real host and failures are reported. NOT BUILT = artifacts, email notifications, image cleanup, an HTTP health step.
- T500 Schema: pipelines, pipeline_runs, secrets, artifacts
- T501 Pipeline model + YAML schema + parser/validator
- T502 Runner executing steps in isolated build containers (checkout, deps, lint, test, build, image, deploy, health, notify)
- T503 Visual pipeline builder (round-trips with YAML)
- T504 Triggers: webhook branch rules, manual, scheduled
- T505 Approvals, retry, cancel, build cache, artifact storage
- T506 GitLab connection support
- T507 Pipeline secrets (masked in logs)
- T508 Run history/logs UI, failure notifications
**Exit gate:** push → webhook → deploy; failures reported.

## Phase 7 — Advanced Administration
**Scope chosen: containers and files first, no host access (see `docs/administration.md`).** DONE = T600 partial (PTY terminal in application and database containers only: fixed shell command, no client-supplied commands, password (and 2FA) re-entry, single-use tickets, 15-minute idle and 2-hour limits, per-user cap, audit of start/end without content; NOT built: restricted host shell, full admin shell), T601 (terminal UI with xterm.js, resize, close reasons; multi-session by opening several tabs), T602 partial (file manager for application volumes read-write and database volumes read-only: browse, upload, download, edit, rename, copy, delete, search, extract with zip-slip and symlink-escape refusal; protected volumes unreachable; NOT built: browsing a container's own filesystem), T603 partial (images, volumes, networks with in-use checks, protected panel resources, dangling-image prune, typed confirmation for volumes; stacks are managed under Applications), T605 partial (container processes and published ports with conflict flag; host processes are not visible to the panel). NOT BUILT = T604 firewall, T606 service installer wizard UI, T607 centralized logs (Loki). T608 DONE in a built-in form after Phase 8 (`docs/monitoring.md`): alert rules the panel evaluates itself (host CPU/memory/disk, containers down or unhealthy, websites, certificates, backup age, agent), notifications to the dashboard, Telegram, Discord, email and webhooks, silences, repeats, delivery retries; NOT done: Prometheus/Grafana services, per-container metrics rules, log alerts. Exit gate partly met: the container-level administration items work on a real host; host-level ones are deferred.
- T600 PTY service in agent (app/db container exec, restricted host shell, full admin shell for Super Admin), session audit, timeouts, re-auth
- T601 Web terminal UI (xterm.js, multi-session, resize)
- T602 File manager: browse/upload/download/edit/move/copy/extract/search, storage-type separation, protected system paths
- T603 Docker UI: images, volumes (in-use checks), networks, stacks, cleanup of unused
- T604 Firewall via agent (ufw/nftables), keeps SSH/panel access rules, shows Docker-published ports + conflicts + mail port guidance
- T605 Process manager, open ports
- T606 Service installer wizard UI (all steps in SRS §19)
- T607 Centralized logs (Loki): sources, search, filter, stream, download, retention
- T608 Monitoring: Prometheus/Grafana definitions, alert rules, notification channels (email, webhook, Telegram, Discord)
**Exit gate:** SRS §30 Administration checklist.

## Phase 8 — Backups, Security, Release
**Scope chosen: backups, API tokens and the security pass (see `docs/backups.md`, `docs/security.md`).** DONE = T700 (encrypted backup engine: AES-256-GCM per file with authenticated chunk order and end, local / S3 / SFTP with host-key pinning, schedules, retention), T701 partial (panel database, application volumes, databases, mail, DNS; env vars and SSL metadata are inside the panel database; NOT built: container images), T702 partial (preview + typed-name confirmation + integrity verification; restore of volumes, databases, DNS and mail from the UI, panel database via a CLI with the panel stopped; NOT built: one-click full-system restore on a fresh machine), T703 partial (scoped, expiring, revocable API tokens, per-token rate limiting, session-only routes, OpenAPI document generated from the real routes with the permission each needs; outbound webhooks were added afterwards (`docs/webhooks.md`): signed deliveries of a curated event list, retries with backoff, delivery history, test and re-send, automatic switch-off of failing endpoints, SSRF checks at save and at delivery, session-only; NOT built: per-field request schemas in the OpenAPI document, webhook management with API tokens), T704 (security test suite: route/permission matrix over every route, privilege escalation, secret leaks, CSRF origin check, CSP and headers, SSRF in all spellings plus connect-time check, input handling; found and fixed four bugs). T705 PARTIAL: self-update (`deploy/update.sh` run by a separate updater container started by the agent; Settings → Updates; `docs/updates.md`): check, apply with build-before-stop, consistent database dump, health wait, automatic rollback incl. database restore when migrations ran, manual rollback, audit; tested with a real Git repo and mocked compose (39 checks) plus the real dump/restore/health commands against the running stack and a live check/refusal through the panel; NOT done: a full apply on a real Linux host, signed releases, release channels, scheduled/automatic updates. T707 DONE for what can be measured on one machine: a load generator and data seeder (`perf/`), a measured pass with fixes (nginx port exhaustion under bursts, 250 ms metrics sampling, container-list coalescing, N+1 queries in the application and domain lists, gzip for the panel's own site, a project-creation race), `docs/performance.md`, and `docs/operations.md` (requirements, ports and exposure, firewall, secret rotation, runbooks); also added because the runbooks needed them: the `reset-password` command and the audit log API and page (`audit:view` existed but nothing used it). NOT done: measurements on a small real server (2 GB), a long soak test, Postgres query plans/indexes beyond the list endpoints, load tests of writes (deploys, builds), tuning for many simultaneous users. T706 PARTIAL: installer v1 (`deploy/install.sh`, `deploy/README.md`): server checks reported together, guided or unattended, Docker install / port 53 / sysctl / firewall each only with approval, generated secrets, health-checked start, one-time password, safe re-run, `--check` and `--dry-run`; tested with mocked tools in a container (`deploy/test-install.sh`, 51 checks); NOT done: a run on a clean VM (real apt/ufw/systemd-resolved), distro coverage beyond Ubuntu/Debian, the Docker-less/optional-services wizard beyond mail ports. T708 PARTIAL: an end-to-end suite against the running stack (`pnpm e2e`, `docs/e2e.md`: sign-in, roles, tokens, deploy and operate an application, a database with backup, encrypted backups with verification); NOT built: a browser-driven (Playwright) UI suite, mail and certificate flows (need real domains). Exit gate not met: SRS §30 cannot be fully checked without T707, a clean-VM run of the installer and a real-host run of the updater.
- T700 Backup engine in agent (encrypted, local/SFTP/S3), schedules, retention
- T701 Targets: app files, compose, env, DBs, mail, DNS, SSL metadata, platform config
- T702 Restore flows with preview + integrity verification; full-system restore
- T703 Public API: tokens (scoped/expiring/revocable), rate limiting, complete OpenAPI docs, outbound webhooks
- T704 Security hardening pass + test suite (authz matrix, SSRF, CSRF/XSS, upload, command injection, privilege escalation, secret leak)
- T705 Self-update mechanism (separate updater, backup-before-update, rollback)
- T706 Installer v1 (full wizard, optional services, Docker install with approval)
- T707 Performance pass, docs (install, hardware reqs, ops runbooks, port/security explainers)
- T708 Full E2E suite per SRS §28.3
**Exit gate:** SRS §30 fully checked.

## Dependencies
Phase 1 → everything. 2 → 3 (domain routing needs apps). 3 → 5 (mail DNS/TLS) and 6. 4 independent after 1 (service-def framework T300 shared with 5). 7 needs agent from 1. 8 needs all.
