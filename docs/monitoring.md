# Monitoring and alerts

The panel watches itself and your server, and tells you when something needs attention. It needs no extra services: rules are checked by the panel every 30 seconds. See **Monitoring → Alerts** (people with `alerts:view`; changing anything needs `alerts:manage`, which administrators have by default).

## Getting started

1. **Monitoring → Alerts → Create recommended rules.** This adds one sensible rule of each kind (listed below). They show on the Alerts page straight away.
2. **Monitoring → Channels:** add where messages should go (Telegram, Discord, email), press **Send test**.
3. **Monitoring → Alert rules:** tick the channels each rule should tell. Adjust limits and times, add more rules.

## What can be watched

| Rule | Fires when | Recommended |
| --- | --- | --- |
| **CPU is high** | the server's CPU use is at or above a percentage | 90% for 10 min, warning |
| **Memory is high** | memory in use (not counting what the system can reclaim) is at or above a percentage | 90% for 10 min, warning |
| **A disk is filling up** | a disk (or one named mount) is at or above a percentage full | 85% for 5 min, warning; 95% for 2 min, critical |
| **A container that should run is not running** | an application, database or the mail server is set to run but its container is stopped, crashed (non-zero exit) or gone | 2 min, critical |
| **A container is unhealthy or restarting** | Docker reports a failing health check, or the container keeps restarting | 5 min, warning |
| **A website does not answer** | a verified domain that serves an application (or the panel) fails to answer through the proxy, or answers with a 5xx; checked every 2 minutes | 3 min, critical |
| **A certificate is about to expire** | an active certificate has N days or fewer left, or has expired | 14 days, warning |
| **No recent successful backup** | a backup schedule is enabled but the last fully successful run is older than N hours (or there never was one). Nothing is reported while no schedule exists | 48 hours, warning |
| **The host agent does not answer** | the panel cannot reach its host agent | 2 min, critical |

Each rule has a **severity** (info, warning, critical), a **for** time (the problem must last that long before anything is sent, so a short spike does not wake you), and a **repeat** interval (how often to remind you while it is still firing; 0 = never).

Some things are deliberately not alerts: a one-shot job that finished cleanly (exit 0) is not "down", and **when the host agent cannot be reached the panel cannot see containers or the host, so those rules neither fire nor clear** until it answers again (the agent rule tells you).

## How an alert lives

*Starting* (the condition is true, waiting out its **for** time; nothing is sent) → **Firing** (channels are told once; reminders at the repeat interval) → **Resolved** (after two clean checks in a row, so a flapping value does not spam; channels are told it cleared). A problem that goes away before its **for** time is forgotten silently. Each problem on each subject is its own alert: two full disks are two alerts.

**Silence** an alert (1, 6 or 24 hours) when you know about it and are working on it: it stays on the page but nothing is sent for it, including when it resolves. Turning a rule off or editing its limits ends its open alerts without telling anyone.

## Where messages go

- **Dashboard:** firing alerts show on the Alerts page and as a banner on the Overview.
- **Telegram:** a bot token and a chat id. **Discord:** a channel's webhook address. **Email:** an SMTP server (STARTTLS, TLS, or plain only without a login), a From address and up to 10 recipients. Secrets are stored encrypted and never shown again.
- **Webhooks:** every alert also produces `alert.firing` and `alert.resolved` events for [webhooks](webhooks.md): the way to reach chat tools, ticket systems or scripts, signed and retried.

A message that fails to send is retried after 1 and 5 minutes, then marked failed; the alert shows that a notification could not be delivered. Destinations on private networks are refused (the same rule as for webhooks), so an SMTP relay must be reachable from the internet.

Messages look like:

```
🔴 CRITICAL: A website is not answering
shop.example.com is not answering (HTTP 502)
Since 2026-12-21 09:30 UTC
```

## Notes and limits

- Checks run every 30 seconds in the panel; "for" times and resolution are measured at that resolution. Website checks are made at most every 2 minutes per site.
- The host's disks are read by the agent: when the agent runs inside a container (the default install) it reports only what the container can see, so disk rules may have nothing to check until the agent runs natively (see `deploy/README.md`).
- Not built: per-container CPU/memory rules, log-based alerts, escalation, on-call schedules, grouping several problems into one message, Prometheus/Grafana.
- Everything is audited (`alert.rule.*`, `alert.channel.*`, `alert.silenced`, and `alert.firing` / `alert.resolved` for the alerts themselves).

## Tests

The rule logic, the state machine (waiting, firing, repeating, resolving, silencing, unknown data), delivery with retries, the Telegram/Discord/email senders (the SMTP client is tested against real TLS and STARTTLS servers, including refusal to send passwords in the clear and header-injection attempts), the facts collector, permissions and secret handling are covered by API tests. See also `docs/operations.md` for what to do when an alert fires.
