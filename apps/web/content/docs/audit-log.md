The audit log is the panel's record of who did what, and when. Every change a person makes, every sign-in and refused sign-in, and the important things the panel does by itself (a backup that ran, an alert that fired, a certificate that was renewed) is written down as one line. Use it to answer "who deleted that?", "when did this stop working?" and "has anyone been trying to sign in?".

The log is written by the panel and cannot be edited or cleared from it.

## Before you start

- **Permission.** Opening the page needs `audit:view`. Only Super administrator and Administrator have it by default. It is deliberately left out of the Viewer role, because the log names people and shows what they did. Give it to another role in [Users, roles and permissions](/docs/users-permissions) if you need to.
- Without the permission the entry [[Audit log]] does not appear in the sidebar (under **Settings**).

## Read the log

1. Open [[Audit log]] in the sidebar. The page title is [[Audit log]]. The newest entries are at the top.
2. Read the table. If nothing has been recorded the page says "Nothing recorded yet".

| Column | What it shows |
| --- | --- |
| When | The date and time of the entry, in your browser's time zone. |
| Who | The signed-in person's email address, or one of the descriptions below. |
| Action | The name of what happened, such as `app.deploy.failed`, in a fixed font. Names are made of words separated by dots, general first. |
| Target | What it happened to: usually an id, a name or a host name. It is cut short in the table; point at it to see all of it. |
| Details | The extra facts, as `name: value` pairs separated by a middle dot (·). Long details are cut at about 140 characters. |

**Who** can be:

- the person's email address;
- **the system**, for things nobody did by hand: scheduled backups, certificate renewals and alerts. Entries of a person who has been deleted since also read **the system**: their entries stay, but the link to the account is cleared, so the page cannot tell the two apart (the email in the details, where there is one, still tells you);
- **someone on the server**, for the one action done at the server's command line, resetting a password with the `reset-password` command (`auth.password.reset.cli`).

### Load older entries

The page shows 50 entries. When there are more, a button [[Load older entries]] appears under the table; click it for the next 50. Entries keep a fixed order (newest first, then by an internal id), so paging does not skip or repeat entries even while new ones arrive. The API accepts page sizes from 1 to 200.

## Filter by action

The filter matches the **start** of the action name. It finds every action that begins with what you type.

1. Type a prefix in the box with the placeholder "action starts with…", for example `backup.`.
2. Click [[Filter]]. The table shows only matching entries.
3. Click [[Clear]] (it appears once a filter is applied) to see everything again.

Useful prefixes:

| You type | You see |
| --- | --- |
| `auth.` | Every sign-in, failure, password change and two-factor change. |
| `auth.login.failed` | Failed sign-in attempts only. |
| `app.deploy` | Deployment starts, successes and failures of applications. |
| `mail.mailbox.` | Everything done to mailboxes. |
| `permission.denied` | Times someone tried something their role does not allow. |
| `terminal.` | Terminal sessions: who opened a shell in which container and for how long. |

Rules for the text you type: up to 100 characters, using letters, digits and the characters `.`, `_`, `:` and `-`. A space or another character gives an error. Matching is on the exact start and is case-sensitive; all action names are lowercase. The filter cannot match the middle of a name, search targets or details, or filter by date; the API can also filter by person with an `actor` parameter (a user id), but the page has no control for it.

## The action names

These are the prefixes in use, with what they cover. A name always starts with its prefix and ends with a verb or outcome. Names shown with `<...>` stand for a family of names.

