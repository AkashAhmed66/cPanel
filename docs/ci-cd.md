# CI/CD pipelines

A pipeline checks out a Git repository, runs commands in throw-away containers, builds an image and deploys it to one of the panel's
applications. It is defined in YAML (or with the visual editor, which reads and writes the same YAML) and started by a push, a schedule or a click.

## A pipeline

```yaml
version: 1
on:
  push: { branches: [main, 'release/*'] }
  manual: true                 # allow "Run now"
  schedule: '0 3 * * *'        # five-field cron, UTC
env: { NODE_ENV: test }
steps:                         # the repository is checked out first, automatically
  - id: test
    image: node:20-alpine
    run: |
      npm ci
      npm test
    secrets: [NPM_TOKEN]       # only the secrets named here reach this step
    cache: [{ name: npm, path: node_modules }]
    timeout: 600               # seconds, default 3600
    memory: 2048               # MB
    network: true              # false = no network at all
  - id: image
    uses: build-image          # builds panel/ci-<pipeline>:<run>; with: { context, dockerfile, args }
  - id: approve
    uses: approval             # pauses the run until someone approves or rejects
    with: { message: Deploy to production? }
  - id: ship
    uses: deploy               # deploys that image to the linked application and waits until it is healthy
  - id: tell
    uses: notify
    if: failure                # success (default) | failure | always
    with: { webhook: 'https://hooks.example.com/x' }
```

The definition is checked strictly: an unknown key, a duplicate step id, a `deploy` without an earlier `build-image`, a bad cron
expression or a variable the runner owns (`CI`, `PANEL_*`) is refused with a message that names the step. `continue-on-error: true` lets a
step fail without failing the run. Steps with `if: failure` or `if: always` still run after a failure.

Variables the runner sets for every step: `CI`, `PANEL_PIPELINE`, `PANEL_RUN_NUMBER`, `PANEL_BRANCH`, `PANEL_REF`, `PANEL_COMMIT` (after checkout).

## Triggers

| Trigger | How |
|---|---|
| Push | `POST /api/hooks/pipelines/<id>`. The pipeline's **Git host** setting decides how the request is verified, never the sender: GitHub `X-Hub-Signature-256` (HMAC-SHA256 over the exact body bytes), GitLab `X-Gitlab-Token`, other `X-Panel-Token`. Only pushes to branches in `on.push.branches` start a run; other events, tags, deleted branches and a delivery for a commit that was just received are acknowledged and ignored. |
| Manual | *Run now* (or `POST /api/pipelines/<id>/runs`). A branch can be given. `on.manual: false` turns it off. |
| Schedule | `on.schedule`, evaluated every 30 seconds; a late check still fires once. |
| Retry | *Run again* on a finished run builds exactly the same commit. |

At most 20 runs wait per pipeline. Runs of one pipeline never overlap, so two pushes cannot deploy at the same moment; different pipelines run in parallel (two at a time overall).

## How steps are sandboxed

Pipeline commands are code the panel did not write, so the agent runs them under a fixed sandbox that a request cannot loosen (the request type has no field for any of this):

- a fresh container per step; no Docker socket, no host files, no devices, not privileged, **all capabilities dropped**, `no-new-privileges`;
- memory capped (default 2 GB, at most 16 GB), CPU optional, **1024 processes at most**, wall-clock timeout (default 1 h, at most 4 h), output capped at 8 MB (the step is stopped);
- it joins the default Docker bridge only: **it cannot reach the panel, databases or mail server** (checked from inside a step); `network: false` removes the network entirely;
- the only writable shared thing is the run's workspace volume (and the pipeline's cache volumes); the workspace is deleted when the run ends (kept while it waits for an approval).

Checked on a real host: no socket, empty capability set, `NoNewPrivs`, cannot create interfaces or mount, memory and process limits visible in the
cgroup, `api:4000` unreachable, a step exceeding its memory limit is killed (exit 137), a runaway step is stopped by the timeout or the output limit,
and *Cancel* kills a running step within about two seconds.

What the sandbox does **not** do: a step has internet access by default (it must, to install dependencies) and can reach other containers on the default bridge;
a step runs as the image's user (usually root *inside* the container). Only people you trust to run code on this server should have `pipelines:manage`.

## Secrets

Stored encrypted, never returned by the API, listed by name. A step receives only the secrets it names. They are masked (`***`) in stored logs, in notification
messages and in error text. Masking is text replacement: a step that transforms a secret (base64, splitting it over lines) can still print it, and any step handed a
secret could send it elsewhere. The repository access token reaches only the checkout step. The webhook secret is shown once when the pipeline is created or re-created.

## Notifications

`uses: notify` posts JSON (`pipeline`, `run`, `status`, `message`) to a webhook. The address is resolved and refused if it is on a private network (loopback, RFC 1918,
link-local including cloud metadata, carrier NAT, IPv6 local ranges), redirects are not followed, and a failing notification never fails the run. Failures are also visible in
the run list and in the audit log. Email notifications are not built.

## Permissions

`pipelines:view` (see pipelines and logs), `pipelines:run` (run, cancel, retry, approve), `pipelines:manage` (create, edit, secrets, delete). Developers have all three by default;
viewers have view. The two full-access roles are brought up to date with new permissions at every start; other roles need the new permissions granted.

## Not built / limits

- **Artifacts** (storing files a run produces) and **GitLab merge-request or tag triggers**: only branch pushes.
- A `health` step: *deploy* waits for the container's own health check; there is no separate HTTP probe.
- **Images accumulate.** Each build leaves `panel/ci-<name>:<run>` on the host (a deployed one is needed for rollback); there is no cleanup yet.
- Private base images need registry login on the host; steps use public images only. The runner image for checkout is `alpine/git`.
- Self-hosted Git over plain `http://` works but sends the token in clear text.
- A run that is *running* when the panel restarts is marked failed; queued runs and runs waiting for approval carry on.
