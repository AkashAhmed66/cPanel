Git is the most common source for an application: you keep the code in a repository, and the panel clones it, builds an image on the server and runs it. This page explains how to set that up for public and private repositories, how the panel decides how to build a project that has no Dockerfile, and how to see which commit is running. It also covers the two overview pages in the sidebar: [[Git Repositories]], which shows every application built from Git with its live commit, and [[Deployment History]], which lists every deployment of every application.

The rest of the application (settings, variables, start and stop, deleting) works the same for all sources and is described in [Applications](/docs/applications). Automatic builds on every push are the job of [CI/CD pipelines](/docs/pipelines); a Git application on its own is built when you press a button.

## Before you start

- You need `apps:manage` to create a Git application and to change its branch or token, and `apps:deploy` to deploy it. The **Developer**, **Administrator** and **Super admin** roles have both. `apps:view` (also held by **Viewer**) is enough to see both overview pages, the logs and the commits.
- The repository must be reachable over **HTTPS** from the server. SSH addresses (`git@github.com:owner/repo.git`) are not supported.
- The address must not contain a user name or password, and its host must be public: `localhost`, names ending in `.local` or `.internal`, and private or loopback IP addresses are refused.
- For a private repository you need an access token with permission to read the repository (on GitHub, a personal access token or a fine-grained token with read access to the repository's contents).
- The host agent needs `git` and Docker. A normal installation has both.

## Deploy an application from Git

1. Open [[Applications]] in the sidebar and choose [[New application]]. (From the Git Repositories page you can use the [[New application]] button too.)
2. Choose the [[Git repository]] card.
3. Type a [[Name]].
4. Type the [[Repository URL]], for example `https://github.com/owner/repo.git`.
5. Optionally type a [[Branch]]. Leave it empty to use the repository's default branch.
6. For a private repository, type the [[Access token]]. The box is a password field and the value is stored encrypted.
7. Optionally set [[Dockerfile path]], [[Root directory]], [[Container port]], [[Fixed host port]], [[Memory limit, MB]] and [[CPU limit]] (see the table below).
8. Leave [[Deploy immediately]] ticked and choose [[Create & deploy]].

The application page opens on its [[Overview]] tab, where the latest deployment's log scrolls as the build runs (the same log is under [[Deployments]]). The log starts like this:

```text
Deployment #1 started
Building from https://github.com/owner/repo.git (main)
Cloning repository…
Building commit 3f9a1c7e Fix the checkout total
Using the project's Dockerfile
```

After the build, the container is started and checked; when it is healthy the log ends with `Deployment #1 is live on port 49153`.

### The Git fields

| Field | What it does | Default | Allowed |
| --- | --- | --- | --- |
| [[Repository URL]] | The repository to clone. Stored without credentials. | required | `https://` only; at most 300 characters; no `user:password@` |
| [[Branch]] | The branch to build. | the repository's default branch | Starts with a letter or digit; letters, digits and `. _ / -`; at most 100 characters; no `..` |
| [[Access token]] | Lets the panel read a private repository. | none | At most 500 characters |
| [[Dockerfile path]] | A Dockerfile other than `Dockerfile`, relative to the root directory, for example `docker/Dockerfile.prod`. | `Dockerfile` | At most 200 characters |
| [[Root directory]] | A sub-folder to build from, for example `apps/web` in a repository that holds several projects. Both the Dockerfile and the detection look inside it. | the repository root | A folder that exists in the repository; at most 200 characters |
| [[Container port]] | The port your program listens on inside the container. | detected | 1 to 65535 |
| [[Fixed host port]] | A port on the server that always reaches the application. | random | 1024 to 65535 |

The branch, the token and the other settings can be changed later under [[Settings]] on the application page (branch and token only; the address, Dockerfile and folder cannot be edited), and apply from the next deployment.

### Public and private repositories

A **public** repository needs nothing more than the address.

For a **private** repository, enter the token in [[Access token]]. The panel keeps it encrypted, never shows it again, and the [[Git Repositories]] page marks the application with a small key icon and the word "token". To replace it, open [[Settings]], type the new token into [[Access token]] and save; leaving the box empty keeps the existing one.

How the token is used: when the host agent clones, it sends the token as HTTP Basic credentials with the user name `x-access-token` in a request header. The token is passed through the agent's environment, not on a command line, so it does not appear in process lists or in the deployment log. Hosts that accept a token as the Basic password (GitHub does) work; a host that wants a different user name for tokens may refuse it, in which case the log shows "git clone failed (check the URL, branch and access token)".

> **Warning** The token is stored so it can be used for every later deployment, and anyone with `apps:deploy` can start a build that uses it. Create a token that can only read this one repository.

### Pushing to Git does not deploy by itself

A Git application is built when someone chooses [[Deploy]], [[Redeploy]] or [[Deploy now]]. A push to the repository does not start anything. To build and deploy on every push, with tests in between, create a [pipeline](/docs/pipelines).

## How a project is built when there is no Dockerfile

Uploads and Git repositories are built the same way. The host agent takes the code (after applying [[Root directory]]), looks for a Dockerfile and, if there is none, tries to recognise the kind of project and writes a Dockerfile itself. The checks run in this order and the first match wins:

| Order | What the panel looks for | What it does | Port |
| --- | --- | --- | --- |
| 1 | The file named in [[Dockerfile path]] (default `Dockerfile`) | Uses your Dockerfile as it is. | The first `EXPOSE` line, if any |
| 2 | `docker-compose.yml`, `docker-compose.yaml` or `compose.yaml` | Stops with "compose projects are not supported by this deployment type yet". Create a compose application instead. | |
| 3 | `package.json` | **Node.** Needs a `start` script, otherwise stops with `package.json has no "start" script; add one or provide a Dockerfile`. Uses `node:22-alpine`, runs `npm ci` if `package-lock.json` exists and `npm install` if not, runs `npm run build` if a `build` script exists, sets `NODE_ENV=production` and `PORT=3000`, and starts with `npm start`. | 3000 |
| 4 | `requirements.txt` or `pyproject.toml` | **Python.** Uses `python:3.12-slim`, installs with `pip install -r requirements.txt` (or `pip install .` for a project without a requirements file), starts `python manage.py runserver 0.0.0.0:8000` if there is a `manage.py`, otherwise `python app.py`, or `python main.py` when only `main.py` exists. | 8000 |
| 5 | `go.mod` | **Go.** Builds with `golang:1.23-alpine` (`go build -o /app .` in the root of the project), copies the program into `alpine:3.20` and runs it. | 8080 |
| 6 | `composer.json` or `index.php` | **PHP.** Copies the project into `php:8.3-apache`. | 80 |
| 7 | `index.html` | **Static site.** Copies the files into `nginx:1.27-alpine`. | 80 |

If none of these match, the build fails with `could not detect a framework: add a Dockerfile, or a package.json, requirements.txt, go.mod, composer.json or index.html`. The generated Dockerfile is written into the build folder as `Dockerfile.panel-generated` and is never added to your repository.

The log tells you which route was taken: `Using the project's Dockerfile` or `Detected node project; generating a Dockerfile`, followed later by `Detected: node`.

**The port.** If you left [[Container port]] empty, the port from the table (or from the Dockerfile's `EXPOSE`) is used and remembered on the application: the log says `Using detected port 3000`, and [[Settings]] then shows it. If your Dockerfile has no `EXPOSE` line and you set no port, nothing is published and the application has no direct address; set the port under [[Settings]] and redeploy.

> **Note** If you enter a [[Dockerfile path]] that does not exist, the panel does not report that file as missing. It falls back to detection as if the field were empty, and you see either a generated build or the "could not detect a framework" message. Check the path and the [[Root directory]] first when that happens.

**What the build can reach.** The build runs on the server's Docker. A `FROM` line that names an image in a registry you added under [[Container Registries]] is pulled with that login ([Container registries](/docs/registries)). The build context is the project folder: symbolic links in it are skipped, and the `.git` folder is not present (the clone is shallow and the folder is removed), so a Dockerfile cannot read the history.

## What the panel does when it clones

1. Checks the address and branch again ("git URL must be a valid https:// URL", "invalid branch name").
2. Runs a shallow, single-branch clone with a depth of 1 into a temporary folder. It gives up after 5 minutes ("git clone timed out").
3. Reads the commit that was checked out: its full identifier and the first line of its message (cut to 200 characters, control characters removed).
4. Removes the `.git` folder and builds.

Only two builds run at the same time on the host; a third is refused for a moment with "too many concurrent builds; try again shortly". The temporary folder is deleted when the build ends, whatever the result.

## The Git Repositories page

[[Git Repositories]] (sidebar group Projects) lists every application whose source is Git, sorted by name, and refreshes every ten seconds. It answers "what code is running, and did my last attempt work?". It needs `apps:view`.

Each repository has a card:

- The application name (a link to the application) with a coloured status dot, and a key icon if a token is stored.
- The repository as `owner/repo` (a link to the repository), the branch (or "default branch") and, if set, the folder.
- [[Running now]]: the number of the live deployment, the first eight characters of the commit it built, and the commit's subject. If nothing is live it reads "nothing is live".
- [[Latest attempt]]: the number, the outcome (Queued, Building, Starting, Live, Replaced or Failed), the time, its commit and, for a failure, the error message. "never deployed" appears before the first deployment.
- [[Deploy now]] (with `apps:deploy`): starts a normal deployment of the newest commit of the branch. The toast says "Deployment started". The button is the same as [[Redeploy]] on the application page.
- [[History]]: opens [[Deployment History]] already filtered to this application.

The commit is a link when the repository is on `github.com`, `gitlab.com` or `bitbucket.org` and the address has the form `https://host/owner/repo`; it opens the commit page there. For any other host the commit is shown as text. A deployment that has no recorded commit shows "commit not recorded": that is the case for deployments made before the panel started recording commits.

> **Note** "Running now" shows the commit that was *built*, not the newest commit in the repository. If you pushed since, the card does not tell you; compare with the repository, or press [[Deploy now]].

For a failed first attempt, "Running now" says "nothing is live" while "Latest attempt" shows the failure and the commit that failed.

## The Deployment History page

[[Deployment History]] (sidebar group Deployments) lists **every deployment of every application**, newest first: image, upload, Git and compose applications, rollbacks and pipeline deployments. It refreshes every ten seconds. It needs `apps:view`.

### Filter and page through

Two drop-downs sit above the table.

- [[Application]]: **All** or one application.
- [[Status]]: **All**, or Queued, Building, Starting, Live, Replaced or Failed.

Filters can also arrive from other pages: [[History]] on the Git Repositories page opens it with the application already chosen.

The table loads 50 deployments at a time. Choose [[Load older deployments]] at the bottom to fetch the next 50. When nothing matches you see "Nothing matches these filters."

### The columns

| Column | What it shows |
| --- | --- |
| [[When]] | When the deployment was created, in your local time. |
| [[Application]] | The application's name (a link) and the deployment number, such as `#12`. |
| [[Result]] | A coloured dot and the status (Queued, Building, Starting, Live, Replaced, Failed). A failure's error message is shown below it. |
| [[Deployed]] | What was deployed: for a Git build the first eight characters of the commit and its subject; for other deployments the image reference. |
| [[How]] | Manual (someone pressed a deploy button), Rollback, or Pipeline (a pipeline's deploy step). |
| [[By]] | The email address of the person who started it. For a webhook or schedule run of a pipeline this is the person who created that pipeline. |
| [[Took]] | How long it took from creation to its end, such as `12 s` or `2 min 5 s`. Empty while it is running. |
| (last) | [[Log]]: opens the application's [[Deployments]] tab with that deployment selected, showing its full build log. |

## How a deployment moves through its statuses

```text
queued -> building -> starting -> live -> superseded
                  \-> failed
```

| Status | When it applies |
| --- | --- |
| **Queued** | The deployment was created and is waiting for a free slot. Two deployments run at a time across the panel. |
| **Building** | The panel is pulling the image, cloning and building, or (for compose) validating and pulling. The Git commit is recorded when the build ends, whether it worked or not. |
| **Starting** | The image is ready; the container is being started and watched. It must stay running for four seconds without restarting and, if the image has a health check, report healthy. This is checked once a second for up to 30 seconds. |
| **Live** | The deployment passed the check. It is now the application's current version. |
| **Replaced** (internally `superseded`) | It was live, and a newer deployment has taken over. It can be used as a rollback target. |
| **Failed** | The pull, build, start or check failed. The reason is stored with the deployment. A failed deployment never replaces a working one. |

While a deployment is `building` or `starting`, the application's status is `deploying`. A new deployment cannot be started for an application in that state.

When a deployment becomes live, the previous live deployment becomes **Replaced**. So at any moment an application has at most one **Live** deployment, and every earlier successful one is **Replaced**. There is no automatic clean-up: the history stays until you delete the application.

A deployment interrupted by a restart of the panel is marked **Failed** with "Interrupted by a panel restart".

## Which commit each deployment built

For a Git application every deployment records the commit it built, and the history shows it in the [[Deployed]] column and on the Git Repositories page.

- **Failed builds are recorded too.** The commit is stored as soon as the build step ends, whether the build worked or not, and before the container is started. A deployment that failed at "could not detect a framework", at a Dockerfile error or at the container check still says which commit it was a build of. A deployment that failed *during the clone* (wrong address, token or branch) has no commit.
- **Rollbacks keep the commit.** A rollback does not build anything; the new deployment is marked as a rollback and carries the commit of the deployment it returned to, so history reads "rollback to the code of `3f9a1c7e`".
- **Image, upload and compose deployments have no commit.** They show their image reference (or compose project) in the [[Deployed]] column. A deployment made by a pipeline's deploy step shows the commit the pipeline checked out and built, like a Git deployment does, because the pipeline passes it on; the pipeline's own run page shows it too ([CI/CD pipelines](/docs/pipelines#run-history-logs-retry-and-cancel)).

The commit is a 40-character identifier (64 for repositories that use SHA-256). The screens show the first eight characters.

## Roll back a Git deployment

Rolling back returns to the exact image built earlier; it does not clone or build again, so it is fast and does not depend on the repository being reachable.

1. Open [[Applications]], click the application and open the [[Deployments]] tab.
2. Click the deployment you want (its status must be Replaced).
3. Choose [[Roll back to this]].

A new deployment is created, marked `rollback`, with the commit of the one you chose. It starts the stored image with the settings and variables that deployment had. See [Applications](/docs/applications#roll-back-to-an-earlier-deployment) for the rules (what can and cannot be rolled back to).

To go *forward* to a fixed commit afterwards, push the fix to the branch and choose [[Deploy now]].

## What superseded means

A deployment is **superseded** (shown as **Replaced** on screen) when it was live and a later deployment became live in its place. It is not an error: the container for it has been removed, but its image and its log are kept, which is why it can be rolled back to. A deployment that failed, or one that never became live, is never superseded and cannot be rolled back to.

## What happens behind the scenes

- The panel creates a deployment record, then hands the work to the host agent. For Git the agent clones, builds and streams its output back; the panel stores that output as the deployment's log (up to 1,000,000 characters).
- The built image is tagged `panel/<slug>:<deployment number>` and stays on the server after the old container is removed. That is what makes rollbacks possible. Old images are not cleaned up automatically.
- The Git address is saved without credentials. The token is saved encrypted and is decrypted only to start a build.
- The commit, the subject and everything in the history are kept in the panel's database. The audit log records who started each deployment, but not tokens.

## Limits and good to know

| Item | Limit |
| --- | --- |
| Clone time | 5 minutes |
| Clone depth | 1 (shallow), one branch |
| Concurrent builds | 2 on the host agent |
| Concurrent deployments | 2 across the panel, 1 per application |
| Deployment log | 1,000,000 characters |
| History page | 50 per page; the API accepts 1 to 100 |
| Commit subject | 200 characters |
| Commit links | `github.com`, `gitlab.com`, `bitbucket.org` over HTTPS |
| Submodules and Git LFS | Not handled specially: the plain clone does not fetch submodules. Do not rely on them |

## Troubleshooting

| What you see | Likely cause | What to do |
| --- | --- | --- |
| "git clone failed (check the URL, branch and access token): exit status 128" | Wrong address or branch, a private repository without a valid token, or the token lacks access. | Open the repository in a browser to check the address. Check the branch name. Replace the token in [[Settings]]. |
| "git URL must be a valid https:// URL" or "git host is not allowed" | An `http://` or SSH address, or a host the panel will not contact. | Use the `https://` clone address of a public host. |
| "Git URL must be https:// without credentials (use the access token field)" | The address has `user:password@` in it. | Remove it and use [[Access token]]. |
| "invalid branch name" | The branch contains characters that are not allowed. | Use a plain branch name such as `main` or `release/1.2`. |
| "git clone timed out" | The repository is large or the connection is slow. | Try again; reduce the repository size. |
| `root directory "apps/web" not found in the source` | [[Root directory]] does not exist on that branch. | The folder cannot be edited on an existing application: create a new application with the right folder, or add the folder to the branch. |
| "could not detect a framework: add a Dockerfile, ..." | No Dockerfile and nothing recognisable in the folder being built. | Add a Dockerfile, or set the right [[Root directory]]. Check [[Dockerfile path]] spelling. |
| `package.json has no "start" script` | A Node project with no `start` script and no Dockerfile. | Add `"start"` under `scripts` or add a Dockerfile. |
| "commit not recorded" | The deployment is from before commits were recorded, or the clone failed. | Deploy again. |
| The Running now commit is older than the repository | Nothing deploys on push. | Choose [[Deploy now]], or use a [pipeline](/docs/pipelines). |
| The commit is not a link | The host is not GitHub, GitLab.com or Bitbucket, or the address is not `https://host/owner/repo`. | Nothing to fix; the commit identifier is still correct. |
| [[Roll back to this]] is missing | The deployment is not Replaced (it is live, failed or still running). | Pick a deployment whose status is Replaced. |

## Related pages

- [Applications](/docs/applications): all application settings, variables, logs, start and stop, deletion.
- [CI/CD pipelines](/docs/pipelines): build, test and deploy on every push.
- [Container registries](/docs/registries): logins for private base images.
- [Domains](/docs/domains): give the application a name and HTTPS.
- [Audit log](/docs/audit-log): who deployed what, and when.