| Prefix | Covers |
| --- | --- |
| `auth.` | `auth.login.success` and `auth.login.failed` (with the email typed and the address it came from), `auth.reauth.failed` (a wrong password at a confirmation prompt), `auth.password.changed`, `auth.password.reset.cli`, `auth.2fa.enabled`, `auth.2fa.disabled`, `auth.recovery_code.used`. |
| `user.`, `role.`, `token.` | People, roles and API tokens: `user.created`, `user.updated`, `user.deleted`, `role.updated`, `token.created`, `token.revoked`. |
| `permission.` | `permission.denied`: someone was refused. The target is the request (for example `DELETE /api/...`) and the details name the missing permission. |
| `project.` | `project.created`. |
| `app.` | `app.created`, `app.updated`, `app.deleted`, `app.start`, `app.stop`, `app.restart`, `app.deploy`, `app.deploy.succeeded`, `app.deploy.failed`, `app.rollback`, `app.env.set`, `app.env.deleted`. |
| `pipeline.` | `pipeline.created`, `pipeline.updated`, `pipeline.deleted`, `pipeline.run.started`, `pipeline.run.succeeded`, `pipeline.run.failed`, `pipeline.run.canceled`, `pipeline.run.retried`, `pipeline.run.approved`, `pipeline.run.rejected`, `pipeline.cache.cleared`, `pipeline.secret.set`, `pipeline.secret.deleted`, `pipeline.webhook.rotated`. |
| `db.` | Managed databases: `db.created`, `db.provisioned`, `db.provision.failed`, `db.update`, `db.deleted`, `db.start`, `db.stop`, `db.restart`, `db.linked`, `db.unlinked`, `db.database.created`, `db.database.dropped`, `db.user.created`, `db.user.updated`, `db.user.deleted`, `db.connection.viewed`, `db.tool.enabled`, `db.tool.disabled`, and the `db.backup.` and `db.restore.` families (started, completed, failed, deleted, downloaded). |
| `backup.` | `backup.started`, `backup.completed`, `backup.failed`, `backup.deleted`, `backup.verified`, `backup.verify_failed`, `backup.restore.started`, `backup.restore.completed`, `backup.restore.failed`, `backup.target.created`, `backup.target.deleted`, `backup.schedule.created`, `backup.schedule.updated`, `backup.schedule.deleted`, `backup.retention`. |
| `domain.` | `domain.created`, `domain.updated`, `domain.deleted`, `domain.verified`, `domain.assigned`, `domain.unassigned`, `domain.panel.enabled`, `domain.panel.disabled`, `domain.snippet.saved`, `domain.snippet.approved`. |
| `dns.` | `dns.zone.created`, `dns.zone.deleted`, `dns.zone.imported`, `dns.record.set`, `dns.record.deleted`, `dns.settings.updated`. |
| `cert.` | `cert.<kind>.installed` (the kind of certificate), `cert.renewed`, `cert.renew.failed`, `cert.autorenew`, `cert.revoked`, `cert.deleted`, `cert.shared`. |
| `nginx.` | `nginx.applied`, `nginx.apply.failed`, `nginx.rollback`. |
| `docker.` | `docker.container.<action>` (start, stop, restart and the like), `docker.image.removed`, `docker.images.pruned`, `docker.network.removed`, `docker.volume.removed`. |
| `files.` | File manager actions: `files.read`, `files.edit`, `files.upload`, `files.download`, `files.mkdir`, `files.move`, `files.copy`, `files.extract`, `files.delete`. The target is the volume and the details name the path, never the contents. |
| `terminal.` | `terminal.ticket.issued`, `terminal.session.started`, `terminal.session.refused`, `terminal.session.ended` (with the seconds, bytes in and out and why it ended). What was typed is not recorded. |
| `mail.` | `mail.install`, `mail.provisioned`, `mail.provision.failed`, `mail.reset`, `mail.start`, `mail.stop`, `mail.restart`, `mail.uninstall`, `mail.domain.added`, `mail.domain.removed`, `mail.dns.published`, `mail.mailbox.created`, `mail.mailbox.updated`, `mail.mailbox.password_reset`, `mail.mailbox.deleted`, `mail.alias.added`, `mail.alias.removed`, `mail.catchall.set`, `mail.list.created`, `mail.list.updated`, `mail.list.deleted`, `mail.queue.retry`, `mail.queue.deleted`, `mail.webmail.enabled`, `mail.webmail.disabled`, `mail.webmail.domain_on`, `mail.webmail.domain_off`. |
| `alert.` | `alert.rule.created`, `alert.rule.updated`, `alert.rule.deleted`, `alert.channel.created`, `alert.channel.updated`, `alert.channel.deleted`, `alert.channel.tested`, `alert.silenced`, `alert.unsilenced`, and, written by the system, `alert.firing` and `alert.resolved`. |
| `webhook.` | `webhook.created`, `webhook.updated`, `webhook.disabled`, `webhook.deleted`, `webhook.secret.rotated`, `webhook.tested`, `webhook.redelivered`. |
| `registry.` | `registry.created`, `registry.updated`, `registry.deleted`. |
| `update.` | `update.check`, `update.apply`, `update.rollback`, `update.finished` (with the outcome). |

The list is the set of names the panel writes today; new versions can add more. A filter on the first word (`mail.`) always keeps working.

## What is recorded and what is never recorded

Each entry holds who, the action, the target and a small set of details. The details are chosen to explain the action without exposing secrets.

