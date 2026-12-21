Three tools under Administration in the sidebar let you reach inside the containers the panel runs. The [[Terminal]] opens a command-line shell inside an application or database container. The [[File Manager]] browses and edits the files in their storage volumes. [[Processes & Ports]] shows which programs run inside each container and which ports the containers open on the server.

They are deliberately narrow. **None of them gives a shell or file access on the server itself.** You can only reach into application and database containers and their volumes, never the host's own files, the panel's own services, the mail server or pipeline builds.

## Before you start

| Task | Permission | Default roles that have it |
| --- | --- | --- |
| Open a terminal | `terminal:use` | Super Admin only. Administrator does not have it by default. |
| Browse, read, download and search an application's files | `apps:manage` | Super Admin, Administrator, Developer |
| Upload, edit, create, rename, copy, extract and delete in an application's files | `apps:manage` | Super Admin, Administrator, Developer |
| Browse, read, download and search a database's files (read only) | `databases:manage` | Super Admin, Administrator, Database Admin |
| See processes and published ports | `docker:view` | Super Admin, Administrator, Developer, Database Admin, Viewer |

Also:

- A terminal needs your password again, and your authenticator code if you use two-factor sign-in. Have them ready.
- The terminal only works from a signed-in browser session. It cannot be used with an API token.
- Roles are explained in [Users, roles and permissions](/docs/users-permissions). A terminal gives anyone who can open it the same power over that container as its root user, so give `terminal:use` to as few people as possible.

## Open a terminal

1. Open [[Terminal]] in the sidebar. (From [[Containers]] you can also choose the [[Terminal]] button on a row; the container is then pre-selected.)
2. In [[Container]], choose the container. Only running application containers and running database containers are listed, each with its kind in brackets, for example `db-shop (database)`. If none are running, the page says "No running application or database containers".
3. Type [[Your password]].
4. Choose [[Open terminal]].
5. If your account has two-factor sign-in, the page answers "Enter the 6-digit code from your authenticator app." and shows [[Authenticator code]]. Type the six digits and choose [[Open terminal]] again.
6. A screen opens showing "Shell in `<container>`". Wait for "Connected." under it, then type. The shell is `bash` if the container has it and `sh` otherwise.
7. To leave, type `exit` or choose [[Close session]] at the top right. When a session ends the page shows why and a [[New session]] button.

The window size follows your browser window. The terminal is a real terminal (colours, arrow keys, `Ctrl+C`, full-screen programs such as `top` or `vi` all work), with 5000 lines of scroll-back in the browser.

### What you can open

A terminal can be opened in:

- containers of applications deployed by the panel (the ones carrying the application label);
- containers of databases the panel created.

It cannot be opened in the panel's own services (its API, web server, database, host agent), in the mail server, in pipeline build steps, in Adminer or in containers that belong to other projects. The browser's list hides them, and the host agent checks the container again before it starts the shell, so a hand-made request for another container does not get through either. A refused container closes the session with "This container cannot be opened in a terminal."

The shell runs **inside the container**. You see the container's files and processes, run as the user the container is configured to run as (often root), and cannot see other containers or the server. Many minimal images contain neither `bash` nor common tools; install tools only for a quick look, since they vanish when the container is recreated.

### Security of the sign-in step

The extra password prompt is there so that a browser left open, or a stolen session, cannot be turned into a shell.

- The password check counts failures like a sign-in does: after five wrong answers for the same account from the same address you are locked out for fifteen minutes. Wrong authenticator codes count in the same way. A correct answer resets the count. The error shown is "Invalid credentials" (and "Too many failed attempts. Try again later." once you are locked out).
- A correct answer gives you a **ticket**: a random one-use code, valid for 30 seconds, tied to you and to the container you chose. The connection must also come from your own signed-in session. The browser uses it to open the connection. It works once; after that, or after 30 seconds, you must enter your password again.
- The connection also requires the permission to be present at that moment. If the role has lost `terminal:use`, the connection is refused.
- The browser can send only two things: the keys you press and the size of its window. It cannot send a command; the command that starts the shell is fixed inside the host agent.

### Time limits

