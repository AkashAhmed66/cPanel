# Backups

Backups are encrypted files in a place you choose, made on a schedule or on demand, checked by reading them back, and restorable item by item.

## What is backed up

| Item | Contents | How |
|---|---|---|
| Panel | the panel database: users, applications, environment variables, domains, certificates, schedules, settings (secrets stay encrypted inside it) | `pg_dump` (custom format) |
| Applications | the volumes of compose applications | tar of the volume, owners and permissions kept; copied while the application runs (crash-consistent, like pulling the plug) |
| Databases | every database | a fresh dump with the engine's own tool (or a cold copy for engines that have none), then removed from the host |
| Mail | mailboxes and mail server configuration | cold copy: the mail server is stopped for the copy and started again, even if the copy fails |
| DNS | every zone hosted here | zone files |

Not in a backup: container images (they are pulled or rebuilt), the `MASTER_KEY` and the other settings of the installation (`.env`), logs, pipeline workspaces, other projects' volumes.

## Encryption and the master key

Every file is encrypted with AES-256-GCM before it leaves the server, with a key derived from the panel's `MASTER_KEY` and a random value stored in the file. **Without the master key a backup cannot be read, and the key is not inside the backup.** Keep a copy of it (and `credentials.md` / `.env`) somewhere that is not this server. The Backups page shows a fingerprint of the key so you can tell which one a backup needs. Changing `MASTER_KEY` makes older backups unreadable.

## Targets

- **Folder on this server** — a separate Docker volume (`panel-local-backups`). Fast, but lost with the server: keep another copy elsewhere.
- **S3-compatible storage** — Amazon S3, Backblaze B2, Wasabi, MinIO and others (endpoint, bucket, keys, optional folder). Uploads are multipart.
- **SFTP** — host, user, password or private key, folder. The server's host key is pinned the first time (or give its fingerprint); a different key later is refused.

A target is tested before it is saved. Secrets are stored encrypted and never shown again.

## Schedules and retention

A schedule is a cron expression in **UTC**, a target, the items, and retention: *keep the last N* and optionally *nothing older than D days*. After each scheduled run older successful runs beyond the rule are deleted together with their files. Manual backups are never deleted automatically. Failed runs hold no data and are dropped after 30 days. Only one backup runs at a time; a schedule that fires meanwhile is skipped until the next check.

## Verifying

After a run (unless switched off) and on demand, every stored file is read back, decrypted and compared with the size and SHA-256 recorded when it was written. "Verified" means exactly that: the data is on the target and readable now. It is not a restore test; restore something unimportant now and then.

## Restoring

Open a backup, choose an item, **preview** (files in a volume, zones, database engine) and type its name to confirm.
- **Volume** (application or mail): must exist on this host (recreate the application first). Containers using it are stopped, the volume is emptied (optional) and filled from the backup, containers start again.
- **Database**: the database with that name must exist and have the same engine; its contents are replaced and the panel's users re-applied.
- **DNS**: each zone is created if missing and set back to the backed-up records.
- **Panel database**: not from the UI, because it replaces the panel's own state while the panel is using it. With the panel stopped:

```bash
# 1. copy the backup's folder (the one containing manifest.enc) from the target to this server, e.g. /srv/restore
docker compose stop api worker web
docker compose run --rm -v /srv/restore:/restore:ro api pnpm --filter @panel/api restore-panel /restore
docker compose up -d
```
The installation must use the same `MASTER_KEY` as when the backup was made. The command checks the dump against the manifest first and restores in one transaction, so a failure leaves the database as it was.

### Rebuilding a lost server

1. Install the panel on the new machine with the **old** `MASTER_KEY`.
2. Restore the panel database as above, start the stack, add the same backup target.
3. Recreate each application (so its volumes exist), then restore volumes, databases, mail and DNS from the newest backup.

## Verified on a real host

Backups of all five item types to a local folder, an S3 endpoint and an SFTP server; verification on each; a byte flipped in one copy detected while the other copy still verified; restore of a website file, a Redis value, a deleted DNS zone and a deleted mailbox (mail volumes restored with the server stopped); the panel dump restored into an empty database with the CLI, and refused with the wrong key; a minutely schedule keeping only its last two runs. The S3 server used was a mock (it does not check credentials), so wrong-key handling against real S3 is covered only by its error being reported.

## Not built

Incremental or deduplicated backups (each run is a full copy), restoring from a target into a *different* panel installation from the UI (use the steps above), backing up container images, offsite replication between targets, email notification of failed backups (failures show on the Backups page, in the audit log and as the status of the run), bandwidth limits.
