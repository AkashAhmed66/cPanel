# ADR-0001: Decided defaults (D1–D9)
Accepted 2026-12-17 by project owner ("start with the defaults").
- D1 NGINX: container, host network, agent-managed config volume.
- D2 Monorepo: pnpm workspaces + Go `agent/`.
- D3 Buildpacks: Dockerfile first, then Railpack/Nixpacks.
- D4 ACME: embedded lego.
- D5 ORM: Prisma.
- D6 Auth: server-side sessions (Redis), Argon2id, TOTP; hashed API tokens.
- D7 Agent transport: Phase 1 localhost bearer token; mTLS/unix socket hardening in Phase 8.
- D8 Order: Phase 0/1 first, then phase by phase.
- D9 Working name `panel`.
