A pipeline automates the path from a commit to a running application. It checks out your repository, runs your commands (tests, linters, a build) in throw-away containers, builds a Docker image, optionally waits for a person to approve, and deploys the image to one of your applications. A pipeline can start when someone pushes to Git, on a schedule, or when you press a button, and every run is kept with a log of each step.

Use a pipeline when you want tests to pass before anything is deployed, or when you want every push to a branch to go live without opening the panel. If you only need to build and run a repository when you decide to, a Git application is enough ([Git repositories and deployment history](/docs/git-and-deployments)).

A pipeline is a short YAML document. You can write it as text or build it with the visual editor; both show the same thing. Here is the one the panel offers as a starting point:

```yaml
version: 1
on:
  push:
    branches: [main]
  manual: true
steps:
  - id: test
    image: node:20-alpine
    run: |
      npm ci
      npm test
    cache:
      - { name: npm, path: node_modules }
  - id: image
    uses: build-image
  - id: ship
    uses: deploy
```

## Before you start

- Viewing pipelines, runs and logs needs `pipelines:view`. Starting, cancelling, retrying, approving and rejecting runs needs `pipelines:run`. Creating and editing pipelines, secrets, the webhook, caches and deleting pipelines needs `pipelines:manage`. The **Developer**, **Administrator** and **Super admin** roles have all three; the **Viewer** role has `pipelines:view` only. See [Users, roles and permissions](/docs/users-permissions).
- The host agent must be running; it executes every step.
- A Git repository reachable over `https://` (or `http://`) from the server. For a private repository, an access token that can read it.
- To deploy, an application of the type image, upload or Git (a compose application cannot be a deploy target). Create it first under [[Applications]] ([Applications](/docs/applications)).
- Only give `pipelines:manage` to people you trust to run code on this server. Pipeline commands execute in containers on the server (see [The sandbox](#the-sandbox-steps-run-in)).

The sidebar entry [[CI/CD Pipelines]] lists all pipelines.

## Create a pipeline

1. Open [[CI/CD Pipelines]] in the sidebar and choose [[New pipeline]]. (The button needs `pipelines:manage`.)
2. Type a [[Name]], up to 60 characters. Two pipelines cannot have names that produce the same short identifier ("A pipeline with a similar name already exists").
3. Choose the [[Git host]]: **GitHub**, **GitLab** or **Other / custom**. This decides how the panel checks incoming webhooks and which user name it presents with the token; see [Triggers](#triggers).
4. Type the [[Repository clone URL]], for example `https://github.com/acme/shop.git`. It must start with `https://` or `http://`, have a host and a path, and contain no user name or password ("Use the https:// (or http://) clone URL of the repository, without credentials").
5. Set the [[Default branch]] (default `main`). Manual and scheduled runs use it.
6. For a private repository, type the [[Access token]]. It is stored encrypted and used only by the checkout step.
7. Under [[Deploy to application]] choose the application to deploy to, or leave **None yet**. Compose applications are not listed. You can choose later.
8. Edit the pipeline in the editor (see [Edit a pipeline](#edit-a-pipeline)). The starter pipeline is already filled in.
9. Choose [[Create pipeline]].

The panel refuses a pipeline whose definition is invalid and tells you why (see [What the editor checks](#what-the-editor-checks)).

After creating, the panel shows "Connect your repository" once, with the **Payload URL** and the **Secret** for the webhook. **The secret is shown only this once.** Copy both now, then follow [Connect your repository](#connect-your-repository), or choose [[Open pipeline]]. If you lose the secret you can create a new one under Settings.

Any warnings, for example a secret that a step uses but is not defined yet, or a deploy step with no application, appear in red on this screen and at the top of the pipeline page.

## Connect your repository

To start a run on every push, add a webhook to the repository with the URL and secret from the previous step. The URL has this shape (the panel shows it ready to copy):

```text
https://panel.example.com/api/hooks/pipelines/<pipeline id>
```

For **GitHub**: in the repository open Settings, then Webhooks, then Add webhook. Paste the Payload URL, set the content type to `application/json`, paste the secret, and choose "Just the push event".

For **GitLab**: in the project open Settings, then Webhooks. Paste the URL, paste the secret as the Secret token, and tick "Push events".

For **Other / custom**, send a `POST` request with the header `X-Panel-Token` set to the secret and a JSON body:

```bash
curl -X POST https://panel.example.com/api/hooks/pipelines/<pipeline id> \
  -H "X-Panel-Token: <secret>" -H "Content-Type: application/json" \
  -d '{"ref":"refs/heads/main","sha":"0123456789abcdef0123456789abcdef01234567"}'
```

The panel must be reachable from the Git host at that address. The request needs no panel login; the secret proves who sent it.

## The pipeline page

Click a pipeline in the list to open it. The list shows each pipeline's repository, what triggers it (`push to main`, `manual`, and the schedule if any), the number and result of its last run and how long it took. A grey **off** tag marks a turned-off pipeline and an amber **invalid** tag marks one whose definition no longer validates.

The header shows the name, the repository and the branch, and (with `pipelines:run`) the [[Run now]] button. [[Run now]] is disabled when the pipeline is off, invalid, or has `manual: false`.

The page has three tabs:

| Tab | What it holds |
| --- | --- |
| [[Runs]] | The history of runs, newest first (up to the latest 50). Click a run to open it. |
| [[Pipeline]] | The editor. Everyone with `pipelines:view` can read it; only `pipelines:manage` can save. |
| [[Settings]] | Repository, token, application, secrets, webhook, caches and deletion. Only with `pipelines:manage`. |

## Edit a pipeline

Open the [[Pipeline]] tab. Two editing modes are available: [[Visual]] and [[YAML]]. They edit the same document: changes in one appear in the other. If the YAML cannot be read, the visual mode is disabled and the reason is shown next to the tabs.

> **Warning** The visual editor writes the whole document again from the fields it shows. Options that exist only in YAML (the pipeline's `name`, a step's `cpus`, and the `with.args` of a build step) are removed from the text as soon as you change anything in the visual mode. If you use those options, edit in [[YAML]] only.

Choose [[Save]] to store a change; [[Discard changes]] throws it away. Saving checks the definition and refuses an invalid one. A run in progress, or already queued, keeps the definition it started with; the new text applies to runs created afterwards.

The editor checks the text with the server as you type (after half a second). A green box says `Valid.` followed by the step ids in order and the triggers. An amber box says "This pipeline cannot run yet:" and lists the problems.

### When it runs

In the visual editor the first card is **When it runs**:

| Field | YAML | What it does | Default |
| --- | --- | --- | --- |
| [[On push to branches]] | `on.push.branches` | Branches whose pushes start a run. Comma separated; `*` matches any text, so `release/*` matches `release/1.2`. Leave empty for no push trigger. | none |
| [[Schedule (UTC)]] | `on.schedule` | A five-field cron expression, in UTC. | none |
| Allow "Run now" | `on.manual` | Whether [[Run now]] and the manual API are allowed. | on |
| [[Variables for every step]] | `env` | `NAME=value` lines given to every step. Do not put secrets here. | none |
| [[Check out the repository first]] | `checkout` | Adds the automatic first step that clones the repository. | on |

A pipeline with no `on.push` runs only manually or on its schedule.

### Steps

Under the triggers, each step is a card with its number, kind, and buttons to move it up, move it down or remove it. Add a step with one of the buttons after "Add a step:": [[Run commands]], [[Build image]], [[Approval]], [[Deploy]] or [[Notify]]. Steps run strictly in order. A pipeline has 1 to 50 steps.

Fields common to every step:

| Field | YAML | What it does | Default |
| --- | --- | --- | --- |
| [[Step id]] | `id` | A unique name for the step: lowercase letters, digits and dashes, starting with a letter, up to 31 characters. `checkout` is reserved for the automatic first step. | suggested |
| (none; YAML only) | `name` | A friendlier name shown in the run, up to 80 characters. | the id |
| [[Run when]] | `if` | `success`: only if no earlier step failed. `failure`: only if an earlier step failed. `always`: regardless. | `success` (new notify steps start as `always`) |
| [[Do not fail the run if this fails]] | `continue-on-error` | Lets this step fail without failing the run. | off |

#### Run commands

A step that runs your commands inside an image you choose.

| Field | YAML | What it does | Default | Limits |
| --- | --- | --- | --- | --- |
| [[Image]] | `image` | The container image the commands run in. | `node:20-alpine` for a new step | lowercase image reference, public registry |
| [[Commands]] | `run` | A shell script, run with `sh -e`: the step stops at the first failing command. | empty | up to 100,000 characters |
| [[Working directory]] | `workdir` | A folder inside the repository to run in. | the repository root | relative path of letters, digits and `. _ - /`, no `..` |
| [[Time limit, seconds]] | `timeout` | The step is stopped after this long. | 3600 | 1 to 14,400 |
| [[Memory, MB]] | `memory` | Memory limit; a step that goes over is killed. | 2048 | 64 to 16,384 |
| (YAML only) | `cpus` | CPUs the step may use. | unlimited | 0.1 to 16 |
| [[Allow internet access]] | `network` | Off means no network at all. | on | |
| [[Variables for this step]] | `env` | `NAME=value` lines for this step only. | none | values up to 8,192 characters |
| [[Secrets to expose]] | `secrets` | Names of secrets (see [Secrets](#secrets)) this step may see. | none | up to 50 |
| [[Cache (name:path per line)]] | `cache` | Folders kept between runs (see [Caches](#caches)). | none | up to 8 |

The image must contain a shell (`sh`); the panel starts the step with its entry point cleared and runs `sh -ec <your script>`. Alpine and Debian-based images have one; "distroless" images do not.

The step's working copy is the run's workspace, mounted at `/workspace`. All steps of a run share it, so files one step creates are visible to the next.

#### Build image

`uses: build-image` turns the workspace into a Docker image tagged `panel/ci-<pipeline>:<run number>`. It does not push the image anywhere; the image stays on this server.

| Field | YAML | What it does | Default |
| --- | --- | --- | --- |
| [[Build directory]] | `with.context` | Folder, relative to the repository, to build from. | the root |
| [[Dockerfile]] | `with.dockerfile` | Path of the Dockerfile. | `Dockerfile`, or a project type is detected |
| (YAML only) | `with.args` | Build arguments as a map. | none |

If there is no Dockerfile in the chosen folder, the panel falls back to the same project detection as for Git applications: Node, Python, Go, PHP and static sites ([How a project is built when there is no Dockerfile](/docs/git-and-deployments#how-a-project-is-built-when-there-is-no-dockerfile)). Builds in a pipeline do not use the registry logins from [[Container Registries]], so a `FROM` line must name a public image.

#### Approval

`uses: approval` pauses the run until a person approves or rejects it. [[Message shown to the approver]] (`with.message`, up to 300 characters) appears in the step's log. See [Approvals](#approvals).

#### Deploy

`uses: deploy` deploys the image from the earlier build step to the application chosen in [[Settings]] and waits until it is healthy. See [Deploy steps](#deploy-steps).

#### Notify

`uses: notify` sends a message to a webhook address. [[Webhook URL]] (`with.webhook`, required, `http://` or `https://`, up to 500 characters) receives JSON; [[Message]] (`with.message`, up to 500 characters) overrides the default text. See [Notifications](#notifications).

### What the editor checks

The definition is validated strictly: an unknown key is an error rather than being ignored, because a misspelt option that silently does nothing is worse than a refusal. Every problem names the step and field. Besides the limits in the tables, these rules apply:

- The text is at most 64 KB and must be a YAML mapping with a `steps` list. `version` must be `1`.
- Step ids must be unique and different from `checkout` (unless `checkout: false`).
- A step is either a command step (`image` and `run`) or one with `uses` set to `build-image`, `deploy`, `approval` or `notify`.
- A `deploy` step needs a `build-image` step before it ("a deploy step needs a build-image step before it").
- `on.schedule` must be a valid five-field cron expression.
- `on.push.branches` takes 1 to 20 patterns made of letters, digits and `. _ / * -`.
- You cannot set `CI` or any name starting with `PANEL_` in `env`; the runner owns them.
- A step can only expose secrets that are defined in the pipeline's settings; a missing one is a warning when you save and an error when the step runs.

The full YAML, with every option:

```yaml
version: 1
name: Shop CI                    # optional
on:
  push: { branches: [main, 'release/*'] }
  manual: true
  schedule: '0 3 * * *'          # every day at 03:00 UTC
env: { NODE_ENV: test }
checkout: true
steps:
  - id: test
    name: Unit tests
    image: node:20-alpine
    run: |
      npm ci
      npm test
    secrets: [NPM_TOKEN]
    cache: [{ name: npm, path: node_modules }]
    timeout: 600
    memory: 2048
    cpus: 2
    network: true
  - id: image
    uses: build-image
    with: { context: ., dockerfile: Dockerfile, args: { VERSION: '1.0' } }
  - id: approve
    uses: approval
    with: { message: Deploy to production? }
  - id: ship
    uses: deploy
  - id: tell
    uses: notify
    if: always
    with: { webhook: 'https://hooks.example.com/x', message: Shop deployed }
```

## Triggers

| Trigger | How it starts a run | Shown as |
| --- | --- | --- |
| Push | Your Git host calls the webhook. Only pushes to branches that match `on.push.branches` start a run. | Push |
| Manual | [[Run now]] on the pipeline page (or `POST /api/pipelines/<id>/runs`). Uses the default branch. Needs `pipelines:run`. `on.manual: false` turns it off ("Manual runs are turned off in this pipeline (on.manual: false)"). | Started manually |
| Schedule | `on.schedule`, in UTC. The panel checks every 30 seconds. A check that is late still fires once. Scheduled runs use the default branch. | Schedule |
| Retry | [[Run again]] on a finished run. | Retry |

### How a webhook is verified and what it starts

The **Git host** setting decides how a request is checked. The sender cannot choose a weaker scheme.

| Git host | Header checked | How |
| --- | --- | --- |
| GitHub | `X-Hub-Signature-256` | HMAC-SHA256 of the exact request body, keyed with the webhook secret |
| GitLab | `X-Gitlab-Token` | Must equal the secret |
| Other / custom | `X-Panel-Token` | Must equal the secret |

A request that fails the check gets `401` with "Invalid signature" or "Invalid token". A valid request is answered `202` with either `{"triggered":true,"run":<number>}` or `{"triggered":false,"reason":"..."}`. A request is acknowledged and ignored, with a reason, in these cases:

- GitHub events other than `push` (the reason reads "ignored" followed by the event name and "event"); a GitHub `ping` is answered "pong". GitLab events other than "Push Hook".
- The ref is not a branch (a tag push): "not a branch push". The branch was deleted: "branch deleted".
- The pipeline is off, invalid, or has no `on.push`, or the branch does not match the filter (the reason reads "branch" followed by the branch name and "is not in the push filter").
- The same commit arrived by webhook in the last two minutes ("this commit was already received"), because Git hosts retry deliveries they think failed.

The run is created for that branch and that commit, and the run's page shows the commit and the commit message's first line. Only branch pushes are supported; tag, merge-request and release events are not.

### Schedules

The schedule is five fields: minute (0-59), hour (0-23), day of month (1-31), month (1-12) and day of week (0-6, Sunday is 0; 7 is also accepted). Each field can be `*`, a number, a range (`1-5`), a list (`1,15`) or a step (`*/10`, `0-30/5`). Names such as `mon` are not supported. When both day of month and day of week are restricted, a time matches if either does, as in standard cron. Examples:

| Expression | Runs |
| --- | --- |
| `0 3 * * *` | every day at 03:00 UTC |
| `*/30 * * * *` | every 30 minutes |
| `0 6 * * 1-5` | at 06:00 UTC on weekdays |

### Queueing

Runs of the **same pipeline never overlap**: if a run is active, the next waits as Queued, so two pushes cannot deploy at the same moment. Different pipelines run in parallel, at most two at a time across the panel. At most 20 runs may wait for one pipeline ("Too many runs are waiting; try again when some have finished").

## Secrets

Secrets hold values such as an npm token or a deploy key that you do not want in the YAML. They belong to one pipeline.

1. Open the pipeline, choose the [[Settings]] tab and find [[Secrets]].
2. Type the [[Name]] (for example `NPM_TOKEN`) and the [[Value]].
3. Choose [[Save secret]]. Saving an existing name replaces its value.
4. In the step that needs it, add the name under [[Secrets to expose]] (or `secrets: [NPM_TOKEN]` in YAML). The secret then appears to that step as an environment variable of the same name.

Rules: a name is letters, digits and underscores, up to 64 characters, not starting with a digit. Names beginning with `PANEL_`, and the name `CI`, are reserved. A value is 1 to 8,192 characters. Secrets are stored encrypted, listed by name only and can never be read back. A step receives only the secrets it names; if it names one that does not exist, the step fails with "the secret NPM_TOKEN is not defined for this pipeline".

In stored logs and in notification messages the panel replaces each secret value (and the repository token) with `***`.

> **Warning** Masking is plain text replacement. A step that transforms a secret (encodes it, splits it over lines) can still print it, and a step that has a secret can send it anywhere it has internet access. Only give a secret to steps you trust, and keep real credentials out of `env` and out of commands.

The repository access token is separate: only the checkout step receives it.

## Caches

A cache keeps a folder between runs, which makes installs faster. In a command step, add an entry such as `npm:node_modules`, in the format `name:path` (one per line in the visual editor; `cache: [{ name: npm, path: node_modules }]` in YAML). The name is lowercase letters, digits and dashes, and the path is relative to the workspace. A step may have up to 8 caches.

The cache is a Docker volume belonging to the pipeline, mounted over the path inside the workspace. It is shared by every run of the pipeline. Under [[Settings]], [[Build caches]] has [[Clear caches]], which empties the caches the current YAML names; use it when a build behaves oddly because of stale files. Deleting the pipeline removes its caches too.

## Approvals

An approval step pauses the run before something risky, usually the deploy.

1. When the run reaches the step, its status becomes **Waiting for approval** and the step shows your message. The run page says "This run is paused at an approval step."
2. A person with `pipelines:run` opens the run and chooses [[Approve]] or [[Reject]].
3. Approve: the step succeeds and the run continues from where it stopped, in the same workspace. Reject: the step fails with "Rejected" and the run fails; steps marked `if: failure` or `if: always` still run.

The log of the step records who decided. Both choices are in the [[Audit log]]. Any user with `pipelines:run` can approve, including the person who started the run; the panel does not require a second person. While a run waits, its workspace is kept on the server. A waiting run can also be cancelled. Waiting runs survive a restart of the panel.

## Deploy steps

A `deploy` step needs two things: a `build-image` step earlier in the pipeline, and an application chosen under **Deploy to application** (in [[Settings]]). It then:

1. Starts a deployment of the built image on that application. The deployment appears in [[Deployment History]] with the method **Pipeline**.
2. Waits until the deployment is live or has failed (up to ten minutes) and copies the last lines of the deployment's log into the step's log.
3. Succeeds if the deployment went live and fails with the deployment's error otherwise.

The image is local to the server, so nothing is pulled. As with any deployment, a failed one never replaces the version that works, and you can roll back from the application's [[Deployments]] tab. Errors you may see: "This pipeline is not linked to an application. Choose one in the pipeline settings." and "There is no built image to deploy".

## Notifications

A `notify` step posts a JSON message to a webhook address, for example a chat service's incoming webhook:

```json
{
  "event": "pipeline.run",
  "pipeline": { "name": "Shop CI", "slug": "shop-ci" },
  "run": { "number": 42, "status": "succeeded", "ref": "refs/heads/main", "commit": "3f9a1c7e...", "trigger": "webhook" },
  "message": "Pipeline Shop CI #42 succeeded"
}
```

`status` is `failed` if an earlier step failed and `succeeded` otherwise. Use `if: failure` to be told only about problems, or `if: always` to hear about every outcome.

The address is resolved and refused if it is on a private network (loopback, private ranges, link-local and cloud metadata addresses), redirects are not followed and the request times out after 10 seconds. A notification that fails never fails the run; the step itself is marked failed ("webhook refused: ...", "the webhook answered 500"). Email notifications are not built.

## Run history, logs, retry and cancel

Open the [[Runs]] tab to see runs, newest first. Each row has the run number, its status, how it started, the branch, the commit and the commit message, the time it took and, for a failure, the first error. The panel keeps the latest 50 runs per pipeline and removes older ones.

Click a run to open it. The page header shows the number, the status, how it started, the branch and commit, and the duration. If a step built an image it shows `Image <tag>`, with "deployed" when it went live. Below are the steps, one card each: the name, the kind (Check out, Run commands, Build image, Deploy, Approval or Notify), the status, the exit code if not zero, and the duration. Click a card to read its log. The page opens on the step that is running, waiting, or the first one that failed.

A run is **Queued**, **Running**, **Waiting for approval**, **Succeeded**, **Failed** or **Canceled**. A step is pending, running, waiting, succeeded, failed, skipped or canceled. After a failing step, later steps are skipped unless they have `if: failure` or `if: always`. A failed step that has `continue-on-error: true` does not fail the run.

With `pipelines:run`:

- [[Cancel]] stops a queued, running or waiting run. A step that is running is stopped, and the remaining steps are skipped. The run ends as Canceled.
- [[Run again]] appears on a finished run and starts a new run (numbered next, shown as Retry) for the same branch and the same commit, so a fix to your pipeline or a flaky test can be retried without a new push.

A run is created with a copy of the definition as it was then, so the history stays correct after you edit the pipeline.

## The sandbox steps run in

Pipeline commands are code the panel did not write, so every step is run by the host agent under a fixed sandbox that nothing in the YAML can loosen:

- Each step runs in a fresh container that is deleted afterwards. No Docker socket, no host files, no devices, not privileged, all Linux capabilities dropped, `no-new-privileges` on.
- Memory is capped (default 2,048 MB, at most 16,384), CPUs optionally, processes at 1,024, run time at the step's time limit (default one hour, at most four), and output at 8 MB. A step that exceeds output is stopped with "The step produced more output than the limit and was stopped"; one that runs too long fails with "Timed out after N seconds"; one that uses too much memory is killed (exit code 137).
- The step joins only the default Docker network, so it cannot reach the panel, the databases or the mail server. With [[Allow internet access]] off it has no network at all.
- The only writable things shared with a step are the run's workspace and the pipeline's cache volumes. The workspace is deleted when the run ends and kept while it waits for an approval.
- The repository is fetched in a separate container using the image `alpine/git`, with a 10-minute limit and 512 MB of memory.

What the sandbox does **not** do: a step has internet access by default (it needs it to install packages), can reach other containers on the default Docker network, and runs as the image's user, which is often root inside the container. At most four steps run at the same time on the host; a fifth gets "too many pipeline steps are running; try again shortly".

Variables set for every step: `CI=true`, `PANEL_CI`, `PANEL_PIPELINE` (the pipeline's slug), `PANEL_RUN_NUMBER`, `PANEL_BRANCH`, `PANEL_REF`, and `PANEL_COMMIT` (once the checkout has run).

## Settings reference

In [[Settings]] (needs `pipelines:manage`):

| Section | What it holds |
| --- | --- |
| Repository and deployment | [[Name]], [[Git host]], [[Clone URL]], [[Default branch]], [[Deploy to application]] and [[Access token]]. [[Save]] stores them. [[Remove saved token]] deletes the token. [[Turn pipeline off]] / [[Turn pipeline on]] disables or enables all triggers. |
| [[Secrets]] | See [Secrets](#secrets). |
| [[Webhook]] | The Payload URL. [[Create a new secret]] makes a new webhook secret, shown once; the old one stops working at once, so update your Git host. |
| [[Build caches]] | [[Clear caches]]. |
| Delete pipeline | [[Delete pipeline]] removes the pipeline, its run history, secrets and caches. Applications that were deployed are not touched. It refuses while a run is in progress: "Cancel the runs in progress first". |

A pipeline that is turned off ignores webhooks and schedules and refuses manual runs ("This pipeline is turned off"); existing history stays.

## What happens behind the scenes

- The panel stores the pipeline, runs and step logs in its database. Tokens, secrets and the webhook secret are encrypted with the installation's `MASTER_KEY`.
- A runner inside the panel takes queued runs (two at a time), and for each step asks the host agent to start a sandboxed container, streaming its output back into the step's log. The checkout is a step like the others, run in `alpine/git`: it fetches only the one commit (`--depth 1`) of the branch or of the commit named by the webhook.
- A build-image step asks the agent to turn the workspace into an image using the same builder as uploads and Git applications.
- When a run finishes its workspace is deleted. Built images are not: every build leaves `panel/ci-<pipeline>:<run>` on the server, and a deployed one is needed for rollback. There is no automatic cleanup yet.
- If the panel restarts while a run is running, that run is marked failed with "Interrupted by a panel restart". Queued runs and runs waiting for approval carry on.
- Creating, editing, running, cancelling, approving, rejecting, secret changes and deletion are all written to the [[Audit log]], without secret values.

## Limits and good to know

| Item | Limit |
| --- | --- |
| Definition size | 64 KB |
| Steps | 1 to 50 per pipeline |
| Command text | 100,000 characters |
| Step time limit | 1 to 14,400 seconds, default 3,600 |
| Step memory | 64 to 16,384 MB, default 2,048 |
| Step CPUs | 0.1 to 16 |
| Caches per step | 8 |
| Secrets per step | 50 |
| Variable value | 8,192 characters |
| Step output | 8 MB while running; 1,000,000 characters stored per step |
| Push branch patterns | 20 |
| Waiting runs per pipeline | 20 |
| Runs kept per pipeline | 50 |
| Parallel runs | 2 overall, 1 per pipeline |
| Parallel steps on the host | 4 |

Not built: storing files that a run produces (artifacts), triggers on tags or merge requests, a separate HTTP health probe (deploy relies on the container's own health), and email notifications. Steps use public images only. Self-hosted Git over plain `http://` works but sends the token in clear text.

## Troubleshooting

| What you see | Likely cause | What to do |
| --- | --- | --- |
| "The pipeline is not valid: ..." when saving | The definition breaks a rule. | Read the list; each line names the step and field. |
| Green "Valid" does not appear and the visual editor is greyed out | The YAML cannot be parsed. | Switch to [[YAML]] and fix the syntax; indentation is the usual cause. |
| The webhook returns 401 | The secret is wrong, or the **Git host** setting does not match who is sending. | Create a new secret under [[Settings]], paste it into the Git host, and check the host setting. |
| The webhook returns `triggered: false` | See the reason, for example the branch is not in the push filter. | Add the branch under [[On push to branches]]. |
| Nothing starts on push and no delivery appears in the Git host | The panel is not reachable from the Git host at that URL. | Check the address, the firewall and HTTPS. |
| Checkout fails: "fatal: could not read Username" or "Authentication failed" | A private repository without a valid token. | Set the [[Access token]] in [[Settings]]. |
| "the secret X is not defined for this pipeline" | A step names a secret that was never saved. | Save it under [[Secrets]]. |
| "Exited with code 1" | Your command failed. | Open the step's log; the failing command's output is there. |
| "Timed out after 3600 seconds" | The step ran longer than its limit. | Raise [[Time limit, seconds]] or speed the step up. |
| Exit code 137 | The step used more memory than its limit. | Raise [[Memory, MB]]. |
| "a deploy step needs a build-image step before it" | A deploy step with no build before it. | Add a [[Build image]] step before [[Deploy]]. |
| "This pipeline is not linked to an application. Choose one in the pipeline settings." | No application selected. | Choose one under [[Deploy to application]]. |
| A compose application is missing from the list | Pipelines cannot deploy to compose applications. | Use an image, upload or Git application. |
| "webhook refused: that address is on a private network, which notifications cannot reach" | The notify address resolves to a private address. | Use a public address. |
| Run stays Queued | Another run of the same pipeline is active, or two other pipelines are running. | Wait, or cancel the other run. |
| "Too many runs are waiting; try again when some have finished" | 20 runs are already queued for this pipeline. | Cancel old queued runs. |

## Related pages

- [Applications](/docs/applications): the applications a pipeline deploys to.
- [Git repositories and deployment history](/docs/git-and-deployments): Git applications, detection of projects without a Dockerfile and the deployment history.
- [Users, roles and permissions](/docs/users-permissions): who may view, run and manage pipelines.
- [Audit log](/docs/audit-log): every pipeline action is recorded.
- [API tokens and the API](/docs/api-tokens): start runs from scripts.
- [Webhooks](/docs/webhooks): events the panel itself sends out, which is a different feature from a pipeline's notify step.
