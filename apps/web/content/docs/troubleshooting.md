Find the symptom, read the likely causes in order, and follow the fix. Each entry says which documentation page has the full detail. For the commands below, open a shell on the server in the installation folder (the one with `docker-compose.yml` and `.env`).

## The panel does not load

1. Check that the panel's own containers are running: `docker compose ps`. `nginx`, `web` and `api` should be running, and `api` healthy.
2. Ask the API directly: `curl -s http://localhost/api/health` (use your HTTP port if it is not 80). `{"status":"ok"}` means the panel is fine and the problem is between you and the server: DNS, a firewall, or your provider's cloud firewall (ports 80 and 443 must be open).
3. A container that keeps restarting: `docker compose logs --tail=100 api` (or `web`, `nginx`). The API says why it stopped; a bad value in `.env` is named.
4. `docker compose up -d` starts anything that is down. If the disk is full, see [The disk is full](#the-disk-is-full) first.
5. Right after an update: see [An update failed](#an-update-failed).

## I cannot sign in

The sign-in page says only "Invalid email or password." for a wrong password, an unknown email and a disabled account alike, so that nobody can find out which accounts exist.

- **Wrong password.** Check caps lock and the email address. After five failed attempts for the same account from the same address the sign-in page answers "Too many attempts. Try again in a few minutes." for fifteen minutes.
- **It asks for a code.** Your account has two-factor sign-in: enter the six-digit code from your authenticator app, or one of your recovery codes ([Account security](/docs/account-security)).
- **Forgotten password, lost authenticator, locked account.** Anyone with a shell on the server can set a new random password (shown once), sign the account out everywhere and clear the lockout:

  ```bash
  docker compose exec api pnpm --filter @panel/api reset-password you@example.com
  ```

  Add `--clear-2fa` if you lost the authenticator (it turns two-factor sign-in off and deletes the recovery codes), and `--enable` if the account was disabled. The reset is recorded in the [[Audit log]].
- **Someone else's account.** An administrator can disable and re-enable accounts under [[Users & Permissions]] ([Users, roles and permissions](/docs/users-permissions)).

## A page or button I expect is missing

The sidebar shows only what your role allows. If a colleague sees a page you do not, ask an administrator to look at your role under [[Users & Permissions]]. Each page in this documentation starts with the permission it needs. A button that is greyed out usually means the action is not possible right now (for example *Deploy* while a deployment is running). See [Users, roles and permissions](/docs/users-permissions).

## An application will not deploy

Open the deployment's log (the [[Deployment History]] page, or the [[Deployments]] tab of the application). The last lines say what failed:

| The log says | Cause | Fix |
| --- | --- | --- |
| `could not detect a framework: add a Dockerfile, or a package.json, requirements.txt, go.mod, composer.json or index.html` | A Git or upload project that has none of the files the panel recognises | Add a `Dockerfile`, or use the **Root directory** field if the project is in a sub-folder |
| An error pulling the image, `registry`, `denied`, `unauthorized` | The image name or tag is wrong, or the registry needs a login | Check the name; add the login under [[Container Registries]] ([Container registries](/docs/registries)) |
| `git clone failed (check the URL, branch and access token)` | A private repository without a token, a wrong branch, or a typo in the URL | Add an access token with read access; check the branch name ([Git repositories and deployment history](/docs/git-and-deployments)) |
| The build runs and then fails with the program's own error | The project does not build | Fix it the way you would locally; the log is the build output |
| The container starts and stops straight away | The program exits, or listens on the wrong port or address | Read the application's logs under its [[Logs]] tab; the program must listen on `0.0.0.0` on the container port you set |

Images are pulled from the registry on every deployment: if the server cannot reach Docker Hub (or your registry), nothing can be pulled. Test from the server with `curl -sI https://registry-1.docker.io/v2/`: any answer (even 401) means it is reachable; a timeout means a network or firewall problem.

## The site shows "502 Bad Gateway"

nginx is working but cannot get an answer from the application.

1. Is the application running? Look at [[Applications]] and [[Containers]].
2. Is the **container port** the one your program listens on? It is set when the application is created and can be changed in its settings ([Applications](/docs/applications)).
3. Does the program listen on `0.0.0.0` (all addresses) and not only `127.0.0.1`? A program bound to localhost inside its container cannot be reached from outside it.
4. Did it just start? Some programs need a minute; reload.

## HTTPS or certificate problems

- **The domain will not verify.** The `TXT` record must exist at the exact name shown, with the exact value, and can take minutes to appear. Check it from outside: `dig +short TXT _panel-challenge.yourdomain.com` (use the name shown in the panel). See [Domains](/docs/domains).
- **Let's Encrypt fails.** The name must resolve to this server (`A` record), and port 80 must be reachable from the internet for the HTTP check; for wildcard certificates the DNS zone must be hosted on this panel. Let's Encrypt limits repeated failures, so fix the cause before trying again. The error is shown on [[SSL Certificates]] ([SSL certificates](/docs/ssl)).
- **The browser warns about the certificate.** A self-signed certificate always does. Otherwise check the certificate has not expired and covers the name you typed.
- **The certificate expired although auto-renew is on.** The last renewal error is shown on [[SSL Certificates]]; usual causes are a changed DNS record or a blocked port 80.

## DNS does not answer (port 53)

The panel's DNS server needs port 53 on the server. On Ubuntu and Debian the system's `systemd-resolved` holds it. Run the installer again with `--fix-resolved`, or choose another port (then domains cannot be delegated to this server). Details: [Installing the panel](/docs/installation), [DNS management](/docs/dns).

## Mail is not arriving, or is going to spam

Work through the list in [Mail server and mail domains](/docs/email-setup): the provider must allow outbound port 25; the server's address needs a reverse DNS (PTR) name that matches the mail hostname; the `MX`, SPF, DKIM and DMARC records must be published; and the address must not be on a blacklist (the page for the mail domain checks). Look at the [[Mail Queue]] for messages that are waiting and why.

## A backup failed, or a restore is refused

- Open the run under [[Backups]]: each item shows its own result and error.
- *Cannot reach the target*: use **Test** on the target (S3 credentials, bucket and endpoint; SFTP host, user, key or password and the pinned host key).
- *A restore asks for the name*: you must type the item's name exactly; this is deliberate.
- *The panel database cannot be restored from the browser*: it is restored from the command line with the panel stopped ([Backups and restore](/docs/backups)).
- *Verification failed*: the stored copy differs from what was written. Do not rely on that run; take a new one, and check the target's storage.

## The disk is full

1. `df -h` and `docker system df` show where the space went.
2. Backups kept on this server: delete old runs under [[Backups]], or shorten the schedules' retention. Updates keep the last three database dumps in `.update/backups/`.
3. Unused Docker data: **Docker → Images → Remove untagged images** in the panel, or `docker image prune` and `docker builder prune` on the server. **Do not** use `docker system prune --volumes`: it also deletes the volumes of stopped applications and databases.
4. Restart anything that failed while the disk was full: `docker compose up -d`.

## A service is unhealthy or keeps restarting

`docker compose ps` shows which; `docker compose logs --tail=200 <service>` says why. Typical causes are a full disk, too little memory (`docker stats --no-stream`), a wrong value in `.env`, or the database not being ready yet. After fixing the cause run `docker compose up -d`. Never delete the `postgres` volume to "reset" a service: all of the panel's data is in it.

## The panel says the host agent is unavailable

The agent is the program that talks to Docker. Check `docker compose ps agent` and `docker compose logs --tail=100 agent`. While it is down, container pages fail, deployments cannot start and the alert rules that need it neither fire nor clear (the rule **The host agent does not answer** tells you). `docker compose up -d` restarts it.

## An update failed

The [[Updates]] page shows what happened. A failed update is rolled back automatically: it says *failed and was undone*, the old version is running again, and the database was restored if the update had changed it. If it says the rollback failed too, the log ends with the exact manual steps, and the database dump from just before is in `.update/backups/`. Details: [Updating the panel](/docs/updates).

## Webhooks or alerts are not arriving

- **Webhooks.** Under [[Webhooks]]: is the webhook on? Open its deliveries for the error (`The endpoint answered 403`, `timed out`, a refused address). **Send test** shows whether the receiver answers; the receiver must answer with a 2xx within ten seconds ([Webhooks](/docs/webhooks)).
- **Alerts.** Does the rule tell the channel you expect (on [[Alert rules]])? Use **Send test** on the channel ([[Channels]]). A failed message is retried after 1 and 5 minutes and then marked failed on the alert. A silenced alert sends nothing ([Monitoring and alerts](/docs/monitoring-alerts)).

## The API returns an error

| Status | Meaning | What to do |
| --- | --- | --- |
| 400 | Something in the request is invalid; the message says what | Fix the field named in the message |
| 401 | No valid session or token; a token may have expired or been revoked | Sign in again, or create a new token ([API tokens and the API](/docs/api-tokens)) |
| 403 | You are allowed in but not to do this: missing permission, a token scope that does not cover it, a route that tokens cannot use, or a cross-site request | Check the role or the token's scopes |
| 404 | It does not exist (or you may not know it exists) | Check the id |
| 409 | It conflicts with the current state, for example an update already running | Wait or resolve the conflict |
| 429 | Too many requests for this token | Wait for the number of seconds in `Retry-After` |
| 503 | The host agent or another service the panel needs is unavailable | See above |

## Related pages

- [Installing the panel](/docs/installation)
- [Applications](/docs/applications)
- [Backups and restore](/docs/backups)
- [Reference](/docs/reference)