| Limit | Value | What you see |
| --- | --- | --- |
| Idle | 15 minutes without typing | "Disconnected: the session was idle for too long." |
| Total length | 2 hours | "Disconnected: the session reached its time limit." |
| Sessions at the same time | 5 per user | The sixth connection is refused (the session ends at once). Close an old one first. |
| Ticket validity | 30 seconds, one use | The connection fails at once; enter your password again. |

Output from the container does not count as activity; only your typing does. Other ways a session ends: you close the tab or choose [[Close session]], the shell exits, the container stops, the host agent loses its connection ("The host agent could not be reached."), or the panel closes it because your access ended. Every few seconds an open terminal checks that you are still signed in, that your account is not disabled and that your role still has `terminal:use`; if not (you signed out elsewhere, someone disabled you or revoked your sessions, or your role lost the permission) it closes within about ten seconds with the message "your access to the terminal ended".

### What is recorded

The [Audit log](/docs/audit-log) records, for each terminal:

- `terminal.ticket.issued`: that you passed the password check and for which container;
- `terminal.session.started` and `terminal.session.ended`: who, which container, how many seconds it lasted, how many bytes were sent each way, and why it ended (for example `idle timeout` or `the shell ended`);
- `terminal.session.refused`: if the agent refused the container.

**What you type and what is printed is not recorded**, because people type passwords into terminals. Nothing is saved to replay a session. Changes you make inside the container are not visible to the panel.

### Which container is which

- Applications: the container name is the one shown on the application's page and under [[Containers]]. Compose applications can have several containers; each is listed.
- Databases: containers are named `db-<name>`. Opening a shell in one lets you run the engine's command-line tool (for example `psql`, `mysql`, `redis-cli`). The admin password is in the container's environment variables, and is also on the database's [[Overview]] tab ([Databases](/docs/databases)).

## Use the file manager

The [[File Manager]] works on Docker **volumes**, the storage that outlives containers. It does not show a container's own filesystem or the server's.

### Which storage you can reach

| Storage | Access | Needs |
| --- | --- | --- |
| An application's volume (volumes of compose applications) | Read and write | `apps:manage` |
| A database's data volume (`panel-db-<name>`) | **Read only** | `databases:manage` |
| The panel's own volumes, backups, certificates, mail, pipelines and other projects' volumes | Not reachable at all | |

Only volumes that belong to compose applications (and to databases) are listed, so an application deployed some other way has nothing to browse here. If nothing is available the page says "No storage to browse".

The database volumes are read only because their files are in use by a running engine; changing them underneath it can corrupt the database. Change data with the engine's own tools ([Databases](/docs/databases)).

The sidebar entry [[File Manager]] is shown to people with `apps:manage`. Someone with only `databases:manage` (the Database Admin role) does not see it in the sidebar; the volume list in [[Volumes]] shows [[Browse files]] for database volumes, which opens the same page.

### Browse

1. Open [[File Manager]] in the sidebar, or choose [[Browse files]] next to a volume on [[Volumes]].
2. In [[Storage]], pick the volume. Each entry reads "Application: `<name>` (`<volume>`)" or "Database: `<name>` (`<volume>`) — read only".
3. The table lists the folder's contents: folders first, then files, sorted by name ignoring case, with size and modification time. Click a folder to open it; the path above the table is clickable, and [[Up]] goes to the parent.
4. To find something, type part of a name in the box [[Search by name]] and press the search button. The results come from the current folder and everything below it, show the path relative to the volume, and stop at 200 results. Search matches the file or folder name, ignoring case; it looks for the text exactly, with no wildcards. Names up to 100 characters can be searched. Clear the search with its X button.

A symbolic link is shown with a link icon. You can download it, which downloads the file it points to (if it points inside the volume), but you cannot open it in the editor.

### Edit a text file

1. Click the file name. If it is a text file up to 2 MB it opens in an editor.
2. Make your changes and choose [[Save]]. A message says "Saved".
3. Choose [[Close]] to leave without saving.

Limits: a binary file is refused ("This looks like a binary file; download it instead"). A file over 2 MB opens read-only with the warning that only the start is shown: download it, or upload a replacement. Saving over a file always replaces it completely. Reading a file is recorded in the audit log (the path, never the content). Database volumes open in read-only mode, without [[Save]].

