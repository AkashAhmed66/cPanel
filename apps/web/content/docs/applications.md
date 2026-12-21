An application is something you want to keep running on the server: a website, an API, a worker, or a whole stack of services. You create it once, tell the panel where its code or image comes from, and then **deploy** it. Each deployment builds or pulls what is needed, starts a container, waits until it stays healthy and only then retires the previous version. Every deployment is kept with its log, so you can see what happened and go back to an earlier one.

There are four ways to say where an application comes from:

| Method | Use it when | What the panel does |
| --- | --- | --- |
| [[Docker image]] | A ready-made image exists (for example `nginx:1.27`, or an image in a private registry). | Pulls the image and runs it. |
| [[Upload project]] | You have the source on your computer as a `.zip`, `.tar` or `.tar.gz`. | Unpacks the archive, builds an image from its Dockerfile (or from a detected project type) and runs it. |
| [[Git repository]] | The source is in a Git repository reachable over HTTPS. | Clones the branch, builds an image and runs it. See [Git repositories and deployment history](/docs/git-and-deployments). |
| [[Docker Compose]] | You need several services together (a web app and its database, for example). | Checks your compose file against a safety policy and starts it as one stack. |

This page covers creating an application, everything on the application page, and removing it. To put a domain name and HTTPS in front of an application, see [Domains](/docs/domains).

## Before you start

- Seeing applications needs `apps:view`. Creating, editing, changing variables and deleting needs `apps:manage`. Deploying, redeploying, rolling back, starting, stopping and restarting needs `apps:deploy`. The **Developer**, **Administrator** and **Super admin** roles have all three; the **Viewer** role has `apps:view` only. See [Users, roles and permissions](/docs/users-permissions).
- The host agent must be running. The panel cannot start anything without it.
- For an image in a private registry, add the registry login first under [[Container Registries]] ([Container registries](/docs/registries)); that page needs `settings:manage`, which the **Developer** role does not have. The panel then signs in automatically when the image's server matches.
- For a Git application that is private, have an access token ready.
- Docker image and compose applications are only pulled at deploy time, so the server needs internet access to the registry.

The sidebar entry [[Applications]] lists every application with its status, where it comes from and the number of the live deployment.

## Create an application

1. Open [[Applications]] in the sidebar and choose [[New application]]. (The button only appears if you have `apps:manage`.)
2. Under **Deployment method** choose one of the four cards: [[Docker image]], [[Upload project]], [[Git repository]] or [[Docker Compose]].
3. Type a [[Name]]. It can be up to 60 characters. The panel derives a short identifier (a "slug") from it: lowercase letters and digits with dashes, at most 40 characters. The slug names the container and the compose project, so two applications cannot have names that produce the same slug. If they would, you get "An application with a similar name already exists". A name with no letters or digits is refused with "Name must contain letters or digits".
4. Fill in the fields for the method you chose (see the sections below).
5. Leave [[Deploy immediately]] ticked to start the first deployment as soon as the application is created, or clear it to create the application without deploying.
6. Choose [[Create & deploy]] (or [[Create]] if you cleared the tick). The panel opens the application page on its [[Overview]] tab. With deployment on, the latest deployment's build log is shown there as it is written, and the same log is under [[Deployments]].

If the application is created but the first deployment cannot be started (for example the upload was rejected), the application still exists. Open it and deploy again.

Every application belongs to a project. The panel puts new applications into a project called `Default`, which it creates on first use. A project is only a label; there is no screen for it.

### Deploy a Docker image

