The panel is installed on one Linux server with a script, `deploy/install.sh`. The script checks that the server is suitable, asks your permission before it changes anything outside the panel's own folder, creates the secrets, starts the panel in Docker and tells you where to sign in. This page explains what you need, every option, what the script changes on the server, what to do after it finishes, and how to remove everything again.

If the panel is already installed and you want a new version, go to [Updating the panel](/docs/updates). If you only want to try the panel on your own computer, see [Development mode](#development-mode-on-your-own-computer).

## Before you start

You need:

- **A server you control**, with root access (`sudo`). A fresh virtual server is best: the panel takes over ports 80, 443 and 53 and starts many containers.
- **The repository on the server.** The installer is run from a checkout of the panel's repository (the folder that contains `docker-compose.yml`, `deploy/` and `apps/`). The installer does not install `git`; install it first if you need it (`apt-get install -y git`), then clone the repository you received into a folder such as `/opt/panel`. The panel stays in that folder; do not delete it after installing.
- **Time**: the first build takes several minutes because the panel's images are built on the server.
- **An email address** for the first administrator, and optionally one for Let's Encrypt certificates.

### Requirements

| | Minimum (checked by the installer) | Comfortable |
| --- | --- | --- |
| System | Ubuntu 22.04 or newer, or Debian 12 or newer | the same |
| CPU | x86-64. One core works but builds are slow (warning). ARM64 is allowed with a warning. | 2 or more cores |
| Memory | 2 GB. Between 2 and 4 GB is a warning. Below about 1.9 GB the installer stops. | 4 GB or more |
| Disk | 20 GB free. Between 20 and 40 GB is a warning. Below 20 GB the installer stops. | 40 GB or more |
| Access | root | root |
| Outbound network | HTTPS to Docker's image registry (`registry-1.docker.io`); to Docker's apt repository if the installer installs Docker; to your Git host if you deploy from Git; for mail, outbound port 25 | a static public IP address and DNS you control |
| Tools | `curl`, `openssl`, `awk` and `ss` (the installer installs missing ones) | |
| Clock | synchronised (a warning if not) | systemd-timesyncd or chrony running |

The disk figure is measured on `/var/lib/docker` if it exists, otherwise on `/`. Images alone need about 2.5 GB, and applications, builds, databases and backups grow from there. The idle panel uses about 640 MB of memory.

## Install the panel

### Guided install

1. Sign in to the server and open the folder with the repository.
2. Run the installer as root:

   ```bash
   sudo ./deploy/install.sh
   ```

3. The installer prints "Panel installer. Press Enter to accept the value in [brackets]." It asks four questions. Press Enter to accept the default shown in brackets.

   | Question | Default | Meaning |
   | --- | --- | --- |
   | Administrator email | `admin@localhost.localdomain` | The first account's sign-in name. Use a real address of yours. |
   | HTTP port | 80 | Where the panel and your sites listen for HTTP. |
   | HTTPS port | 443 | Where they listen for HTTPS. |
   | Let's Encrypt contact email (empty to set later) | empty | Used by Let's Encrypt for expiry notices. |

4. The installer then runs its checks and prints one line per check, marked `ok`, `WARN` or `FAIL`. See [What the checks do](#what-the-checks-do).
5. If it needs to change the server, it asks a yes or no question for each change (type `y` and Enter to approve; anything else is no). See [What the installer changes on the server](#what-the-installer-changes-on-the-server).
6. After the checks pass it writes `.env`, starts the panel and waits. When it finishes, it prints the address, the email, and a one-time password in a box. **Copy that password now**: it is shown only once on screen.

Guided mode is used only when the installer runs in a terminal and you did not pass `--yes` or `--check`. Otherwise it asks nothing and uses flags, environment variables and defaults.

### Unattended install

Give the installer every answer on the command line, and add `--yes` so it does not wait for input:

```bash
sudo ./deploy/install.sh --yes --admin-email you@example.com --acme-email you@example.com
```

`--yes` approves installing Docker, freeing port 53 and raising `vm.max_map_count`. It does **not** approve changes to the firewall: add `--open-firewall` for that. Without `--yes` and without a terminal (for example from a script), the installer cannot ask, so every change you want must be given as a flag: otherwise the check that needs it fails and tells you which flag to add.

Example with other ports and mail ports moved up by 10000:

```bash
sudo ./deploy/install.sh --yes --open-firewall --http-port 8080 --https-port 8443 --dns-port 5353 --mail-port-offset 10000
```

### Only check, or only rehearse

```bash
./deploy/install.sh --check       # run every check; change nothing; no root needed
./deploy/install.sh --dry-run --yes   # print each step that would run; change nothing
```

`--check` stops after the checks and says "Nothing was changed (--check)." Warnings that need root or missing tools are reported instead of fixed. `--dry-run` goes further: it prints each command as `[dry-run] ...` (the Docker install, the `.env` it would write, the `docker compose` command) and stops with "Dry run finished. Nothing was changed." Run `--check` first on a new server.

## Options and environment variables

Every option can be given as a flag or as an environment variable. A flag wins over the variable. Run `./deploy/install.sh --help` to list them.

| Flag | Environment variable | Default | What it does |
| --- | --- | --- | --- |
| `-y`, `--yes` | | off | Do not ask. Approves the Docker install, the port 53 fix and the `vm.max_map_count` change, but not the firewall. |
| `--check` | | off | Check this server and exit. |
| `--dry-run` | | off | Show what would be done. |
| `--install-docker` | `PANEL_INSTALL_DOCKER=1` | off | Install Docker Engine and Compose from Docker's apt repository if missing. |
| `--fix-resolved` | `PANEL_FIX_RESOLVED=1` | off | Turn off the systemd-resolved stub listener so port 53 is free. |
| `--fix-sysctl` | `PANEL_FIX_SYSCTL=1` | off | Set `vm.max_map_count=262144`. |
| `--open-firewall` | `PANEL_OPEN_FIREWALL=1` | off | Allow the panel's ports through `ufw` when it is active. |
| `--admin-email EMAIL` | `ADMIN_EMAIL` | `admin@localhost.localdomain` | The first administrator. Must look like an email address. |
| `--http-port N` | `PANEL_HTTP_PORT` | 80 | HTTP port. 1 to 65535. |
| `--https-port N` | `PANEL_HTTPS_PORT` | 443 | HTTPS port. Must differ from the HTTP port. |
| `--dns-port N` | `PANEL_DNS_PORT` | 53 | The panel's DNS server. Any other port than 53 means the internet cannot use it as a name server. |
| `--public-ip IP` | `PANEL_PUBLIC_IP` | this server's main IPv4 address | The address the panel puts in DNS records it creates. Set it if the server is behind NAT. IPv4 only. |
| `--acme-email EMAIL` | `ACME_EMAIL` | empty | Contact address for Let's Encrypt. |
| `--mail-port-offset N` | `MAIL_PORT_OFFSET` | 0 | Moves the mail ports 25, 465, 993 and 995 up by N (0 to 40000), for hosts that block or use them. |
| `-h`, `--help` | | | Show the options. |

A wrong value stops the installer at once with a message such as `HTTP_PORT must be a number from 1 to 65535 (got 'abc')`, `the HTTP and HTTPS ports must differ`, `'x' is not an email address`, `'1.2.3' is not an IPv4 address` or `mail port offset must be a number from 0 to 40000`. An unknown option prints the usage and `ERROR: unknown option '...'`.

## What the checks do

Nothing on the server is changed until all checks pass. All problems are listed at once; if any check fails the installer prints "Fix these and run the installer again:" with the list and exits.

| Check | Passes | Warns | Fails |
| --- | --- | --- | --- |
| Root | running as root | not root, in `--check` or `--dry-run` | not root in a real install: "run as root (sudo)" |
| System | Ubuntu 22.04+ or Debian 12+ | | any other system, or an older version |
| CPU | x86-64 | ARM64 ("untested") | any other |
| Memory | at least 3800 MB | 1900 to 3799 MB | below 1900 MB |
| Disk | at least 40 GB free | 20 to 39 GB | below 20 GB |
| CPU cores | 2 or more | 1 | |
| Tools | `curl`, `openssl`, `awk`, `ss` found | one is missing (installed later) | |
| Clock | synchronised | not synchronised | |
| Docker registry | `registry-1.docker.io` answers | | no answer within 10 seconds |
| Docker | Docker running with Compose v2 | missing, stopped, or no Compose plugin (see the next step) | |
| Ports | the HTTP, HTTPS and DNS ports are free | a mail port is in use | HTTP, HTTPS or DNS port in use |
| `vm.max_map_count` | at least 262144 | lower, and you did not approve raising it | |

If Docker is missing or incomplete, the installer asks whether to install it. If you refuse, the check fails with "Docker with Compose v2 is required (re-run with --install-docker to let the installer add it)".

For port 53 the installer looks for the systemd-resolved stub (listening on `127.0.0.53`, standard on Ubuntu). If that is what holds the port it offers to turn it off; if something else holds it the check fails with "port 53 (DNS) is already in use; free it or choose --dns-port N".

If the panel is already installed and running in this folder (an existing `.env` with `MASTER_KEY`, and containers up), its own ports are not checked again: "this panel is already running here".

## What the installer changes on the server

Each of these needs approval (a `y` in guided mode, or the flag). If you do not approve and the thing is required, the checks fail and say which flag to use.

| Change | Approval | What exactly is done |
| --- | --- | --- |
| Install missing tools | automatic | `apt-get install curl openssl gawk iproute2 ca-certificates` |
| Install Docker | `--install-docker` or `--yes` | Adds Docker's official apt repository: downloads the signing key to `/etc/apt/keyrings/docker.asc`, writes `/etc/apt/sources.list.d/docker.list` for your release, installs `docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-buildx-plugin` and `docker-compose-plugin`, then runs `systemctl enable --now docker`. Only automated on Ubuntu and Debian. |
| Free port 53 | `--fix-resolved` or `--yes` | Writes `/etc/systemd/resolved.conf.d/panel.conf` with `DNSStubListener=no`, points `/etc/resolv.conf` at `/run/systemd/resolve/resolv.conf` and restarts `systemd-resolved`. The server keeps resolving names; only the local stub on port 53 stops. |
| `vm.max_map_count` | `--fix-sysctl` or `--yes` | Runs `sysctl -w vm.max_map_count=262144` and saves it in `/etc/sysctl.d/99-panel.conf`. Only Elasticsearch and OpenSearch databases need it; the other database engines do not. |
| Firewall | `--open-firewall` only | If `ufw` is active, runs `ufw allow` for the HTTP and HTTPS ports (tcp) and the DNS port (tcp and udp). If you do not approve it prints the exact commands to run. It does not open mail ports. If `ufw` is not active, nothing is done and you are reminded to open the ports in your provider's firewall. |

Files the installer creates in the repository folder:

| File | Contents | Permissions |
| --- | --- | --- |
| `.env` | The secrets and settings (see below) | Readable by root only (mode 600) |
| `install.log` | Everything the installer printed after the checks, except the password | Readable by root only (mode 600). Overwritten at each real run. |

The generated `.env` contains:

| Setting | What it is |
| --- | --- |
| `POSTGRES_PASSWORD`, `DATABASE_URL` | The password for the panel's database and the address that uses it. |
| `REDIS_URL` | Address of the Redis store (sessions and counters). |
| `SESSION_SECRET` | Reserved; sessions are random identifiers in Redis. |
| `MASTER_KEY` | The key that encrypts every stored secret and every backup. See below. |
| `AGENT_URL`, `AGENT_TOKEN` | How the panel talks to the host agent, and the shared secret for it. |
| `PDNS_API_KEY` | Secret between the agent and the DNS server. |
| `PORT` | The API's internal port. |
| `COOKIE_SECURE` | `false` at first. See [Next steps](#next-steps-after-the-installer-finishes). |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The first administrator and the generated password. |
| `PANEL_HTTP_PORT`, `PANEL_HTTPS_PORT`, `PANEL_DNS_PORT` | The chosen ports. |
| `PANEL_PUBLIC_IP`, `ACME_EMAIL`, `MAIL_PORT_OFFSET` | Written only if set (or, for the address, detected). |

The installer never overwrites an existing `.env`.

Then it runs `docker compose up -d --build`. That builds the panel's images, creates Docker networks and volumes, runs the database migrations, creates the first administrator and starts the panel's services. It waits up to about six minutes for the API to become healthy, then up to two minutes for the web server to answer on the HTTP port, and prints "ok the panel answers on port ...". If a wait fails it stops with the command to read the logs (`docker compose logs api`, or `docker compose logs nginx web`).

## The first sign-in

At the end the installer prints a box like this:

```text
================================================================
 The panel is running:  http://203.0.113.10/
 Sign in with:          you@example.com
 Password:              (a random password of 24 characters)
 (shown once; it is also stored in /opt/panel/.env, readable by root only)
================================================================
```

The address uses the public IP (if known) or the server's first address, and shows the port if it is not 80.

1. Open that address in a browser.
2. Sign in with the email and password from the box. The account has the `super_admin` role, which can do everything.
3. Open [[Security]] in the top bar, change the password, and turn on two-factor sign-in. See [Your account and sign-in security](/docs/account-security).
4. Delete the `ADMIN_PASSWORD=` line from `.env`. The panel only needs it on the very first start, and the file otherwise keeps your first password in plain text.

The password is only on the terminal and in `.env`, never in `install.log`. If you lose it and have not signed in yet, read `ADMIN_PASSWORD` in `.env`; if you have changed it and forgotten, see [If you lose your password or your authenticator](/docs/account-security#if-you-lose-your-password-or-your-authenticator).

> **Warning** At this point the panel is served over plain HTTP at the server's address. Your password travels unencrypted until you give the panel its own domain and certificate (next section). Do the first steps from a network you trust, and do them soon.

## Next steps after the installer finishes

The installer prints these five steps; they matter.

1. **Sign in, change the password and turn on two-factor sign-in.** As above.
2. **Keep a copy of `MASTER_KEY` away from this server.** Open `.env`, copy the `MASTER_KEY` line into a password manager or another safe place. Every stored secret (registry logins, database passwords, backup credentials, two-factor secrets) and every backup is encrypted with it, and it is in no backup. Without it, backups cannot be read. It cannot be changed later: there is no tool that re-encrypts.
3. **Give the panel its own domain and certificate.** Point a name at the server in DNS (an A record to its IP address). Open [[Domains]], add the name, use the setting that makes it the panel's own address, and get a certificate: see [Domains](/docs/domains) and [SSL certificates](/docs/ssl). Then edit `.env`, set `COOKIE_SECURE=true`, and apply it:

   ```bash
   docker compose up -d
   ```

   `COOKIE_SECURE=true` makes the browser send the sign-in cookie only over HTTPS. Set it only after HTTPS works; with it on, signing in over plain HTTP fails because the cookie is never sent back.
4. **Set up a backup target and a schedule** in [[Backups]]: [Backups and restore](/docs/backups). Send backups off the server.
5. **Delete the `ADMIN_PASSWORD` line** from `.env` once you have signed in.

Also worth doing: add the rules in [Monitoring and alerts](/docs/monitoring-alerts) so you hear about a full disk or an expired certificate, and follow [Quick start](/docs/quick-start) to put a first site online.

The mail server and webmail are not installed by this script. You install them later from [[Mail Server]], see [Mail server and mail domains](/docs/email-setup).

## Re-running the installer and upgrading

Running the installer again is safe. An existing `.env` is kept with all its secrets, "its secrets and settings are kept (flags for ports and email are not applied; edit .env to change them)", and the installer reads the ports back from `.env`. It then runs the checks (without checking its own ports), and runs `docker compose up -d --build` again, which rebuilds and restarts. At the end it says "Existing installation updated; sign in with your own account." and prints no password.

To update to a newer version of the panel you have two choices:

- Use [[Updates]] in the panel. It takes a database backup first and undoes itself if the new version does not start: see [Updating the panel](/docs/updates).
- On the command line, run `git pull` in the repository folder, then run the installer again. This has no automatic rollback.

To change a port, the public address or other settings after installing, edit `.env` and run `docker compose up -d`. Do not edit `POSTGRES_PASSWORD` or `MASTER_KEY` in an existing installation.

## The ports and what each one exposes

| Port | Who listens | Open to the internet? | What it is |
| --- | --- | --- | --- |
| 80 and 443 (your HTTP and HTTPS ports) | nginx | Yes | The panel and every site you host. Port 80 also answers certificate challenges. |
| 53 tcp and udp (your DNS port) | PowerDNS | Only if you host DNS here | The authoritative name server for zones you delegate to this server. |
| 25, 465, 993, 995 | mail server | Only after you install mail | SMTP, submission, IMAP and POP3 over TLS. Moved by the mail port offset. |
| 7788 | agent | Never | The agent's API. Not published: other containers reach it with a token. |
| 4000, 3000 | api, web | Never | Reached only through nginx. |
| 5432, 6379 | PostgreSQL, Redis | Never | Inside Docker's network only. |
| An application's own port | an application | Only if you set a host port | By default applications are reached through nginx by domain. |

The agent is the only container with access to the Docker socket. Allow ports 80 and 443 and, if you use them, 53 and the mail ports; deny the rest. Docker publishes ports around `ufw`, which is why the panel publishes so few.

## What happens behind the scenes

The stack has eight always-running containers: `nginx`, `web`, `api`, `worker`, `agent`, `postgres`, `redis` and `pdns`, plus one-time jobs (`migrate`, `bootstrap` and `pdns-db`) that prepare the database and the first account. Everything is stored in Docker volumes, except `.env` and `install.log`, which are files in the repository folder. Applications, databases and the mail server are started later, by the agent, as separate containers. Useful commands, run in the repository folder:

```bash
docker compose ps                      # what is running and healthy
docker compose logs --tail=100 api     # recent log of one service
docker compose restart api             # restart one service
curl -s http://localhost/api/health    # {"status":"ok"} (use your HTTP port)
```

## Development mode on your own computer

To try the panel or work on it, you do not use the installer. In the repository folder run:

```bash
docker compose up --build
```

Then open `http://localhost:8080`. A development account is created on the first start by the `bootstrap` service:

| What | Value |
| --- | --- |
| Address | `http://localhost:8080` (HTTPS on 8443, DNS on 5300) |
| Email | `admin@example.com` |
| Password | `Admin@Panel2026` |

These values and the internal secrets in `docker-compose.yml` are public defaults. **Never use them on a server that others can reach.** Set `ADMIN_EMAIL`, `ADMIN_PASSWORD` and the other values in a `.env` file next to `docker-compose.yml` to override them (`.env.example` lists them). The admin password applies only on the first start: if a super administrator already exists, `bootstrap` does nothing. To wipe the development installation and start over: `docker compose down -v`.

## Uninstall

1. Remove what the panel started. Applications, databases and mail are separate containers named `panel-*`, `db-*` and `mail-*`. Stop and delete them from the panel first, or with `docker ps -a`; otherwise they keep running after the panel is gone.
2. `docker compose down` stops the panel and keeps all data in its volumes.
3. `docker compose down -v` also **deletes the volumes: all panel data** (users, applications' settings, certificates, backups kept on this server). It cannot be undone.
4. Delete the repository folder, which holds `.env`. Keep a copy of `MASTER_KEY` if you may restore a backup later.
5. The installer's changes to the host are not undone: Docker and its repository stay installed, the resolved setting in `/etc/systemd/resolved.conf.d/panel.conf`, `/etc/sysctl.d/99-panel.conf` and the `ufw` rules stay. Remove them by hand if you want them gone (delete the two files and restart `systemd-resolved`, `ufw delete allow ...`).

## Limits and good to know

- **The installer has not been run end to end on a clean server by the authors.** Its logic is tested with `deploy/test-install.sh`, which runs it in a throwaway Ubuntu container with the system tools replaced by mocks (51 behaviours: bad arguments, unsupported systems, busy ports, the approvals, a dry run, a full run with a mode-600 `.env`, the password kept out of the log, a re-run that keeps secrets, an unhealthy API stopping the install). **Not tested:** the real `apt` Docker install, `ufw`, `systemd-resolved` and the first image build on a clean virtual machine. Try `--check` and then a real install on a throwaway server before relying on it, and report what differs.
- A server with 2 GB of memory is the installer's minimum but has not been tried.
- ARM64 is untested.
- Only IPv4 is supported for `--public-ip`.
- The panel's own domain restriction (limiting the login page to your office network with a custom snippet) has not been tested.
- The installer does not install `git`, does not open mail ports and does not set up certificates for the panel itself.
- Inside a container, the agent reports container-visible metrics, so the disk list on [[Overview]] can be empty until the agent runs natively (a systemd unit is in `agent/deploy/`).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `FAIL unsupported system '...'` | Not Ubuntu 22.04+ or Debian 12+ | Use a supported system. |
| `FAIL run as root (sudo)` | Not root | Run with `sudo`. |
| `FAIL port 80 (panel HTTP) is already in use` | Another web server holds the port | Stop it, or choose `--http-port` and `--https-port`. |
| `FAIL port 53 is used by systemd-resolved` | The Ubuntu DNS stub | Re-run with `--fix-resolved` (or `--yes`), or choose `--dns-port N` and give up public DNS delegation. |
| `FAIL Docker with Compose v2 is required` | No Docker, and not approved | Re-run with `--install-docker` (or `--yes`). |
| `FAIL cannot reach https://registry-1.docker.io` | No outbound HTTPS | Check the provider's firewall and the server's DNS. |
| `FAIL memory ... (need at least 2 GB)` or disk below 20 GB | Server too small | Use a larger server. |
| `ERROR: the API did not become healthy` | A service failed to start | Run `docker compose logs api`. The API names a bad value in `.env`. |
| `the panel started but does not answer on port N` | nginx or web is not ready | Run `docker compose logs nginx web`. |
| The panel loads from the server but not from outside | Firewall (host or provider) | Open the HTTP and HTTPS ports: `ufw allow 80/tcp` and `ufw allow 443/tcp`, and the provider's console. |
| Sign-in fails or loops after setting `COOKIE_SECURE=true` | The panel is opened over HTTP | Use HTTPS, or set `COOKIE_SECURE=false` and run `docker compose up -d`. |
| Lost the generated password | Not saved | If you have not changed it, read `ADMIN_PASSWORD` in `.env`; otherwise run the `reset-password` command in [Your account and sign-in security](/docs/account-security#if-you-lose-your-password-or-your-authenticator). |
| An Elasticsearch or OpenSearch database does not start | `vm.max_map_count` too low | Re-run with `--fix-sysctl`. |

## Related pages

- [Quick start](/docs/quick-start): your first site, step by step.
- [Your account and sign-in security](/docs/account-security): the first sign-in, two-factor, resets.
- [Domains](/docs/domains) and [SSL certificates](/docs/ssl): the panel's own address.
- [Backups and restore](/docs/backups): the `MASTER_KEY` and your safety net.
- [Updating the panel](/docs/updates): new versions.
- [Troubleshooting](/docs/troubleshooting): more fixes.