> **Note** There is no undo and no version history. If you are about to change a configuration file, download it first or copy it with the copy button.

### Upload

1. Choose [[Upload]] (only on volumes with read-write access).
2. Choose one or more files. They are sent into the folder you are looking at.

Each file can be up to 512 MB ("Files over 512 MB cannot be uploaded here"). A file with the name of an existing one is refused ("a file with that name already exists"); the page never overwrites on upload, so rename or delete the old one first, or edit it in the editor. The destination folder must exist. Uploaded files get the mode `0644`. The browser must send the file's size, which it does by itself.

### Create, rename, copy

- [[New folder]] and [[New file]] ask for a name and create it in the current folder. A new file is empty; use the editor to fill it in. For [[New folder]] an existing name is refused ("already exists"). [[New file]] refuses a name that is already in the folder as well ("already exists in this folder"), so it can never empty an existing file; to change a file, open it in the editor.
- The pencil button renames: you type the new name, which stays in the same folder. The panel does not move a file to another folder from the interface.
- The copy button asks for a name (it suggests "copy of `<name>`") and copies a file or a whole folder with its permissions into the same folder.
- A move or a copy is refused if something with that name exists ("something with that name already exists there") and a folder cannot be placed inside itself.

### Download

The download button on each row sends a file as it is. For a folder it sends a tar archive (`<folder>.tar`) of everything in it. Downloads work in read-only volumes too. Each download is recorded in the audit log.

### Extract an archive

Files ending in `.zip`, `.tar`, `.tar.gz` or `.tgz` show an extract button. It unpacks the archive into the folder it is in.

The extraction runs in the host agent, with the same safety checks used for application uploads:

- an entry whose path would leave the folder (such as `../../escape.txt`) or is absolute makes the extraction fail;
- the archive may contain up to 50,000 files and 1 GiB in total, and the archive itself may be at most 512 MB;
- the archive must be in a read-write volume.

There is no button to create an archive of selected files; download a folder as a `.tar` instead.

### Delete

The trash button asks for confirmation ("The folder and everything in it are deleted for good." or "The file is deleted for good.") and then deletes without a recycle bin. A symbolic link is deleted itself, never the thing it points to. The root of a volume cannot be deleted.

### How paths are protected

- Every path is relative to the root of the volume. A path containing `..` is refused ("invalid path"), as are paths with control characters or over 1024 characters. A leading `/` just means the volume root.
- Each operation runs in a short-lived helper container that has only that one volume mounted, no network, no extra privileges and a 256 MB memory limit, and is removed straight afterwards. The helper cannot see the server.
- Before acting on a path, the helper resolves links and refuses anything that would end up outside the volume ("outside the volume"). A link to `/etc` made by an application inside its own volume leads nowhere.
- Each operation has a two-minute time limit ("the file operation timed out").
- The panel checks your permission twice: once for the kind of volume (applications need `apps:manage`, databases `databases:manage`) and once in the agent for what kind of volume it is. A refused attempt is recorded as `permission.denied`.
- The audit log records what was done to which path (`files.read`, `files.edit`, `files.upload`, `files.mkdir`, `files.move`, `files.copy`, `files.extract`, `files.delete`, `files.download`) and the sizes, never the contents.

## See processes and ports

Open [[Processes & Ports]]. It has two parts.

### Published ports

A *published port* is a port on the server that leads into a container, set up with Docker's port publishing. The table lists every container port that is published: the host port with its protocol (for example `8080/tcp`), the container that publishes it with its state, and "Maps to": the port inside the container. It is sorted by host port. If nothing is published the page says "No published ports: Containers are only reachable on Docker's private networks."

Most containers publish no port. The panel's web server and the mail server publish the ports they need, and a database publishes one only if you turned on outside access ([Databases](/docs/databases)).

A **conflict** badge appears next to a host port that is listed more than once, meaning two containers claim the same port and protocol. Two programs cannot listen on the same port at once, so one of them is not working. Typical causes are a container from another project that publishes 80 or 443, or two mail or web services that want the same port. Fix it by stopping or reconfiguring one of the two ([[Containers]]), or by changing the published port in the application's settings.

### Processes

