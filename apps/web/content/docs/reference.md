Exact names, numbers and commands in one place. For explanations, follow the links to the topic pages.

## Permissions and the default roles

A role is a set of permissions. These are the permissions that exist and which of the six built-in roles have each one **by default**. Roles other than the super administrator can be changed by a super administrator under [[Users & Permissions]], so what your installation does may differ from this table. What each permission unlocks is explained in [Users, roles and permissions](/docs/users-permissions).

| Permission | Super admin | Admin | Developer | DB admin | Email admin | Viewer |
| --- | --- | --- | --- | --- | --- | --- |
| `server:view` | yes | yes | yes | yes | yes | yes |
| `docker:view` | yes | yes | yes | yes |  | yes |
| `docker:manage` | yes | yes |  |  |  |  |
| `apps:view` | yes | yes | yes |  |  | yes |
| `apps:manage` | yes | yes | yes |  |  |  |
| `apps:deploy` | yes | yes | yes |  |  |  |
| `databases:view` | yes | yes | yes | yes |  | yes |
| `databases:manage` | yes | yes |  | yes |  |  |
| `mail:view` | yes | yes |  |  | yes | yes |
| `mail:manage` | yes | yes |  |  | yes |  |
| `pipelines:view` | yes | yes | yes |  |  | yes |
| `pipelines:manage` | yes | yes | yes |  |  |  |
| `pipelines:run` | yes | yes | yes |  |  |  |
| `backups:view` | yes | yes |  |  |  | yes |
| `backups:manage` | yes | yes |  |  |  |  |
| `backups:restore` | yes | yes |  |  |  |  |
| `updates:view` | yes | yes |  |  |  |  |
| `updates:manage` | yes |  |  |  |  |  |
| `webhooks:view` | yes | yes |  |  |  |  |
| `webhooks:manage` | yes | yes |  |  |  |  |
| `alerts:view` | yes | yes |  |  |  | yes |
| `alerts:manage` | yes | yes |  |  |  |  |
| `domains:view` | yes | yes | yes |  | yes | yes |
| `domains:manage` | yes | yes |  |  |  |  |
| `users:view` | yes | yes |  |  |  |  |
| `users:manage` | yes | yes |  |  |  |  |
| `roles:manage` | yes |  |  |  |  |  |
| `audit:view` | yes | yes |  |  |  |  |
| `settings:manage` | yes | yes |  |  |  |  |
| `terminal:use` | yes |  |  |  |  |  |

Two rules cut across the table. The permissions `roles:manage`, `users:manage`, `terminal:use`, `updates:manage`, `webhooks:manage`, `webhooks:view` and `alerts:manage` can never be put into an API token ([API tokens and the API](/docs/api-tokens)). And nobody can grant a permission they do not have themselves.

## Ports

| Port | Where | Open to the internet? | Used for |
| --- | --- | --- | --- |
| 80 and 443 | the server | yes | The panel and every site it hosts (certificate checks use 80). On a development install the defaults are 8080 and 8443. |
| 53 (tcp and udp) | the server | only if you host DNS here | The panel's DNS server. Development default 5300. |
| 25, 465, 993, 995 | the server | only after the mail server is installed | Mail. `MAIL_PORT_OFFSET` shifts them up if the host blocks or uses the standard ones. |
| 7788 | inside Docker | never | The host agent's API (bearer token). |
| 4000 and 3000 | inside Docker | never | The API and the web interface, reached through nginx. |
| 5432 and 6379 | inside Docker | never | PostgreSQL and Redis of the panel itself. |

The installer's options for changing the published ports are `--http-port`, `--https-port`, `--dns-port` and `--mail-port-offset` ([Installing the panel](/docs/installation)).

## Limits

| What | Limit |
| --- | --- |
| Sign-in | 5 failed attempts per account and address, then 15 minutes locked out |
| Application upload | 256 MB (`.zip`, `.tar`, `.tar.gz`) |
| API token | prefix `pnl_`; expires in 90 days by default, at most 365; 120 requests a minute by default, at most 1,200; at most 25 active tokens per person |
| Webhooks | at most 20; 10 second timeout per delivery; attempts at once and after 1 min, 5 min, 30 min, 2 h and 6 h; turned off after 10 deliveries in a row give up (or at once on `410 Gone`); event data over 16 KB is replaced by `{"truncated": true}`; history kept 14 days (newest 200 per webhook) |
| Alert rules | at most 100 rules and 20 channels; rules are checked every 30 seconds; websites are requested at most every 2 minutes; an alert resolves after two clean checks; a message is retried after 1 and 5 minutes; resolved alerts are kept 30 days |
| Silencing an alert | 5 minutes to 7 days |
| Panel update | at least 5 GB free disk; the newest 3 pre-update database dumps are kept |
| Failed backup runs | removed after 30 days (manual runs are never removed automatically) |

## Command-line tools

Run from the installation folder. The panel's own commands run inside the `api` container.

