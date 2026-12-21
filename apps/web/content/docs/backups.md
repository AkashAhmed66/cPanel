Backups are encrypted copies of your panel's data, stored in a place you choose, made on a schedule or when you ask, checked by reading them back, and restorable one item at a time. This page explains what a backup contains and what it does not, how to set up somewhere to keep them, how to run, schedule, verify and restore them, and how to bring a whole server back from nothing.

The one thing to do before anything else: keep a copy of the installation's `MASTER_KEY` somewhere that is not this server. Every backup is encrypted with it and it is not stored inside the backups. Without it a backup cannot be read by anyone.

## Before you start

| Task | Permission | Default roles that have it |
| --- | --- | --- |
| See the Backups pages, the history and the schedules | `backups:view` | Super administrator, Administrator, Viewer |
| Add or remove targets, start a backup, create or change schedules, verify or delete a backup | `backups:manage` | Super administrator, Administrator |
| Preview and restore an item from a backup | `backups:restore` | Super administrator, Administrator |

You need somewhere to put the backups: a target (see [Add a backup target](#add-a-backup-target)). If you want an off-server copy, that is an S3-compatible bucket or an SFTP server you already have.

The pages are reached from [[Backups]] in the sidebar (under Settings). The buttons [[Where backups go]] and [[Schedules]] at the top open the targets and schedules pages.

## What is backed up, and what is not

When you start a backup you choose which of five items to include.

| Item (as named on screen) | What it contains | How it is taken |
| --- | --- | --- |
| [[Panel settings and data]] | The panel database: users, applications, environment variables, domains, certificates, backup targets and schedules, settings. Secrets inside it stay encrypted with the `MASTER_KEY`. | A `pg_dump` of the panel database in custom format. |
| [[Application files]] | The volumes of applications that the panel runs (the page describes them as "the volumes of compose applications"). | A tar archive of each volume, with owners and permissions. It is copied while the application runs, so it is crash-consistent: the same as if the power had been cut at that moment. |
| [[Databases]] | Every database the panel manages that is running or stopped. | A fresh dump taken with the engine's own tool, then removed from the host. A database in any other state (for example still being created) is skipped and the log says so. |
| [[Mail]] | The mailboxes and mail server configuration (two volumes). | A cold copy: the mail server is stopped for about as long as the copy takes (the page says "a minute") and started again, also when the copy fails. If the mail server is not installed or not running, the item is skipped. |
| [[DNS zones]] | Every DNS zone hosted on this server. | Each zone exported as a zone file. |

By default the form has the first, second, third and fifth items ticked. [[Mail]] is not ticked: tick it if you run the mail server.

**Not in a backup:** container images (they are pulled or built again), the `MASTER_KEY` and the rest of the installation's `.env` file, logs, pipeline workspaces, and Docker volumes that are not application volumes. There are no incremental backups: every run is a full copy.

## Encryption and the MASTER_KEY

Every file is encrypted on the server, before it is sent anywhere, with AES-256-GCM. Each file gets its own key, derived from the panel's `MASTER_KEY` and a random value stored in the file. The file is written in blocks that are each authenticated, and the last block is marked as the last one. A file that has been cut short, extended, reordered or changed fails to decrypt with an error instead of restoring partial data.

Three consequences:

- **Your storage provider cannot read the backups.** An S3 bucket or SFTP server only holds encrypted files.
- **Without the `MASTER_KEY` nothing can be restored.** The key is not inside the backups. Keep the whole `.env` (or at least the `MASTER_KEY` line) and `credentials.md` somewhere safe and separate, such as a password manager.
- **The key cannot be rotated.** There is no tool to re-encrypt old backups, so changing `MASTER_KEY` makes every older backup unreadable.

The [[Backups]] page shows a twelve-character fingerprint of the key in the tile [[Encryption key]]. If you keep several installations or several copies of keys, the fingerprint tells you which key an installation uses. It is a one-way hash: it is safe to write down and it cannot be turned back into the key.

## Add a backup target

A target is where backups are stored. You can have several. Open [[Backups]], then [[Where backups go]]. The page is titled "Backup targets".

1. Under [[Add a target]], type a **Name** (up to 60 characters, unique) such as `offsite-s3`.
2. Choose the **Type**: [[Folder on this server]], [[S3-compatible storage]] or [[SFTP server]], and fill in the fields below.
3. Press [[Test connection]]. The panel writes a small file to the target, reads it back and removes it. A green message starts with "Works:" and says what it reached. A red message says why it failed.
4. Press [[Save target]]. The panel tests the target again before it saves it, and refuses to save one it cannot reach ("The target could not be reached: ...").

The list above the form shows each target with its type and where it points. [[Test]] repeats the connection test on a saved target. The trash button removes it (see [Remove a target](#remove-a-target)).

### Folder on this server

| Field | What it does | Default | Allowed |
| --- | --- | --- | --- |
| Folder name | A sub-folder of the panel's local backup area. | `backups` | Lowercase letters, digits, dots, dashes and underscores; starts with a letter or digit; up to 61 characters. |

The files are written inside a separate Docker volume named `panel-local-backups`, which the compose file mounts into the `api` service at `/var/lib/panel/local-backups`. It is fast and needs nothing else, but it is on the same machine: **losing the server loses these backups.** Keep at least one backup on a different machine.

### S3-compatible storage

Works with Amazon S3 and services that speak the same protocol, such as Backblaze B2, Wasabi and MinIO.

| Field | What it does | Default | Allowed |
| --- | --- | --- | --- |
| Bucket | The bucket to write to. It must already exist. | none | 3 to 63 characters: lowercase letters, digits, dots, dashes. |
| Folder in the bucket (optional) | A prefix inside the bucket. | empty | Letters, digits, `.`, `_`, `-`, `/`; up to 100 characters. |
| Access key ID | The key's public half. | none | Up to 128 characters. |
| Secret access key | The secret half. Stored encrypted, never shown again. | none | Up to 256 characters. |
| Endpoint (leave empty for Amazon S3) | The service's address, for example `https://s3.example.com`. | empty (Amazon S3) | A full URL. |
| Region | The region name. | `us-east-1` | Up to 40 characters. |
| Path-style addressing | Puts the bucket in the URL path instead of the host name. Needed by MinIO and many self-hosted services. | off | on or off |

Uploads are sent in parts of 8 MB. The key needs permission to write, read, list and delete objects under the chosen folder: backups are read back for verification and deleted by retention.

### SFTP server

| Field | What it does | Default | Allowed |
| --- | --- | --- | --- |
| Host | The server's name or address. | none | Up to 253 characters. |
| Port | The SSH port. | 22 | 1 to 65535. |
| User name | The login. | none | Up to 64 characters. |
| Folder on the server | Where backups are written. Created if missing. | `/backups` | An absolute path made of letters, digits, `.`, `_`, `-`, `/`. |
| Password | Used to sign in. | empty | Up to 256 characters. |
| or private key | A private key, pasted as text, used instead of a password. | empty | Up to 10,000 characters. |
| Server key fingerprint (optional) | Pins the server's SSH host key. | empty | `SHA256:` followed by 43 characters. |

You must give a password or a private key; otherwise the panel answers "give a password or a private key".

**Host-key pinning.** A backup target that someone could impersonate would be a place from which every backup could be read or replaced, so the panel checks the server's identity on every connection. If you leave the fingerprint empty, the first test shows "server key SHA256:... will be pinned when you save", and the panel saves that fingerprint with the target. From then on a connection to a server presenting a different key is refused with "The server's host key does not match the saved fingerprint". A saved SFTP target shows "host key pinned" in the list. If you know the fingerprint in advance (for example from `ssh-keygen -lf` on the server), paste it in so the very first connection is checked as well.

### Remove a target

Press the trash button and confirm. The dialog says: "Only the setting is removed, and only if it holds no backups." The panel refuses in two cases:

- "This target still holds backups. Delete them first (that removes their files), then the target."
- "A schedule uses this target".

Removing a target never deletes anything on the storage by itself.

## Run a backup now

1. Open [[Backups]]. If there is no target yet, the page shows "Choose where backups go first": add one.
2. In the form, choose the target under [[Back up to]].
3. Tick the items you want. At least one is needed.
4. Leave [[Check it afterwards by reading it back]] ticked unless you have a reason not to (see [Verify a backup](#verify-a-backup)).
5. Press [[Back up now]]. A message says "Backup started". The button reads "A backup is running…" until it ends.

The new run appears under History with the status Running. The history updates by itself (every two seconds while a run is active). Open it to follow the log. When it ends it shows one of:

| Status | Meaning |
| --- | --- |
| Running | Still working. |
| Succeeded | Every selected item was stored. Also the result when nothing selected exists on this server. |
| Partly succeeded | At least one item was stored and at least one failed. The failed items are marked in red with the reason. The items that succeeded are complete and restorable. |
| Failed | Nothing was stored, or the run itself failed. The error is shown. When the run itself fails, the files it already wrote are removed (this does not happen after a panel restart: see below). |

Only one backup can run at a time. Starting another gives "A backup is already running". A backup that was running when the panel restarted is marked Failed with "Interrupted by a panel restart" (and the mail server is started again if the backup had paused it).

Each History row shows the start time, whether it was scheduled or manual, the target, the number of items, the stored size (encrypted size) and a verification badge: Verified, Not verified, Not checked yet or Verification failed.

The three tiles at the top summarise the position: [[Last good backup]] (how long ago a run succeeded or partly succeeded, and its verification state), [[Automatic backups]] (the number of schedules that are on, or "Nothing runs on its own yet.") and [[Encryption key]].

## Schedule automatic backups

Open [[Backups]], then [[Schedules]]. The page is titled "Backup schedules". Without a schedule, backups only happen when you start them.

1. Under [[New schedule]], type a **Name** (up to 60 characters, unique).
2. Choose the target under **Back up to**.
3. Choose **When (UTC)** from the list, or choose Custom and type a **Cron expression**.
4. Set **Keep the last** and, if you want, **and nothing older than, days (optional)**.
5. Tick the items to include.
6. Leave [[Read each backup back to check it]] ticked.
7. Press [[Save schedule]].

The list above shows each schedule with its timing, target, items, retention and when it last ran. [[Turn off]] pauses a schedule (it shows an "off" label) and [[Turn on]] resumes it. The trash button deletes it; backups it already made stay and are not deleted by that.

### Times and cron syntax

The presets are Every night at 03:30 (`30 3 * * *`), Every Sunday at 02:00 (`0 2 * * 0`), Every 6 hours (`0 */6 * * *`) and The 1st of each month at 04:00 (`0 4 1 * *`). **All times are UTC**, not your local time or the server's.

A custom expression has five fields separated by spaces:

```text
minute  hour  day-of-month  month  day-of-week
0-59    0-23  1-31          1-12   0-6 (0 or 7 = Sunday)
```

Each field can be `*` (every value), a number, a range (`1-5`), a list (`1,15`), and a step (`*/6` or `10-50/10`). Names such as `mon` or `jan` are not supported. If you restrict both day-of-month and day-of-week, the schedule fires when either one matches, as classic cron does. A wrong expression is refused with a message naming the field, for example "A schedule needs five fields: minute hour day-of-month month day-of-week".

The panel checks schedules every 30 seconds. A schedule that fires while another backup is running is not lost: the panel tries again at every check and starts it as soon as the other backup has ended. Still, keep scheduled backups well apart, because they run one at a time.

### Retention

| Field | What it does | Default | Allowed |
| --- | --- | --- | --- |
| Keep the last | The number of newest finished runs of this schedule to keep. | 7 | 1 to 365 |
| and nothing older than, days (optional) | Also deletes runs older than this many days. | empty (no age limit) | 1 to 3650 |

After each scheduled run, the panel deletes this schedule's older successful or partly successful runs that fall outside either rule, together with their files on the target. Failed runs hold no data and are dropped from the history after 30 days. **Backups you start by hand are never deleted automatically**, and neither are backups of other schedules. Retention only removes what a schedule made; to remove anything else, open the run and press [[Delete]].

Choose a retention that matches the damage you want to be able to undo. Seven nightly backups let you go back a week. If you also want one from last month, add a second, monthly schedule to another target.

## Verify a backup

"Verified" has one precise meaning: every stored file was read back from the target, decrypted, and its size and SHA-256 hash matched what was recorded when it was written, and the stored manifest agrees with the record. It proves the data is on the target and readable with your key right now. It is not a test restore.

- With the option ticked, verification runs automatically at the end of every run.
- To check an older backup, open it from History and press [[Verify now]]. It reads every file again, which can take a while for large backups and downloads them from remote targets. A message says "Every file was read back and matches", or "Verification failed: ..." with the first problem.
- Verification failures name the item: "content differs from what was backed up", or the decryption error ("The backup is damaged or was encrypted with a different master key").

Check the badge now and then, and restore something unimportant once in a while to see that the whole path works.

## Read a backup

Open a run from History. The page shows the status, size, how it started, an error banner if there is one, the list of items, and the log. Each item shows a coloured dot (green stored, red failed), its name, its kind (Panel database, Files, Database, DNS zones) and its size. The log lists every step, including skipped items and the reason.

Press [[Delete]] to remove a backup. The dialog "Delete this backup?" says its files are removed from the storage as well and that this cannot be undone. The button is [[Delete backup]]. A running backup cannot be deleted.

## Restore a backup

Open a run from History. Next to each stored item there is a button:

- [[Preview & restore]] for application files, databases, mail files and DNS zones.
- [[Details]] for the panel database, which cannot be restored from this screen (see [Restore the panel database](#restore-the-panel-database)).

You need `backups:restore` to see these buttons. The window shows a preview of what the backup holds: for files, the first 300 entries with sizes and the total count; for DNS, each zone and its number of records; for a database, its engine. Nothing changes until you confirm.

To restore:

1. Read the warning in the amber box.
2. For files, decide whether to keep [[Empty the volume first (otherwise files are added over what is there)]] ticked.
3. Type the item's name exactly as shown (the label reads "Type ... to confirm").
4. Press [[Restore]]. It stays disabled until the typed name matches. The button reads "Restoring…" while it works, then a message says the item was restored.

If you type the wrong name through the API, the answer is `Type "<name>" to confirm`. You cannot restore while a backup is running ("A backup is running; try again when it has finished").

### Application files and mail files

The warning reads: "The files in this volume are replaced by the backup. The application using it is stopped for the restore and started again."

- The volume must already exist on this host. If it does not, you get "The volume ... does not exist on this host (restore targets an existing volume: recreate the application or mail server first)". Deploy the application again, or install the mail server again, so its volumes exist, then restore.
- Containers that use the volume are stopped, the volume is emptied (when the box is ticked) and filled from the backup, and the containers are started again, also if the restore fails. For mail, the mail server container is the one stopped.
- With the box unticked, files from the backup are written over what is there and other files stay. Leave it ticked to get exactly the state of the backup.

### Databases

The warning reads: "The database is replaced by the backup. Changes made since the backup are lost."

- A database with the same name must already exist and use the same engine. Otherwise: "There is no database ... to restore into. Create a ... database with that name first." or "That backup is from a ... database, but ... is ...".
- The contents are replaced by the backup.

### DNS zones

The warning reads: "Each zone is set back to the backed-up records; records added since are removed." Zones that no longer exist are created again first. Every zone in the backup is replaced, not only one.

### Restore the panel database

The panel database holds the panel's own state: users, roles, applications, secrets, certificates and the backup history. Replacing it while the panel is using it would pull the data from under the running program, so the interface does not offer it. It is restored from the command line while the panel is stopped, and it replaces everything in the panel database with the backup.

You need the backup's folder (the one that contains the file `manifest.enc`) on the server, and the installation must use the same `MASTER_KEY` that the backup was made with.

1. Get the folder. A run is stored under the path `panel-backup/<date>-<time>-<random>/` on the target. To read the exact path for a run, ask the API for it: the field `prefix` in the answer to `GET /api/backups/runs/<id>`. For a local target, the folder is inside the `panel-local-backups` volume, under your folder name. For S3 it is under your bucket folder; for SFTP, under the folder on the server. Copy the whole folder to this server, for example to `/srv/restore`. It holds `manifest.enc` and files named like `01-panel-panel-db.enc`.
2. From the installation folder (the one with `docker-compose.yml` and `.env`), stop the panel's services:

   ```bash
   docker compose stop api worker web
   ```

3. Run the restore command, with your folder mounted read-only:

   ```bash
   docker compose run --rm -v /srv/restore:/restore:ro api pnpm --filter @panel/api restore-panel /restore
   ```

4. Start the panel again:

   ```bash
   docker compose up -d
   ```

The command first reads the manifest and checks the panel dump against the size and hash recorded in it, so a damaged backup is refused before anything is touched ("The panel dump does not match the manifest: the backup is damaged."). It then prints "Backup from ..., N MB. Replacing the panel database..." and restores everything in one transaction with `pg_restore --clean --if-exists`. If it fails it says "pg_restore failed (...); the database was left as it was (single transaction)". On success it prints "Done. Start the panel again."

If the backup is on a local target on the same server, you can skip the copy. The `api` service already has the local backup volume mounted at `/var/lib/panel/local-backups`, so `docker compose run --rm api pnpm --filter @panel/api restore-panel /var/lib/panel/local-backups/<folder name>/panel-backup/<run folder>` reads it in place. The `<folder name>` is the Folder name of the target. If you are not sure of the exact path, list it first with `docker compose run --rm api ls /var/lib/panel/local-backups`.

Errors you may see from the command:

| Message | Cause and fix |
| --- | --- |
| `Usage: restore-panel <backup folder>   (needs DATABASE_URL and MASTER_KEY in the environment)` | No folder was given, or the command did not run inside the `api` service. Use the full command above. |
| `No manifest.enc in ... Point this at one backup's folder (the one that holds manifest.enc).` | You pointed at the wrong folder. Go one level down to the dated folder. |
| `Could not read the manifest: The backup is damaged or was encrypted with a different master key` | The `.env` in use does not have the `MASTER_KEY` of the backup. Put the right key in `.env`. |
| `This backup does not contain the panel database.` | The run did not include [[Panel settings and data]], or that item failed. Use another run. |

## Rebuild a lost server

You need a backup of the panel database on a target you can still reach, and the old `MASTER_KEY` (ideally the whole old `.env`).

1. On the new server, put the old `.env` in the installation folder before the first start. The installer never overwrites an existing `.env`, so the old keys and settings are kept. See [Installing the panel](/docs/installation). If you cannot use the whole old file, at minimum the new `.env` must have the old `MASTER_KEY`. Keep the new server's own ports if they differ.
2. Install the panel as usual.
3. Copy the backup folder of the newest run that contains the panel database to the new server and restore the panel database as described in [Restore the panel database](#restore-the-panel-database).
4. Sign in with your old account. The restore replaced the users with the ones in the backup. The backup targets and schedules are part of the panel database, so they come back with their credentials, which are decrypted with the `MASTER_KEY`.
5. Recreate each application so that its volumes exist on this server: open it and deploy it. See [Applications](/docs/applications).
6. Open [[Backups]], open a run that finished before the one you restored the panel from, and restore volumes, databases, mail and DNS zones, one item at a time, as described in [Restore a backup](#restore-a-backup).
7. Point DNS at the new server's address. See [Domains](/docs/domains).

Expect one oddity at step 6. The backup run that produced the panel dump was still running at the moment its database was dumped, so in the restored panel that run is listed as Failed with "Interrupted by a panel restart" and with no items. The items of that run cannot be restored from the screen. Runs that were finished before it can. If you need the newest data only, take a backup right after restoring and before the old server is switched off, if it still works.

## What happens behind the scenes

The panel creates a run record, then works through the items one after another. Each item is read as a stream, counted and hashed (SHA-256) while it passes, encrypted, and written to the target as one file named like `panel-backup/20261221-033000-ab12cd/02-volume-myapp_data.enc`. After all items, a `manifest.enc` is written next to them. It lists every file with its size and hash. The manifest is what lets a backup folder be read on a new machine without the panel database.

If one item fails, its half-written file is deleted and the run goes on with the next, ending as Partly succeeded. If the run itself fails, the files it wrote are removed.

For databases the panel asks the database's own backup function to make a dump, waits up to two hours for it, streams it to the target and then deletes the temporary copy it kept on the host. For the mail server it stops the container, copies the two volumes, and starts it again.

Backups, targets, schedules, restores and verification are all recorded in the [[Audit log]] (for example `backup.started`, `backup.completed`, `backup.restore.started`, `backup.verified`). Passwords and keys are not recorded. Backups also feed [Webhooks](/docs/webhooks): `backup.completed` (also sent for a partial run: read `data.status`), `backup.failed`, `backup.restore.completed` and `backup.restore.failed`. The alert rule "No recent successful backup" in [Monitoring and alerts](/docs/monitoring-alerts) tells you when scheduled backups stop working.

## Limits and good to know

- One backup at a time, and no restore while one runs.
- The History list on the page shows the newest 50 runs; the API can return up to 200.
- There is no limit on the number of volumes or databases in a run; one file is written per volume and per database.
- Names: targets and schedules are unique by name and limited to 60 characters.
- A run's database waits time out after two hours.
- Secrets in a target (the S3 secret key, an SFTP password or private key) are stored encrypted and are never returned by the API. Error messages from the storage are cleaned so a secret that was part of the settings is replaced with `***`.
- Local, S3 and SFTP targets were exercised for all item types, together with verification, restores of a file, a database, a DNS zone and a mailbox, and restoring a panel dump into an empty database with the command line. The S3 test used a mock server that does not check credentials, so a wrong S3 key shows only as the error the service returns.
- Not built: incremental or deduplicated backups, backing up container images, copying between targets, notification of a failed backup by email (use an alert rule or a webhook), bandwidth limits, restoring into a different panel from the screen.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "The target could not be reached: ..." when saving | Wrong address, credentials, bucket or folder, or the storage is not reachable from the server. | Use [[Test connection]] and read the message. For S3 check endpoint, region, bucket and path-style; for SFTP check host, port and login. |
| "The server's host key does not match the saved fingerprint" | The SFTP server's key changed (reinstall, or someone is impersonating it). | If you trust the change, add the target again without a fingerprint so it is pinned anew, after removing the old target (it must hold no backups). |
| A backup is Partly succeeded | One item failed; the error is next to it. | Read the log. Common causes: a database that was busy or stopped, a mail server that would not stop, a full disk or storage quota. Run it again once fixed. |
| "A backup is already running" | Another run is active. | Wait for it to finish, then try again. |
| Status Failed with "Interrupted by a panel restart" | The panel restarted while the backup ran. | Start it again. The interrupted run is not usable. Files it had already written to the target are not removed automatically: delete the run in the panel and check the target for leftovers. |
| "Verification failed: ... content differs from what was backed up" | The stored file was changed or damaged on the target. | Delete that backup and take a new one. Check the storage. |
| "The backup is damaged or was encrypted with a different master key" | The key in `.env` is not the key the backup was made with, or the file is damaged. | Compare the key fingerprint on [[Backups]] with the fingerprint you recorded. Restore the right `MASTER_KEY`. |
| "The volume ... does not exist on this host" when restoring files | The application or mail server has not been recreated on this host. | Deploy the application (or install the mail server) first. |
| "This target still holds backups. Delete them first ..." | Removing a target that has runs. | Open each run and press [[Delete backup]], then remove the target. |
| The schedule did not run | The schedule is off, the cron time was written in local time instead of UTC, or another backup was running at that minute. | Check [[Turn on]] / [[Turn off]], recalculate the time in UTC, and look at "last run" in the list. |
| `pg_restore` fails on the command line | The database is in use, or the backup was made by a different PostgreSQL major version. | Make sure `api`, `worker` and `web` are stopped. The restore is one transaction, so the database stays as it was. |

## Related pages

- [Monitoring and alerts](/docs/monitoring-alerts): get told when no backup has succeeded for a while.
- [Webhooks](/docs/webhooks): send backup results to your own systems.
- [Updating the panel](/docs/updates): the updater also takes a database dump, but that one is only for rolling back an update, not a substitute for backups.
- [Databases](/docs/databases) and [Applications](/docs/applications): what is restored into.
- [Installing the panel](/docs/installation): the installer and the `.env` file.
