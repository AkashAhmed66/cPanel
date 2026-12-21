A container registry is a service that stores Docker images, such as Docker Hub, GitHub's container registry or GitLab's. Public images can be pulled by anyone. Private images need a user name and a password or access token. [[Container Registries]] is where you give the panel those credentials once, so every application that needs a private image can use them without you typing them again.

You do not need this page for public images. Images from Docker Hub that anyone can pull work without signing in.

## Before you start

- **Permission.** Every action here needs `settings:manage`. Super administrator and Administrator have it by default; no other default role does. People without it do not see the entry in the sidebar.
- **An account and a token at the registry.** Create an access token with permission to read (pull) packages, rather than using your personal password. Use the registry's own pages to create it; the panel does not create tokens for you. For GitHub the user name is your GitHub user name and the token is a personal access token that can read packages. For GitLab it is a deploy token or personal access token with the read registry scope. For Docker Hub it is your Docker Hub user name and an access token.
- **The server can reach the registry.** The panel's host agent signs in from the server itself, so the server needs outbound HTTPS access to the registry.

## Add a registry

1. Open [[Container Registries]] under **Settings** in the sidebar. The page title is [[Container registries]].
2. In the [[Add a registry]] card, choose the [[Provider]]: Docker Hub, GitHub (GHCR), GitLab or Custom. The first three fill in the [[Server]] field (`docker.io`, `ghcr.io`, `registry.gitlab.com`). With Custom, type the server yourself, for example `registry.example.com:5000`. If your own registry uses a non-standard port, include the port.
3. Type the [[Username]].
4. Type the [[Password or access token]]. The field is hidden as you type.
5. Optionally fill in [[Label]], a name for your own use such as "Company GHCR". If you leave it empty, the server name is used as the label.
6. Leave [[Test the login before saving]] ticked (it is ticked by default). The panel then signs in to the registry with the details before saving them.
7. Click [[Save registry]]. While it works, the button reads "Checking…". On success a message says "Registry saved", the password and user name fields are cleared, and the registry appears in the list below.

Each entry in the list shows its label, then the server and user name, for example `ghcr.io · acme-bot`. The password is never shown again, by the page or by the API.

### Fields

| Field | What it does | Default | Limits |
| --- | --- | --- | --- |
| Provider | Fills in the server for the common registries. | Docker Hub | Docker Hub, GitHub (GHCR), GitLab, Custom. |
| Server | The registry's host name, with a port if it is not the standard one. | `docker.io` | Up to 260 characters; letters, digits, `.`, `:`, `/` and `-`; must start with a letter or digit; no spaces. |
| Username | The account to sign in as. | none | 1 to 200 characters. |
| Password or access token | The secret. | none | 1 to 2,000 characters. |
| Label | A name shown in the list. | The server name | Up to 60 characters. |
| Test the login before saving | Signs in to the registry before saving. | Ticked | On or off. |

The panel cleans up the server you type: capitals are lowercased, a leading `http://` or `https://` is dropped, and anything after the first `/` is dropped. `https://GHCR.io/acme` is saved as `ghcr.io`. The Docker Hub names `index.docker.io`, `registry-1.docker.io` and `registry.hub.docker.com` are all saved as `docker.io`.

Only one entry can exist for each server. A second one for the same server is refused with "A registry for ghcr.io is already configured; edit or remove it first".

## How the login is checked

With [[Test the login before saving]] ticked, the panel asks its host agent to sign in to the registry (the equivalent of `docker login`). If the registry accepts the user name and password, the entry is saved. If it refuses, nothing is saved and the registry's own message appears in a red box on the form, prefixed by "registry login failed:", for example `registry login failed: Error response from daemon: unauthorized: incorrect username or password`. The password is masked as `***` if it appears in a message.

If you untick the box, the details are saved without being tested. Do that only when the registry cannot be reached from the server right now; otherwise a typing mistake only shows up later, as a failed deployment.

## How applications use the credentials

You do not choose a registry per application. The panel matches by **registry host**, taken from the image name.

| Image name | Registry used |
| --- | --- |
| `ghcr.io/acme/web:1.4` | `ghcr.io` |
| `registry.gitlab.com/acme/api` | `registry.gitlab.com` |
| `registry.example.com:5000/tools/app` | `registry.example.com:5000` (the port is part of the host) |
| `localhost/app` or `localhost:5000/app` | `localhost` or `localhost:5000` |
| `acme/web` | `docker.io` (Docker Hub) |
| `nginx` | `docker.io` (Docker Hub) |