Type the image in [[Image]], for example `nginx:1.27` or `registry.example.com/team/api:2.4`. The reference may contain letters, digits and `_ . : / @ -`, up to 255 characters, and must start with a letter or digit. Pinning a version tag is better than `latest`: [rollback](#roll-back-to-an-earlier-deployment) restarts the image reference that was used, not a frozen copy of the bytes.

Each deployment pulls the image again. The deployment log shows `Pulling <image>` and, when a registry login was used, `(signed in to <server>)`.

### Deploy an uploaded project

Choose a file under [[Project archive]]. Accepted formats are `.zip`, `.tar` and `.tar.gz` (also `.tgz`). The panel checks the content, not the file name.

1. Choose the file. The wizard refuses to continue with "Choose a .zip, .tar or .tar.gz file to upload." if deployment is on and no file is chosen.
2. Optionally set [[Dockerfile path]] and [[Root directory]] (see the field table below).
3. Choose [[Create & deploy]]. The archive is sent to the server and built.

Each new version is uploaded again. On the application page the deploy button for an upload application is [[Upload & deploy]]; it opens a file chooser and starts the deployment as soon as you pick a file. The panel does not keep your archive after the build, so a plain redeploy is not possible: an upload application always needs a file.

Limits:

- The upload is at most **256 MB**. A larger file is refused with "Upload exceeds 256 MB".
- A file that is not a zip, tar or gzip archive is refused with "Upload a .zip, .tar or .tar.gz file".
- After unpacking, the archive may hold at most 1 GiB and 50,000 files. Symbolic links, hard links, device files, absolute paths and paths containing `..` are rejected, and so is an empty archive.
- If the archive consists of one top-level folder (which is how many archive tools pack a project), the panel builds from inside that folder. Setting [[Root directory]] overrides this.

How the build chooses what to do (your own Dockerfile, or a generated one for Node, Python, Go, PHP and static sites) is explained in [Git repositories and deployment history](/docs/git-and-deployments#how-a-project-is-built-when-there-is-no-dockerfile). It is the same for uploads and Git.

### Deploy from a Git repository

Fill in [[Repository URL]] (HTTPS only, for example `https://github.com/owner/repo.git`), optionally a [[Branch]] and, for a private repository, an [[Access token]]. Without a branch the repository's default branch is used. The details, including how tokens are stored and how to read the result, are in [Git repositories and deployment history](/docs/git-and-deployments).

### Deploy a compose file

1. Choose [[Docker Compose]]. The [[Compose file]] box is filled with a small example (an `nginx` web service with a named volume). Replace it with your own.
2. If your file uses variables such as `${DB_PASSWORD}`, list them in [[Variables]], one `KEY=value` per line. Blank lines and lines starting with `#` are ignored. Values are stored encrypted.
3. Choose [[Validate]]. The panel resolves the file with your variables and checks it against the safety policy. On success it shows `Valid:` and the service names. On failure the box above the buttons lists the problems, such as `Compose file rejected: service "db": bind mounts of host paths are not allowed (use a named volume)`.
4. Choose [[Create & deploy]].

The wizard does not show the port and limit fields for compose applications, because ports and limits are set per service in the file. You can name the service domains should reach later, in [Settings](#settings).

#### What the compose policy forbids

The panel runs compose files for you, so it refuses anything that could reach the host or other applications. The file must pass all of these rules:

| Rule | Message (shape) |
| --- | --- |
| At least one service, at most 20 | `the compose file defines no services`, `too many services (max 20)` |
| Every service has an `image`. Build contexts are not supported; use prebuilt images | `build contexts are not supported for compose deployments yet; use prebuilt images`, `service "x" has no image` |
| No bind mounts of host paths; use named volumes (or `tmpfs`) | `service "x": bind mounts of host paths are not allowed (use a named volume)` |
| Every named volume a service uses must be declared under top-level `volumes` | `volume "data" is not declared under top-level volumes` |
| No external volumes or networks, no renamed volumes or networks, no volume `driver_opts`, only the `local` volume driver | `volume "x" is external; only project-scoped volumes are allowed` |
| Published host ports must be single ports of 1024 or higher | `host port 80 is below 1024`, `port range "8000-8010" is not supported; publish single ports` |
| No `privileged`, `cap_add`, `devices`, `device_cgroup_rules`, `security_opt`, `sysctls`, `userns_mode`, `runtime` | `privileged containers are not allowed` and similar |
| No `pid`, `ipc`, `uts`, `cgroup`, `cgroup_parent` sharing, and no `network_mode` (services join the project network) | `network_mode is not allowed; services join the project network` |
| No `container_name`, `volumes_from`, `external_links`, `extends` | `container_name is not allowed; names are generated per project` |
| No `secrets` or `configs` (top level or per service); use environment variables | `secrets are not supported; use environment variables` |

Only the first eight problems are shown at a time. The compose text itself is limited to 256 KB. A compose file may be saved with `${VARIABLE}` references that have no value yet; the check uses whatever you supplied.

Every service is labelled by the panel so it can find the stack again. The stack's project name is `panel-<slug>`.

## The application page

Click an application in [[Applications]] to open it. The header shows the name, a status badge and where it comes from. The status is one of:

| Status | Meaning |
| --- | --- |
| created | The application exists and has never been deployed. |
| deploying | A deployment is in progress. Most buttons are disabled until it ends. |
| running | The live deployment's container (or stack) is running. |
| stopped | You stopped it. The live deployment still exists. |
| failed | The first deployment failed, so nothing is running. |

An application whose *later* deployment fails keeps its previous status (normally `running`): a failed deployment never replaces a working version.

The buttons in the header depend on your permissions and on the state:

| Button | Shown when | What it does |
| --- | --- | --- |
| [[Open]] | The live deployment has a published host port | Opens `http://<panel host>:<host port>` in a new tab. This is the direct address, not a domain; for names and HTTPS see [Domains](/docs/domains). |
| [[Deploy]] / [[Redeploy]] | `apps:deploy`; not for upload applications | Starts a new deployment from the current settings. It reads [[Redeploy]] while the application has a live deployment and [[Deploy]] otherwise (before the first successful deployment). |
| [[Upload & deploy]] | `apps:deploy`; upload applications only | Asks for an archive and deploys it. |
| [[Restart]] and [[Stop]] | `apps:deploy`; there is a live deployment and the app is not stopped | Restarts or stops the running container or stack. |
| [[Start]] | `apps:deploy`; the app is stopped | Starts it again. |
| [[Delete]] | `apps:manage` | Removes the application (see [Delete an application](#delete-an-application)). |

All of these are disabled while a deployment is in progress. The page refreshes by itself: every 1.5 seconds while something is happening, every 5 seconds otherwise.

The page has five tabs.

### Overview

[[Overview]] shows two cards and the latest deployment.

- **Runtime** ([[Runtime]]): the status, the number of the live deployment, the address (the clickable `http://host:port`), and the container name. For compose applications the last row is called **Stack** and shows the project name.
- **Configuration** ([[Configuration]], single-container applications): container port (or "auto-detect"), host port (or "random"), memory (or "unlimited"), CPU (or "unlimited"), restart policy and, for Git applications, the branch.
- **Services** ([[Services]], compose applications): one row per service with a coloured dot, its state (`running`, `exited`, and so on), its health if it has a health check, and its published ports as `public→private`. A green dot is running, grey is a service that finished with exit code 0, red is anything else. Before the first deployment it reads "Deploy the stack to see its services."
- **Latest deployment**: the number, its status and its build log, streamed while it runs. A failure reason is shown above the log in red.

### Deployments

[[Deployments]] lists the application's deployments, newest first, on the left. Each row shows the number (`#7`), the word `rollback` if it was a rollback, a status badge, what was deployed (the first eight characters of the Git commit and its subject, or the image) and when. Click one to read its log on the right. The log is capped at 1,000,000 characters.

A deployment has one of these statuses:

| Status | Meaning |
| --- | --- |
| queued | Waiting for a free slot (the panel runs two deployments at a time across all applications). |
| building | Pulling or building. |
| starting | The container is starting and being checked. |
| live | It is the running version. |
| superseded | It was live, and a newer deployment has replaced it. Shown as "Replaced" in the history page. |
| failed | It did not work. The reason is in the red banner and at the end of the log. |

A deployment counts as healthy when its container has stayed running for four seconds with no restarts (and, if the image defines a health check, reports healthy). The panel checks once a second for up to 30 seconds. If the container exits, keeps restarting or fails its health check, the deployment fails with a message such as "The container exited right after starting", "The container keeps crashing and restarting" or "The container did not become healthy in time", and the last 40 lines of the container's output are added to the log.

Only one deployment per application can run at a time: starting another gives "A deployment is already in progress for this application".

The history across all applications, with filters, is on the [[Deployment History]] page, described in [Git repositories and deployment history](/docs/git-and-deployments#the-deployment-history-page).

### Logs

[[Logs]] shows the output of the **running** container, the last 300 lines, refreshed every three seconds while the application is running. For a compose application a [[Service]] drop-down lets you pick one service or **All services**. Before the first deployment the tab reads "No running deployment". These are the application's own logs; the build log of a deployment is under [[Deployments]].

### Environment

[[Environment]] holds the variables the application is started with. Everything here is stored encrypted and takes effect at the **next deployment**; saving a variable does not change a running container. Use [[Redeploy]] to apply it.

1. Open the [[Environment]] tab.
2. Type the variable's [[Name]] (for example `DATABASE_URL`) and its [[Value]].
3. Leave [[Secret]] ticked to hide the value from now on, or clear it for a plain setting you want to be able to read back.
4. Choose [[Save]]. A toast says "Saved. Redeploy to apply."

To change a variable, save it again under the same name. To remove one, use the bin button on its row. Secret values are shown as dots and are never returned by the panel again, so keep your own copy.

| Rule | Value |
| --- | --- |
| Name | Letters, digits and underscores, not starting with a digit, up to 128 characters. Otherwise: "Variable names may contain letters, digits and underscores and must not start with a digit" |
| Value | Up to 8,192 characters ("Value is too long") |
| Secret flag | Ticked by default. Secret values are hidden from everyone; non-secret values are visible to anyone who can view the application |

Notes:

- If the application has a container port and you do not set `PORT` yourself, the panel sets `PORT` to the container port.
- In a compose application the variables are not passed to every container; they are available to the compose file as `${NAME}`. Put them in the file under `environment:` where a service should receive them.
- Each deployment keeps a snapshot of the variables it started with, so a [rollback](#roll-back-to-an-earlier-deployment) restores the old values too. The list of variable *names* used by a deployment is stored with it.
- Variables you entered in the compose wizard under [[Variables]] are stored as secrets.

### Settings

[[Settings]] changes how the next deployment is made. Everyone with `apps:view` sees the values; only `apps:manage` can edit them. After saving, a toast says "Settings saved. Redeploy to apply."

| Field | Applies to | What it does | Default | Allowed |
| --- | --- | --- | --- | --- |
| [[Image]] | Docker image | The image to pull. | what you entered | Valid image reference |
| [[Branch]] | Git | The branch to clone. | repository default | Starts with a letter or digit, then letters, digits and `. _ / -`, up to 100 characters (checked when the build starts); `..` is refused |
| [[Access token]] | Git | Replaces the stored token. The label says "(set; enter a new one to replace)" when one exists. Leaving the box empty keeps the old token. | none | Up to 500 characters |
| [[Service to expose]] | Compose | The compose service that domains and the direct address should reach. | none | Service name |
| [[Its container port]] | Compose | The port that service listens on inside its container. | none | 1 to 65535 |
| [[Container port]] | Image, upload, Git | The port your program listens on inside the container. Leave empty to auto-detect for builds. | auto-detect | 1 to 65535 |
| [[Fixed host port]] | Image, upload, Git | A port on the server that always maps to the application. Empty means "random". | random | 1024 to 65535; no two applications may share one ("Host port N is already used by another application") |
| [[Memory limit, MB]] | Image, upload, Git | Hard memory cap. Empty means unlimited. | unlimited | 16 to 262,144 |
| [[CPU limit]] | Image, upload, Git | Number of CPUs the container may use (1 means one core, 0.5 half a core). | unlimited | 0.1 to 256 |
| [[Restart policy]] | Image, upload, Git | What Docker does when the container stops. | `unless-stopped` | `unless-stopped`, `always`, `on-failure`, `no` |

The restart policies mean: `unless-stopped` restarts the container after a crash or a server reboot, but not if you stopped it; `always` restarts it whatever happened; `on-failure` restarts only after a non-zero exit; `no` never restarts it. For compose applications the policy is set per service in the file.

Changing the container port or the exposed service also updates NGINX for any domain that points to this application, so the website follows immediately without a redeploy.

The panel decides the host port and the container port this way: if the container port is empty, a build detects it (from the Dockerfile's `EXPOSE` line, or from the project type) and remembers it for later deployments; a prebuilt image with no port set publishes nothing and the application has no direct address. An application with a domain is reached through NGINX by the container port, not by the host port.

Compose applications also show a **Compose file** editor under the settings card (visible to people with `apps:manage`). Edit the text, choose [[Validate]] to check it, then [[Save compose file]]. The toast says "Compose file saved. Redeploy to apply." Saving applies the same policy as at creation.

The application's name, its source type, its repository address, its Dockerfile path and its root directory cannot be changed from the screen. To change those, create a new application.

## Start, stop and restart

[[Stop]] stops the running container (or every service of the stack) and sets the status to `stopped`. [[Start]] starts it again. [[Restart]] stops and starts it. The data is kept; only the process restarts. These act on the live deployment's container and do not build anything. If there is no live deployment you get "This application has no running deployment yet"; during a deployment you get "A deployment is in progress".

Restart does not read changed variables or settings. To apply those, redeploy.

## Redeploy

[[Redeploy]] starts a new deployment with the current settings, variables and compose file. For image and compose applications it pulls the images again. For a Git application it fetches the newest commit of the branch. Single-container applications are replaced like this:

1. A new container named `app-<slug>-<number>` is built and started next to the old one.
2. The panel waits until it is healthy.
3. The old container is removed and its deployment becomes `superseded`.

Because the new version is running before the old one is removed, a redeploy normally has no downtime. The exception is an application with a [[Fixed host port]]: only one container can hold that port, so the old version is stopped first, and if the new one fails the old one is started again ("Restored the previous version").

If the new version does not become healthy, it is removed, the old version keeps running and the deployment is marked `failed`. If it was the very first deployment, the application status becomes `failed`.

A compose stack is updated in place, not side by side. If the update fails, the panel redeploys the previous version of the stack ("Restoring the previous version"). If the very first deployment fails, the stack is removed, including any volumes it created.

## Roll back to an earlier deployment

Rolling back starts an earlier version again, with the image and the variables it had, without building anything.

1. Open the application and choose the [[Deployments]] tab.
2. Click the deployment you want to return to. Only deployments that were live once and have since been replaced (status `superseded`) offer a button.
3. Choose [[Roll back to this]].
4. A new deployment appears, numbered as the next one and marked `rollback`. When it is live, the one it replaced becomes `superseded`.

Good to know:

- A rollback uses the image reference stored with that deployment. For Git and upload applications this is an image the panel built and still has on the server (`panel/<slug>:<number>`). For an image application it is the original reference, so a moving tag such as `latest` may now point to something newer.
- The variables it starts with are the ones that deployment used, not your current ones. Your current variables stay saved for the next normal deployment.
- For compose applications the old compose file and old variables are used, and images are not pulled again.
- A failed deployment cannot be a rollback target ("Only a previously successful deployment can be rolled back to"), and neither can the one already live ("That deployment is already live").
- A rollback of a Git deployment is recorded with the commit that deployment built, so history shows which code came back. See [Git repositories and deployment history](/docs/git-and-deployments#roll-back-a-git-deployment).

## Delete an application

1. Open the application and choose [[Delete]] (`apps:manage`; disabled during a deployment).
2. In the dialog titled "Delete" followed by the application name and a question mark, read the warning: it removes the application, its deployment history and its containers, and cannot be undone.
3. For a compose application, decide on [[Also delete the stack]]'s data volumes. Leave it unticked to keep the data; tick it to delete the volumes too ("Databases and uploaded files will be lost").
4. Choose [[Delete application]].

What happens:

- Containers (or the compose stack) are removed.
- Any domain pointed at the application is detached and NGINX is updated.
- Links between the application and managed databases are removed. The databases themselves are not touched ([Databases](/docs/databases)).
- Deployment history and variables are deleted.
- Built images stay on the server; see [Containers, images, volumes and networks](/docs/containers) if you want to remove them.
- A single-container application has no panel-created volumes, so there is nothing to wipe. Compose volumes are kept unless you tick the box.

The deletion is recorded in the [[Audit log]].

## What happens behind the scenes

- The panel stores each application and its deployments in its own database. Environment variables, the compose file and the Git token are stored encrypted with the installation's `MASTER_KEY`. The Git token is never returned by the panel, and neither are secret variable values. The compose file is returned only to people with `apps:manage`, so that the editor under [[Settings]] can show it.
- The host agent does the Docker work: it pulls images, builds them from a prepared directory, starts containers and removes them. The panel itself never talks to Docker.
- Single-container applications run in a container called `app-<slug>-<number>` on a shared Docker network used by NGINX. A stable network name per application means NGINX keeps reaching it as new versions replace old ones. If the application is linked to managed databases, the container also joins those databases' private networks.
- Every container carries labels with the application and deployment it belongs to.
- Deployments run in the background; at most two run at the same time, others wait as `queued`. If the panel restarts while a deployment is running, that deployment is marked `failed` with "Interrupted by a panel restart".
- Every create, change, deploy, rollback, start, stop and delete is written to the audit log. Secrets and tokens are not.

## Limits and good to know

| Item | Limit |
| --- | --- |
| Name | 1 to 60 characters |
| Upload | 256 MB; 1 GiB and 50,000 files after unpacking |
| Compose file | 256 KB; at most 20 services |
| Environment variable value | 8,192 characters |
| Memory limit | 16 to 262,144 MB |
| CPU limit | 0.1 to 256 |
| Fixed host port | 1024 to 65535, unique per application |
| Runtime log view | last 300 lines in the screen (the API allows 0 to 5,000) |
| Deployment log | 1,000,000 characters per deployment |
| Concurrent deployments | 2 across the panel; one per application |
| Concurrent builds | 2 on the host agent ("too many concurrent builds; try again shortly") |
| Git access | HTTPS only; no credentials in the URL; not `localhost`, `.local`, `.internal` or private addresses |

- Deploying a Git or upload application builds an image on the server, which uses disk space. Old images are not removed automatically.
- The panel does not run health probes against your application over HTTP. "Healthy" means the container stayed up and, if defined, reported healthy.
- An application with a `build:` section in its compose file is refused; build the image elsewhere (for example in a [pipeline](/docs/pipelines)) and use `image:`.

## Troubleshooting

| What you see | Likely cause | What to do |
| --- | --- | --- |
| "An application with a similar name already exists" | The slug of the name is taken. | Choose a different name. |
| "Host port 8080 is already used by another application" | Another application has that fixed host port. | Pick another port or clear the field. |
| "Git URL must be https:// without credentials (use the access token field)" | The URL starts with `http://`, `git@` or contains `user:password@`. | Use `https://host/owner/repo.git` and the [[Access token]] field. |
| "Compose file rejected: ..." | The policy forbids something in the file. | Read the listed problems against [the policy table](#what-the-compose-policy-forbids). |
| "Upload exceeds 256 MB" | The archive is too large. | Remove `node_modules`, build output and other large folders before archiving. |
| Build ends with "could not detect a framework: add a Dockerfile, or a package.json, ..." | There is no Dockerfile and no recognisable project. | Add a Dockerfile or set the correct [[Root directory]]. |
| "The container exited right after starting" | The program crashed. The log shows the last 40 lines of its output. | Fix the error, usually a missing variable. Add it under [[Environment]] and redeploy. |
| "The container did not become healthy in time" or "The container health check is failing" | The health check reported unhealthy, or the container was still not stable after 30 seconds. | Check the health check command and the application's startup time. |
| Deployed fine but [[Open]] does nothing or is missing | The container port is unknown, so nothing is published. | Set [[Container port]] in [[Settings]] and redeploy. |
| Changed a variable but the application did not notice | Variables apply at the next deployment. | Choose [[Redeploy]]. |
| [[Start]], [[Stop]] or [[Restart]] returns "This application has no running deployment yet" | No deployment has reached `live`. | Deploy first. |
| "A deployment is already in progress for this application" | A deployment is still running. | Wait for it to finish, or read its log. |
| "too many concurrent builds; try again shortly" | Two builds are already running on the host. | Try again in a minute. |

## Related pages

- [Git repositories and deployment history](/docs/git-and-deployments): Git builds, private repositories, commits and the history page.
- [CI/CD pipelines](/docs/pipelines): build and deploy automatically on every push.
- [Domains](/docs/domains): put a name and HTTPS in front of an application.
- [Databases](/docs/databases): create a database and link it to an application.
- [Container registries](/docs/registries): sign in to private registries for image applications.
- [Backups and restore](/docs/backups): protect application data.
