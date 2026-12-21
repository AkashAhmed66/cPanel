The panel updates itself from the Git repository it was installed from. From one screen you can see what a new version brings, apply it, and, if something goes wrong, go back. Before anything is replaced, the new version is built while the old one keeps running and the panel database is saved, so a failed update can be undone automatically.

This page explains how to check for and apply an update, exactly what the updater does and in which order, how the automatic and manual rollback work, and what to do when an update fails.

## Before you start

| Task | Permission | Default roles that have it |
| --- | --- | --- |
| See the Updates page and the result of the last run | `updates:view` | Super administrator, Administrator |
| Check for updates, apply an update, roll back | `updates:manage` | Super administrator only |

[[Updates]] is under Settings in the sidebar for people with `updates:view`. People who may only view see the status and the log but no buttons. Updates cannot be done with an API token: the permission cannot be put on a token and the routes are session only.

Requirements:

- **A Linux server.** The updater shares the installation folder with Docker at the same path, which only works on a Linux host. On a development machine (Docker Desktop on Windows or macOS) you can check for updates but not apply them; the page says so.
- The panel was installed with Docker Compose by the installer (see [Installing the panel](/docs/installation)), so that the host agent knows where it is installed.
- The server can reach the Git remote without a password prompt: a public repository, or credentials already set up in the checkout.
- A clean checkout: no local changes to files that Git tracks.
- At least 5 GB of free disk space (the new images are built next to the old ones).
- A recent panel backup, for big upgrades. See [Backups and restore](/docs/backups).

> **Warning** An update runs code from your Git remote on this server, as root, with access to Docker. Anyone who can push to that remote can run commands on your server. Use a remote only you control, and prefer a tag or branch you have reviewed. The panel does not verify code signatures.

## Check for updates

1. Open [[Updates]] in the sidebar.
2. Press [[Check for updates]] at the top right. A message says "Checking…". The button is disabled while a check or an update is running.
3. When it finishes, a card shows the result:
   - "You are up to date", or "N newer commits available".
   - The version you run and the one on offer, each as a short commit id (8 characters) with its subject line, and the branch.
   - If the new version changes the database, a warning lists the migrations: "This update changes the database (...). The panel saves a copy first and can restore it if the update fails."
   - A list of the new commits, with each author, up to 50, and a summary line of how many files changed.

A check fetches from the remote and compares. It changes nothing on the server except the Git data it downloads.