| Command | What it does |
| --- | --- |
| `docker compose ps` | Shows the panel's containers and whether they are healthy |
| `docker compose logs --tail=100 api` | The latest log lines of a service (`api`, `web`, `worker`, `agent`, `nginx`, `postgres`, `redis`, `pdns`) |
| `docker compose up -d` | Starts or recreates anything that is down or whose settings changed |
| `docker compose exec api pnpm --filter @panel/api reset-password EMAIL [--clear-2fa] [--enable]` | Sets a new random password for an account, signs it out everywhere and clears a lockout; `--clear-2fa` also turns off two-factor sign-in, `--enable` re-enables a disabled account |
| `docker compose run --rm -v /path/to/backup:/restore:ro api pnpm --filter @panel/api restore-panel /restore` | Restores the panel's own database from a backup folder, with the panel stopped ([Backups and restore](/docs/backups)) |
| `./deploy/install.sh [options]` | The installer; `--check` only checks the server, `--dry-run` prints what it would do |
| `./deploy/update.sh check`, `apply`, `rollback [--restore-db]` | The updater that the [[Updates]] page runs; it can be run by hand ([Updating the panel](/docs/updates)) |
| `./deploy/test-install.sh`, `./deploy/test-update.sh` | Tests of the installer and updater in throw-away containers |
| `pnpm e2e` | End-to-end tests against a running panel (`docs/e2e.md`) |

### Installer options

| Option | Effect |
| --- | --- |
| `-y`, `--yes` | Do not ask: approve the Docker install, the port 53 change and the sysctl change (not the firewall) |
| `--check` | Check this server and exit; changes nothing |
| `--dry-run` | Show every step that would run; changes nothing |
| `--install-docker` | Install Docker Engine from Docker's apt repository if it is missing |
| `--fix-resolved` | Turn off the systemd-resolved stub listener so the DNS server can use port 53 |
| `--fix-sysctl` | Set `vm.max_map_count=262144` (Elasticsearch and OpenSearch databases need it) |
| `--open-firewall` | Allow the panel's ports through `ufw` when it is active |
| `--admin-email EMAIL` | The first administrator (default `admin@localhost.localdomain`) |
| `--http-port N`, `--https-port N`, `--dns-port N` | Published ports (defaults 80, 443, 53) |
| `--public-ip IP` | The address the panel puts in DNS records (default: the server's main address) |
| `--acme-email EMAIL` | Contact address for Let's Encrypt |
| `--mail-port-offset N` | Move the mail ports up by N |

## Settings in `.env`

The installer writes `.env` (readable by root only). Edit it, then run `docker compose up -d`.

| Setting | Meaning |
| --- | --- |
| `MASTER_KEY` | Encrypts every stored secret and every backup. Cannot be changed later; keep a copy off the server |
| `POSTGRES_PASSWORD`, `SESSION_SECRET`, `AGENT_TOKEN`, `PDNS_API_KEY` | Generated secrets. Changing `AGENT_TOKEN` or `PDNS_API_KEY` is safe (then run `docker compose up -d`) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The first administrator. Only used on the first start; delete `ADMIN_PASSWORD` after you have signed in |
| `PANEL_HTTP_PORT`, `PANEL_HTTPS_PORT`, `PANEL_DNS_PORT` | Published ports |
| `PANEL_PUBLIC_IP` | The address used in DNS and mail records |
| `ACME_EMAIL`, `ACME_STAGING` | Let's Encrypt contact address; use the staging service while testing |
| `COOKIE_SECURE` | Set to `true` once the panel is served over HTTPS |
| `MAIL_PORT_OFFSET` | Shift the mail ports |

## Files and folders on the server

| Path (in the installation folder) | What it is |
| --- | --- |
| `.env` | Secrets and settings (private) |
| `install.log` | What the installer did (never the password) |
| `.update/state.json`, `.update/backups/` | The updater's record of the last update, and the last three database dumps taken before updates (private) |
| Docker volumes `panel-*`, `db-*`, `mail-*` | Data of applications, databases and the mail server |
| Docker volume `panel-local-backups` | Backups written to the *Local* target |

## Glossary

**Agent.** The program that talks to Docker for the panel. **Alert.** A rule's finding that something is wrong, with a life cycle (starting, firing, resolved). **ACME.** The protocol Let's Encrypt uses to issue certificates. **Application.** Something you deploy and run. **Audit log.** The record of who did what. **Channel.** A place alerts are sent (Telegram, Discord, email). **Compose file.** A description of several containers that run together. **Container.** A program running in isolation from an image. **Deployment.** One attempt to build and start an application. **DKIM, SPF, DMARC.** DNS records that let other mail servers trust your mail. **Image.** The packaged files a container starts from. **MASTER_KEY.** The key that encrypts stored secrets and backups. **Pipeline.** An automated build, test and deploy sequence. **Registry.** A server that stores images. **Role.** A named set of permissions. **Token.** A secret that lets a script use the API with limited permissions. **Volume.** Storage that outlives a container. **Webhook.** A signed message the panel sends to an address of yours when something happens.
