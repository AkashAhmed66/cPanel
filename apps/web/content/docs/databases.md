The panel can run database servers for you. Each one is a container with its own storage, its own private network and a generated admin password. You choose an engine and a version, and a minute or two later you have a database that your applications can connect to, with backups, users and a web admin tool where the engine supports them.

Use this page when you need a database for an application, a cache such as Redis, or a search engine. Everything here is on the [[Databases]] page in the sidebar (under Infrastructure).

## Before you start

| Task | Permission | Default roles that have it |
| --- | --- | --- |
| See the list of databases, their status, users, databases, backups, links and logs | `databases:view` | Super Admin, Administrator, Developer, Database Admin, Viewer |
| Create, change, start, stop, back up, restore, link and delete a database; reveal the password; use Adminer | `databases:manage` | Super Admin, Administrator, Database Admin |

People who only have `databases:view` see the pages but not the buttons that change things, and they never see the [[Settings]] tab or the connection details.

Other things to know first:

- The server needs enough free memory. Each engine has a default memory limit and a minimum (see the table below). Elasticsearch and OpenSearch need at least 1024 MB.
- The server downloads the engine's image from Docker Hub (or the engine vendor's registry) the first time you use a version, so the first creation of an engine is slower.
- If you want a database reachable from other machines, read [Open a database to the internet](#open-a-database-to-the-internet) first.

## The engines

Nine engines are offered. They are grouped on the creation page as Relational, Document, Key-value & cache, Analytics and Search.

| Engine | Group | Versions (default in bold) | Default memory | Minimum memory | Port inside | Users and databases managed by the panel | Backup type |
| --- | --- | --- | --- | --- | --- | --- | --- |
| PostgreSQL | Relational | 17, **16**, 15, 14 | 512 MB | 128 MB | 5432 | Yes | Dump (database keeps running) |
| MySQL | Relational | **8.4**, 8.0 | 768 MB | 512 MB | 3306 | Yes | Dump |
| MariaDB | Relational | **11**, 10.11 | 512 MB | 256 MB | 3306 | Yes | Dump |
| MongoDB | Document | 8, **7**, 6 | 768 MB | 384 MB | 27017 | Yes | Dump |
| Redis | Key-value & cache | 8, **7** | 256 MB | 64 MB | 6379 | No, one admin credential | Full copy (brief stop) |
| Valkey | Key-value & cache | **8**, 7 | 256 MB | 64 MB | 6379 | No | Full copy (brief stop) |
| ClickHouse | Analytics | **25.3**, 24.8 | 1024 MB | 512 MB | 8123 | Yes | Full copy (brief stop) |
| Elasticsearch | Search | **8.17.0**, 8.15.3 | 1536 MB | 1024 MB | 9200 | No | Full copy (brief stop) |
| OpenSearch | Search | **2.18.0**, 2.17.1 | 1536 MB | 1024 MB | 9200 | No | Full copy (brief stop) |

Valkey is a Redis-compatible fork. Elasticsearch and OpenSearch run as a single node. ClickHouse is reached over its HTTP interface on port 8123.

Two columns need a word of explanation, because they change how you work with a database:

- **Users and databases.** For PostgreSQL, MySQL, MariaDB, MongoDB and ClickHouse the panel can create extra users and extra databases inside the instance (see [Add users](#add-users-and-choose-what-they-can-do) and [Add databases inside an instance](#add-databases-inside-an-instance)). Redis, Valkey, Elasticsearch and OpenSearch have a single admin credential. The creation page says so ("uses a single admin credential; applications linked to it receive that credential"), the [[Users]] and [[Databases]] tabs do not appear for them, and every linked application gets the same admin password.
- **Backup type.** A *dump* is made with the engine's own tool (`pg_dump`, `mysqldump`, `mariadb-dump` and the MongoDB tools) while the database keeps serving queries. A *full copy* archives the whole data volume, so the panel stops the database for the duration of the copy and starts it again. Expect a short interruption each time you back up Redis, Valkey, ClickHouse, Elasticsearch or OpenSearch. The creation page and the [[Backups]] tab both remind you of this.

## Create a database

1. Open [[Databases]] in the sidebar and choose [[New database]]. (The button is only shown if you have `databases:manage`.)
2. Under **Engine**, click the engine you want. The card highlights and the rest of the form appears.
3. Fill in the form (the fields are described in the next section). Only the name is required.
4. If you want outside access, tick [[Allow connections from outside this server]] and the warning box that appears. Leave it off unless you are sure; see [Open a database to the internet](#open-a-database-to-the-internet).
5. Choose [[Create database]].

The panel answers immediately and sends you to the new database's page, where the [[Overview]] tab shows a "Setting up..." log: it pulls the image, starts the container, waits for the engine's own health check to pass, and then reads the server version. When it says "Ready" the status changes from `creating` to `running` and the connection details are available.

If you want to cancel before sending the form, choose [[Cancel]].

### Fields on the creation page

| Field | What it does | Default | Allowed values and limits |
| --- | --- | --- | --- |
| [[Name]] | The display name, also used to build the container, network and volume names. | none (required) | 1 to 60 characters. Two databases whose names give the same short name are refused: "A database with a similar name already exists". The name must contain a letter or digit. |
| [[Version]] | The engine version. The recommended one is marked "(recommended)". | The engine's default (see the table) | Only the versions listed for the engine. |
| [[Memory limit, MB]] | A hard memory limit for the container. | The engine's default memory, shown as the placeholder | At least the engine's minimum (shown next to the label), at most 65536. A lower value is refused with "`<engine>` needs at least N MB of memory". |
| [[Initial database name]] | The first database created inside the instance. Shown only for PostgreSQL, MySQL, MariaDB, MongoDB and ClickHouse. | Taken from the name: lowercase, hyphens turned into underscores, up to 31 characters, `db_` put in front if it would start with a digit. The placeholder shows what will be used. | Lowercase letters, digits and underscores, starting with a letter, at most 31 characters. |
| [[Allow connections from outside this server]] | Publishes the database on a public port. | Off | See below. |

The creation page has no CPU limit. You can set one afterwards under [[Settings]].

### What the names become

For a database named "Shop database" the panel uses the short name `shop-database` (at most 30 characters). From it come:

| Thing | Name |
| --- | --- |
| Container | `db-shop-database` |
| Private network | `panel-db-shop-database` |
| Data volume | `panel-db-shop-database` |

These names appear on the [[Containers]], [[Networks]] and [[Volumes]] pages. The container restarts automatically with Docker (restart policy `unless-stopped`) unless you stop it yourself.

## Read the databases list

[[Databases]] lists every instance with a coloured dot, its name and its status, followed by the engine and version, the initial database, the memory limit, a note `external access` if outside access is on, and the number of linked applications. The list refreshes every four seconds.

| Dot | Meaning |
| --- | --- |
| Green | Running and healthy |
| Amber | Starting, or a change is in progress: `creating`, `updating`, `restoring`, or running with the health check still `starting` |
| Red | `failed`, or running but the health check reports `unhealthy` |
| Grey | `stopped` |

The status text shows `running (starting)` or `running (unhealthy)` when the container runs but the engine's health check does not yet pass. A failed instance also shows its last error in red on the list.

## The database page

Click a database to open it. The header shows the name, the status, the engine and version, and the initial database. With `databases:manage` and a status of `running` or `stopped` you also get the lifecycle buttons.

### Start, stop and restart

- [[Stop]] stops the container. Applications that use the database lose their connection until you start it again. Backups of dump-type engines and most tabs that talk to the engine need it running.
- [[Start]] starts a stopped database (only shown when it is stopped).
- [[Restart]] restarts the container.

These buttons appear only while the database is `running` or `stopped`. During `creating`, `updating` and `restoring` any lifecycle request is refused with "The database is `<status>`".

### The Overview tab

The [[Overview]] tab has these cards:

- **Status**: the state, the health check result, the server version (read from the engine, shortened to 48 characters), CPU use, memory use against the limit, and the number of linked applications. CPU, memory and version are refreshed every five seconds and are blank unless the database is running.
- **Network**: the host and port other containers use (`db-<name>:<port>`), the name of the private network, and whether outside access is off or open on a port.
- **Adminer** (PostgreSQL, MySQL and MariaDB only, while running): see [Browse and query a database with Adminer](#browse-and-query-a-database-with-adminer).
- **Connection**: the connection details, hidden until you ask.

### Get the connection details

1. On the [[Overview]] tab, in the Connection card, choose [[Reveal credentials]].
2. Copy what you need. "From applications on this server" is a full connection string using the container name as host. If outside access is on, "From outside" shows the same string with the server's public address and the published port. The boxes below show the user, the password and the name of the environment variable (`DATABASE_URL`, `REDIS_URL` and so on).
3. Choose [[Hide]] when you are done.

The connection card is hidden by default because the strings contain the admin password. Revealing it is recorded in the [Audit log](/docs/audit-log) (`db.connection.viewed`), with the name of the user whose credentials were shown. Only people with `databases:manage` can see it.

The connection string formats are:

| Engine | Format of the string |
| --- | --- |
| PostgreSQL | `postgresql://user:password@host:5432/database` |
| MySQL, MariaDB | `mysql://user:password@host:3306/database` |
| MongoDB | `mongodb://user:password@host:27017/database?authSource=admin` |
| Redis, Valkey | `redis://:password@host:6379` |
| ClickHouse | `http://user:password@host:8123/?database=name` |
| Elasticsearch, OpenSearch | `http://user:password@host:9200` |

The user and password are URL-encoded in the string, so any character is safe. The "From outside" string uses the server's public address from the panel's `PANEL_PUBLIC_IP` setting. If that setting is empty the string contains the placeholder `YOUR-SERVER-ADDRESS`, which you must replace yourself.

The admin user for each engine is `postgres` (PostgreSQL), `root` (MySQL, MariaDB, MongoDB), `default` (ClickHouse, Redis, Valkey), `elastic` (Elasticsearch) and `admin` (OpenSearch).

### Passwords and where they are stored

- When a database is created the panel generates the admin password: 28 characters with at least one upper-case letter, one lower-case letter, one digit and one of `-`, `_` or `.`. The mix is there because some engines (OpenSearch) insist on it.
- The password is stored **encrypted** in the panel's own database and is passed to the container as an environment variable when it starts. It is never written to the audit log.
- You cannot choose or change the admin password. The only way to read it is the Connection card.
- Passwords of the extra users you create are stored the same way (encrypted), so they are not lost even though the "created" message shows them only once. The screen's Connection card shows the admin credentials only; a manager can read an extra user's password through the API (`GET /api/databases/<id>/connection?user=<name>`, which is also audited).
- Anyone who can open a terminal in the database container ([Terminal](/docs/terminal-files-processes)) or who can read the environment of the container can also see the admin password. That is why `terminal:use` is not given to most roles.

## Add users and choose what they can do

This tab exists for PostgreSQL, MySQL, MariaDB, MongoDB and ClickHouse. It lets you create separate logins, for example a read-only login for reporting, so you do not hand out the admin password.

1. Open the database and choose the [[Users]] tab. The database must be running ("Start the database to manage its users" is shown otherwise).
2. In [[User name]], type a name: lowercase letters, digits and underscores, starting with a letter, at most 31 characters. Names such as `root`, `postgres`, `admin`, `default`, `mysql`, `system`, `elastic`, `public` and `replication`, and anything starting with `pg_`, are reserved and refused.
3. In [[Access]], choose whether the user may write or only read. [[Read only]] gives `SELECT` (and `SHOW VIEW` on MySQL and MariaDB, the `read` role on MongoDB); the other choice gives full rights on the database.
4. Leave [[Password]] empty to have the panel generate one, or type your own: 12 to 128 characters from letters, digits and `!#%^*()_+=.,:@-`.
5. Choose [[Create / update user]].

A green box shows the user name and the password. Copy the password now. The user has access to the initial database only. The list below shows each user with its access, the database, and the application it belongs to if it was created by linking an application.

Good to know:

- **Creating an existing name changes that user.** The same button updates the password and access of a user the panel already manages. Switching from read and write to read only really removes the write rights.
- A user marked "missing in the database" exists in the panel's records but not in the engine, for example after a manual change. Choosing [[Create / update user]] with the same name puts it back.
- **Deleting a user** (the trash button) removes its login at once; applications using those credentials stop connecting. A user created for a linked application cannot be deleted: the button is disabled with "Unlink the application first".
- Only users the panel created are listed. Accounts that existed in the engine before are not shown.

## Add databases inside an instance

One PostgreSQL, MySQL, MariaDB, MongoDB or ClickHouse server can hold several databases.

1. Open the [[Databases]] tab of the instance (this is the tab inside the database's page, not the sidebar entry). The instance must be running.
2. Type a name in [[New database]] (lowercase letters, digits, underscores, starting with a letter) and choose [[Create]].
3. The list shows every database in the instance. The one created with the instance is marked "initial".

To remove one, choose its trash button and confirm "Drop database". All data in it is deleted and this cannot be undone. The panel refuses to drop:

- the initial database ("This is the database the instance was created with; delete the whole instance instead");
- a database that a user still has access to ("A user still has access to this database; delete the user first").

New users created from the interface get access to the initial database only. To give a user another database, use Adminer or the engine's own tools.

## Browse and query a database with Adminer

Adminer is a small web interface for looking at tables and running queries. The panel can start it for PostgreSQL, MySQL and MariaDB.

1. On the [[Overview]] tab, in the Adminer card, choose [[Turn on]]. The first time, the panel downloads the `adminer:5` image.
2. Choose [[Open Adminer]]. It opens in a new tab.
3. The login page is pre-filled with the server, the admin user and the database. Type the admin password (from [Get the connection details](#get-the-connection-details)).
4. When you are finished, choose [[Turn off]] to remove the Adminer container.

Adminer is only reachable while you are signed in to the panel with `databases:manage`: the web server asks the panel to check your session on every request. Behind the scenes the Adminer container (`tool-adminer-<name>`, 128 MB, restarts automatically) is attached to a private "tools" network and to this one database's network, and publishes no port. Turning it on and off is recorded in the audit log. The card is shown only while the database is running; if you stop the database, turn Adminer on again once it is back.

## Back up and restore

The [[Backups]] tab keeps backups that you take by hand. For scheduled, encrypted backups sent off the server, use the panel's backup feature, which includes every database ([Backups and restore](/docs/backups)).

### Take a backup

1. Open the [[Backups]] tab. A sentence at the top tells you whether this engine is dumped online or copied while briefly stopped.
2. Optionally type a [[Note]] (up to 200 characters), for example "Before upgrading".
3. Choose [[Back up now]].

The row appears with a amber dot and "in progress...", then turns green with the size and the type: `dump` or `full copy`. A failed backup shows the error in red. Only one backup per database can run at a time ("A backup is already running"). For dump-type engines the database must be running ("Start the database before taking a backup"); full-copy engines can be backed up while stopped.

A dump is a gzip file named `<container>-<date>-<time>.dump.gz` containing every database of the instance except the engine's system databases. A full copy is `<container>-<date>-<time>.volume.tar.gz`. Files are kept in the panel's backups folder (`/var/lib/panel/backups` in the host agent, stored in the Docker volume `panel-backups`).

Each backup row has buttons to download the file (a `.gz` file), restore it and delete it. Downloads are recorded in the audit log.

### Restore a backup

1. In the [[Backups]] tab, find a backup with a green dot and choose [[Restore]].
2. Read the confirmation: "The current contents of `<name>` are replaced with the backup... Changes made since then are lost." Choose [[Replace data with this backup]].

The database moves to the status `restoring` and returns to `running` (or `stopped`, if it was stopped) when it is done. The effects depend on the type:

- **Dump restore.** The database must be running. Existing connections are cut first (PostgreSQL), then the dump is replayed. Afterwards the panel re-applies the users it manages, with their stored passwords, so applications keep working.
- **Full-copy restore.** The data volume is replaced and the database restarts, then the panel waits for it to become healthy.

A backup can only be restored into the same kind of engine: a dump into a database that uses dumps, a full copy into one that uses full copies ("this backup was made for a different kind of database"). If the restore fails, the database goes back to its previous status and a red banner shows "Restore failed: ...".

> **Warning** Restoring replaces the current data. Take a fresh backup first if you may want to come back to the present state.

### Delete a backup

Choose the trash button on a backup and confirm. The file is removed from the server. A backup that is still running cannot be deleted.

## Connect an application

Linking is how an application gets a database. It does three things at once: it gives the application its own database user (on engines that have users), joins the application to the database's private network, and adds a connection string to the application's environment variables. Applications that are not linked cannot reach the database at all, because the database has no published port and lives on its own network.

1. Open the database and choose the [[Applications]] tab. (This is the tab inside the database page. It is not the sidebar entry.) The database must be running.
2. Under [[Application]], choose the application. Compose applications are not offered ("Compose applications cannot be linked automatically yet. Add the connection string to the compose variables instead.").
3. Optionally type a [[Variable name]]. The default depends on the engine: `DATABASE_URL` (PostgreSQL, MySQL, MariaDB), `MONGODB_URI`, `REDIS_URL` (Redis, Valkey), `CLICKHOUSE_URL`, `ELASTICSEARCH_URL`, `OPENSEARCH_URL`. A name must start with a letter or underscore and contain only letters, digits and underscores, up to 128 characters.
4. Choose [[Link]]. A message says "Linked. Redeploy the application to receive `<name>`."
5. Redeploy the application (see [Applications](/docs/applications)). The new variable is only in the environment of containers that start after you linked.

What the link creates:

- For engines with users, a user named `app_<application slug>` (underscores instead of hyphens, at most 31 characters) with read and write access to the initial database, and a generated password. The connection string uses this user rather than the admin.
- For engines without users, the connection string contains the admin credential.
- An application environment variable, marked **secret** (stored encrypted, hidden in the application's variable list), whose value is the connection string with the container name as host.
- If the application is already running, its container is attached to the database network at once, so the link works as soon as the variable is present. At every later deployment the panel attaches the application to the networks of all its linked databases.

The tab lists each linked application with the variable it sets and its user. A single application can be linked to a database only once ("This application is already linked").

### Unlink an application

Choose [[Unlink]] next to it. The panel removes the environment variable from the application, removes the link and, if the database is running, deletes the application's database user from the engine. Redeploy the application so the variable disappears from its running containers; until then it keeps using the old connection and fails when the user is gone.

## Change memory, CPU and outside access

The [[Settings]] tab is only shown to people with `databases:manage`.

1. Open [[Settings]].
2. Change [[Memory limit, MB]] (at least 32 in the form, and at least the engine's own minimum), [[CPU limit]] (optional, 0.1 to 64 CPUs, empty for no limit) or the outside access box.
3. Choose [[Apply changes]].

The panel recreates the container with the new settings on the same data volume. There is a short restart and your data is not touched. The button is disabled unless the database is running or stopped. If nothing changed, nothing happens. If the new container does not come up healthy, the panel puts the previous settings back and shows "The change was not applied: `<reason>`"; if even that fails the database is marked `failed` and you should read the logs.

A stopped database stays stopped after the change.

## Open a database to the internet

By default a database can only be reached by applications linked to it. Ticking [[Allow connections from outside this server]], either at creation or in [[Settings]], publishes the engine's port on **all network interfaces of the server**, on a port number Docker chooses at random. The chosen port is shown on the [[Overview]] tab ("Open on port ...") and used in the "From outside" connection string.

Because the port is public you must protect it:

- Docker publishes ports by writing its own firewall rules, which can bypass host firewalls such as `ufw`. Do not rely on `ufw` alone. Restrict the port at your cloud provider's firewall to the addresses that need it.
- Use the generated admin password, or create a separate user with the minimum access.
- Turn outside access off again when you no longer need it.

The form makes you tick a second box ("I understand this publishes the database on a public port...") before it accepts the change. The panel does not add TLS: traffic between your client and the database is not encrypted unless your client and the engine negotiate it themselves.

## Read the logs

The [[Logs]] tab shows the last 300 lines of the container's output, refreshed every five seconds. Before the database has started (`creating` or `failed`) there are no logs; use the setup log on the [[Overview]] tab instead, which records pulling the image, starting, waiting for the health check and, if it failed, the last lines of container output.

## Delete a database

1. Open [[Settings]]. In the red "Delete this database" box, decide whether to keep the data:
   - Leave [[Also delete its data and backups]] ticked (the default) to remove everything.
   - Untick it to keep the data volume on the server.
2. Choose [[Delete database]] and confirm.

What happens:

- The Adminer container (if any) and the database container are removed.
- With the box ticked, the data volume, the private network and all backup files of this database are also deleted. This cannot be undone.
- With the box unticked, the volume `panel-db-<name>` stays on the server (visible on [[Volumes]], where it is protected, so only the panel can remove it) and the backup files stay in the backups folder, but the panel no longer lists them.

The button is disabled while applications are linked ("Unlink the N linked application(s) first"), and during `creating`, `updating` or `restoring`. A database that failed to create can be deleted.

## What happens behind the scenes

- Each instance is one Docker container started from the official image of the engine and the version you chose, with a memory limit, an optional CPU limit, a named data volume, a health check that runs a real query, and the labels `panel.db.engine` and `panel.db.id`.
- The container joins its own network, `panel-db-<name>`, and is reachable inside it under its container name. Nothing else can resolve it unless the panel attaches a linked application or Adminer to that network.
- Creating runs in the background. The panel waits up to about five minutes for the health check. If the container exits, stays unhealthy or times out, the half-created container, volume and network are removed and the database is marked `failed` with the reason.
- All operations that look inside the engine (create user, list databases, dump, restore) are run by the host agent through the engine's own command-line tools. The agent refuses to do this to any container that does not carry the database label, so these functions cannot touch the panel itself or other containers.
- Everything that changes a database is recorded in the [Audit log](/docs/audit-log) with who did it: creation, provisioning result, start, stop, restart, settings changes, users, databases, backups, restores, links, Adminer, and viewing the connection details.

## Limits and good to know

- Memory limit: 32 to 65536 MB, and not less than the engine's minimum. CPU limit: 0.1 to 64.
- Names: instance name up to 60 characters; database and user names up to 31 characters.
- One backup at a time per database. Backup notes up to 200 characters.
- The logs tab and the API return at most 5000 lines; the page asks for 300.
- You cannot change the version of an existing database. The panel does not upgrade an engine in place. To move to another version, take a backup, create a new database with the version you want and restore into it; whether an older backup loads into a newer version is up to the engine, so test it on a spare database first.
- Dumps cover all databases in the instance, not a single one.
- A restore always replaces the whole data set of the instance, for every engine.
- The panel manages users with the privileges "read and write" and "read only" on one database each. It does not offer finer rights.
- The file manager shows database volumes read-only ([Terminal, file manager and processes](/docs/terminal-files-processes)).

## Troubleshooting

| Symptom | Cause | What to do |
| --- | --- | --- |
| Status `failed` and "The database could not be created: The database did not become healthy in time" | The engine took longer than about five minutes, usually because the server is short of memory or disk, or the image download was slow. | Read the setup log on the [[Overview]] tab, free memory or disk, delete the failed entry and create it again. |
| "The database container stopped right after starting" | The engine exited at startup, often because the memory limit is below what it needs. | Create it again with a larger [[Memory limit, MB]]. The setup log shows the last output. |
| "`<Engine>` needs at least N MB of memory" | The memory limit is below the engine's minimum. | Raise the value. |
| "A database with a similar name already exists" | Another instance has the same short name. | Choose a different name. |
| "Could not pull the image" | The server cannot reach the registry, or the version tag does not exist. | Check the server's internet access and try again. |
| Applications cannot connect after linking | The application was not redeployed, so it does not have the variable or the network. | Redeploy it. Check on [[Networks]] that the application's container is connected to the database network. |
| The [[Users]] and [[Databases]] tabs are missing | The engine has a single admin credential (Redis, Valkey, Elasticsearch, OpenSearch). | Use the admin connection string; there are no separate users to manage. |
| "Start the database first" | The action needs a running database. | Choose [[Start]]. |
| "Unlink the applications that use this database first: ..." | Applications are still linked. | Unlink each one on the [[Applications]] tab. |
| "Restore failed: ..." in a red banner | The dump or the volume copy could not be applied. | Read the message; check the [[Logs]] tab. The previous contents may be partly replaced for a dump, so restore a known good backup. |
| "The backup was saved, but the database did not come back healthy afterwards" | After a full copy the engine did not become healthy again. | Read the [[Logs]] tab, then [[Restart]]. |
| "The change was not applied: ..." | The new settings made the container unhealthy and the panel went back to the old ones. | Try different values, for example a higher memory limit. |
| Adminer opens but the password is refused | The login page is pre-filled except for the password. | Reveal the admin password in the Connection card and type it. |
| "From outside" shows `YOUR-SERVER-ADDRESS` | The panel does not know the server's public address. | Use the server's real address or domain in its place. |

## Related pages

- [Applications](/docs/applications): redeploy after linking and manage environment variables.
- [Backups and restore](/docs/backups): scheduled, encrypted backups of all databases, with off-server copies.
- [Containers, images, volumes and networks](/docs/containers): see the database's container, volume and network.
- [Terminal, file manager and processes](/docs/terminal-files-processes): open a shell in a database container.
- [Users, roles and permissions](/docs/users-permissions): who may view and manage databases.
- [Audit log](/docs/audit-log): what was done to each database.
