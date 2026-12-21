Everything the panel runs, and everything else Docker runs on the same server, is visible in four pages under Infrastructure: [[Containers]], [[Images]], [[Volumes]] and [[Networks]]. They answer the questions "what is running?", "what is using my disk?" and "what is connected to what?", and they let you stop a container or clear out things nothing uses any more.

These pages are the low-level view. For day-to-day work you normally use [Applications](/docs/applications) and [Databases](/docs/databases), which create and remove containers, images, volumes and networks for you. Come here to look, to read a container's log when something is wrong, to restart one container, or to free disk space.

## Before you start

| Task | Permission | Default roles that have it |
| --- | --- | --- |
| See the four pages, container logs and process lists | `docker:view` | Super Admin, Administrator, Developer, Database Admin, Viewer |
| Start, stop and restart containers; remove images, volumes and networks | `docker:manage` | Super Admin, Administrator |
| Open a terminal from the Containers page | `terminal:use` | Super Admin only (see [Terminal, file manager and processes](/docs/terminal-files-processes)) |

Without `docker:manage` you see the pages but the buttons that change things are not shown. The server may also run containers that have nothing to do with the panel (other projects on the same machine). The pages show those too, so look carefully before you remove anything.

If the host agent, the small program that talks to Docker for the panel, is not reachable, the Containers page shows "The host agent is unreachable, so containers cannot be listed." and the other three show the error returned by the agent. Nothing on these pages works without it.

## See what is running

Open [[Containers]]. The table lists every container on the server, running or not, with:

| Column | Meaning |
| --- | --- |
| Name | The container's name, for example `db-shop` (a database), `app-...` (an application), or the panel's own services. |
| Image | The image it was created from. |
| Status | A coloured dot and Docker's status text. Green is `running`, red is `exited`, amber is anything else (starting, restarting, paused, created). |
| Ports | Published ports as `host port → container port`, for example `8080→80`. A dash means nothing is published. |
| Actions | The buttons described below. |

The list refreshes every five seconds. The box at the top, [[Filter…]], hides every row whose name or image does not contain what you type (not case sensitive). The empty state "No containers" appears when nothing matches.

> **Note** A published port is a port on the server itself that leads into the container. Most containers published nothing and are reachable only from other containers on a shared Docker network. That is deliberate: applications are reached through the web server (NGINX), and databases only by applications linked to them.

## Read a container's log

1. In [[Containers]], choose [[Logs]] on the row.
2. A panel opens on the right with the last 200 lines of output, with timestamps, refreshed every four seconds.
3. Choose [[Close]] to hide it.

The log is the container's standard output and error as Docker keeps them. If you need more lines, use the application's or database's own page, or ask the API for up to 5000 lines (`tail` between 0 and 5000). "No log output." means the container has not printed anything.

## Start, stop and restart a container

You need `docker:manage`.

1. In [[Containers]], find the container.
2. For a running container choose [[Restart]] or [[Stop]]. For a stopped container choose [[Start]].
3. [[Stop]] asks you to confirm ("The container will stop serving traffic until it is started again."). Choose [[Stop container]]. [[Restart]] and [[Start]] act at once.
4. A message such as "Container restart requested" appears and the row updates within a few seconds.

Each action is recorded in the [Audit log](/docs/audit-log) (`docker.container.start`, `docker.container.stop`, `docker.container.restart`) with who did it.

Things to know:

- A stopped container keeps its files and settings. Starting it again continues where it stopped.
- Restarting a container does not change its image, settings or environment. To apply new settings or a new image to an application, redeploy it from its page instead.
- A container you stop with [[Stop]] stays stopped until you start it. What happens to it when the server reboots depends on the restart policy the container was created with (database containers use `unless-stopped`, so a database you stopped stays stopped).
- The page cannot remove, rename or create containers. Applications and databases remove their containers when you delete them.

> **Warning** [[Stop]] and [[Restart]] work on every container the page lists, including the panel's own services (its API, its web server, its database and the host agent). The panel does not stop you from stopping the container that serves the panel. If you do, the panel becomes unreachable until the container is started again from the server's command line (`docker start <name>`). Look at the name before you press the button.

### Open a terminal from here

