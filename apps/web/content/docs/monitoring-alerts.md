The panel watches itself and your server, and tells you when something needs attention. It needs no extra software: the panel checks its rules every 30 seconds, shows what is wrong on a page and on the Overview, and can also send messages to Telegram, Discord, email or your own systems.

This page covers four screens: the [[Overview]] dashboard (what the server is doing now and over the last hours), [[Alerts]] (what is wrong now), [[Alert rules]] (what is watched, and how strictly) and [[Channels]] (where messages go).

## Before you start

| Task | Permission | Default roles that have it |
| --- | --- | --- |
| See the Overview tiles and charts | `server:view` | Every default role |
| See the alert banner on the Overview, the Alerts page and the rules | `alerts:view` | Super administrator, Administrator, Viewer |
| Create, change or delete rules and channels, silence alerts, send test messages | `alerts:manage` | Super administrator, Administrator |

The [[Channels]] page is only in the sidebar for people with `alerts:manage`, because a channel names where messages go (chat ids, email addresses). API tokens can carry `alerts:view` but never `alerts:manage`.

Nothing else is needed to see alerts on the screen. To receive messages you need an account or address at the service you want to use: a Telegram bot, a Discord channel, or an SMTP server that is reachable from the internet.

## The Overview dashboard

Open [[Overview]] (the top entry of the sidebar). It refreshes by itself.

### The tiles

| Tile | What it shows | How it is worked out |
| --- | --- | --- |
| CPU | The CPU use of the whole server, with the load averages (1, 5 and 15 minutes) underneath. | Percent of all cores busy, averaged since the previous reading. Refreshes every 5 seconds. |
| Memory | Percent of memory in use and the used and total amounts. | Memory that the system could not give back to a program: it does not count caches that the system can reclaim. |
| Disk | Percent used for one disk, with its mount point and used and total sizes. | The first disk the host agent reports. If the agent reports none, the tile shows a dash. |
| Containers | Running containers out of all containers, labelled "running / total". | Every container on the Docker host, including the panel's own. Refreshes every 10 seconds. |
| Uptime | How long the server has been up. | Days and hours since the host started. |

> **Note** When the host agent runs in a container (the default installation), it only sees what a container sees, so the disk list may be empty and the Disk tile and the disk rules have nothing to read until the agent runs directly on the host. `deploy/README.md` describes that setup.

### The charts and the time range

The buttons 1h, 24h and 7d at the top choose how far back the two charts go. The first chart, "CPU & memory (%)", draws both as percentages between 0 and 100. The second, "Network (bytes/s)", draws the received and sent rate. The rate is the difference between two samples divided by the time between them, so the first point of a chart is zero, and a reset of the counters (a reboot) also shows as zero.

A background worker records one sample every 15 seconds and keeps seven days of them. If the chart says "No samples yet. The worker records one every 15 seconds.", the worker has not stored anything yet (a new installation) or is not running.

### The alert banner

When any alert is firing and not silenced, a coloured bar appears above the title: "N alerts are firing (M critical). View alerts". It is red when at least one is critical and amber otherwise, and it opens the Alerts page. People without `alerts:view` do not see it.

### When the agent is unreachable

