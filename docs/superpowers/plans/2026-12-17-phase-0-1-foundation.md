# Phase 0 + 1 Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A monorepo that installs via Docker Compose and gives an authenticated, RBAC-protected dashboard showing live host metrics and Docker containers, served through a Go host agent.

**Architecture:** NestJS API (sessions in Redis, Postgres via Prisma) talks to a Go host agent over a typed HTTP API on a unix socket / localhost-bound mTLS-ready listener with a shared bearer secret in Phase 1 (mTLS tracked as T021 hardening). Next.js UI consumes the API. BullMQ worker is bootstrapped only.

**Tech Stack:** pnpm workspaces, TypeScript, NestJS, Prisma, Postgres 16, Redis 7, BullMQ, Argon2id, otplib, Next.js (App Router), Tailwind, shadcn/ui, TanStack Query, Recharts; Go 1.26 + Docker Engine SDK.

**Spec:** `specs/001-hosting-control-panel/spec.md`, `plan.md`, `tasks.md` (task IDs T0xx/T1xx refer to it), `.specify/memory/constitution.md`.

## Global Constraints
- Argon2id for passwords; server-side sessions in httpOnly+SameSite=Lax cookies; no JWT for UI.
- Secrets never logged: redaction of keys matching `/pass|secret|token|key|authorization|cookie/i`.
- Only the agent talks to Docker; API never mounts the Docker socket.
- Agent exposes no generic exec endpoint in Phase 1.
- Roles seeded: super_admin, administrator, developer, database_admin, email_admin, viewer. Permissions are strings `area:action`.
- Windows dev: Postgres/Redis via Docker Desktop; agent built for linux/amd64 and also runs on Windows for dev (Docker named pipe) with metrics via gopsutil.

## Review Focus
- Login brute force: 6th failed attempt in 15 min from same account+IP returns 429 (Task 4).
- Session fixation / expired session returns 401, not 500 (Task 4).
- Permission denied returns 403 and writes an audit row without secrets (Tasks 5, 6).
- Agent unreachable: API returns 503 with clear body; dashboard shows degraded state, not crash (Tasks 9, 12).
- Container names/ids with unusual characters rejected by agent validation (Task 8).

---

## Phase 0

### Task 1: Monorepo scaffold + CI
**Files:** Create `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`, `.editorconfig`, `eslint.config.mjs`, `.prettierrc`, `.github/workflows/ci.yml`, `apps/{web,api,worker}/`, `packages/shared/`, `agent/go.mod`, `docker-compose.dev.yml`, `docs/{architecture,security}.md`, `docs/adr/0001-defaults.md`.
**Produces:** root scripts `pnpm lint|test|build|dev:infra`; `@panel/shared` package.
- [ ] `git init`; add workspace files; `docker-compose.dev.yml` with postgres:16 (5432), redis:7 (6379).
- [ ] ADR-0001 records D1–D9 as decided defaults.
- [ ] `packages/shared` exports `PERMISSIONS` const + `Permission` type and a vitest test `permissions.test.ts` asserting every role-default permission exists in the catalog.
- [ ] Run `pnpm install && pnpm -r test` → PASS. Commit.

## Phase 1

### Task 2: API bootstrap, config, redacting logger
**Files:** `apps/api/src/{main.ts,app.module.ts,config/env.ts,common/redact.ts,common/error.filter.ts}`; Test `apps/api/test/redact.spec.ts`.
**Produces:** `redact(obj: unknown): unknown`; env schema (zod) with `DATABASE_URL, REDIS_URL, SESSION_SECRET, MASTER_KEY, AGENT_URL, AGENT_TOKEN`; `GET /api/health`; OpenAPI at `/api/docs`.
- [ ] Test: `redact({password:'x',nested:{apiToken:'y',ok:1}})` → secrets `'[REDACTED]'`, `ok` preserved.
- [ ] Implement; global error filter returns `{error:{code,message}}` without stack.

### Task 3: Prisma schema + seed
**Files:** `apps/api/prisma/schema.prisma`, `apps/api/prisma/seed.ts`.
**Produces:** models User, Role, RolePermission, Session metadata not needed (Redis), LoginAttempt, AuditLog, ApiToken, SystemSetting, RecoveryCode.
- [ ] Migration `init`; seed 6 roles with default permissions from `@panel/shared`.
- [ ] Test (integration, real Postgres): seeding twice is idempotent; 6 roles exist.

