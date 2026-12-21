The panel is a control panel for one server. From a browser you can run websites and applications, host databases, manage domains, DNS, certificates and email, back everything up, and keep an eye on the machine, without logging in to the server or typing Docker commands. Everything the panel starts runs in Docker containers on the same server.

This page explains how the interface is laid out and the handful of ideas the rest of the documentation builds on. If you want to get something online right away, go to [Quick start](/docs/quick-start).

## Signing in

Open the panel's address in a browser and sign in with your email and password. If your account has two-factor sign-in, you are asked for the six-digit code from your authenticator app (or a recovery code) after the password. The first account on a new installation is created by the installer; its address and password are shown once at the end of the installation (see [Installing the panel](/docs/installation)).

After five failed attempts for the same account from the same address you are locked out for fifteen minutes. If you are locked out for good (forgotten password, lost authenticator), see [Troubleshooting](/docs/troubleshooting#i-cannot-sign-in).

## The interface

The sidebar on the left lists the pages you may use. **You only see what your role allows**: someone who can manage databases but not email sees no email pages at all. The pages are grouped like this:

| Group | Pages | What they are for |
| --- | --- | --- |
| (top, no heading) | [[Overview]], [[Documentation]] | Server health at a glance: CPU, memory, disk, network, running containers, and a banner when an alert is firing; and this documentation. |
| Projects | [[Applications]], [[Git Repositories]] | The things you run, and the ones built from Git. |
| Deployments | [[Deployment History]], [[CI/CD Pipelines]] | Every deployment ever made, and automated build-and-deploy pipelines. |
| Infrastructure | [[Containers]], [[Images]], [[Volumes]], [[Networks]], [[Databases]] | What Docker runs on the server, and managed databases. |
| Domains & network | [[Domains]], [[DNS Management]], [[SSL Certificates]], [[NGINX]] | Names, DNS, HTTPS and the web server in front of everything. |
| Email | [[Mail Server]], [[Mail Domains]], [[Mailboxes]], [[Forwarders]], [[Mail Queue]] | A full mail server with webmail. |
| Monitoring | [[Alerts]], [[Alert rules]], [[Channels]] | Rules that watch the server and tell you when something is wrong. |
| Administration | [[Terminal]], [[File Manager]], [[Processes & Ports]] | A shell inside a container, files inside volumes, and what is running and listening. |
| Settings | [[Users & Permissions]], [[Backups]], [[API Tokens]], [[Updates]], [[Webhooks]], [[Audit log]], [[Container Registries]] | People, safety nets, automation and housekeeping. |

The bar at the top shows where you are, who you are signed in as, and three buttons: [[Security]] (your own password and two-factor sign-in), the theme switch (dark or light), and [[Sign out]].

> **Tip** The documentation has a search box at the top of its left-hand column. Type a few words (for example `restore`, `wildcard` or `catch-all`) and choose a result to jump to that section.

## The ideas behind it

**Container.** A program running in isolation, started from an *image*. Applications, databases, the mail server and the panel itself are all containers. You rarely need to touch them directly; [[Containers]] lets you look if you want to.

**Application.** Something you deploy: a website, an API, a worker. It comes from a ready-made image, an uploaded archive, a Git repository or a compose file ([Applications](/docs/applications)).

**Deployment.** One attempt to build and start an application. Every deployment is kept with its log, so you can see what happened and go back to an earlier one ([Git repositories and deployment history](/docs/git-and-deployments)).

**Project.** A label that groups applications. Nothing more.

**Domain.** A name such as `shop.example.com` that you point at an application. The panel puts a web server (NGINX) in front of your applications and routes each name to the right one ([Domains](/docs/domains)). **Certificates** give those names HTTPS ([SSL certificates](/docs/ssl)).

**Role and permission.** What each person may do. A permission is one capability (such as "deploy applications"); a role is a bundle of them. Six roles come ready-made and you can change them ([Users, roles and permissions](/docs/users-permissions)).

**The host agent.** A small program that is the only part allowed to talk to Docker. The panel asks it to start, stop and inspect things. If the agent stops, the panel can no longer see or change containers, and an alert tells you ([Monitoring and alerts](/docs/monitoring-alerts)).

## How the panel looks after you

- **Everything you change is recorded** in the [[Audit log]], with who did it. Passwords, tokens and keys are never recorded.
- **Secrets are stored encrypted** (environment variables marked secret, registry logins, database passwords, backup credentials). Passwords are hashed, not stored.
- **Risky actions ask again.** Opening a terminal, applying an update and restoring a backup ask for your password or for you to type the name of what you are about to change.
- **Backups are encrypted** and can be sent off the server ([Backups and restore](/docs/backups)). A copy of the installation's `MASTER_KEY` kept somewhere else is the one thing nobody can recreate for you.

## Where to go next

- New installation: [Installing the panel](/docs/installation), then [Quick start](/docs/quick-start).
- Putting something online: [Applications](/docs/applications), [Domains](/docs/domains), [SSL certificates](/docs/ssl).
- Keeping it safe: [Backups and restore](/docs/backups), [Account security](/docs/account-security), [Monitoring and alerts](/docs/monitoring-alerts).
- Something is wrong: [Troubleshooting](/docs/troubleshooting).
- Exact names and numbers: [Reference](/docs/reference).
