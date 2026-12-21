A webhook makes the panel call an address you choose, with a signed HTTPS request, when something you picked happens: a deployment finishes, a backup fails, a certificate cannot be renewed, an alert starts firing, an update completes. Use webhooks to feed a chat tool, a ticket system, a status page or your own script without polling the panel.

This page explains how to create one, what each event means, what the request looks like, how to check that it really came from the panel, and what happens when your endpoint is slow or down.

## Before you start

| Task | Permission | Default roles that have it |
| --- | --- | --- |
| See webhooks and their deliveries | `webhooks:view` | Super administrator, Administrator |
| Create, change, turn off, delete, test and re-send, and rotate secrets | `webhooks:manage` | Super administrator, Administrator |

[[Webhooks]] (under Settings in the sidebar) is only shown to people who have `webhooks:view`. Webhooks are managed by signed-in people only. They are not available to API tokens, because an endpoint receives events from the whole panel: a token that was limited to one area must not be able to widen what it can see by creating one. See [API tokens and the API](/docs/api-tokens).

You need an address on the public internet that accepts a `POST` with a JSON body and answers with a `2xx` status. Many chat tools give you such an address when you add an "incoming webhook". The address cannot point inside your own network (see [Limits and good to know](#limits-and-good-to-know)).

## Create a webhook

1. Open [[Webhooks]] in the sidebar. Under [[New webhook]], type a **Name** (up to 60 characters), for example `Chat notifications`.
2. Type the **Address**: the full URL of your endpoint, up to 500 characters, for example `https://example.com/hooks/panel`.
3. Under **Send when**, tick the events you want. They are grouped by area (Applications, Pipelines, Databases, Backups, Certificates, Domains, Mail, Alerts, Updates). At least one is required: the [[Create webhook]] button stays disabled until you tick one, and there is no "everything" option.
4. Press [[Create webhook]].
5. A green box appears: "Signing secret for ...", with a secret that starts with `whsec_`. Copy it with the copy button and store it in the receiving service. **It is shown only once.** Press [[I have copied it]] to close the box.
6. Press [[Send test]] on the new webhook to check the connection (see [Test a webhook](#test-a-webhook)).

The webhook is on from the start. In the list, each webhook shows its name, a state (On, Failing or Off), the address as host name only (the rest of the path is hidden as `/…` because chat tools put a secret in it), the number of events, how many deliveries are waiting to retry, and when the last delivery happened.

> **Warning** Anyone who has the signing secret can send requests that look as if they came from the panel. Treat it like a password. If it may have leaked, use [[New secret]] straight away.

## Events

The events are operational outcomes only. Nothing about sign-ins, passwords, tokens, accounts or roles can be sent. `GET /api/webhooks/events` returns the same list with the same names (it needs a signed-in session).

| Event | Group | When it is sent |
| --- | --- | --- |
| `app.deploy.succeeded` | Applications | A deployment is live. `data.deployment` is the deployment number. |
| `app.deploy.failed` | Applications | A deployment failed. `data` has the deployment number and the error. |
| `app.created` | Applications | An application was created. `data` has its name and source type. |
| `app.deleted` | Applications | An application was deleted. |
| `app.rollback` | Applications | An application was rolled back to an earlier deployment. |
| `pipeline.run.succeeded` | Pipelines | A pipeline run succeeded. `target` is the pipeline's id, `data.run` the run number. |
| `pipeline.run.failed` | Pipelines | A pipeline run failed. |
| `db.provisioned` | Databases | A database is ready. |
| `db.provision.failed` | Databases | Creating a database failed. |
| `db.backup.completed` | Databases | A database backup finished. |
| `db.backup.failed` | Databases | A database backup failed. |
| `db.restore.completed` | Databases | A database restore finished. |
| `db.restore.failed` | Databases | A database restore failed. |
| `backup.completed` | Backups | A panel backup run finished. It may have succeeded only in part: read `data.status` (`succeeded` or `partial`). |
| `backup.failed` | Backups | A panel backup run failed. |
| `backup.restore.completed` | Backups | A restore from a panel backup finished. |
| `backup.restore.failed` | Backups | A restore from a panel backup failed. |
| `cert.renewed` | Certificates | A certificate was renewed. |
| `cert.renew.failed` | Certificates | A certificate could not be renewed. `data.error` says why. |
| `domain.verified` | Domains | Ownership of a domain was verified. |
| `nginx.apply.failed` | Domains | The proxy configuration could not be applied. |
| `mail.provisioned` | Mail | The mail server is ready. |
| `mail.provision.failed` | Mail | Installing the mail server failed. |
| `alert.firing` | Alerts | An alert started firing. `data` has `rule`, `type`, `severity`, `subject` and `summary`. |
| `alert.resolved` | Alerts | An alert that was firing has cleared. Same fields. |
| `update.finished` | Updates | A panel update or rollback finished. `data.outcome` says how, and `data` has `action`, `from`, `to`, `error` and `dbRestored`. |

Each event is the name of an entry the panel writes to the [[Audit log]] anyway, so `data` is what that entry records, with passwords, tokens and keys already removed. Fields can be added over time: ignore the ones you do not know. A silenced alert sends no event (see [Monitoring and alerts](/docs/monitoring-alerts)).

There is one more event name, `webhook.test`, which is only sent when you press [[Send test]]. You cannot subscribe to it.

## What is sent

The panel sends a `POST` with a JSON body and these headers.

| Header | Value |
| --- | --- |
| `content-type` | `application/json` |
| `user-agent` | `panel-webhooks` |
| `webhook-id` | The delivery's id. It is the same for every retry of that delivery, so use it to ignore duplicates. |
| `webhook-timestamp` | When this attempt was made, in whole seconds since 1970. |
| `webhook-signature` | `v1,` followed by a base64 HMAC-SHA256 signature. |
| `x-panel-event` | The event name, for example `app.deploy.succeeded`. |

The body looks like this:

```json
{
  "id": "evt_8c1f6f0e-5a52-4c43-8d0f-3f6b3a6e0f55",
  "type": "app.deploy.succeeded",
  "createdAt": "2026-12-21T09:30:12.481Z",
  "actor": { "id": "63766021-37d1-49d1-b94f-a833434d663b", "email": "admin@example.com" },
  "target": "5b9f0a64-0f6e-4d2c-9d57-77e0b1a7c2d1",
  "data": { "deployment": 4 }
}
```

| Field | Meaning |
| --- | --- |
| `id` | The event's id, `evt_` and a UUID. Different from `webhook-id`. |
| `type` | The event name. |
| `createdAt` | When the event happened, in UTC. |
| `actor` | The person who caused it, with `id` and `email`; `null` when nobody started it (a scheduled backup, an alert firing or resolving, a webhook turned off automatically, a pipeline run started by a Git push). |
| `target` | The id of the thing it is about, such as the application, pipeline, backup run or alert. May be `null`. |
| `data` | Details. It is replaced by `{"truncated": true}` when it would be larger than 16 KB. |

## Verify the signature

Always check the signature before you trust a request: anyone who learns your address could post to it. The scheme is the one called Standard Webhooks, so existing libraries for it work with the secret exactly as the panel shows it.

The signed text is the `webhook-id`, the `webhook-timestamp` and the **raw** body joined with dots: `<id>.<timestamp>.<body>`. The key is the base64 part of the secret (what follows `whsec_`). The signature is the base64 of the HMAC-SHA256 of the signed text. Three rules make the check safe:

- Use the raw bytes you received, not a re-serialised copy of the parsed JSON. Even a change of spacing changes the signature.
- Compare in constant time.
- Reject old timestamps (five minutes is a good limit), so that a captured request cannot be replayed later.

The `webhook-signature` header can hold several signatures separated by spaces. Accept the request if any of them matches.

Node.js:

```js
const crypto = require('node:crypto');

// Verify a delivery. `rawBody` must be the request body exactly as received (a string), not re-serialised JSON.
function verify(secret, headers, rawBody, toleranceSeconds = 300) {
  const id = headers['webhook-id'], timestamp = headers['webhook-timestamp'], signatures = headers['webhook-signature'];
  if (!id || !timestamp || !signatures) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSeconds) return false; // old or far-future: possible replay
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${rawBody}`).digest('base64');
  return signatures.split(' ').some((s) => {
    const [version, sig] = s.split(',');
    return version === 'v1' && sig && sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  });
}
module.exports = { verify };
```

Python:

```python
import base64, hashlib, hmac, time

def verify(secret: str, headers: dict, raw_body: bytes, tolerance_seconds: int = 300) -> bool:
    """`raw_body` is the request body exactly as received (bytes), not re-serialised JSON."""
    wid, ts, sigs = headers.get("webhook-id"), headers.get("webhook-timestamp"), headers.get("webhook-signature")
    if not (wid and ts and sigs):
        return False
    if abs(time.time() - int(ts)) > tolerance_seconds:  # old or far-future: possible replay
        return False
    key = base64.b64decode(secret.removeprefix("whsec_"))
    expected = base64.b64encode(hmac.new(key, f"{wid}.{ts}.".encode() + raw_body, hashlib.sha256).digest()).decode()
    return any(v == "v1" and hmac.compare_digest(sig, expected) for v, _, sig in (s.partition(",") for s in sigs.split(" ")))
```

Both snippets were run against deliveries made by the panel's own signing code, including a body with non-ASCII characters, a tampered body, a wrong secret and an old timestamp. In a web framework, make sure you get the raw body: with Express use `express.raw({ type: 'application/json' })` for that route, and in Flask use `request.get_data()`.

After the signature passes, answer quickly with a `2xx` status and do the real work afterwards (a queue or a background task). The panel waits only 10 seconds.

## Test a webhook

Press [[Send test]] on a webhook. The panel sends a `webhook.test` event at once and a message tells you what happened: "The endpoint answered 200", or the reason it failed. The test body has `"type": "webhook.test"`, `"actor": null`, the webhook's id as `target`, and `"data": {"message": "This is a test event from the panel"}`.

A test is a single attempt: it is never retried, it does not count towards the failures that turn a webhook off, and it works even while the webhook is off. It appears in the deliveries list like any other delivery, but it has no [[Send again]] button.

## Read the deliveries

Press [[Deliveries]] on a webhook to open its list (the button then reads [[Hide deliveries]]). It shows the last 30 deliveries and refreshes every 5 seconds.

| Column | Meaning |
| --- | --- |
| When | When the delivery was created. |
| Event | The event name. |
| Result | Delivered (the endpoint answered with `2xx`), Will retry (an attempt failed and another is planned), Gave up (every attempt failed), or Failed (a test that failed). After the result, `(N tries)` when it took more than one attempt. |
| Detail | The HTTP status the endpoint answered, the error (for example `timed out`, a refused address, or `The endpoint answered 403`) and, for a delivery waiting to retry, when the next try is. |

The panel keeps deliveries for 14 days, and at most the newest 200 per webhook.

## Re-send a delivery

Next to a delivery, press [[Send again]]. A message says "Queued". The panel creates a new delivery with the same event and the same body and sends it at once. The new delivery has a different `webhook-id` (it is a new delivery), but the body's `id` is the same as the original, so a receiver that wants to ignore re-sends should deduplicate on the body's `id` as well. A webhook that is off cannot be re-sent to: "Turn the webhook back on first". Test events cannot be re-sent: use [[Send test]].

## Retries, failure and automatic switch-off

- **A delivery succeeds when the endpoint answers with a `2xx` status within 10 seconds.** Anything else is a failed attempt: another status, a connection error, a refused address, or a timeout.
- A failed delivery is retried **1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours** after the previous attempt. That is six attempts over about eight and a half hours. After the last one the delivery is marked Gave up.
- An endpoint that answers **410 Gone** is taken as "never send here again": that delivery is not retried and the webhook is turned off at once.
- Delivery is **at least once**. After a crash or a slow answer, the same delivery can arrive twice. Deduplicate on `webhook-id`. Order is not guaranteed across events or between retries.
- **After 10 deliveries in a row give up, the webhook is turned off.** A delivery that succeeds resets the count. The list then shows Off in red, with the reason ("Turned off after 10 deliveries in a row failed" or "The endpoint answered 410 Gone"), and the event `webhook.disabled` is written to the [[Audit log]].
- While a webhook is off, nothing new is queued for it and anything still waiting is dropped with "The endpoint is turned off".
- A webhook that is Failing (amber) had a failed last delivery but is still on.

Use [[Turn off]] to pause a webhook yourself, and [[Turn on]] to bring it back. Turning it on clears the reason and the failure count.

## Rotate the secret

Press [[New secret]] on a webhook. The new secret appears in the green box and the old one stops working at once. Update your receiver straight away: deliveries made until you do will fail verification and be retried. If the secret leaked, rotate it first and update the receiver second.

## Change or delete a webhook

The screen does not edit a webhook's name, address or events. To change them, delete the webhook and create a new one (it gets a new secret), or use the API from a signed-in session (`PATCH /api/webhooks/<id>` with any of `name`, `url`, `events`, `enabled`). Press the trash button and confirm "Delete this webhook?": the webhook and its delivery history are removed and nothing more is sent to it.

## What happens behind the scenes

When something happens, the panel writes its usual entry to the audit log. If a webhook subscribes to that entry's name, the panel stores a delivery for it with the entry's redacted details and sends it within a few seconds. Before every attempt it resolves the address again and checks where it points, then sends the request with a fresh timestamp and signature. The result of each attempt is stored with the delivery: status code, error and duration.

The signing secret is stored encrypted. The full address is stored in the panel's database as typed (it is not encrypted) because it is needed to send. The list and the audit log show only the host.

## Limits and good to know

- At most 20 webhooks. A webhook subscribes to a list of events.
- **Addresses must be public.** Names that resolve to private, loopback, link-local or Docker-internal addresses are refused when you save and again at every delivery, so a name cannot be pointed inside later. The error is "That address cannot be used: ...", for example "that address is on a private network, which notifications cannot reach".
- Only `http` and `https` are accepted. Use `https`: with plain `http` anyone on the path can read the events.
- Redirects are not followed. Give the final address.
- The panel waits 10 seconds for an answer.
- The event body is limited to 16 KB; larger details are replaced by `{"truncated": true}`.
- The addresses of chat tools often contain a secret in the path. That is why the list shows only the host and the audit log records only the host.
- Everything you do to webhooks is audited: `webhook.created`, `webhook.updated`, `webhook.deleted`, `webhook.secret.rotated`, `webhook.tested`, `webhook.redelivered` and `webhook.disabled`.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| The webhook shows Off with a reason | Ten deliveries in a row gave up, the endpoint answered 410, or someone turned it off. | Fix the receiver, then press [[Turn on]]. |
| "That address cannot be used: ..." when creating | The address points to a private network, is not `http` or `https`, or the name does not resolve. | Use a public address. For a service on your own network, expose it through a public name and protect it with the signature check. |
| The test shows "The endpoint answered 401" or "403" | The receiver rejects the request before verifying it. | Allow unauthenticated `POST` on that route; the signature is the authentication. |
| The test shows "timed out" | The endpoint took more than 10 seconds. | Answer immediately and process in the background. |
| Real events do not arrive but the test works | The event is not ticked. | The panel sends only the events you chose. A webhook cannot be edited on screen: delete it and create it again with the right events. |
| Verification fails in my code | The body was parsed and re-serialised, a proxy changed it, the secret includes `whsec_` when the library wants it removed (or the other way round), or the clock is off. | Verify against the raw bytes, check the secret, and keep the server clock correct. |
| The same event arrives twice | A retry after a slow answer, or [[Send again]]. | Deduplicate on `webhook-id`, and on the body's `id` for re-sends. |
| "Turn the webhook back on first" when re-sending | The webhook is off. | Press [[Turn on]] first. |
| "At most 20 webhooks" | The limit is reached. | Delete one you no longer need. |

## Related pages

- [Monitoring and alerts](/docs/monitoring-alerts): `alert.firing` and `alert.resolved` come from there.
- [Backups and restore](/docs/backups) and [Updating the panel](/docs/updates): the events they send.
- [API tokens and the API](/docs/api-tokens): why tokens cannot manage webhooks.
- [Audit log](/docs/audit-log): where every event starts.