**Redaction.** Before an entry is stored, the panel goes through its details at every level and replaces the value of any field whose name contains `pass`, `secret`, `token`, `key`, `authorization` or `cookie` (in any capitalisation) with `[REDACTED]`. This is why a mailbox update reads `password: [REDACTED]` rather than showing even the note "changed", and why `registry.created` shows the server and user name but not the password. The match is on part of the name, so fields such as `apiKey`, `passwordHash` or `sessionCookie` are covered too, and an unrelated name that happens to contain one of those words, such as `keyboard`, is hidden as well. The redaction happens when the entry is written, so the secret is never in the database.

**Never recorded:**

- passwords, tokens, API keys, private keys and secret values, including the secret of a webhook (the log records only the host of a webhook's address, since addresses often contain secrets);
- the contents of files that were read, edited or uploaded in the file manager (only the path and size);
- what was typed or printed in a terminal (only that a session happened, and how long);
- the text of email messages.

**Recorded on purpose:**

- failed sign-ins, including the email that was typed (this can contain a mistyped password if someone types it in the wrong box) and the address the attempt came from;
- refusals (`permission.denied`) with the permission that was missing.

> **Note** The panel redacts by field name. If something secret is put in a free-text field such as an application's name or a label, it is stored as typed. Do not put secrets in names, labels or descriptions.

## Who can see it, and how it relates to webhooks

Only people with `audit:view` can read the log, through this page or the API (`GET /api/audit`, with the `action`, `actor`, `before` and `limit` parameters). It is part of the permission-controlled set the Viewer role does not receive.

Outbound [Webhooks](/docs/webhooks) are built on the same record. When an entry is written, the panel checks whether its action is one of the events a webhook can subscribe to (deployments, pipeline runs, database and backup results, certificate renewals, domain verification, a failed proxy change, the mail server being ready or failing, alerts firing and resolving, and a finished update). If an endpoint is subscribed, the entry, already redacted, is sent as the webhook's payload. So a webhook never carries more than the log shows. A failure to deliver a webhook never prevents the entry from being stored. Webhook management itself (`webhook.created` and so on) is in the log but is not sent as an event.

## How long entries are kept

The panel never deletes audit entries on its own. There is no retention setting, no clean-up job and no button to delete entries. The log grows in the panel's database as long as the panel is used. Each entry is small, so growth is slow, but it is unlimited. If you need to keep a long history somewhere else, read it through the API on a schedule using an API token (see [API tokens and the API](/docs/api-tokens)).

Deleting a person does not delete their entries: the entries stay, but the **Who** column then reads "the system", because the link to the account is cleared.

## What happens behind the scenes

- Every part of the panel that changes something calls the same function, which strips the secrets and stores the entry in a table in the panel's database, with the time. It is written at the moment of the action, before the request finishes.
- The list is read with the newest first, 50 at a time, using a bookmark made of the time and id of the last entry shown, so deep paging stays fast.
- The action filter is a "starts with" query on the action column, which is indexed.
- Reading the log is not itself recorded.

## Limits and good to know

- Page size on the page is 50; the API allows 1 to 200 per request.
- The filter text is at most 100 characters from `a-z`, `0-9`, `.`, `_`, `:` and `-`.
- There is no date filter, no export button and no search in targets or details on the page.
- Entries cannot be changed or deleted through the panel or its API.
- Times are shown in your browser's time zone but stored as exact times.
- The log shows when a change was made, not what the value was before.

## Troubleshooting

**The sidebar has no Audit log entry.** Your role does not have `audit:view`. Ask an administrator.

**"Could not load the audit log" or a message from the server.** The request was refused. If the message reads `action: action is a prefix such as "backup." or "auth.login"`, the filter contains a character that is not allowed; remove spaces and symbols.

**The filter finds nothing, but you know it happened.** The filter matches from the start and is case-sensitive. Type `mail.` rather than `mailbox`. Also check the spelling against the table above.

**"Nothing recorded yet".** Either the panel is new, or the filter matches nothing. Click [[Clear]].

**An action you expected is missing.** Not everything is recorded: reading lists and pages is not, nor is anything that does not change state. Changes made directly on the server with Docker commands, outside the panel, are not seen by the panel at all.

**A person says they did not do something that the log attributes to them.** The entry shows the account that was signed in or the token that was used. Check `auth.login.success` entries and the address they came from, and consider that session or token theft is possible: change the password and revoke the tokens (see [Account security](/docs/account-security)).

## Related pages

- [Users, roles and permissions](/docs/users-permissions), for `audit:view`
- [Webhooks](/docs/webhooks), for sending events to your own systems
- [Account security](/docs/account-security)
- [API tokens and the API](/docs/api-tokens)
- [Reference](/docs/reference)