Rows of running application containers and database containers show a [[Terminal]] button for people who have `terminal:use`. It opens the [Terminal](/docs/terminal-files-processes) page with that container selected. Other containers (the panel's own services, the mail server, pipeline steps, containers from other projects) have no such button, because a terminal cannot be opened in them.

## What the panel protects

Three different protections apply, and they are not the same for all four pages.

**Containers.** Starting, stopping and restarting are allowed for any container, as described above. Opening a terminal is limited to applications and databases.

**Images, volumes and networks.** Removing is much stricter. The host agent, not the browser, decides, and it applies the same rules even if someone calls the API directly. It refuses to remove anything the panel itself depends on, and anything that is in use. The page shows the reason as a tooltip on the greyed-out trash button, and as an error message if the request is made anyway.

The reasons the panel gives for protecting things:

- **The server may run other projects.** The panel does not assume everything on the host is its own, so only unused things are removable.
- **The panel's own data lives in volumes and networks.** Removing its database volume, its certificates, its backups or the network that joins its services would destroy the installation.
- **Features own their resources.** A database's volume is removed by deleting the database, an application's by deleting the application. Doing it from the Docker page would leave the panel's records pointing at things that no longer exist.

### What "in use" means

- An image is **in use** when any container, running or stopped, was created from it. A stopped container still keeps its image alive.
- A volume is **in use** when any container, running or stopped, mounts it.
- A network is **in use** when at least one container is connected to it.

### What "untagged" or "dangling" means

An image normally has a name and a version tag, such as `nginx:1.27`. When you build or pull a newer image under the same name, the old image loses its tag and becomes **untagged** (also called dangling). It is still on disk and still shows in the list, with the text "untagged" in place of a name, but nothing refers to it by name. Untagged images that no container uses are the safest things to delete.

## Review and remove images

Open [[Images]]. Each row shows the image's tags (or "untagged") and a short ID, its size, the date it was created, and "Used by": the containers that use it, or "no container".

To remove one image:

1. Find the row. The trash button is greyed out if a container uses the image; hover over it to see "used by a container".
2. Choose the trash button and confirm [[Remove image]]. The text says: "The image is deleted from this host. It will be downloaded or rebuilt if something needs it again."
3. A message "Image removed" appears and the list updates.

If a container starts using the image between loading the page and your click, the panel refuses with "container `<name>` uses this image".

To remove all untagged images at once:

1. Choose [[Remove untagged images]] at the top right. The number in brackets is how many are removable now. The button is disabled when there are none.
2. Confirm [[Remove]]. A message tells you how many were removed and how much space was freed ("Removed 3 unused images, freed 410 MB"), or "Nothing to remove".

This is the same as Docker's `docker image prune`: it removes untagged images that no container uses, and nothing else. Images that have a tag, even if no container uses them, are kept; remove those one by one.

### Pipeline images

Images built by the CI/CD pipelines are named `panel/ci-...`. They are ordinary images: nothing removes them automatically, they accumulate, and they can be removed here once no container uses them. If you build often, check [[Images]] from time to time. See [CI/CD pipelines](/docs/pipelines).

### Pulling images

The panel pulls images by itself when something needs one: when you deploy an application from an image, create a database, or turn on Adminer. The Images page has no "pull" button. To pull from a private registry, add the login under Container Registries ([Container registries](/docs/registries)) and use the image in an application.

## Review and remove volumes

A volume is where a container keeps data that must survive the container itself: a database's tables, an application's uploads, the panel's certificates. Open [[Volumes]].

| Column | Meaning |
| --- | --- |
| Volume | The volume's name. |
| Belongs to | Whose it is, with the owner where known (for example "Database · shop"). See the table below. |
| Size | How much space it uses, as measured by Docker. A dash means Docker has not measured it. |
| Used by | The containers that mount it, or "no container". |
| Actions | [[Browse files]] (where available) and a trash button. |

Volumes are sorted into kinds by their names:

| Kind shown | Which volumes | Can be removed here? | Browse files |
| --- | --- | --- | --- |
| Panel | The panel's own (`cpanel_...`), the backups volumes `panel-backups` and `panel-local-backups` | No | No |
| Database | `panel-db-<name>`, a database's data | No (delete the database instead) | Yes, read only |
| Mail | `panel-mail-...` and `panel-webmail-...` | No | No |
| Pipelines | `panel-ci-...` and `panel-cache-...` | No | No |
| Application | Volumes of a compose application (the Docker Compose project is named `panel-<app>`) | No (delete the application and choose to delete its volumes) | Yes, read and write |
| Other | Anything else on the server, for example from other projects | Yes, when no container mounts it | No |

[[Browse files]] opens the [File manager](/docs/terminal-files-processes#use-the-file-manager) on that volume.

To remove a volume of kind Other:

1. Check that "Used by" says "no container". The trash button is greyed out otherwise ("used by a container"), and for every other kind ("belongs to the panel or one of its features; remove it there").
2. Choose the trash button. A dialog asks: "All data in it is deleted for good and cannot be recovered. Type the volume name to confirm."
3. Type the exact name. [[Delete volume]] stays disabled until the name matches.
4. Choose [[Delete volume]]. The message "Volume removed" appears.

> **Warning** Removing a volume deletes its data permanently and the panel keeps no copy. If you are not sure the data is dead, copy it somewhere first. A volume that no container uses may still be wanted: a stopped project's data also shows "no container".

A volume left behind by something you deleted in the panel (for example a database deleted with its data kept) stays in the protected kinds. The panel will not remove it from this page. If you really want it gone, remove it from the server's command line with `docker volume rm <name>`.

## Review and remove networks

A Docker network is a private virtual network that lets some containers talk to each other. Open [[Networks]]. Each row shows the network's name, its driver (usually `bridge`), and the containers connected to it, or "none". Protected networks show the reason under the name.

Protected networks, which cannot be removed:

- Docker's built-in networks: `bridge`, `host` and `none`.
- Networks whose name starts with `panel-` (for example the per-database networks `panel-db-<name>`, the tools network and the panel's other networks) or `cpanel_`.
- Networks that belong to a Docker Compose project whose name starts with `panel-` (applications) or is `cpanel` (the panel's own stack).

Any other network can be removed once no container is connected to it:

1. Check "Containers" says "none". The trash button is greyed out when containers are connected ("containers are connected") or when the network is protected ("used by the panel or built in").
2. Choose the trash button and confirm [[Remove network]]. The dialog says "No container is connected to it."
3. The message "Network removed" appears.

Removing a network does not touch any data. A network is only a connection; you can recreate it. Panel-created networks are removed by the feature that created them: a database's network disappears when you delete the database with its data.

## Free up disk space safely

Work from the safest steps to the riskiest, and stop when you have enough space.

1. **Remove untagged images.** Choose [[Remove untagged images]] on [[Images]]. Nothing that is running depends on these.
2. **Remove old tagged images nobody uses.** On [[Images]], look for rows with "no container", especially old versions of an application image and old `panel/ci-...` pipeline images. Check the date in "Created" and remove the ones you are sure you no longer need. Anything you remove that is needed later is downloaded or rebuilt on demand.
3. **Delete applications and databases you no longer use**, from their own pages. That removes their containers and, where the page offers the choice, their data volumes.
4. **Check volumes of kind Other** on [[Volumes]] for large ones with "no container". Delete only after you are certain, since this cannot be undone.
5. **Clear old backups** under [Backups and restore](/docs/backups) according to your retention settings, and delete database backups you do not need on each database's [[Backups]] tab.

Also useful: the [[Size]] column of [[Volumes]] shows where the large data is. It does not include logs kept by Docker for each container or the build cache; the panel has no button for those, so look at the server (`docker system df`) if the disk is still full after the steps above.

The panel never removes anything on a timer on these pages. Nothing is deleted unless a person chooses it.

## What happens behind the scenes

- The browser asks the panel's API, and the API asks the host agent, which talks to the Docker engine over its local socket. The agent is the only part with that access; the API never talks to Docker directly.
- The lists are read fresh from Docker each time. Containers and their "used by" information come from Docker's own list of containers, including stopped ones.
- Before removing anything, the agent checks again that the item is unused and not protected. Image IDs, volume names and network IDs are checked against fixed patterns before they reach Docker.
- Every removal is written to the audit log with who did it and what: `docker.image.removed`, `docker.images.pruned` (with the number removed and the space freed), `docker.volume.removed` and `docker.network.removed`.

## Limits and good to know

- Only three container actions exist: start, stop, restart. There is no "remove container", "pause", "exec" or "recreate" here.
- Container logs: 200 lines in the side panel; the API accepts 0 to 5000.
- You cannot pull, tag, build or push images on the Images page, and you cannot create volumes or networks.
- Image removal is done by image ID without forcing. Docker may refuse for reasons the panel does not predict, for example an image that has several names; the message from Docker is shown.
- The lists have no search except the container filter. Use your browser's find on the page for the others.

## Troubleshooting

| Symptom | Cause | What to do |
| --- | --- | --- |
| "The host agent is unreachable, so containers cannot be listed." | The agent container is stopped or cannot reach Docker. | On the server, run `docker ps` and start the agent container; see [Troubleshooting](/docs/troubleshooting). |
| The trash button is greyed out | The item is in use or protected. Hover over it for the reason. | Stop or remove what uses it first, or remove it from the feature that owns it. |
| "container `<name>` uses this image" | A container, even a stopped one, was created from the image. | Delete the application or container that uses it, then remove the image. |
| "this volume belongs to the panel" | The volume is a panel, database, mail, pipeline or application volume. | Delete the owning application or database; the panel will not remove it here. |
| "container `<name>` mounts this volume" | A container still mounts the volume. | Remove that container's owner first. |
| "this network is built in or used by the panel" | The network is `bridge`, `host`, `none` or starts with `panel-` or `cpanel_`. | Leave it. Remove the feature that uses it instead. |
| "containers are connected to this network" | A container is attached. | Stop or delete the container, then try again. |
| "Invalid image id", "Invalid volume name" or "Invalid network id" | The request does not look like a real Docker ID or name. | Use the buttons on the page. |
| You stopped a container and the panel no longer answers | You stopped one of the panel's own services. | Start it again from the server: `docker start <name>`. |
| The terminal button is missing | You lack `terminal:use`, the container is not running, or it is not an application or database. | See [Terminal, file manager and processes](/docs/terminal-files-processes). |

## Related pages

- [Databases](/docs/databases): the containers, volumes and networks named `db-...` and `panel-db-...`.
- [Terminal, file manager and processes](/docs/terminal-files-processes): open a shell, browse volumes, see processes and published ports.
- [Applications](/docs/applications): deploy and delete applications and their volumes.
- [Backups and restore](/docs/backups): protect data before you delete anything.
- [Users, roles and permissions](/docs/users-permissions): who has `docker:view` and `docker:manage`.