### Task 4: Authentication
**Files:** `apps/api/src/auth/{auth.module,auth.service,auth.controller,session.store,rate-limit.service}.ts`; Test `apps/api/test/auth.e2e-spec.ts`.
**Produces:** `POST /api/auth/login {email,password,totp?}`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/password`; `AuthService.hashPassword/verifyPassword` (Argon2id); `SessionStore.create(userId): Promise<sid>`, `.get(sid)`, `.destroy(sid)`, TTL 12h sliding.
- [ ] Tests: good login sets cookie; wrong password 401; 6th failure in 15 min 429; expired/unknown sid 401; logout invalidates; password change invalidates other sessions.
- [ ] Implement; Redis counters for rate limit keyed `email+ip`; every attempt written to LoginAttempt.

### Task 5: RBAC + audit
**Files:** `apps/api/src/rbac/{permissions.guard,require-permission.decorator}.ts`, `apps/api/src/audit/audit.service.ts`; tests alongside.
**Produces:** `@RequirePermission('server:view')`; `AuditService.record({actorId, action, target?, meta?})` (meta passed through `redact`).
- [ ] Tests: viewer lacks `users:manage` → 403 + audit row `permission.denied`; super_admin passes everything; audit meta containing `password` is stored redacted.

### Task 6: Users, roles, admin bootstrap, 2FA
**Files:** `apps/api/src/users/*`, `apps/api/src/auth/totp.service.ts`; tests.
**Produces:** CRUD `/api/users`, `/api/roles` (permission edit), `POST /api/auth/2fa/{setup,enable,disable}`, 10 recovery codes (hashed, single-use); CLI `pnpm --filter api bootstrap-admin` creating first super_admin.
- [ ] Tests: TOTP required after enable; recovery code works once; cannot delete last super_admin.

### Task 7: Secret store
**Files:** `apps/api/src/secrets/secret.service.ts`; Test `secret.service.spec.ts`.
**Produces:** `encrypt(plain: string): string` / `decrypt(blob: string): string` AES-256-GCM, envelope format `v1.<iv>.<tag>.<ct>`; key from `MASTER_KEY` (32-byte base64).
- [ ] Tests: round-trip; tamper → throws; two encryptions of same plaintext differ.

### Task 8: Go agent core + Docker ops
**Files:** `agent/cmd/agent/main.go`, `agent/internal/{server,auth,docker,validate}/…`; `*_test.go`.
**Produces (HTTP JSON, bearer `AGENT_TOKEN`, constant-time compare):** `GET /v1/health`, `GET /v1/containers`, `GET /v1/containers/{id}`, `POST /v1/containers/{id}/{start|stop|restart}`, `GET /v1/containers/{id}/logs?tail=N` (stream), `GET /v1/containers/{id}/stats`. `validate.ContainerRef(s string) error` allows `^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`.
- [ ] Tests: missing/wrong token 401; `ContainerRef("a;rm -rf")` error; server with fake docker client lists containers.
- [ ] Implement with Docker SDK; listen on configured addr (default `127.0.0.1:7788`) or unix socket; systemd unit file in `agent/deploy/panel-agent.service`.

### Task 9: Agent metrics + API agent client
**Files:** `agent/internal/metrics/…`; `packages/shared/src/agent-client.ts`; `apps/api/src/agent/agent.module.ts`.
**Produces:** agent `GET /v1/metrics` → `{cpuPercent, mem:{used,total}, disk:[{mount,used,total}], net:{rxBytes,txBytes}, load:[1,5,15], uptimeSec}`; `AgentClient` with typed methods and `AgentUnavailableError` mapped to HTTP 503.
- [ ] Tests: metrics shape sane (percent 0–100); client maps ECONNREFUSED → AgentUnavailableError.

### Task 10: Server/Docker API routes + metrics history
**Files:** `apps/api/src/server/*`, `apps/api/src/docker/*`; worker job `apps/worker/src/metrics.job.ts`.
**Produces:** `GET /api/server/metrics` (perm `server:view`), `GET /api/server/metrics/history?range=1h|24h|7d`, `GET/POST /api/docker/containers…` (perm `docker:view|manage`); worker samples every 15s into `ServerMetric` table with 7d retention.
- [ ] Tests: viewer can read, cannot restart (403); agent down → 503.

### Task 11: Frontend shell + auth pages
**Files:** `apps/web/…` Next.js app, shadcn setup, `app/(auth)/login`, `app/(app)/layout.tsx` with permission-aware sidebar (nav tree from SRS §4.3, entries for unbuilt modules shown disabled "Coming soon"), theme toggle, breadcrumbs, `lib/api.ts`, toast, confirm dialog, skeletons.
- [ ] Playwright smoke: login → lands on Overview; bad password shows error; viewer doesn't see Users menu.

### Task 12: Dashboard + Docker + Users pages
**Files:** `apps/web/app/(app)/{page.tsx,docker/containers/page.tsx,settings/users/page.tsx,settings/security/page.tsx}`.
- [ ] Dashboard: CPU/RAM/disk/network charts (Recharts, time-range select), container counts, degraded banner when API returns 503.
- [ ] Containers table with start/stop/restart (confirm on stop), logs drawer.
- [ ] Users & roles page; security page for 2FA setup.
- [ ] Playwright: dashboard renders metrics from a stubbed agent.

### Task 13: Production compose + installer v0
**Files:** `deploy/docker-compose.yml`, `deploy/nginx/panel.conf.tmpl`, `deploy/install.sh`, `apps/*/Dockerfile`, `agent/Dockerfile` (build only), `deploy/README.md`.
- [ ] Compose: web, api, worker, postgres, redis, nginx (host network). Agent installed as systemd service by script, not container.
- [ ] `install.sh`: checks (Ubuntu/Debian, x86-64, RAM ≥ 2 GB, disk ≥ 20 GB, Docker + compose v2, ports 80/443 free); generates `SESSION_SECRET`, `MASTER_KEY`, `AGENT_TOKEN`, DB password into `/opt/panel/.env` (mode 600); installs agent; `compose up -d`; waits on `/api/health`; prints URL + creates admin.
- [ ] Verify: `docker compose -f deploy/docker-compose.yml config` valid; shellcheck clean. (Full install test needs a Linux VM — flagged as manual.)

## Self-review notes
- Covers T001–T006, T010–T019 (queue bootstrap in Task 10), T020–T025, T030–T034, T040–T042. T021 mTLS deferred: Phase 1 uses localhost bearer token; tracked for Phase 8 hardening.
- Not built here: Prometheus (dashboard reads DB history), password reset email (T013) — implemented as token flow behind SMTP setting in Task 6 follow-up if SMTP configured; flagged as the only partial item.