If you want a branch or tag other than the one your installation follows, open [[Update to a specific branch or tag]] under the card, type its name in **Branch or tag** (the empty box means this installation's upstream branch), and press [[Check for updates]] again. Only moving forward is allowed: the target must contain everything that is running now.

When the check cannot be completed, the run shows its reason: "could not fetch from the remote" (no network, or the remote is unreachable) or "no such branch or tag: ...".

### What stops an update before it starts

The button [[Update…]] appears on the result card only when the latest run is a successful check that found newer commits. If the latest run is something else (or no check has run), there is no card and no button: press [[Check for updates]]. When the button is there but disabled, the card says why. The messages and what they mean:

| Message | Meaning and what to do |
| --- | --- |
| Updates need a Linux server: this panel runs from a folder the updater cannot share with Docker (a development machine). | You run the panel on Docker Desktop. Apply updates on a Linux server. |
| The installation has local changes to tracked files. Commit or discard them on the server first. | Someone edited files in the installation folder. In that folder run `git status`, and `git checkout -- <file>` for anything you do not need. |
| The new version does not continue the running one (local commits or rewritten history). Update by hand. | The server has commits the remote does not have, or the remote history was rewritten. Sort the checkout out with Git yourself. |

## Apply an update

1. Run a check and read what it brings. If it lists database migrations, take a [panel backup](/docs/backups) first.
2. Press [[Update…]]. A confirmation form opens, titled "Update to" and the new commit. It warns that the panel is unavailable for a short time while the new version starts.
3. Type your password in **Your password**. If your account has two-factor sign-in, the form asks for **Authenticator code** after the first attempt: enter the six digits and press the button again.
4. Type the word `update` in the confirmation box. The label reads "Type “update” to confirm".
5. Press [[Start the update]]. A message says "Update started".

The page now follows the run every few seconds and shows its log. While the new version starts, the panel is unreachable for a short time and the page says "The panel is restarting as part of the update… this page keeps trying." When it comes back, the top of the page shows the result.

The result bar shows one of these:

| Result | Meaning |
| --- | --- |
| Update running… | In progress. |
| Update finished | Done. A line says "Now at" the new commit "(was" the old one")" and how many database migrations were applied. |
| Already up to date. | There was nothing to do. |
| Update refused; nothing changed | A safety check failed before anything was touched. The message says which one (see the table in [Troubleshooting](#troubleshooting)). |
| Update failed and was undone | The new version did not build or did not become healthy. The old version is running again, with the database restored if the update had changed it. |
| Update failed and could not be undone automatically | The update failed and the automatic rollback failed as well. The log ends with manual steps (see [If the rollback fails too](#if-the-rollback-fails-too)). |
| Update was interrupted | The updater stopped without a result (for example the server rebooted). See [Troubleshooting](#troubleshooting). |

Press "Log" to read the updater's output. It opens by itself while the update runs and when it fails.

## What the updater does, step by step

The panel's API cannot update itself, because it is one of the things being replaced. So the host agent starts a separate short-lived container named `panel-updater` from its own image, with the Docker socket and the installation folder mounted at the same path as on the host. It runs the project's `deploy/update.sh` in it. The container is outside the Compose project, so it survives the restarts it causes, and its log and exit status are the record of the run, kept until the next run.

An update goes through these steps. After each one the text says what happens if it fails.

1. **Checks.** It refuses if any of these is true: the folder is not on a Linux host; the checkout has local changes to tracked files; a previous update was interrupted and never finished; less than 5 GB of disk is free; `docker compose` is not available; the database does not answer (so a safe backup is impossible); the remote cannot be fetched (a 120-second limit); the branch or tag does not exist; the new code is not a straight continuation of the running code. If the target is already running, it ends with "Already up to date". A refusal changes nothing.
2. **Move the code.** It moves the checkout to the new commit. If the installation folder is on a branch (the normal case), the branch itself is moved to the new commit with `git reset --hard`, also when you update to a tag; if the checkout is already detached, it is detached at the new commit.
3. **Build the new images**, while the old version keeps serving. The build log is kept. If the build fails, the code is moved back and nothing was stopped: the result says "the new version failed to build; the running version was not touched".
4. **Stop `api`, `worker` and `web`** and save the database. The web server (`nginx`) stays up and shows an error page for the short gap. The dump is made with `pg_dump` in custom format and then checked with `pg_restore --list`. If it fails or is empty, the update is abandoned before any change: the code is moved back, the services are started again and the result says "the database backup failed; the update was not applied".
5. **Start the new version.** Database migrations run as part of the start.
6. **Wait until everything is healthy.** It looks at every container every 3 seconds for up to 240 seconds. Healthy means: the API's own health check passes, every long-running service is running (and healthy where it has a health check), and the one-shot jobs finished with exit code 0. If this succeeds, the update is done, and older dumps are pruned so only the newest three remain.
7. **If it is not healthy: automatic rollback.** The code goes back to the old commit, the old images are rebuilt, the database is restored from the dump when migrations had run (older code cannot run on a migrated database), the old version is started and checked for health.

Healthy means the services are up and answering their health checks. It does not prove that every feature works, so look at the panel after an update and check that your applications are running.

### Where the database dumps are kept

In the installation folder under `.update/`:

| Path | What it holds |
| --- | --- |
| `.update/backups/<UTC time>-<old commit>/panel.dump` | The panel database as it was just before the update started, one folder per update. |
| `.update/backups/<...>/build.log` | The build output of that update. |
| `.update/state.json` | What the last update was doing and how it ended. A rollback is based on it. |

The folders are readable by root only. The newest three dump folders are kept. The dumps contain password hashes and secrets that are encrypted with the `MASTER_KEY`, so treat the folder like `.env`. These dumps are a safety net for updates and are not a replacement for [backups](/docs/backups): they stay on this server and are kept only briefly.

## Roll back the last update

After a successful update that changed something, the page shows a card "Undo the last update". It is offered only while the last run shown is that update: pressing [[Check for updates]] afterwards starts a new run and hides the card (the command line can still do it, see below).

The card tells you which of two situations you are in:

- **The update did not change the database.** It "Puts the previous version back. The database is not touched." The data you saved since the update is kept.
- **The update ran database migrations.** Then undoing it also restores the database copy taken before it: "everything saved in the panel since then is lost." Older code cannot run on the migrated database, so the restore is required: the updater refuses to roll back without it.

To roll back:

1. Press [[Roll back…]]. A form opens titled "Roll back the last update".
2. If the update changed the database, the box "Restore the database copy (required: the update changed the database)" is ticked for you and cannot be skipped.
3. Type your password, the authenticator code if asked, and the word `rollback` in the confirmation box.
4. Press [[Start the rollback]].

The updater moves the code back to the commit that was running before the update, rebuilds those images, restores the database when needed, starts the old version and waits until it is healthy. The result bar says "Rolled back", and the line "Back on" shows the old commit and whether the database was restored. It refuses (and changes nothing) when: there is no recorded update to undo; the last update did not finish successfully; the code has changed since that update (the current commit is not the one the update ended on); the checkout has local changes; or the previous commit is no longer in the repository.

### Roll back with the command line

If you cannot use the page, run the same script on the server, from the installation folder:

```bash
./deploy/update.sh rollback
./deploy/update.sh rollback --restore-db
```

The second form is needed when the update ran migrations.

## If the rollback fails too

When the new version is unhealthy and the automatic rollback also fails, the result says "Update failed and could not be undone automatically", the script exits with code 3 and the end of the log prints these manual steps:

```text
MANUAL RECOVERY (the panel could not be brought back automatically):
  cd <installation folder>
  git status; git log --oneline -3                    # which code is checked out
  docker compose ps -a; docker compose logs --tail=100 api
  The database dump taken before the update: <installation folder>/.update/backups/<time>-<commit>/panel.dump
  To restore it:  docker compose stop api worker web && docker compose exec -T postgres pg_restore -U panel -d panel --clean --if-exists --single-transaction < <dump>
  Then: git reset --hard <previous commit> && docker compose up -d --build
```

1. Open a shell on the server and go to the installation folder.
2. Read why: `docker compose ps -a` and `docker compose logs --tail=100 api`.
3. If the update ran migrations, restore the dump with the command in the log, after stopping `api`, `worker` and `web`. If it did not, you do not need the database restore.
4. Move the code back with `git reset --hard <previous commit>` (the id is in the log) and start with `docker compose up -d --build`.
5. Open the panel and check [[Updates]]. If the page still says an earlier run is "running", see [Troubleshooting](#troubleshooting).

Do not delete the `postgres` volume: all of the panel's data is in it.

## Run the updater by hand

You can run the script yourself, from the installation folder, as root. It needs `bash`, `git`, `jq` and `docker compose`.

```bash
./deploy/update.sh check              # report what an update would bring; changes nothing
./deploy/update.sh check v1.4.0       # the same for a branch or tag
./deploy/update.sh apply              # update to this branch's upstream
./deploy/update.sh apply v1.4.0       # update to a tag or branch
./deploy/update.sh rollback           # undo the last update
./deploy/update.sh rollback --restore-db
```

It prints a log, and a last line `RESULT {...}` that the panel reads. The exit code says how it ended:

| Exit code | Meaning |
| --- | --- |
| 0 | Done (or already up to date). |
| 1 | Failed, and the old version was put back. |
| 2 | Refused before anything changed. |
| 3 | Failed, and the rollback failed too. Manual steps were printed. |

The health wait defaults to 240 seconds; set `PANEL_UPDATE_HEALTH_TIMEOUT` to a number of seconds to change it for a run by hand. An update started by hand is shown on the Updates page only if it was started by the panel, so for those, read the output in your terminal.

## What happens behind the scenes

When you press the button, the panel asks for your password (and code) again, then writes `update.apply` to the [[Audit log]] and asks the host agent to start the updater. The agent starts the container in one fixed shape, with three arguments that it checks against strict patterns (an action from a short list, a branch or tag name without leading dashes, `..`, spaces or shell characters, and the id of the person). It is not a way to run commands. The panel then reads the updater's log and exit status through the agent. Because the API itself restarts during an update, the outcome is recorded as `update.finished` by whichever request first sees that the updater has finished. That entry also becomes the `update.finished` event for [Webhooks](/docs/webhooks), with `data.outcome`, `from`, `to`, `error` and `dbRestored`.

Every request is audited: `update.check`, `update.apply`, `update.rollback`, `update.finished`.

## Limits and good to know

- Only fast-forward updates: the new code must contain the running code. Local commits or a rewritten remote history are refused.
- Linux hosts only for applying updates; checking works anywhere.
- One updater run at a time. Starting another while one is active is refused with a conflict.
- The panel is unreachable for a short time while it restarts. Applications, databases and the mail server are separate containers and keep running during an update.
- The dump is taken after the services stop, so no panel data can be written between the dump and the failed start. Data saved after a *successful* update is lost if you roll back with the database restore.
- Only the newest three dumps are kept, and only on this server.
- Code signatures are not checked, and there are no signed releases yet.
- A full update on a real Linux host could not be exercised in the development environment; the updater script is tested against a real Git repository with a mocked `docker compose`.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "Updates are not available here: the host agent does not know where the panel is installed. They work when the panel was installed with Docker Compose (see deploy/README.md)." | The agent was not started by Docker Compose from the installation folder. | Run the stack with `docker compose up -d` from the installation folder, or update by hand. |
| "This panel runs from ..., which is not a Linux path. You can check for updates, but applying one needs a Linux server." | A development machine. | Apply updates on a Linux server. |
| Refused: "the checkout has local changes to tracked files; commit or discard them first" | Files tracked by Git were edited on the server. | Review with `git status` and `git diff`; discard or commit them. |
| Refused: "less than 5 GB free on this disk" | Not enough room to build the new images. | Free space (see "Disk is full" in [Troubleshooting](/docs/troubleshooting)). |
| Refused: "the database is not answering, so a safe backup cannot be taken" | The `postgres` service is down. | Run `docker compose ps`, start it, and try again. |
| Refused: "could not fetch from the remote" | No network or the remote needs a login. | Check that `git fetch origin` works in the installation folder without a prompt. |
| Refused: "the new code is not a straight continuation of the running code (local commits or a rewritten history); update by hand" | The history diverged. | Fix with Git, or pick a tag that is ahead of the running commit. |
| Refused: "a previous update was interrupted (see .update/state.json); check 'git log' and 'docker compose ps', and once the stack is healthy delete .update/state.json and run again (or recover by hand, see the log)" | A previous update never wrote its end state, so its record in `.update/state.json` still says it is running. The `rollback` command also refuses in that state. | Recover by hand as in [If the rollback fails too](#if-the-rollback-fails-too), then delete `.update/state.json` (`rm .update/state.json`) so that the next update is allowed. |
| "Update was interrupted" | The updater stopped without a result, for example the server rebooted. | Check `git log --oneline -3` and `docker compose ps`; if the services are healthy on the old or the new commit, the panel is fine. If not, use the manual steps above. |
| "Update failed and was undone" with "the new version failed to build" | The build failed on the server. | Read the log for the error. The running version was not touched. |
| "Update failed and was undone" with "the new version did not become healthy" | The new version started but a service failed its health check within 240 seconds. | Read the log. The old version is running again. Report the failing service to whoever maintains the repository, or wait for the next commit. |
| After the page says the update finished, features are missing or misbehave | Healthy services do not prove every feature works. | Roll back (see above), or restore from a [backup](/docs/backups) for anything that cannot be undone. |
| The page says "Could not load the update status. The panel may be restarting; this page keeps trying." | The panel is restarting. | Wait a minute. If it never comes back, see "The panel does not load" in [Troubleshooting](/docs/troubleshooting). |

## Related pages

- [Backups and restore](/docs/backups): the real protection against a bad update that is healthy but wrong.
- [Webhooks](/docs/webhooks): the `update.finished` event.
- [Installing the panel](/docs/installation): how the checkout and the host agent are set up.
- [Troubleshooting](/docs/troubleshooting): the panel does not load, the disk is full.
- [Audit log](/docs/audit-log): the record of every update action.
