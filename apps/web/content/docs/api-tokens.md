Everything the web interface does is also available over HTTP, so you can drive the panel from scripts, a deployment tool or your own programs. This page explains how to create an API token, how to use it, what it can never do, how rate limits work, and gives working examples for the tasks people automate most: listing applications, deploying, starting a backup and reading alerts.

## Before you start

| Task | Permission | Default roles that have it |
| --- | --- | --- |
| Create, list and revoke your own tokens | none: any signed-in person | Every role |
| List everyone's tokens | `users:view` | Super administrator, Administrator |
| Revoke anyone's token | `users:manage` | Super administrator, Administrator |
| Use a token | whatever permissions the token carries | n/a |

[[API Tokens]] is in the sidebar under Settings for every signed-in person. A token is tied to your account: it acts as you, never as more than you.

You also need the panel's address. The examples use `https://panel.example.com`; replace it with yours. If your panel is on another port, include it. Commands are for a Linux or macOS shell with `curl`.

## Create a token

1. Open [[API Tokens]] in the sidebar. Under [[New token]], type a **Name** (up to 60 characters) that says what the token is for, such as `deploy script`.
2. Set **Expires in, days**. The default is 90 and the allowed range is 1 to 365. Every token expires.
3. Set **Requests per minute**. The default is 120, the allowed range is 1 to 1200.
4. Under **Allowed to**, tick what the token may do. The list is grouped by area (apps, backups, databases, ...) and each box is one permission, named by its second half: under `apps` you see `view`, `manage` and `deploy`. You only see permissions you have yourself, and the ones that can never be given to a token are not shown at all (see [What a token can never do](#what-a-token-can-never-do)). Give the token as little as it needs. At least one box must be ticked: [[Create token]] stays disabled until then.
5. Press [[Create token]].
6. A green box appears with the token, which starts with `pnl_`. Copy it with the copy button and store it in your password manager or the secret store of the tool that will use it. **This is the only time it is shown.** Press [[Done]] to close the box.

The token is a long random string. The panel stores only a one-way hash of it, so it cannot show it again and nobody with access to the database can read it back. If you lose it, create a new token and revoke the old one.

You can have at most 25 active tokens per account. At the limit the panel answers "At most 25 active tokens per user"; revoke one you no longer use.

| Field | What it does | Default | Allowed |
| --- | --- | --- | --- |
| Name | A label for you. It is shown in the list. | none | 1 to 60 characters |
| Expires in, days | How long the token works. | 90 | 1 to 365 |
| Requests per minute | The budget of requests this token may make each minute. | 120 | 1 to 1200 |
| Allowed to | The permissions the token carries. | none ticked | Your own permissions, minus the ones in the list below |

## Use a token

Send the token in the `Authorization` header of every request:

```bash
curl -H "Authorization: Bearer pnl_xxxxxxxx" https://panel.example.com/api/apps
```

Put the token in a variable so that it does not end up in your shell history or in scripts that are committed:

```bash
export PANEL=https://panel.example.com
export TOKEN=pnl_xxxxxxxx
curl -s -H "Authorization: Bearer $TOKEN" "$PANEL/api/apps"
```

A token can do only what you ticked, and never more than you can do yourself *today*. The panel works out its permissions at every request, as the permissions your role has now, narrowed to the ones on the token. If an administrator takes a permission away from you, the token loses it too. If your account is disabled, every token of yours stops working at once.

The list on the page shows each token with its name, the first characters of the token (so you can tell them apart), its status (active, expired or revoked), what it is allowed to do, when it expires, when it was last used (as "just now", "3 hours ago" or "never") and its request budget. "Last used" is updated at most once a minute.

## What a token can never do

Some permissions stay with a signed-in person, because they lead to taking over accounts or to a shell on your server. They cannot be put on a token, and the routes below refuse tokens whatever they carry.

| Cannot be given to a token | Why |
| --- | --- |
| `users:manage`, `roles:manage` | Creating accounts or widening roles is account takeover. |
| `terminal:use` | An interactive shell in a container. |
| `updates:manage` | Updating the panel runs code from the Git remote with Docker access. |
| `webhooks:manage`, `webhooks:view` | A webhook endpoint receives events from the whole panel, which a scoped token must not be able to widen. |
| `alerts:manage` | Alert channels hold chat ids and addresses. A token can still read alerts with `alerts:view`. |

If you try, the panel answers: "A token cannot carry users:manage: those stay with a signed-in person". Asking for a permission you do not have gives "You cannot give a token a permission you do not have (...)".

These areas are **session only**: a token is refused with `403` and the message "This action needs a signed-in session, not an API token".

- Sign-in, sign-out, your account, password and two-factor settings (`/api/auth/...`).
- Token management (`/api/tokens/...`): a token can never create, list or revoke tokens.
- The terminal (`/api/terminal/...`).
- Updates (`/api/updates/...`).
- Webhook management (`/api/webhooks/...`).

## Rate limits

Each token has its own budget per minute, set when you create it. The window is a fixed clock minute. Every answer to a request that the token was accepted for carries two headers:

| Header | Meaning |
| --- | --- |
| `X-RateLimit-Limit` | The token's budget per minute. |
| `X-RateLimit-Remaining` | How many requests are left in the current minute. |

When the budget is used up, the panel answers `429` with `Retry-After` set to the number of seconds until the next minute starts, and the body:

```json
{ "error": { "code": "RATE_LIMITED", "message": "Rate limit exceeded for this token" } }
```

Wait that many seconds and send the request again. A script that makes many calls should read `X-RateLimit-Remaining` and slow down before it reaches zero. A request that is refused later, for example for a missing permission, still counts against the budget. A request with an unknown or revoked token has no budget to use and is simply refused with `401`.

The limit is per token. Sign-in attempts have their own, separate protection: five failed attempts for the same account from the same address lock it for fifteen minutes.

## Revoke a token

Press [[Revoke]] on a token in the list. It stops working at once and its status becomes revoked. A revoked or expired token stays in the list for your records, and cannot be used again or un-revoked. Revoke a token as soon as it may have leaked, when a person or system that used it leaves, or when you stop using it.

Someone with `users:view` can list every account's tokens with `GET /api/tokens/all`, and someone with `users:manage` can revoke any token with `DELETE /api/tokens/<id>`, for example when an account is misused. This must be done with a signed-in session, not with a token. The page shows only your own tokens.

Creating and revoking tokens is recorded in the [[Audit log]] (`token.created`, `token.revoked`) with the token's name and permissions, never with the token itself. A request made with a token is recorded in the audit log like any other action, as the owner of the token.

## The API

The API is everything under `/api`. It is the same API the web interface uses, so anything you can do on a screen has a route.

### Where the reference is

- **Interactive reference:** [/api/docs](/api/docs). It lists every route, grouped by area, with the permission it needs.
- **The OpenAPI document** as JSON: [/api/docs-json](/api/docs-json). Use it to generate a client in your language.

Every operation lists the permission it needs in the field `x-required-permission`, and the ones that tokens may never use are marked `x-session-only`. The document shows methods, paths, tags, security and required permissions exactly. Request bodies are shown only as "a JSON object"; their fields are checked by the server, and any mistake is named in the error message. This page and the interface give the fields for the common tasks. Both addresses are served without signing in.

### Two ways to authenticate

| Method | How | Used by |
| --- | --- | --- |
| API token | `Authorization: Bearer pnl_...` on every request | Scripts and programs |
| Session cookie | `POST /api/auth/login` sets a cookie called `sid` (HttpOnly, SameSite=Lax); send it with later requests | The web interface |

If a request has an `Authorization: Bearer` header, the token is used, and a bad token is refused with `401` even if a valid cookie is also sent. Without it, the cookie is used. The only public routes are the sign-in, the health check `GET /api/health` (answers `{"status":"ok"}`) and the signed hooks that start pipelines (`POST /api/hooks/pipelines/<id>`, authenticated by the pipeline's own secret).

To use the API with a session instead of a token (for example to manage webhooks or tokens):

```bash
curl -s -c jar.txt -H "Content-Type: application/json" \
  -d '{"email":"you@example.com","password":"..."}' "$PANEL/api/auth/login"
curl -s -b jar.txt "$PANEL/api/auth/me"
```

If your account has two-factor sign-in, add `"totp": "123456"` to the login body. Without it the answer is `401` with the message `TOTP_REQUIRED`.

### The browser origin rule

Because the session cookie is sent by browsers automatically, a malicious web page could try to make your browser send a request to the panel. To stop that, every request that changes something (anything other than GET, HEAD and OPTIONS) and that is authenticated by the cookie must come from the panel's own origin: the `Origin` header, if present, must name the same host and port that the browser used. Otherwise the answer is `403` with "Cross-site request refused". A request with `Sec-Fetch-Site: cross-site` and no `Origin` is refused the same way.

This rule does not affect scripts: requests without an `Origin` header (such as `curl`) and requests that carry a bearer token pass. If you call the API from a web page on another domain, it will be refused, by design. Use a token from a server-side program.

### Errors

Every error has the same shape:

```json
{ "error": { "code": "BAD_REQUEST", "message": "name: String must contain at least 1 character(s)" } }
```

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `BAD_REQUEST` | The request was refused. The message says which field and why. |
| 401 | `UNAUTHORIZED` | Not authenticated: no token or cookie, a wrong, expired or revoked token, or a disabled account. The message is always "Not authenticated" so that it never reveals which. |
| 403 | `FORBIDDEN` | You are signed in but lack the permission ("Insufficient permissions"), the route is session only, or the request failed the origin check. |
| 404 | `NOT_FOUND` | The thing does not exist (or, for a token, is not yours). |
| 409 | `CONFLICT` | The request conflicts with the current state, for example "A backup is already running". |
| 413 | `TOO_LARGE` | The body is too large. JSON bodies are limited to 3 MB, uploads for deployments to 256 MB. |
| 429 | `RATE_LIMITED` | The token's budget is used up. See `Retry-After`. |
| 503 | `SERVICE_UNAVAILABLE` | The host agent or another service is not available. |

A `403` for a missing permission is written to the [[Audit log]] as `permission.denied`, with the route and the permission it needed.

## Examples

All examples assume the two variables from above, and a token that carries the permissions named in each heading. They send `Content-Type: application/json` where there is a body. The routes and fields were checked against the controllers.

### List applications (`apps:view`)

```bash
curl -s -H "Authorization: Bearer $TOKEN" "$PANEL/api/apps"
```

The answer is a JSON list. Each application has an `id`, `name`, `slug`, `status` and a `live` field describing its current deployment (the deployment number, container name and, for Git sources, the commit) or `null`. Secret values such as a Git token or environment values are never in it.

To pull out names and ids (needs `jq`):

```bash
curl -s -H "Authorization: Bearer $TOKEN" "$PANEL/api/apps" | jq -r '.[] | "\(.id)  \(.name)  \(.status)"'
```

### Deploy an application (`apps:deploy`)

```bash
APP=<application id from the list>
curl -s -X POST -H "Authorization: Bearer $TOKEN" "$PANEL/api/apps/$APP/deploy"
```

The answer is `202 Accepted` with the new deployment (it has an `id`, a `number` and a `status`). The deployment continues in the background. Follow it with:

```bash
DEP=<deployment id>
curl -s -H "Authorization: Bearer $TOKEN" "$PANEL/api/deployments/$DEP"
```

The `status` goes through `queued`, `building`, `starting` and ends as `live` or `failed`; `log` holds the build log and `error` the reason for a failure. Pass `?offset=<n>` to read the log from a given position, so a script can print only new lines. Other deployment routes: `POST /api/apps/<id>/rollback` with `{"deploymentId": "<id>"}`, `POST /api/apps/<id>/deploy/upload` with a `.zip`, `.tar` or `.tar.gz` as the request body, and `GET /api/deployments?limit=20&status=failed` for the history of all applications.

### Start a backup (`backups:manage`)

First find a target (needs `backups:view`):

```bash
curl -s -H "Authorization: Bearer $TOKEN" "$PANEL/api/backups/targets"
```

Then start the run with the target's id:

```bash
TARGET=<target id>
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d "{\"targetId\":\"$TARGET\",\"items\":[\"panel\",\"databases\",\"dns\"],\"verify\":true}" \
  "$PANEL/api/backups/runs"
```

The `items` are any of `panel`, `apps`, `databases`, `mail` and `dns`; `verify` defaults to true. The answer is `202` with the run; the backup continues in the background. Check it with `GET /api/backups/runs/<id>`: `status` is `running`, then `succeeded`, `partial` or `failed`. If another backup is running you get `409` "A backup is already running". A token needs `backups:restore` too if it is to preview or restore an item. See [Backups and restore](/docs/backups).

### Read alerts (`alerts:view`)

```bash
curl -s -H "Authorization: Bearer $TOKEN" "$PANEL/api/alerts"
curl -s -H "Authorization: Bearer $TOKEN" "$PANEL/api/alerts/summary"
```

The first returns three lists, `firing`, `pending` and `resolved` (the 50 most recent), with each alert's rule name, severity, summary and times. The second returns `{"firing": 2, "critical": 1, "pending": 0}`: the numbers behind the banner on the Overview, which do not count silenced alerts. `GET /api/alerts/rules` lists the rules. A token cannot silence alerts or edit channels: those need `alerts:manage`, which tokens cannot carry. See [Monitoring and alerts](/docs/monitoring-alerts).

### Read server metrics (`server:view`)

```bash
curl -s -H "Authorization: Bearer $TOKEN" "$PANEL/api/server/metrics"
curl -s -H "Authorization: Bearer $TOKEN" "$PANEL/api/server/metrics/history?range=24h"
```

The range is `1h`, `24h` or `7d`; anything else gives `400` "range must be one of 1h, 24h, 7d".

## What happens behind the scenes

When a request arrives, the panel first looks for a bearer token. It hashes the token and looks the hash up; the token must exist, not be revoked or expired, and belong to an enabled account. It then counts the request against the token's minute budget and sets the rate-limit headers. The request then goes through the same permission check as a browser request, using the permissions the token carries that the owner still has. Without a bearer header the panel looks at the session cookie, which refers to a session stored in the panel's cache and ends when you sign out or after its time-out.

Because both paths end in the same permission check, there is no operation that is only possible through the web interface, apart from the session-only areas listed above.

## Limits and good to know

- At most 25 active tokens per account, 365 days of life at most, 1200 requests per minute at most.
- Tokens are bearer secrets: whoever holds one has its permissions until it expires or is revoked. Send them only over HTTPS, and never put them in a URL, a Git repository or a chat.
- Prefer one token per program, with the fewest permissions it needs and a short life.
- The API has no version prefix. The OpenAPI document describes the version you are running. After updating the panel, check it for changes if you depend on specific fields, and ignore fields you do not know.
- Outbound events (the panel calling your system) are webhooks, set up on screen: see [Webhooks](/docs/webhooks).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `401` "Not authenticated" | The token is missing a `Bearer ` prefix, mistyped, revoked, expired, or its owner is disabled. | Check the header. Look at the status on [[API Tokens]]. Create a new token if needed. |
| `403` "Insufficient permissions" | The token lacks the permission the route needs, or you lost it since you created the token. | Check the route's `x-required-permission` in the reference, and create a token with that permission. |
| `403` "This action needs a signed-in session, not an API token" | The route is session only. | Do it in the web interface, or use a session cookie. |
| `403` "Cross-site request refused" | A cookie-authenticated request with an `Origin` that is not the panel's. | Send the request from the panel's own pages, or use a token. |
| `429` "Rate limit exceeded for this token" | The budget for this minute is used up. | Wait for `Retry-After` seconds, slow down, or create a token with a higher limit (up to 1200). |
| `400` "A token cannot carry ..." when creating a token | You asked for a permission that stays with a signed-in person. | Remove it. |
| `400` "At most 25 active tokens per user" | The limit is reached. | [[Revoke]] a token you no longer use. |
| `409` "A backup is already running" | Only one backup runs at a time. | Wait, then try again. |
| `503` | The host agent is not running. | Check the agent with `docker compose ps`. |

## Related pages

- [Backups and restore](/docs/backups), [Monitoring and alerts](/docs/monitoring-alerts) and [Applications](/docs/applications): the areas the examples drive.
- [Webhooks](/docs/webhooks): events from the panel to your systems.
- [Users, roles and permissions](/docs/users-permissions): what each permission means.
- [Reference](/docs/reference): the full list of permissions.
