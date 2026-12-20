# Updating the panel

**Settings → Updates** (super administrators; the `updates:view` and `updates:manage` permissions). The panel updates itself from the Git repository it was installed from.

## What an update does

1. **Refuses** unless the checkout has no local changes to tracked files, the new code is a straight continuation of the running code (no local commits, no rewritten history), at least 5 GB of disk is free, and the database answers.
2. **Moves the code** and **builds the new images while the old version keeps serving.** If the build fails, the code is put back and nothing was stopped.
3. **Stops api, worker and web**, takes a **database dump** (`pg_dump`, checked with `pg_restore --list`), and starts the new version. Migrations run as part of the start. nginx stays up and shows an error page for the short gap.
4. **Waits until every service is healthy** (the API's own health check, no restarting or failing containers, one-shot jobs finished cleanly).
5. If step 4 fails: **automatic rollback**: old code, old images rebuilt, and the database restored from the dump whenever migrations ran (older code cannot run on a migrated database). The result says what happened.

Dumps are kept in `.update/backups/` inside the installation folder (mode 700, newest three kept). They contain password hashes and secrets encrypted with `MASTER_KEY`; treat that folder like `.env`.

## Using it

- **Check for updates** fetches and lists the new commits, the new database migrations and a summary of changed files. It changes nothing.
- **Update…** asks for your password (and your authenticator code if you use one) and the word *update*. It is refused for API tokens: the permission cannot be put in a token and the routes are session-only.
- **Roll back…** appears after a finished update. If the update ran migrations, rolling back means restoring the database copy taken before it, which loses everything saved in the panel since. You must tick the restore box; without it the updater refuses.
- You can update to a branch or tag instead of the installation's upstream branch. Only moving forward is allowed.
- While the update runs the page keeps polling; it shows the log, and the panel is briefly unreachable when it restarts.

Every request is in the audit log (`update.check`, `update.apply`, `update.rollback`, and `update.finished` with the outcome).

## How it is built

The panel's API cannot update itself: it is one of the things being replaced. So the host agent starts a **separate updater container** (`panel-updater`) from the agent's own image, with the Docker socket and the installation folder mounted at the same path as on the host, and runs the project's `deploy/update.sh` in it. The container is outside the compose project, so it survives the restarts it causes; its log and exit status are the record of the run (kept until the next run), and the API reads them through the agent. The agent starts it in exactly this one shape with three validated arguments (action, branch/tag name, actor); it is not a way to run commands. You can run the same script by hand: `./deploy/update.sh check|apply|rollback`.

## Trust and limits

- **An update runs code from your Git remote as root with Docker access.** Anyone who can push to that remote can run commands on your server. Use a remote only you control, and prefer tags you have reviewed.
- Updates need a **Linux host**: Docker must see the installation folder at the same path the agent does (compose's relative mounts depend on it). On a development machine (Windows/macOS Docker Desktop) *Check* works and *Update* is refused with that explanation.
- Needs `git` access from the server to the remote without a password prompt (a public repository, or credentials already set up in the checkout).
- Code signatures are not verified (no signed releases yet). Writes made between the dump and the failed start cannot exist (the services are stopped), but anything saved after a *successful* update is lost if you roll back with the database restore.
- Panel backups (Backups page) are the protection against a bad update that is healthy but wrong; take one before big upgrades.

## Tests

`./deploy/test-update.sh` runs `update.sh` against a real Git repository with a mocked `docker compose` in a throwaway container: check (commits, tags, migrations, divergence), apply with and without migrations, build failure, unhealthy start with and without a migration (database restored or left alone), every refusal, rollback with and without `--restore-db`, a failed rollback (manual steps printed), pruning. The dump, list and restore commands and the health parsing were also run against the real stack's Postgres and `docker compose ps`. **Not tested:** a full apply on a real Linux host (it cannot be done from the Windows development machine).
