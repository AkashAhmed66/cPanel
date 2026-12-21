Everyone who signs in to the panel is a user, and every user has exactly one role. A role is a named list of permissions, and a permission is one capability such as "deploy applications" or "manage mail". What a person sees in the sidebar and what they are allowed to do follow from their role. This page explains how to add people, how to give them the right amount of access, and what every permission means.

Open [[Users & Permissions]] in the sidebar (under Settings) to manage users and roles. Your own password and two-factor sign-in are on a different page: see [Your account and sign-in security](/docs/account-security).

## Before you start

| Task | Permission needed | Default roles that have it |
| --- | --- | --- |
| See the [[Users & Permissions]] page, the user list and the roles | `users:view` | super_admin, administrator |
| Add, disable, enable, delete a user, or change a user's role | `users:manage` | super_admin, administrator |
| Edit what a role may do | `roles:manage` | super_admin only |

Things to know first:

- **You only see what your role allows.** If [[Users & Permissions]] is missing from your sidebar, your role does not include `users:view`.
- **Users are created with a password you choose.** The panel does not send invitation emails. Tell the person their password through a channel you trust, and ask them to change it on the [[Security]] page after the first sign-in.
- **There is no self-service sign-up and no forgotten-password email.** If someone forgets their password, a user with a shell on the server resets it (see [Your account and sign-in security](/docs/account-security#if-you-lose-your-password-or-your-authenticator)).
- **Roles are global.** A role cannot be limited to certain applications or domains. If someone may deploy applications, they may deploy all of them.

## The six built-in roles

Six roles exist on every installation. You cannot add a seventh, rename a role or delete one; you can change what five of them are allowed to do (see [Edit what a role may do](#edit-what-a-role-may-do)). The table shows the defaults a new installation starts with.

| Role | What it is for | Permissions by default |
| --- | --- | --- |
| `super_admin` | The owner of the installation. The only role that can edit roles and apply updates. | All 30 permissions. Cannot be edited. |
| `administrator` | Day-to-day administration of everything except the most dangerous controls. | Everything except `roles:manage`, `terminal:use` and `updates:manage`. |
| `developer` | Ships and runs applications and pipelines. | `server:view`, `docker:view`, `apps:view`, `apps:manage`, `apps:deploy`, `databases:view`, `domains:view`, `pipelines:view`, `pipelines:manage`, `pipelines:run` |
| `database_admin` | Looks after databases. | `server:view`, `docker:view`, `databases:view`, `databases:manage` |
| `email_admin` | Looks after the mail server, mail domains and mailboxes. | `server:view`, `mail:view`, `mail:manage`, `domains:view` |
| `viewer` | Read-only access to operational pages. | Every `:view` permission except `users:view`, `audit:view`, `updates:view` and `webhooks:view`. |

What this means in practice:

- A **developer** can create, configure, deploy, roll back, start and stop applications, edit their environment variables, use the [[File Manager]], and build pipelines. They can see databases and domains but not change them, and they cannot open a terminal, manage backups or see who the other users are.
- A **database administrator** can create and manage databases and look at containers and server metrics, but cannot see applications.
- An **email administrator** can run the whole mail system and look at domains (mail needs DNS records), but cannot change domains or DNS.
- A **viewer** can see applications, containers, databases, mail, domains, backups, pipelines and alerts, but cannot change anything, and cannot see the user list, the audit log, updates or webhooks, because those can reveal sensitive information.
- An **administrator** can do nearly everything: but not edit roles, not open terminals and not apply updates. These three are kept for the `super_admin` on purpose, because each one can be used to gain more power.

> **Note** The defaults are what a fresh installation seeds. If someone has edited a role, the [[Users & Permissions]] page shows the current number of permissions on each role card, and the edit window shows exactly which boxes are ticked.

## Add a user

You need `users:manage`.

1. Open [[Users & Permissions]] in the sidebar.
2. At the top of the page, fill in the form: [[Email]], [[Password (min 10)]] and [[Role]].
3. Choose the role from the drop-down. The default is `viewer`, the safest choice.
4. Select [[Add user]].
5. A message says "User created". The new user appears in the table with 2FA **Off** and Status **Active**.
6. Give the person their email and password. They sign in at the panel's address.

The form fields:

| Field | What it does | Rules |
| --- | --- | --- |
| [[Email]] | The person's sign-in name. | Must be a valid email address and must not be used by another user. The address does not need to receive mail. Type it exactly as you will tell the person to type it. |
| [[Password (min 10)]] | The first password. | At least 10 characters. There are no other composition rules (no digits or symbols are required), so choose a long random password and ask the person to change it. |
| [[Role]] | The role the user starts with. | One of the six built-in roles. Only a `super_admin` can create another `super_admin`. |

Errors you may see:

| Message | Cause |
| --- | --- |
| `Email already in use` | Another account has this address. |
| `Password must be at least 10 characters` | The password is too short. |
| `Unknown role` | The role name is not one of the six. |
| `Only a super admin can do that to a super admin account` | You tried to create a `super_admin` without being one. |

## Change a user's role

1. Open [[Users & Permissions]] in the sidebar.
2. In the users table, the role of every other person is a drop-down list. Choose the new role. (You cannot change your own role, so your own row shows plain text.)
3. A message says "User updated". The change applies on the person's next request: they do not need to sign in again, and their open sessions are not ended.

Only people with `users:manage` see the drop-down. The same change can be made through the API (`PATCH /api/users/<id>` with `{"role": "developer"}`), but because `users:manage` can never be put in an API token (see [Permissions that can never go into an API token](#permissions-that-can-never-go-into-an-api-token)) that call needs a signed-in browser session.

The rules in [Rules that prevent privilege escalation](#rules-that-prevent-privilege-escalation) apply to every role change.

A role change takes effect on the person's next request: the panel looks up the role's permissions on every request, so they do not need to sign in again. Their open sessions are not ended by a role change, and their sidebar updates the next time the page loads.

## Disable, enable and delete a user

You need `users:manage`. In the user table each row except your own has two buttons in the Actions column.

**Disable a person** (they keep their account but cannot use it):

1. Open [[Users & Permissions]].
2. In the person's row select [[Disable]].
3. The Status column changes to **Disabled** and the message "User updated" appears.

Disabling signs the person out everywhere at once: all their sessions are revoked, and they cannot sign in until you enable them again. Their API tokens stop working too, because a token is accepted only while its owner is active. Their data (the audit log entries they created, for example) stays.

**Enable** the person again with [[Enable]] in the same place. They sign in with their old password. Two-factor sign-in, if they had it, is still on.

**Delete a person** (permanent):

1. In the person's row select [[Delete]].
2. A confirmation asks "Delete" followed by their email, and says "This permanently removes the user and ends their sessions."
3. Select [[Delete user]].

Deletion cannot be undone. Create a new user if the person returns; the new account has none of the old history attached.

Rules that apply:

- **You cannot disable or delete yourself from the page**: your own row shows no buttons.
- **The last active `super_admin` cannot be disabled, demoted or deleted.** The error is `Cannot remove the last super admin`. Create a second `super_admin` first.
- **Only a `super_admin` can disable or delete a `super_admin`.** The error is `Only a super admin can do that to a super admin account`.

When in doubt, disable rather than delete: it is immediate and reversible.

## Edit what a role may do

You need `roles:manage` (by default only the `super_admin`).

1. In [[Users & Permissions]], scroll to the [[Roles]] heading. Each role is a card showing its name and its number of permissions.
2. On the role you want to change, select [[Edit permissions]]. The `super_admin` card has no button because its permissions cannot be changed.
3. A window titled "Edit" followed by the role name lists every permission as a checkbox, in two columns, using the raw permission names.
4. Tick or untick boxes.
5. Select [[Save]]. A message says "Role updated". Select [[Cancel]] to leave without saving.

The change applies to everyone who has that role, on their next request.

Two rules limit what you can save:

- **You can only grant permissions that you hold yourself.** If you tick a permission you do not have, saving fails with `You cannot grant permissions you do not have (<names>)`. Because the form saves the whole list, this also happens when the role already contains a permission that you lack.
- **The `super_admin` role is immutable.** An attempt through the API returns `super_admin permissions are immutable`.

If you remove `users:view` from a role, the people in it lose access to this page. If you remove everything, their sidebar shows only [[Overview]], [[Documentation]] and [[API Tokens]], which need no permission. The panel has no "reset to defaults" button: if you need to restore a role, tick the boxes listed in the table above.

> **Warning** Be careful editing `administrator`. If you give it `roles:manage`, `terminal:use` or `updates:manage`, every administrator can use those controls, and an administrator who can edit roles can raise any role up to their own level.

## Rules that prevent privilege escalation

The panel is built so that being allowed to manage users never becomes a way to become more powerful than you are.

1. **Only a super administrator can create or change a super administrator.** Creating a `super_admin`, changing someone to or from `super_admin`, and disabling or deleting a `super_admin` are all refused for anyone else with `Only a super admin can do that to a super admin account`.
2. **Nobody changes their own role.** The error is `You cannot change your own role`. Ask another person with the right to do it.
3. **You cannot grant permissions you lack.** Editing a role refuses permissions outside your own set.
4. **There is always one super administrator.** The last active one cannot be removed.
5. **Some permissions cannot be delegated to scripts at all** (see the next section).
6. **Denied attempts are recorded.** A request that a permission check refuses is written to the [[Audit log]] as `permission.denied` with the route and the permission that was missing. Creating users, changing users and editing roles are recorded as `user.created`, `user.updated`, `user.deleted` and `role.updated`. Passwords are never written to the log.

## Permissions that can never go into an API token

An API token (see [API tokens and the API](/docs/api-tokens)) carries a chosen subset of its owner's permissions. Seven permissions can never be put in a token, and are removed from a token even if it was created with them:

| Permission | Why it is excluded |
| --- | --- |
| `users:manage` | A leaked token could create administrators. |
| `roles:manage` | A leaked token could rewrite roles. |
| `terminal:use` | Opening a shell in a container needs your password at the time, not a stored credential. |
| `updates:manage` | Updating runs code on the server as root. |
| `webhooks:manage` | A webhook endpoint receives events from the whole panel. |
| `webhooks:view` | The list shows delivery details of the same. |
| `alerts:manage` | Alert channels send messages to outside systems. |

A token's real permissions are the intersection of three things: the scopes chosen when it was created, what its owner's role allows today, and this exclusion list. If you lower someone's role, their tokens lose the same permissions immediately. Account, token and terminal routes accept a signed-in session only, never a token.

## Every permission explained

The panel has 30 permissions. They follow a pattern: `area:view` lets you look, `area:manage` lets you change, and a few areas have a third level for the dangerous action.

### Server and Docker

| Permission | What it lets someone do |
| --- | --- |
| `server:view` | See the server's CPU, memory, disk and network figures on [[Overview]], and the history charts. |
| `docker:view` | See [[Containers]], [[Images]], [[Volumes]], [[Networks]] and [[Processes & Ports]]; read container logs and live statistics. |
| `docker:manage` | Start, stop, restart or remove any container, delete images, remove unused images, and delete volumes and networks. This reaches containers the panel did not create. |

### Applications and deployments

| Permission | What it lets someone do |
| --- | --- |
| `apps:view` | See [[Applications]], [[Git Repositories]] and [[Deployment History]]: the list, an application's details, its deployments and logs, its settings and environment variable names. |
| `apps:manage` | Create, edit and delete applications and projects, change environment variables and secrets, and use the [[File Manager]] to read and edit files in an application's volumes (files of a database need `databases:manage`). |
| `apps:deploy` | Deploy, upload a new build, roll back, start, stop and restart an application. Separate from `apps:manage` so that someone can release without being able to reconfigure. |

### Pipelines

| Permission | What it lets someone do |
| --- | --- |
| `pipelines:view` | See [[CI/CD Pipelines]], their runs and step logs. |
| `pipelines:manage` | Create, edit and delete pipelines, set pipeline secrets, and clear caches. |
| `pipelines:run` | Start, cancel and retry runs, and approve or reject a run that waits for approval. |

### Databases

| Permission | What it lets someone do |
| --- | --- |
| `databases:view` | See [[Databases]], their users, logs and statistics. |
| `databases:manage` | Create, change, start, stop and delete databases; create and delete database users; read connection details including passwords; download and delete database backups; open the admin tool. |

### Email

| Permission | What it lets someone do |
| --- | --- |
| `mail:view` | See [[Mail Server]], [[Mail Domains]], [[Mailboxes]], [[Forwarders]] and [[Mail Queue]], including DNS records and the deliverability check. |
| `mail:manage` | Install and remove the mail server, add and delete mail domains, create and change mailboxes, aliases, forwarders, catch-all and mailing lists, delete messages from the queue, and set up webmail. |

### Domains, DNS and certificates

| Permission | What it lets someone do |
| --- | --- |
| `domains:view` | See [[Domains]], [[DNS Management]], [[SSL Certificates]] and [[NGINX]] pages and the generated configuration and its history. |
| `domains:manage` | Add and delete domains, point a domain at an application, create and delete DNS zones and records, change or delete certificates, and read the NGINX logs. |
| `settings:manage` | Settings that change how the whole panel is served: the panel's own domain, DNS server settings, custom NGINX snippets and rolling back the NGINX configuration, and [[Container Registries]]. |

### Backups

| Permission | What it lets someone do |
| --- | --- |
| `backups:view` | See [[Backups]]: targets, schedules and the list of runs. |
| `backups:manage` | Create and delete targets and schedules, run a backup now, verify one, and delete runs. |
| `backups:restore` | Preview and restore from a backup. Kept apart because a restore overwrites live data. |

### Monitoring

| Permission | What it lets someone do |
| --- | --- |
| `alerts:view` | See [[Alerts]] and [[Alert rules]] and the banner on [[Overview]]. |
| `alerts:manage` | Create, change and delete rules, see and manage [[Channels]] (notification destinations), send a test notification, and silence alerts. |

### Updates and webhooks

| Permission | What it lets someone do |
| --- | --- |
| `updates:view` | See [[Updates]]: the running version and whether a newer one exists. |
| `updates:manage` | Check for, apply and roll back updates. Asks for your password. |
| `webhooks:view` | See [[Webhooks]], the event list and the delivery history. |
| `webhooks:manage` | Create, change and delete webhook endpoints. |

### People, audit and the terminal

| Permission | What it lets someone do |
| --- | --- |
| `users:view` | See [[Users & Permissions]] (users and roles), and the list of every person's API tokens through the API. Held back from `viewer` because it reveals who has access. |
| `users:manage` | Add, disable, enable and delete users and change their roles. |
| `roles:manage` | Edit what a role may do. |
| `audit:view` | Read the [[Audit log]]. Held back from `viewer` because it records who did what. |
| `terminal:use` | Open a shell inside an application or database container from [[Terminal]]. Needs your password each time. |

Two pages have no permission at all: [[Overview]] (what it shows depends on `server:view` and `alerts:view`) and [[API Tokens]] (any signed-in user manages their own tokens, but can only give a token permissions they hold). The [[Security]] page is also available to everyone for their own account.

### `users:view` and `users:manage`

The two are separate on purpose. `users:view` is a read-only right: the person can see the list of users with their role, whether two-factor sign-in is on and whether they are disabled, and the list of roles with their permission counts. They see no buttons that change anything. `users:manage` is the right to change: it adds the add-user form and the Disable, Enable and Delete buttons. It does not include editing roles (that is `roles:manage`). Having `users:manage` without `users:view` is a combination that does not work well, because the page itself is hidden from the sidebar without `users:view`.

## Recommended setups

| Person | Role | Notes |
| --- | --- | --- |
| The person who owns the server | `super_admin` | Keep two. Turn on two-factor sign-in for both. |
| A trusted colleague who runs the server | `administrator` | Cannot edit roles, open terminals or update the panel. |
| A developer who deploys the company's sites | `developer` | Can deploy and configure applications, but not touch databases, domains, backups or mail. Add `databases:manage` through a role edit only if they must create databases. |
| Someone who only looks after databases | `database_admin` | Sees containers and server metrics too, no applications. |
| Someone who handles mail only | `email_admin` | They can run mail but cannot change domains or DNS. |
| Support staff or a manager who needs to look | `viewer` | Read-only on operational pages. No audit log, users, updates or webhooks. |

Good habits:

- Give each person their own account; do not share one.
- Start with the smallest role that works. Adding a permission later is easy; discovering a damaging one was never needed is not.
- Turn on two-factor sign-in for everyone who holds `super_admin`, `administrator` or any `:manage` permission.
- Disable accounts of people who leave the same day; check the [[Audit log]] for what they did.
- Use an API token with only the scopes a script needs instead of giving a script a person's password.

## What happens behind the scenes

Users, their roles and each role's permission list are stored in the panel's PostgreSQL database. Passwords are hashed with Argon2id and cannot be read back. When a request arrives the panel finds the session, loads the user and then loads the user's role to get the current permissions. Every action is guarded by one permission; a missing permission returns `Insufficient permissions`. Because the role is read on every request, editing a role or changing a user's role takes effect at once without signing anyone out.

The six role names are fixed in the code and seeded when the panel first starts. The sidebar is filtered in the browser from the same permission list, so a menu entry for something you cannot do does not appear; the server enforces the rule independently.

## Limits and good to know

- Passwords: at least 10 characters; no maximum set by the panel and no complexity rule.
- Six roles, fixed names. You cannot create custom roles, only change the permissions of five of them.
- The user table has no search, paging or sorting.
- There is no "last signed in" column and no list of someone's open sessions.
- Disabling or deleting a user signs them out of all sessions at once.
- Changing a role does not sign the person out; the new permissions apply on their next request.
- Creating, changing and deleting users, and editing roles, are audited. The audit entry for a new user does not contain the password.
- A user's email address cannot be changed after creation; create a new account if it must change.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| [[Users & Permissions]] is not in my sidebar | Your role lacks `users:view` | Ask a `super_admin` or `administrator` to change your role or the role's permissions. |
| `Insufficient permissions` on a page or action | Your role lacks the permission the action needs | See the permission tables above and ask for the specific permission. |
| [[Edit permissions]] is missing on role cards | You do not have `roles:manage` | Only a `super_admin` has it by default. |
| `You cannot grant permissions you do not have (...)` when saving a role | The ticked list contains a permission you do not hold | Untick it, or ask someone who holds it to save the role. |
| `You cannot change your own role` | The panel refuses self-promotion | Ask someone else. |
| `Cannot remove the last super admin` | It is the only active super administrator | Create another `super_admin` first. |
| `Only a super admin can do that to a super admin account` | The target or the new role is `super_admin` and you are not one | A `super_admin` has to do it. |
| A new user cannot sign in | Wrong email or password, or the account is disabled | The sign-in page gives the same message for all three: `Invalid email or password.` Check the Status column. |
| Someone is locked out of their account | Five failed sign-ins in fifteen minutes | Wait fifteen minutes, or see [Your account and sign-in security](/docs/account-security#the-sign-in-rate-limit-and-lockout). |

## Related pages

- [Your account and sign-in security](/docs/account-security): passwords, two-factor sign-in and sessions.
- [API tokens and the API](/docs/api-tokens): scopes and limits for scripts.
- [Audit log](/docs/audit-log): reading what users did.
- [Reference](/docs/reference): permissions and the glossary in one place.
