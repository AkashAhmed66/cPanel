# Public API

Everything the web interface does is available over HTTP under `/api`. The generated reference is at **`/api/docs`** (JSON: `/api/docs-json`); every operation lists the permission it needs (`x-required-permission`).

## Authenticating

Create a token under **Settings → API tokens** (choose what it may do, how long it lives and its rate limit), then:

```bash
curl -H "Authorization: Bearer pnl_…" https://panel.example.com/api/apps
```

- A token can only do what you picked, and never more than your own role allows *today*: if you lose a permission the token loses it too; if your account is disabled the token stops working.
- `users:manage`, `roles:manage`, `terminal:use`, `updates:manage`, `webhooks:manage`, `webhooks:view` and `alerts:manage` cannot be given to a token.
- Sign-in, account, token and terminal routes are **session only**; a token gets `403` there.
- The secret is shown once. Only its SHA-256 is stored. Tokens expire (default 90 days, at most 365) and can be revoked at any time; at most 25 active tokens per user.

## Rate limits

Each token has a budget per minute (default 120, at most 1200). Responses carry `X-RateLimit-Limit` and `X-RateLimit-Remaining`; when it is used up the answer is `429` with `Retry-After` (seconds).

## Errors

`{ "error": { "code": "BAD_REQUEST", "message": "…" } }` with the usual status codes: `400` the request was refused (the message says why), `401` not authenticated, `403` missing permission, `404`, `409` conflict with the current state, `429` rate limit, `503` the host agent or a service is unavailable.

## Webhooks into the panel

`POST /api/hooks/pipelines/<id>` starts pipelines from GitHub, GitLab or a script (see `docs/ci-cd.md`); it authenticates with the pipeline's secret, not a token.

## Limits of the reference

The OpenAPI document is generated from the routes: paths, methods, tags, authentication and required permission are exact. Request bodies are shown as JSON objects; their fields are validated by the server and any mistake is named in the error message. Outbound webhooks (the panel calling your URL on events) are not built; pipelines can call a webhook with the `notify` step.
