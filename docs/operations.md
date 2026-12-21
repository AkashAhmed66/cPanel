# Running the panel: requirements, ports, security and runbooks

For the person who runs the server. Installing is in [deploy/README.md](../deploy/README.md), updating in [updates.md](updates.md), backups in [backups.md](backups.md), mail in [email.md](email.md). Run every command below from the installation folder (the one with `docker-compose.yml` and `.env`).

## What you need

| | Minimum | Comfortable |
| --- | --- | --- |
| System | Ubuntu 22.04+ or Debian 12+, x86-64, root | the same |
| Memory | 2 GB | 4 GB or more (builds use 1–2 GB while they run; a mail server and databases add a few hundred MB each) |
| Disk | 20 GB free | 40 GB or more (images ~2.5 GB, then your applications, builds, databases and backups) |
| Network | outbound HTTPS to Docker's registry and your Git host; for mail, outbound port 25 | a static public IP, DNS you control |

The stack idles at about 640 MB of memory (see [performance.md](performance.md)). Those minimums are the installer's checks; a 2 GB server has not been tried.

## What the stack is

Eight containers always run: **nginx** (the only door in), **web** (the interface), **api**, **worker**, **agent** (the only container with the Docker socket), **postgres**, **redis** and **pdns** (the DNS server). Your applications, databases, the mail server and the admin tools are started by the agent as separate containers. Everything lives in Docker volumes; `.env` holds the secrets.

```
docker compose ps                      # what is running, and healthy
docker compose logs --tail=100 api     # recent log of one service (api, worker, agent, nginx, web, postgres, ...)
docker compose restart api             # restart one service
docker compose up -d                   # apply a changed .env or compose file
curl -s http://localhost/api/health    # {"status":"ok"}   (use your HTTP port if it is not 80)
```

## Ports, and what each one exposes

| Port | Who listens | Open to the internet? | What it is |
| --- | --- | --- | --- |
| 80, 443 | nginx | **yes** | The panel and every site you host. 80 also answers certificate challenges and redirects to HTTPS. |
| 53 tcp+udp | PowerDNS | **only if you host DNS here** | The authoritative name server for your zones. Needed on the public internet for the domains you delegate to this server. |
| 25, 465, 993, 995 | mail server | **only after you install mail** | SMTP, SMTP over TLS (also used for submission), IMAP over TLS and POP3 over TLS. Published only when the mail server exists; `MAIL_PORT_OFFSET` shifts them if your host blocks or uses the standard ones. |
| 7788 | agent | **never** | The agent's API. Not published: only the other containers can reach it, with a bearer token. |
| 4000, 3000 | api, web | **never** | Reached only through nginx. |
| 5432, 6379 | postgres, redis | **never** | Only inside Docker's network. Not published. |
| your app's port | an application | only if you set a host port | By default applications are reached through nginx by domain, not by port. |

The panel's own login page is served on 80/443 like any site. If you want it reachable only from your office, restrict it at the firewall or with an IP allow rule in the panel domain's custom snippet rather than closing 80/443 (certificates and your websites need them). A restriction written into the panel domain's custom snippet has not been tested here.

**Firewall.** Allow 80, 443 and, if used, 53 and the mail ports; deny the rest. If `ufw` is active the installer offers to do this; a cloud provider's firewall has to be set in its own console. Docker publishes ports around `ufw`: a port you publish in a compose file is open even if `ufw` says otherwise, which is why the stack publishes so few.

## How the panel protects itself

- Sign-in is rate limited per account and address (5 failures, 15 minutes). Two-factor sign-in (authenticator app) is available for every account: turn it on for administrators.
- Sensitive actions ask for the password again: opening a terminal, applying an update.
- API tokens carry only the permissions you pick (never user, role, terminal or update management), expire, and can be revoked.
- Everything stored that is secret (registry logins, tokens, database passwords, backup credentials) is encrypted with `MASTER_KEY`. Passwords are hashed.
- Every action that changes something is in **Settings → Audit log**, with who did it. Passwords, tokens and keys are not recorded.
- More in [security.md](security.md).

## Secrets in `.env`, and changing them

`.env` is readable by root only. Back it up (especially `MASTER_KEY`) somewhere that is not this server.

| Secret | What it protects | To change it |
| --- | --- | --- |
| `MASTER_KEY` | Every stored secret and every backup | **Cannot be rotated** (there is no re-encryption tool). Keep it safe; if it is lost, backups and stored secrets cannot be read. If it leaks, treat stored credentials (registries, tokens, database passwords) as exposed and replace them. |
| `AGENT_TOKEN` | api ⇄ agent | Edit `.env`, then `docker compose up -d` (recreates agent, api, worker). |
| `PDNS_API_KEY` | agent ⇄ DNS server | Edit `.env`, then `docker compose up -d`. |
| `SESSION_SECRET` | reserved: sessions are random ids in Redis, so changing it signs nobody out | To sign everyone out, run `docker compose exec redis redis-cli FLUSHDB`: that clears sessions, sign-in rate limits and the dashboard's recent metric history; no other panel data is in Redis. |
| `POSTGRES_PASSWORD` | the panel's and DNS server's databases | Not safe to change in `.env` alone: the database keeps the password it was created with. Not a tested procedure; the database is not reachable from outside Docker. |
| Admin password | the first account | **Settings → Users**, or the runbook below. After first sign-in delete the `ADMIN_PASSWORD` line from `.env`. |

## Runbooks

Each one: what you see, what to check, what to do.

### The panel does not load