Below the ports is a list of every **running** container with its image. Click a container to expand the list of processes inside it. This is what `docker top` shows: columns such as the user, process ID, parent process, start time and the command. It refreshes every five seconds while it is open, and the container list every ten seconds. Click the name again to hide it. If the list cannot be read, the page says "Could not read the process list."

The list is read only. You cannot stop a single process from this page: stop or restart the container from [[Containers]], or open a [[Terminal]] and use `kill`.

**Processes of the server itself are not visible**, only those inside containers, because the host agent runs in a container.

## What happens behind the scenes

- **Terminal.** The browser asks the API for a ticket with your password. The API stores the ticket briefly, checks it when the browser opens a WebSocket, and then connects to the host agent. The agent creates an `exec` session in the container and passes keystrokes and output between the browser and the shell. The agent's own token never reaches your browser.
- **File manager.** The browser talks to the API, which checks your permission and passes the request to the agent. The agent starts a throw-away `alpine` helper container with the volume mounted, runs a fixed script with the path given only as an environment variable (never inside the script), and removes the helper.
- **Processes and ports.** The API asks the agent for the container list and, per expanded container, for its process list.

## Limits and good to know

| Item | Limit |
| --- | --- |
| Terminal idle limit | 15 minutes |
| Terminal total length | 2 hours |
| Terminal sessions per user | 5 at once |
| Terminal ticket | 30 seconds, one use |
| Terminal window size | 20 to 500 columns, 5 to 200 rows |
| Edit a file in the browser | text files up to 2 MB |
| Upload | 512 MB per file |
| Archive extraction | 512 MB archive, 1 GiB unpacked, 50,000 files |
| Search results | 200, names up to 100 characters |
| File operation time | 2 minutes |
| Path length | 1024 characters, file names 255 |

Not built: a shell on the server itself, a file manager for the host, browsing a container's own filesystem (only volumes), changing permissions or ownership, drag and drop, creating archives, replaying terminal sessions, and killing single processes.

## Troubleshooting

| Symptom | Cause | What to do |
| --- | --- | --- |
| [[Terminal]] is missing from the sidebar | Your role does not have `terminal:use`. | Ask a Super Admin; see [Users, roles and permissions](/docs/users-permissions). |
| "Invalid credentials" or "Too many failed attempts. Try again later." when opening a terminal | Wrong password or code, or you are locked out after five attempts. | Retry with the correct values. After a lock-out wait fifteen minutes. |
| The authenticator code box appears | Your account uses two-factor sign-in. | Type the current six-digit code. |
| "The container is not running" | The container stopped between the list and your click. | Start it in [[Containers]], then try again. |
| "Container not found" | The container was removed. | Pick another one. |
| "This container cannot be opened in a terminal." | It is not an application or database container. | Use only containers in the list. |
| A new session ends at once with "Session ended." | You already have five open sessions. | Close old ones. |
| "Disconnected: the session was idle for too long." | 15 minutes without typing. | Open a new one; use `screen` or `tmux` inside the container for long jobs, if installed. |
| "Insufficient permissions" in the File Manager | The volume needs `apps:manage` (applications) or `databases:manage` (databases). | Ask for the right permission. |
| "Database files are read-only here..." | You tried to change a database volume. | Use the database's own tools. |
| "this volume is read-only" | The volume is read-only for the file manager. | The panel never writes to database volumes. |
| "Files over 2 MB cannot be edited here; upload a replacement instead" | The file is too large for the editor. | Download, edit locally, upload under a new name. |
| "a file with that name already exists" | An upload would overwrite. | Delete or rename the old file first. |
| "the destination folder does not exist" | The target folder is missing. | Create it first. |
| "No storage to browse" | No application volumes or database volumes exist. | Create a database, or an application with volumes. |
| A conflict badge in Processes & Ports | Two containers claim the same host port. | Stop or change one of them. |

## Related pages

- [Containers, images, volumes and networks](/docs/containers): the Docker view of the same containers and volumes.
- [Databases](/docs/databases): connection details and tools for database containers.
- [Applications](/docs/applications): deploying applications and compose volumes.
- [Account security](/docs/account-security): two-factor sign-in and recovery codes.
- [Users, roles and permissions](/docs/users-permissions): granting `terminal:use`.
- [Audit log](/docs/audit-log): the record of terminal and file operations.
