# Project Constitution — Unified Self-Hosted Hosting & Deployment Control Panel

Non-negotiable principles. Every plan, task and PR is checked against these.

1. **No raw Docker socket or arbitrary shell outside the Host Agent.** Only the Go host agent touches Docker, NGINX, firewall and host services, via an allowlisted, authenticated API (never a "run this string" endpoint).
2. **Least privilege everywhere.** App containers are unprivileged, resource-limited, isolated on per-app networks, no host mounts, no Docker socket.
3. **Secrets are never plaintext at rest, in logs, in audit trails or in the UI.** Envelope encryption (AES-256-GCM), masked values, redaction in all log pipelines.
4. **Deployment-method agnostic.** Dockerfile is the primary compatibility mechanism. No hardcoded language list; framework detection only *suggests*, user can always override.
5. **Never silently modify user config.** Compose files, NGINX custom configs and DNS are preserved; any overwrite needs backup + explicit approval.
6. **Health means application-level health, not "container is running".**
7. **Safe by default, reversible by design.** Validate before apply (nginx -t, compose config), keep previous deployment on failure, version config history, confirm destructive actions.
8. **Long-running work is async.** API never blocks on builds/backups/ACME; jobs are retryable and idempotent.
9. **Everything privileged is audited.** Terminal, firewall, DB, DNS, SSL, mail, backup, auth events.
10. **Service-extensible.** Infrastructure services (mail, DNS, DBs, tools) are defined by reusable service definitions (image, config schema, volumes, healthcheck, lifecycle), not bespoke code paths.
11. **Single-server now, multi-server later.** All host operations go through an agent interface addressed by `serverId` so remote agents can be added without rewrites.
12. **Tested at the boundaries.** Auth/RBAC, agent API, config generators (NGINX, DNS, mail) and backup/restore require automated tests before merge.