1. `docker compose ps`: is `nginx` running? `web`, `api` running and healthy?
2. `curl -s http://localhost/api/health`. If that works, the problem is outside the server (DNS, firewall, provider).
3. A service that keeps restarting: `docker compose logs --tail=100 <service>`. The API logs *why* it stopped (a bad value in `.env` is named).
4. `docker compose up -d` brings up anything that is down. If a disk is full, see below.
5. Right after an update: see *An update failed*.

### Forgot the password, or locked out

You need a shell on the server. This sets a new random password (shown once), signs the account out everywhere, clears a lockout from failed attempts, and records it in the audit log:

```
docker compose exec api pnpm --filter @panel/api reset-password admin@example.com
```

Lost the authenticator device too? Add `--clear-2fa` (turns two-factor off and deletes the recovery codes; set it up again after signing in). A disabled account needs `--enable`. Someone with a shell already controls the server, so this is not a weaker door than the rest.

### Disk is full

1. `df -h` and `docker system df` to see where it went.
2. Backups kept on this server: delete old runs in **Backups** (or lower the retention of schedules). Updates keep the last three database dumps in `.update/backups/`.
3. Unused Docker data: **Docker → Images → Remove untagged images** in the panel; or `docker image prune` and `docker builder prune` (these remove only unused images and build cache). Do not use `docker system prune --volumes`: it would also delete the volumes of stopped applications and databases.
4. Large container logs: `docker compose logs` size is bounded by Docker's log driver defaults; if one application logs excessively, fix the application or set a log limit in its compose file.
5. Restart anything that failed while the disk was full: `docker compose up -d`.

### A service is unhealthy or restarting

`docker compose ps` shows it; `docker compose logs --tail=200 <service>` says why. Common causes: a full disk, memory pressure (`docker stats --no-stream`), a wrong value in `.env`, the database not ready. After fixing: `docker compose up -d`. The agent and API wait for the database; if postgres itself is failing, do not delete its volume (all panel data is in it): read its log first and restore from a backup if it is damaged.

### An update failed

The Updates page shows what happened. A failed update is rolled back automatically: the page says *failed and was undone*, the old version is running, and the database was restored if the update had changed it. If it says the rollback failed too, the log ends with the exact manual steps; the pre-update database dump is in `.update/backups/<time>-<commit>/panel.dump`. Details: [updates.md](updates.md).

### The panel is broken and you have a backup

Disaster recovery of the panel's own data (users, applications, secrets, certificates, settings): stop the stack, restore with the command in [backups.md](backups.md) (`restore-panel`), start it. This needs the `MASTER_KEY` the backup was made with. On a brand-new server: install, put the old `.env` back (at least `MASTER_KEY`) before first start, restore, start.

### Move to another server

1. On the old server, run a backup of everything to a remote target (S3 or SFTP) and copy `.env` somewhere safe.
2. On the new server install the panel, then replace its `.env` with the old one (keep the new server's own ports if they differ), and restore as above. Application volumes, databases, mail and DNS zones are restored from the same backup in the Backups page.
3. Point DNS (and the NS records, if you host DNS) at the new address; certificates are renewed by the panel once the names resolve to it.

### Certificates are not renewing

**SSL** shows a banner with the last renewal error for each failing certificate, and **Domains → the domain** has a *Renew* button. The usual causes: the name does not resolve to this server any more, port 80 is blocked (HTTP validation needs it), or a wildcard certificate whose DNS zone is not hosted here. Fix that, then press *Renew*. Let's Encrypt limits repeated failures, so fix the cause first.

### Port 53 is taken (DNS server will not start)

Ubuntu's `systemd-resolved` listens on 127.0.0.53:53. Re-run `./deploy/install.sh --fix-resolved` (or turn the stub listener off by hand: see the installer), or choose another DNS port and give up delegating domains to this server.

### Mail is not arriving or not being accepted

Work through [email.md](email.md): outbound port 25 open at your provider, reverse DNS for the server's address, MX/SPF/DKIM/DMARC from the panel's DNS records, and the blacklist check on the mail domain page.

### Someone's account was misused

1. **Settings → Users**: disable the account (it is signed out at once).
2. Revoke their API tokens. Settings → API Tokens lists only your own; an administrator lists everyone's with `GET /api/tokens/all` and revokes with `DELETE /api/tokens/<id>` (needs `users:manage`).
3. **Settings → Audit log**: filter by action (`auth.`, `app.`, `terminal.`) and read what that account did.
4. Rotate anything they could read: registry logins, database passwords, `.env` secrets as in the table above.

### Uninstall

`docker compose down` stops the stack and keeps all data; `docker compose down -v` also **deletes the volumes (all panel data)**. Applications, databases and mail started by the panel are separate containers named `panel-*`, `db-*` and `mail-*`; stop and remove them first (from the panel, or with `docker ps -a`) or they keep running. Remove the folder last.

## When an alert fires

Open **Monitoring → Alerts** (the Overview shows a banner). Each alert says what is wrong and since when; the runbooks above cover the usual causes: *A container that should run is not running* and *unhealthy* → "A service is unhealthy or restarting"; *A website does not answer* → "The panel does not load" and the application's logs; *A disk is filling up* → "Disk is full"; *A certificate is about to expire* → "Certificates are not renewing"; *No recent successful backup* → the Backups page. Silence an alert while you work on it. Setup, rules and channels: [monitoring.md](monitoring.md).

## Routine care

- Weekly: look at **Backups** (last run green, a restore tested once), **Updates** (new version?), disk (`df -h`).
- After installing: set up a backup target and a schedule, keep a copy of `MASTER_KEY` off the server, turn on two-factor sign-in for administrators, and delete `ADMIN_PASSWORD` from `.env`.