If the host agent cannot be reached, the page shows "The host agent is unreachable, so live server data is unavailable." Everything that needs Docker or the host stops updating. In the default installation the service is called `agent`: `docker compose ps` shows whether it runs, and `docker compose logs --tail=100 agent` says why not. An alert rule for this exists (see [Alert rules and what each one watches](#alert-rules-and-what-each-one-watches)).

## Create the recommended rules

On a new installation nothing is being watched. The quickest start is the recommended set.

1. Open [[Alerts]] in the sidebar. The page shows "No alert rules yet".
2. Press [[Create recommended rules]]. A message says how many rules were added.
3. Open [[Alert rules]] to see them. They are on, they are visible on the Alerts page straight away, and they are not yet connected to any channel.
4. Add a channel and connect it (see [Set up channels](#set-up-channels)).

You can press the button again later: it adds only the recommended rules whose names are missing, so rules you changed, renamed or deleted are not duplicated or overwritten (a deleted one is added back).

The recommended set:

| Rule name | Watches | Limit | Severity | For |
| --- | --- | --- | --- | --- |
| CPU is high | CPU use | 90% | warning | 10 min |
| Memory is high | Memory use | 90% | warning | 10 min |
| Disk is filling up | Any disk | 85% full | warning | 5 min |
| Disk is almost full | Any disk | 95% full | critical | 2 min |
| A container is down | Containers that should run | none | critical | 2 min |
| A container is unhealthy | Health checks and restart loops | none | warning | 5 min |
| A website is not answering | Websites | none | critical | 3 min |
| Certificate expires soon | Certificates | 14 days | warning | none |
| No recent backup | Backups | 48 hours | warning | none |
| Host agent is down | The host agent | none | critical | 2 min |

All of them repeat every 360 minutes (6 hours) while they keep firing.

## Alert rules and what each one watches

A rule watches one thing. Open [[Alert rules]] (or press [[Rules]] on the Alerts page). The page title is "Alert rules". Each rule in the list shows its severity, name, a one-line description, how often it repeats, and (for people who may manage) tick boxes for the channels it tells.

### The rule types

| Type (as chosen in "What to watch") | Fires when | Parameters | Default severity and for time |
| --- | --- | --- | --- |
| Host: CPU is high | The whole server's CPU use is at or above a percentage. | **At or above**: 1 to 100 (%), default 90. | warning, 10 min |
| Host: Memory is high | Memory in use (not counting what the system can reclaim) is at or above a percentage. | **At or above**: 1 to 100 (%), default 90. | warning, 10 min |
| Host: A disk is filling up | A disk is at or above a percentage full. Each full disk is its own alert. | **At or above**: 1 to 100 (% full), default 85. **Only this mount (optional)**: a mount point such as `/`; empty means every disk the agent can see. | warning, 5 min |
| Containers: A container that should run is not running | An application, a database or the mail server is set to run, but its container is stopped, exited with an error, or missing. | none | critical, 2 min |
| Containers: A container is unhealthy or restarting | Docker reports a failing health check, or the container keeps restarting. | none | warning, 5 min |
| Websites: A website does not answer | A verified domain that serves an application (or the panel) fails to answer through the panel's proxy, or answers with a server error (5xx). | none | critical, 3 min |
| Certificates: A certificate is about to expire | An active certificate has this many days or fewer left, or has already expired. | **Days left or fewer**: 1 to 90 (whole days), default 14. | warning, 0 min |
| Backups: No recent successful backup | A backup schedule is on, and the last fully successful run is older than this, or there has never been one. | **Older than**: 1 to 720 (hours, whole), default 48. | warning, 0 min |
| Panel: The host agent does not answer | The panel cannot reach its host agent. | none | critical, 2 min |

Details that matter:

- **Containers.** Only things the panel believes should be running are checked: applications whose status is running, databases that are running, and the mail server if it is installed and running. A container that finished cleanly with exit code 0 (a one-shot job) counts as fine, not as down. The panel's own services (the web server, the database, the API) are not checked one by one; if the agent is down, the agent rule tells you.
- **Websites.** Each verified domain attached to an application, and the panel's own domain, is requested through the panel's proxy at most every 2 minutes, a few at a time, up to 40 domains. An HTTP status below 500 counts as answering, including 404 and 401. A timeout or connection error counts as not answering. The first check after a change waits for the answer so a site that is already down is noticed at once.
- **Backups.** Nothing is reported while no backup schedule is on. Only runs that fully succeeded count: a run that was only Partly succeeded does not clear this alert, even though the Backups page counts it as a good backup.
- **Certificates.** Only certificates that are active are looked at.
- **When the agent cannot be reached,** the panel cannot see the host or any container. Rules that depend on them neither fire nor clear until the agent answers again, so an open alert stays open and no new ones appear. The agent rule is the one that tells you.

### Rule fields

| Field | What it does | Default | Allowed |
| --- | --- | --- | --- |
| Name | The name shown on alerts and in messages. | The type's label | 1 to 80 characters |
| Severity | How serious the alert is: info, warning or critical. It colours the badge, sorts critical alerts first, and turns the Overview banner red for critical. | The type's default | info, warning, critical |
| For at least (min) | How long the condition must be true before an alert fires. A shorter spike never sends anything. | The type's default | 0 to 1440 |
| Repeat every (min, 0 = never) | How often to remind you while it is still firing. | 360 | 0, or 5 to 10080 |
| Tell | The channels to notify. | none ticked | Any of your channels |

You can have at most 100 rules.

### Add a rule

1. Open [[Alert rules]]. Under [[New rule]], choose **What to watch**. The numbers below it fill in with the type's defaults and a sentence explains the type.
2. Type a **Name** or leave it empty to use the type's label.
3. Adjust the numbers, **Severity**, **For at least (min)** and **Repeat every (min, 0 = never)**.
4. Tick the channels under **Tell** (shown once at least one channel exists).
5. Press [[Add rule]]. A message says "Rule added".

On the list, [[Turn off]] and [[Turn on]] pause a rule without deleting it, and the tick boxes next to a rule connect or disconnect channels at once. The trash button asks for confirmation with "Delete this rule?"; the rule and the history of its alerts are removed. The screen cannot change a rule's numbers once it is created: delete it and add it again, or use the API (`PATCH /api/alerts/rules/<id>`). Changing a rule's numbers, or turning it off, ends its open alerts quietly: nobody is told "resolved" for a rule they changed.

## How an alert lives

Each problem on each thing is its own alert. Two full disks are two alerts; a stopped container and a failing website are two more.

1. **Starting.** The condition is true, but not yet for the rule's "for" time. The alert is listed under "Starting (not yet long enough to alert)" and nothing is sent. If the condition goes away first, the alert is forgotten without a trace.
2. **Firing.** The condition has lasted long enough. The alert moves to the "Firing" list, the Overview banner counts it, and each channel on the rule is sent a message once. While it keeps firing, a reminder is sent every "Repeat every" minutes, marked "(still firing)".
3. **Resolved.** The condition stayed false for two checks in a row (about a minute), so a value that flaps around the limit does not send a message each time. Channels are told it cleared, and the alert moves to "Recently resolved", which shows the latest 50 and how long it lasted. Resolved alerts are removed after 30 days.

Because the check runs every 30 seconds, "for" times and resolution are measured to about that precision.

### Silence an alert

Silence an alert when you know about it and are working on it. On the Alerts page, in a firing alert's row, open the **Silence** menu and choose 1 hour, 6 hours or 24 hours. The row then says "silenced until ..." and shows [[Unsilence]]. While silenced, the alert stays listed, but no channel is sent a message for it and no webhook event is created, including when it resolves. It also stops counting in the Overview banner. Silence cannot be set on alerts that are still starting. Through the API the length can be anything from 5 minutes to 7 days.

Reminders that fall due during a silence are skipped. When the silence ends and the problem is still there, the next reminder arrives within one repeat interval.

### Reading an alert

A row shows the severity badge, the rule name, a summary (for example "/ is 91.3% full (limit 85%)" or "shop.example.com is not answering (HTTP 502)"), and how long it has been going: "firing for 25 min", "waiting: started 2 min ago", or "resolved ..., lasted ...". If a message could not be delivered after its retries, the row says "A notification could not be delivered:" followed by the reason.

## Set up channels

A channel is a destination for messages. Open [[Channels]] (page title "Notification channels"; you need `alerts:manage`). Under [[New channel]], choose the **Kind**, type a **Name** (up to 60 characters), fill in the fields and press [[Add channel]]. A message says "Channel added: send a test to check it". Then press [[Send test]] next to it. You should receive "Test notification from your panel" within seconds; if not, the page shows the reason.

You can have at most 20 channels. [[Turn off]] and [[Turn on]] pause a channel without removing it; a channel that is off is skipped. The trash button deletes it after confirmation, and removes it from every rule that used it. Secrets (the bot token, the webhook address, the SMTP password) are stored encrypted and are never shown again, so to change one you delete the channel and add it again, or use the API.

Connecting a channel to a rule is separate: tick it on the [[Alert rules]] page.

### Telegram

You need a Telegram bot and the number of the chat it should write to.

1. In Telegram, open a chat with the user `@BotFather` and send `/newbot`. Answer the two questions (a display name and a user name that ends in `bot`). BotFather replies with a **token** that looks like `123456789:AAH...`.
2. Decide where messages go:
   - To yourself: open a chat with your new bot and press Start, then send it any message.
   - To a group: add the bot to the group and send a message in it.
   - To a channel: add the bot as an administrator of the channel.
3. Find the chat id. For a chat or group, open `https://api.telegram.org/bot<token>/getUpdates` in a browser (put your token in place of `<token>`) after sending the message, and look for `"chat":{"id":...`. A private chat has a positive number. A group has a negative number, and a supergroup or channel one that starts with `-100`. For a public channel you can use its name instead, such as `@mychannel`.
4. In the panel, choose **Kind** Telegram, then fill in **Bot token** and **Chat id**.

The panel refuses anything that does not look right: "That does not look like a bot token (123456:ABC…)" or "A chat id is a number (negative for groups) or @channelname". The messages are sent from the panel's server to `api.telegram.org`, so it needs outbound HTTPS. If the test fails with "Telegram answered 401", the token is wrong; "Telegram answered 400" usually means the chat id is wrong or the bot has not been started in that chat; "Telegram answered 403" means the bot was removed from the chat or blocked.

### Discord

1. In Discord, open the server and the channel that should receive alerts. Open the channel's settings, then Integrations, then Webhooks, and create a new webhook. Give it a name and press the button to copy its **webhook address**.
2. In the panel, choose **Kind** Discord and paste the address into **Webhook address**.

The address must start with `https://discord.com/api/webhooks/` (or the same on `discordapp.com`). Anything else is refused with "Use a Discord webhook address (https://discord.com/api/webhooks/…)". Anyone who has the address can post to that channel, which is why the panel stores it encrypted. Messages are cut at 1900 characters. A failed delivery shows "Discord answered 404" when the webhook was deleted.

### Email through SMTP

Use the SMTP server of your email provider, or any mail relay that is reachable from the internet.

| Field | What it does | Default | Allowed |
| --- | --- | --- | --- |
| SMTP server | The host name of the server. | none | Letters, digits, dots, dashes |
| Port | The port to connect to. | none (587 is the usual one for STARTTLS, 465 for TLS) | 1 to 65535 |
| Encryption | How the connection is protected: `starttls` (starts plain, then upgrades), `tls` (encrypted from the start) or `none`. | `starttls` | starttls, tls, none |
| Username (optional) | The login. | empty | Up to 200 characters |
| Password (optional) | The password. | empty | Up to 500 characters |
| From | The sender address. | none | A valid email address |
| To (comma separated) | The recipients. | none | 1 to 10 addresses |

Rules the panel enforces:

- **A login needs an encrypted connection.** With Encryption `none` and a username it refuses: "A login needs an encrypted connection (STARTTLS or TLS)". With STARTTLS, if the server does not offer it, the panel refuses to send rather than send the password in the clear.
- **Certificates are always checked.** A server with a self-signed or expired certificate cannot be used.
- **Login methods:** the panel supports `PLAIN` and `LOGIN`. A server that offers neither is refused.
- **The server must be on the public internet.** Names and addresses on private networks are refused: "that address is on a private network, which notifications cannot reach". That includes a mail server on the same Docker network. The panel's own mail server works only through its public name and address.

The email has the alert's title as its subject and a plain-text body.

### What a message looks like

Every channel gets the same text. The first line has a coloured circle, the severity in capitals and the rule name; a reminder adds "(still firing)"; a resolved message starts with a check mark and "RESOLVED":

```text
CRITICAL: A website is not answering
shop.example.com is not answering (HTTP 502)
Since 2026-12-21 09:30 UTC
```

A resolved message has "Started ..., resolved ..." instead of the last line. Times are in UTC.

### If a message cannot be sent

A message is tried at once. If that fails, it is tried again after 1 minute and once more after 5 minutes. After the third failure it is given up, and the alert row shows the last error. Each message is separate: a failed Telegram message does not stop the Discord one. A deleted or disabled channel gives up at once ("The channel was deleted" or "The channel is turned off").

## Other ways to be told: webhooks

Every alert that fires or resolves also produces the events `alert.firing` and `alert.resolved` for [Webhooks](/docs/webhooks). That is the way to reach chat tools without a built-in channel, ticket systems and scripts, signed and retried. The event's `data` carries the rule name, type, severity, the subject and the summary. Silenced alerts produce none.

## What happens behind the scenes

Every 30 seconds the panel collects "facts": host numbers and containers from the host agent, the answers of website checks, certificate dates, and the state of backups. It evaluates every enabled rule against them. A rule that cannot be evaluated because its facts are missing is skipped for that round. New violations become Starting alerts; alerts that have lasted long enough become Firing and queue one message per channel; reminders are queued when due; alerts whose problem has gone for two checks are resolved. Queued messages are then sent, a few at a time.

Rules, channels and alerts live in the panel database. Channel settings are encrypted with the `MASTER_KEY`. Creating, changing and deleting rules and channels, silencing, unsilencing, sending tests, and every alert that fires or resolves are written to the [[Audit log]].

## What is not monitored

- The CPU, memory or disk use of a single container: only the host as a whole.
- Application logs, and failed sign-ins or other security events.
- The mail queue, mail deliverability, DNS answers or DNS zone health.
- The panel's own internal services one by one (only that the agent answers).
- Certificates that are not active, and domains that are not verified or not attached to an application.
- Several problems grouped into one message, escalation, on-call rotas, Prometheus or Grafana.

## Limits and good to know

- At most 100 rules and 20 channels.
- Checks run every 30 seconds; websites at most once every 2 minutes each.
- Messages are retried twice (after 1 and 5 minutes), then given up.
- Silences last 1, 6 or 24 hours from the screen; 5 minutes to 7 days through the API.
- Alerts must reach "firing" before anything is sent: a "for" time of 0 fires on the first check that sees the problem.
- Destinations on private networks are refused for Discord and email, the same rule as for webhooks. Telegram always goes to `api.telegram.org`.
- Channels are a list of destinations only: they have no quiet hours or filters. Use severity and separate rules to choose what goes where.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| The Alerts page shows alerts but nothing arrives | The rule is not connected to a channel, or the channel is off. | On [[Alert rules]] tick the channel. On [[Channels]] check it is on, then press [[Send test]]. |
| "That address cannot be used: ..." when adding Discord or email | The address resolves to a private network, or it is not a public name. | Use a public address. For email, use a relay that is reachable from the internet. |
| "Telegram answered 401" | The bot token is wrong or revoked. | Get a fresh token from `@BotFather` and add the channel again. |
| "Telegram answered 400" | The chat id is wrong, or the bot was never started in that chat. | Send the bot a message and read the chat id again from `getUpdates`. |
| "Discord answered 404" | The webhook was deleted in Discord. | Create a new webhook and a new channel. |
| "Greeting: ..." or "Login: 535 ..." on an email test | The server refused the connection or the login. | Check the host, port, encryption, user name and password. Many providers need an application password. |
| "The server does not offer STARTTLS; refusing to send the password or message in the clear" | You chose `starttls` but the server (or that port) does not support it. | Choose `tls` on port 465, or use the right port. |
| A disk rule never fires and the Disk tile is empty | The agent runs inside a container and sees no disks. | Run the agent on the host (see `deploy/README.md`). |
| Alerts for containers never clear after the agent was down | While the agent is unreachable, container rules neither fire nor clear. | They resolve two checks after the agent answers again. |
| An alert resolved by itself without a message | The rule was changed or turned off, or the alert was silenced. | Expected: those end quietly. |
| The Overview banner does not show alerts that are on the Alerts page | They are silenced. | The banner counts only firing alerts that are not silenced. |

## Related pages

- [Backups and restore](/docs/backups): the backup rule watches the schedules set up there.
- [Webhooks](/docs/webhooks): send `alert.firing` and `alert.resolved` anywhere.
- [Troubleshooting](/docs/troubleshooting): what to do for each kind of alert.
- [SSL certificates](/docs/ssl) and [Domains](/docs/domains): what the certificate and website rules watch.
- [Audit log](/docs/audit-log): who changed a rule or silenced an alert.
