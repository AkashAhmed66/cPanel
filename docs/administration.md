# Administration: terminal, file manager, Docker, processes

These tools reach into running containers and their storage. They are deliberately narrow: **nothing here gives a shell or file access on the host itself.**

## Terminal

Opens an interactive shell (`bash`, else `sh`) inside a running **application or database container**.

- Needs the `terminal:use` permission (Super Admin by default; Administrator does not have it) **and** the user's password again (plus the authenticator code when 2FA is on). Wrong answers are counted and locked out like login attempts.
- The panel never forwards a command: the browser can send keystrokes and a window-size message, nothing else. The command that starts is fixed in the agent, and the agent only opens containers that are an application's (`panel.app`) or a database's, never the panel's own services, the mail server or pipeline steps.
- A session is allowed once per ticket (valid 30 seconds, tied to the user and to their login session), at most 5 at a time per user, ends after 15 minutes without typing and after 2 hours in any case, and ends when the permission is withdrawn from the user's role at the next connection.
- **Audited, not recorded.** The audit log has when a session started and ended, who, which container, how long, bytes in and out and why it ended. What was typed or printed is not stored (people type passwords into terminals).
- A terminal is root-like power over that container: anyone who can open one can read its environment, change its data and stop its processes. Grant `terminal:use` sparingly.

Checked on a real host through the proxy: output and input both ways, window resize, the shell ending closes the session, a container that is not an application or database is refused (socket closed with 4403), the ticket works once, needs the session cookie, a user without the permission is refused, and no shell is left behind in the container after the session.

## File manager

Browses, uploads, downloads, edits (text up to 2 MB), creates folders, renames, copies, deletes, searches and extracts archives (zip, tar, tar.gz) in **Docker volumes**, and only these:

| Volume | Access |
|---|---|
| An application's volume (compose applications) | read-write, needs `apps:manage` |
| A database's data volume | **read-only**, needs `databases:manage` |
| The panel's own, mail, pipeline, backup and other projects' volumes | not reachable at all |

Every path is relative to the volume root. Paths with `..` are refused; operations resolve symlinks first and refuse anything that leaves the volume (checked with a link to `/etc` made by the application itself); deleting a link deletes the link, not its target; the volume root cannot be deleted. Extraction runs in the agent with the same archive checks as application uploads (a zip containing `../../escape.txt` is refused), so a hostile archive cannot write outside the folder. Uploads are streamed (up to 512 MB). The audit log records what was done to which path, never file contents.

Not built: renaming by drag-and-drop, permissions/ownership editing, browsing a container's own filesystem (only volumes), a file manager for the host.

## Docker: images, volumes, networks

Lists what is on the host with what uses it.

- **Images**: removable when no container (running or stopped) uses it. "Remove untagged images" prunes dangling ones. Pipeline images (`panel/ci-…`) can be removed here once nothing uses them.
- **Volumes**: the panel's volumes (its own, applications', databases', mail, pipelines) are protected and are removed by the feature that owns them. Only volumes from **other projects** that no container uses can be removed, after typing the name; this deletes data for good.
- **Networks**: built-in ones and the panel's (`panel-*`, `cpanel_*`, an application's compose network) are protected; others can be removed when nothing is connected.

Limits: a volume left behind by a deleted application stays protected and cannot be removed here (remove it with `docker volume rm` on the host); the host may run other projects, so look before you delete.

## Processes & ports

Shows each running container's processes (`docker top`, read-only) and the host ports containers publish, flagging two containers that publish the same host port. **Processes of the host itself are not visible**: the agent runs in a container.

## Not built in this phase

Host shell and a full admin shell, firewall management, centralized logs (Loki) and Prometheus/Grafana monitoring, the service-installer wizard. These need the agent to act on the host itself and were left out on purpose.
