# Security model

The agent is the only component that touches Docker; it exposes a fixed set of operations, never a shell, and everything it accepts is validated (see `docs/administration.md`, `docs/ci-cd.md`).
This page lists what the automated security tests (`apps/api/test/security.spec.ts`, `tokens.spec.ts`, plus the agent's own tests) guarantee, and what they do not.

## What is enforced, and where it is tested

| Area | Guarantee | Test |
|---|---|---|
| Authentication on every route | Every route either needs a session or an API token, or is on a short reviewed list of public routes (sign-in, provider webhooks, health). A new route that is neither gated by a permission nor listed as "signed-in only, with the reason" **fails the build**. | `every route is protected` |
| Authorization | Each permission-gated route answers 403 to a signed-in user without that permission, checked for all ~170 routes (a user with no permissions, and a developer against everything outside their role). | same |
| Privilege escalation | "Manage users" cannot create, promote, disable or delete a super admin; nobody changes their own role; a role cannot be granted permissions its editor lacks; a disabled user is locked out at once. | `privilege escalation` |
| API tokens | Stored as SHA-256 only, shown once. Limited to the scopes chosen (never `users:manage`, `roles:manage`, `terminal:use`, `updates:manage`, `webhooks:manage`, `webhooks:view`, `alerts:manage`) and to what the owner can still do; expire; revocable; rate limited per token; refused on sign-in, account, token and terminal routes. | `tokens.spec.ts` |
| CSRF | Session cookie is HttpOnly + SameSite=Lax; state-changing browser requests must come from the panel's own origin (compared with the host the proxy saw, port included). Tokens and provider webhooks are not cookie requests. Verified through the real proxy on a non-default port. | `request origin (CSRF)` |
| Secret leaks | No API response carries a password hash, token hash, `*Enc` field, private key or a secret value that was set (checked across ~20 endpoints with secrets planted); the audit log never contains them. | `secrets are never returned` |
| Browser protections | The panel is served with a Content-Security-Policy (same-origin only, no framing, no `unsafe-eval`), `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy; API responses are `no-store`. | `browser protections` |
| SSRF | Pipeline notifications resolve the name and refuse loopback, private, link-local (cloud metadata), CGNAT and IPv6-local ranges **in every spelling** (decimal, hex, octal, IPv4-mapped in dotted or hex form, NAT64, 6to4), re-check at connection time so a name cannot change its answer after the check, and never follow redirects. | `server-side requests (SSRF)` |
| Input handling | Hostile identifiers (`..`, `;`, `$()`, NUL, oversize) never reach the agent; oversized or mistyped bodies never cause a 500; login does not reveal whether an account exists and locks out repeated failures. | `input handling` |
| Files, archives, containers | Path traversal, symlink escape and zip-slip are refused in the file manager and archive extraction; pipeline steps and terminals run under fixed sandboxes (agent tests). | `agent/internal/...` |
| Backups | Encrypted with AES-256-GCM per file (own key per file, chunk order and the end of the file are authenticated); a damaged, truncated, extended or reordered file fails to decrypt; storage keys cannot leave the target's folder; SFTP host keys are pinned. | `backups.spec.ts` |

## Bugs the security pass found (all fixed)

- An IPv4-mapped IPv6 address written in hex (`[::ffff:7f00:1]`) passed the SSRF filter.
- A user with "manage users" could make themselves a super admin.
- A hostname could pass the SSRF check and then resolve to a private address when connected to (DNS rebinding).
- With the new origin check, the proxy stripped the port from the host name, which would have refused every legitimate request on a non-default port.

## What this does not cover

- This is an automated test suite and a review of the surfaces above, not an independent penetration test. Do one before exposing the panel to the internet.
- Pipeline steps and terminals run attacker-controlled code *inside containers*: the sandbox limits what that code can do to the host, but a container escape in Docker itself is out of scope.
- API tokens are bearer secrets: anyone holding one has its scopes until it expires or is revoked.
- Brute-force protection is a per-account/IP counter in Redis for sign-in, and a per-token limit for the API; there is no global web application firewall.
- Rate limits on the unauthenticated webhook endpoints rely on the provider's secret; the queue per pipeline is capped.

## Updates (`docs/updates.md`)

Updating runs code from the repository's remote as root with Docker access, so it is the most powerful thing the panel can do. It needs `updates:manage` (super administrators only by default; administrators cannot be given it by anyone but a role editor who has it), is **session-only** (refused for API tokens, and `updates:manage` cannot be put in a token), asks for the password again with a typed confirmation, and every request is audited. The agent starts the updater container in one fixed shape (its own image, the Docker socket, the installation folder, a fixed command line) with arguments checked against strict patterns (action from a list, branch/tag names without leading dashes, `..`, spaces or shell characters, an actor id); the script receives them only as positional parameters.

## Webhooks (`docs/webhooks.md`)

Outbound webhooks send panel events to addresses outside it. Only a short catalog of operational events can be sent (nothing about sign-ins, accounts, tokens or roles) and the payload is the audit entry after redaction. Addresses are checked against the same private-network rules as pipeline notifications, when saved and again at every delivery, with no redirects. Management needs `webhooks:manage`, is session-only and not available to API tokens (an endpoint sees events from the whole panel, which a scoped token must not be able to widen). Each delivery is signed (HMAC-SHA256, Standard Webhooks scheme) with a per-endpoint secret that is shown once and stored encrypted; the audit log records only the host of an address, since addresses often contain secrets.