The first part of the name counts as a registry host when the name contains a `/` and that first part contains a dot, contains a colon, or is `localhost`. Anything else is on Docker Hub. This is why the server you save must be written the same way as in the images: if your images start with `registry.example.com:5000/`, save the server as `registry.example.com:5000`, not `registry.example.com`.

Where the credentials are used:

- **Applications from a Docker image.** When you deploy, the panel pulls the image with the credentials of the matching registry. The deployment log says "Pulling ghcr.io/acme/web:1.4 (signed in to ghcr.io)" when an entry matched, and only "Pulling ..." when none did.
- **Applications built from Git or an uploaded archive.** The build can pull private base images in its `FROM` lines. All saved registries are passed to the build, and Docker uses the one that matches each image.
- **Compose stacks.** All saved registries are passed to the stack, so private images named in the compose file are pulled with the matching credentials.

The credentials are not used for the images of databases, the mail server, webmail or pipelines. Pipeline steps use public images (see [CI/CD pipelines](/docs/pipelines)).

## Edit a registry

The page does not have an edit button. To change a password or token, remove the entry and add it again with the new details. While no entry exists, deployments of images from that registry fail to pull, so do the two steps together and redeploy afterwards if one failed in between.

The API can update an entry in place (name, user name or password, with the same optional login test); see [API tokens and the API](/docs/api-tokens). The login test runs again if the user name or password changes and the test is not switched off.

## Remove a registry

1. In the list, click the bin button on the entry (its label reads "Remove" followed by the entry's name).
2. A dialog asks "Remove" and the name, and warns: "Applications that use images from this registry will fail to pull until credentials are added again."
3. Click [[Remove]]. A message says "Registry removed".

Running applications are not touched; the containers keep running. Only the next pull (a deployment, a redeploy or a rebuild) needs the credentials.

## What happens behind the scenes

- The password is encrypted with the installation's master key before it is stored in the panel's database. The panel never returns it: the list shows only the label, server, user name and date.
- When it is needed, the panel decrypts it in memory and sends it to the host agent. The agent passes it to Docker for the pull or build.
- Docker Hub is addressed with its legacy name (`https://index.docker.io/v1/`) because that is what Docker expects; other servers are addressed by their host name.
- If you change your token at the registry, nothing changes in the panel until you replace the entry.

## Limits and good to know

- One entry per server; any number of servers.
- The credentials are shared by everyone who can deploy applications. They are not tied to a person or to a project. Use a read-only token so that nobody can use them to push images.
- Adding, changing and removing a registry is recorded in the [Audit log](/docs/audit-log) as `registry.created`, `registry.updated` and `registry.deleted`, with the server and user name and never the password (any value stored under a name such as `password` is replaced by `[REDACTED]`).
- Only the host agent talks to Docker. If the agent is down, saving with the test ticked fails with "Host agent is unavailable".
- The panel does not scan registries or list the images in them. You still type the full image name when you create an application.

## Troubleshooting

**`registry login failed: ... unauthorized: incorrect username or password`.** The registry refused the sign-in. Check the user name (some registries want the account name, not the email address) and that the token is current and has the right to read packages. For GitHub, make sure the token is a classic personal access token with `read:packages`, or a fine-grained token with package read access.

**`registry login failed: ... no such host` or `connection refused` or a timeout.** The server cannot reach the registry. Check the server's internet access and DNS, and the spelling of the server, including any port.

**"A registry for ghcr.io is already configured; edit or remove it first".** There is already an entry for that server. Remove it and add the new one.

**"server: invalid registry server".** The server contains a character that is not allowed, or starts with punctuation. Use only the host name and an optional port.

**"Host agent is unavailable".** The panel cannot reach its host agent. See [Troubleshooting](/docs/troubleshooting).

**A deployment still fails with "pull access denied" or "unauthorized" after adding the registry.** Compare the server in the entry with the start of the image name: they must match exactly (`ghcr.io` against `ghcr.io/...`, and the port if there is one). Check the deployment log for the line "(signed in to ...)"; if it is missing, no entry matched. Check also that the token can read that particular image: access to a package is often granted per package.

**An image from Docker Hub with a slash, such as `acme/web`, does not use the entry for your private registry.** Images without a registry host in front are always on Docker Hub. Write the full name, for example `ghcr.io/acme/web`.

**The registry is temporarily unreachable and you want to save the details anyway.** Untick [[Test the login before saving]] and save.

## Related pages

- [Applications](/docs/applications), where the image name is chosen
- [Git repositories and deployment history](/docs/git-and-deployments), for builds with private base images
- [Users, roles and permissions](/docs/users-permissions), for who has `settings:manage`
- [Audit log](/docs/audit-log)
- [Troubleshooting](/docs/troubleshooting)
