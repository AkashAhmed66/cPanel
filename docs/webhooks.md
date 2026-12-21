# Webhooks

The panel can call an address you choose, with a signed HTTPS request, when something happens: a deployment finishes, a backup fails, a certificate cannot be renewed, an update completes. Set them up under **Settings → Webhooks** (administrators; the `webhooks:view` and `webhooks:manage` permissions).

## Setting one up

1. **Settings → Webhooks → New webhook.** Give it a name, the address, and tick the events you want.
2. The panel shows the **signing secret** (`whsec_…`) **once**. Put it in the receiving service. If you lose it, use *New secret*; the old one stops working at once.
3. **Send test** sends a `webhook.test` event right away and shows what the endpoint answered. Test events do not count as failures and are never retried.

The address must be public: names that resolve to private, loopback, link-local or Docker-internal addresses are refused (when you save it and again on every delivery, so a name cannot be pointed inside later). Redirects are not followed. Use `https`; plain `http` works but anyone on the path can read the events.

## Events

| Event | When |
| --- | --- |
| `app.deploy.succeeded` | A deployment is live |
| `app.deploy.failed` | A deployment failed |
| `app.created` | An application was created |
| `app.deleted` | An application was deleted |
| `app.rollback` | An application was rolled back to an earlier deployment |
| `pipeline.run.succeeded` | A pipeline run succeeded |
| `pipeline.run.failed` | A pipeline run failed |
| `db.provisioned` | A database is ready |
| `db.provision.failed` | Creating a database failed |
| `db.backup.completed` | A database backup finished |
| `db.backup.failed` | A database backup failed |
| `db.restore.completed` | A database restore finished |
| `db.restore.failed` | A database restore failed |
| `backup.completed` | A panel backup run finished (it may have succeeded only in part: see data.status) |
| `backup.failed` | A panel backup run failed |
| `backup.restore.completed` | A restore from a panel backup finished |
| `backup.restore.failed` | A restore from a panel backup failed |
| `cert.renewed` | A certificate was renewed |
| `cert.renew.failed` | A certificate could not be renewed |
| `domain.verified` | Ownership of a domain was verified |
| `nginx.apply.failed` | The proxy configuration could not be applied |
| `mail.provisioned` | The mail server is ready |
| `mail.provision.failed` | Installing the mail server failed |
| `alert.firing` | An alert started firing (see data.severity and data.summary) |
| `alert.resolved` | An alert that was firing has cleared |
| `update.finished` | A panel update or rollback finished (see data.outcome) |

The list contains operational outcomes only. Nothing about sign-ins, passwords, tokens, accounts or roles can be sent. `GET /api/webhooks/events` returns the same list.

## What is sent

`POST` with a JSON body and these headers:

| Header | Value |
| --- | --- |
| `content-type` | `application/json` |
| `webhook-id` | the delivery's id: **the same for every retry of that delivery**, so use it to ignore duplicates |
| `webhook-timestamp` | when this attempt was made, in seconds since 1970 |
| `webhook-signature` | `v1,<base64 HMAC-SHA256>` |
| `x-panel-event` | the event name |

```json
{
  "id": "evt_8c1f6f0e-5a52-4c43-8d0f-3f6b3a6e0f55",
  "type": "app.deploy.succeeded",
  "createdAt": "2026-12-21T09:30:12.481Z",
  "actor": { "id": "63766021-37d1-49d1-b94f-a833434d663b", "email": "admin@example.com" },
  "target": "5b9f0a64-0f6e-4d2c-9d57-77e0b1a7c2d1",
  "data": { "name": "Shop", "number": 4 }
}
```

`actor` is `null` for things nobody started (a schedule, an alert); an update's event names the person who started it. `data` is what the audit log records for that event, with passwords, tokens and keys already removed; it is replaced by `{"truncated": true}` when it would exceed 16 KB. Fields may be added over time: ignore ones you do not know.

## Verifying the signature

The scheme is [Standard Webhooks](https://www.standardwebhooks.com/), so existing libraries for it work with the secret as given. The signed text is `webhook-id`, `webhook-timestamp` and the **raw** body joined with dots; the key is the base64 part of the secret. Always verify against the raw bytes you received (not a re-serialised copy), compare in constant time, and reject old timestamps so a captured request cannot be replayed.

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

Both snippets were run against deliveries made by the panel's own signing code (including a body with non-ASCII characters, a tampered body, a wrong secret and an old timestamp).

## Delivery, retries and failures

- **A delivery succeeds when the endpoint answers with a 2xx status within 10 seconds.** Anything else (another status, an error, a timeout) is a failed attempt.
- Failed attempts are retried **1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours** after the previous one: six attempts over about 8½ hours, then the delivery is marked *gave up*.
- Delivery is **at least once**: after a crash or a slow answer the same delivery may arrive twice. Deduplicate on `webhook-id`. Order is not guaranteed across events or retries.
- **After 10 deliveries in a row give up, the webhook is turned off** (with the reason shown and an audit entry). An endpoint that answers **410 Gone** is turned off immediately. Turn it back on in the list once the receiver is fixed.
- **Settings → Webhooks → Deliveries** shows the last attempts with status, error and next retry, and **Send again** queues a copy of any delivery. History is kept for 14 days (at most the newest 200 per webhook).

## Limits and safety

- At most 20 webhooks; a webhook subscribes to a list of events (there is no "everything").
- Webhooks are managed by signed-in people only. They are not available to API tokens: an endpoint receives events from the whole panel, so creating one would hand a token more than it was scoped to.
- Addresses often carry a secret (chat tools put it in the path), so the list shows only the host and the audit log records only the host. The full address is stored in the panel's database in plain text; the signing secret is stored encrypted.
- Everything done to webhooks is audited (`webhook.created`, `.updated`, `.deleted`, `.secret.rotated`, `.tested`, `.redelivered`, `.disabled`).

## If events do not arrive

1. **Settings → Webhooks**: is it *On*? A red *Off* says why.
2. **Deliveries**: the error column says what happened (`The endpoint answered 403`, `timed out`, a refused address).
3. **Send test**. If the test works but real events do not, check the event is ticked: only the events you chose are sent.
4. Make sure the receiver answers quickly with a 2xx and does the real work afterwards: answers slower than 10 seconds count as failures.
