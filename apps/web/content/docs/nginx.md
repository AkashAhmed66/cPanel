NGINX is the web server that sits in front of everything the panel runs. It is the only part of the panel that listens on ports 80 and 443: every visit to the panel, to your websites and to the webmail goes through it. You do not write NGINX configuration by hand. The panel generates it from your domains, tests it, and loads it, and the NGINX page shows you exactly what it did, lets you go back to an earlier version, and shows the logs.

Most of the time you never need this page. Open it when you want to know what is live, when a change was rejected, when you need to undo something, or when you are looking for errors.

## Before you start

| To do this | You need | Default roles that have it |
| --- | --- | --- |
| See the version history, each version's files and the live configuration | `domains:view` | administrator, super admin, developer, email admin, viewer |
| Re-apply the configuration; read the error log and a domain's logs | `domains:manage` | administrator, super admin |
| Roll back to an earlier version; write and approve custom snippets | `settings:manage` | administrator, super admin |

Open [[NGINX]] in the sidebar. The page has a button [[Re-apply configuration]] (for people with `domains:manage`), a line explaining that every change is tested with `nginx -t` before a graceful reload, and three tabs: [[Version history]], [[Live configuration]] and [[Error log]].

## What the panel generates

There are two layers of configuration.

**The fixed part** is shipped with the panel and is the same on every installation. It defines:

- a default site on port 80 that answers for any name the panel does not know. It serves the panel itself (interface, API, terminal socket and database tools), with browser protection headers and gzip compression for the panel's own pages;
- the answer to Let's Encrypt HTTP challenges, for every host, from a shared folder;
- a default site on port 443 that **refuses the TLS handshake** for names without a certificate, so a visitor is never shown another site's certificate;
- shared settings: the rate-limit zone used by sites that turn rate limiting on, WebSocket upgrade handling, and the resolver that makes NGINX look up containers by name again every few seconds, so a recreated application is found without restarting NGINX.

It ends by including every file in the panel's site folder.

**The generated part** is one file per domain, named `<domain>.conf`, written by the panel into that folder. A domain gets a file when it is verified and serves something: an application with a port, the panel, the webmail, or a redirect. Domains that serve nothing have no file. After every change the panel builds the complete set again from its database, so the set always matches your current settings.

## What is in a site file

Every file starts with a comment saying it is generated and that manual edits are overwritten. Then:

**Port 80 server**

- `server_name` listing the domain and its alternative names.
- A per-domain access log `/var/log/nginx/<domain>.access.log`.
- The challenge location for Let's Encrypt.
- If the domain has a certificate and "Redirect HTTP to HTTPS" is on: a 301 redirect to the HTTPS address. Otherwise the site itself (so the domain is served over plain HTTP).

**Port 443 server** (only when the domain has an active certificate)

- `listen 443 ssl` with HTTP/2, the certificate and key files from the panel's certificate folder, TLS 1.2 and 1.3, a shared session cache, session tickets off.
- The HSTS header when it is enabled.
- The site itself, and the approved custom snippet if there is one.

**The site itself** depends on what the domain serves:

| Serves | What is generated |
| --- | --- |
| An application | A proxy to the application's alias on the internal network and its port, with the usual forwarding headers (`Host`, the visitor's address, protocol), a 60 second read timeout, upload limit, gzip, optional rate limit, extra headers, optional static caching, and WebSocket upgrade by default. |
| The panel | Proxies to the panel's web and API containers, with a long timeout for terminal sockets, the database admin tool path (checked against the panel session first), and the security headers. |
| The webmail | A proxy to the webmail container. |
| A redirect | A single rule that answers every request with the redirect (301 or 302) to the target and the original path. |

The options behind these (upload size, gzip, headers, redirect, caching, aliases) are explained on [Domains](/docs/domains#per-domain-options). If a domain has a redirect, it wins over everything else; then the panel; then the webmail; then the application.

## Read the live configuration

The [[Live configuration]] tab shows the site files that are on disk right now, one block per file with its name above it. Use it to check what NGINX is really running. It shows "No generated sites" with a hint when no domain serves anything yet. If the panel cannot read it, you see "Could not read the live configuration."

This tab shows only the generated sites. The fixed part is not editable from the panel and is not shown.

## Test, then reload

Every change to domains, certificates, aliases, options and snippets ends with the same safe sequence, carried out by the panel's host agent:

1. All the current site files are written next to the old ones, replacing them. Files for domains that no longer serve anything are removed.
2. NGINX runs `nginx -t`, its own syntax and consistency test of the whole configuration, including the fixed part and the certificate files.
3. If the test passes, NGINX is told to reload **gracefully**: new connections use the new configuration while existing ones finish normally, so visitors do not see an interruption.
4. If the test fails, or the reload fails, the previous files are put back and NGINX keeps serving them. The panel reports "nginx rejected the configuration; the previous configuration is still live." followed by NGINX's message.

Because of this, a mistake in a domain setting or a snippet cannot take your sites down. The change that caused the rejection is also undone in the panel (for example a snippet stays a draft, an option goes back to its old value, a certificate is not installed).

Changes are queued: two changes at the same time are applied one after another.

Limits applied by the agent: at most 500 site files, each at most 256 KB, with no binary data, and file names of the form `<name>.conf`.

### Re-apply the configuration

[[Re-apply configuration]] builds and pushes the files again from the current settings, using the same test-then-reload steps. It shows "Configuration re-applied". Use it after something outside the panel changed (for example you restarted NGINX container with an empty site folder) or to retry after fixing a cause for a rejection. If nothing differs from the last applied version, no new version is recorded.

## Version history and rollback

Every time the panel pushes a configuration, it saves a version with a number, the set of files, who did it, a note saying why, and the result. The [[Version history]] tab lists them newest first and refreshes every 10 seconds.

Each row shows:

- the version number (`#12`),
- a label **applied**, or **rejected by nginx** for one that failed the test,
- the note, for example "assigned shop.example.com to Shop", "Let's Encrypt certificate for shop.example.com", "settings for shop.example.com", "renewed certificate for shop.example.com" or "rollback to #8",
- the time and the number of sites it contained.

Click a row to open it. You see each file's content. A rejected version also shows NGINX's error output in red. Rejected versions were never live; they are kept so you can see what went wrong.

A version is only saved when the result differs from the last applied version, so repeated no-op applies do not fill the list. The list is not pruned by the panel.

### Roll back to an earlier version

1. On the [[Version history]] tab, find the version you want. Only versions labelled applied have a button.
2. Click [[Roll back]] on that row (this needs `settings:manage`).
3. A dialog explains: this pushes that version's configuration live (tested first), and it is a temporary revert, because the next domain or certificate change regenerates the configuration from the current settings. Confirm with [[Roll back]] in the dialog.
4. The toast says "Rolled back". A new version is added with the note "rollback to #N", and it is tested like any other: if NGINX rejects it (for example because a certificate file it names was removed since), nothing changes and you get the NGINX message.

> **Important** A rollback does not change the panel's settings. Domains, options and certificates stay as they are; only the files NGINX uses are swapped. Treat it as a quick way to get back to a working state while you find out what went wrong, then fix the cause in the domain settings. The next change you make regenerates everything from the settings and the rollback is gone.

## Read the logs

NGINX keeps two kinds of log in the proxy container.

| Log | What it holds | Where to read it |
| --- | --- | --- |
| Error log (the whole proxy) | NGINX errors: failed upstream connections, rejected handshakes, configuration warnings, 502 causes. | The [[Error log]] tab on this page (refreshes every 5 seconds, shows the last 300 lines, or "No errors logged."), or a domain's Logs tab. |
| Access log, one per domain | One line per request to that name: time, visitor address, request, status, size. | The domain's page: tab [[Logs]], then [[Access log (this domain)]] in **Log type**. |

Reading logs needs `domains:manage`. Without it the tabs say "Logs are limited to domain managers". The panel reads at most the last 512 KB of a log file and at most 2,000 lines on request (the interface asks for 300), so reading logs is always quick, even when files are large. A log that does not exist yet shows "No entries yet." The panel itself has no setting to rotate or delete these files.

## What can never be edited

- **The fixed part of the configuration** (the default sites, shared settings, the way the site folder is included). It changes only when the panel is updated, or by editing the files on the server, which the panel does not support and a later update may overwrite.
- **The generated site files.** There is no editor for them, and anything you change by hand on disk is overwritten at the next apply (the first line of every file says so).
- **Anything outside the domain's HTTPS block** through snippets. A custom snippet is placed inside the HTTPS server only.
- **Certificate, log and listener settings**, and directives that could read or write files, load code or change who is listening: they are refused in snippets (see the next section).
- **Old versions.** They are a record. You can roll back to one, but not edit it.

## How custom snippets are validated

A domain's [[Advanced]] tab can hold a custom snippet (see [Domains](/docs/domains#custom-nginx-snippets)). There are three checkpoints between your text and a live site.

1. **When you save the draft.** The panel refuses a snippet that is longer than 16 KB, contains control characters, has unbalanced braces or quotes ("Unbalanced braces or quotes in the snippet", or "Unbalanced braces: the snippet closes a block it did not open"), or uses a directive on the forbidden list ("The directive `x` is not allowed in custom snippets"). Comments are ignored by this check, but the check is on the text, so a forbidden word followed by a space inside a quoted string is also refused.
2. **When you approve it.** The check runs again, then the site is regenerated with the snippet and the whole configuration is tested by NGINX (`nginx -t`). If the test fails, the snippet is not approved and the old configuration stays. The failed attempt appears in the version history as "rejected by nginx" with NGINX's message.
3. **Every later regeneration.** Each time the site is generated, the snippet is checked once more. An approved snippet is only included while it stays approved; editing it withdraws the approval and removes it from the live site until you approve again.

The forbidden directives are `include`, `alias`, `root`, `load_module`, `ssl_certificate`, `ssl_certificate_key`, `ssl_trusted_certificate`, `ssl_dhparam`, `ssl_password_file`, `access_log`, `error_log`, `server_name`, `listen`, `server`, `upstream`, `http`, `events`, `proxy_cache_path`, `client_body_temp_path`, `proxy_temp_path`, `auth_basic_user_file`, `auth_request`, `fastcgi_pass`, `uwsgi_pass`, `scgi_pass`, `perl`, `perl_set`, `js_import`, `js_content`, `js_set`, `resolver`, `user`, `pid`, `lock_file`, `working_directory`, `env`, `daemon`, and anything with `_by_lua` in the name or starting `lua_`.

A snippet needs a certificate on the domain, since it lives in the HTTPS server block. Both saving and approving need `settings:manage`.

## What happens behind the scenes

- The panel (API) builds the files and sends them to the host agent over its private connection. The agent is the only component that touches NGINX's files and runs `nginx -t` and reload; it validates site names and domain names again, so nothing unchecked reaches a file.
- Header names and values, redirect targets, upload sizes and domain names are validated before they are written into a file, so a value cannot close a string or add a directive.
- Every applied or rejected change is stored as a version and written to the [[Audit log]] (applied, failed, rollback), with the person who triggered it, or empty for automatic actions such as scheduled certificate renewals. A rejected apply also raises the webhook event `nginx.apply.failed` (see [Webhooks](/docs/webhooks)).
- NGINX reaches applications by name on the shared network and looks the name up again every few seconds, so restarting or redeploying an application does not require a reload.
- The panel's own address (when a domain is made the panel) uses the same files as any other domain, with the panel's security headers and a Content Security Policy.

## Limits and good to know

- One site file per domain; at most 500 files in total.
- Log reads: at most 2,000 lines (300 in the interface) and 512 KB per read.
- Gzip applies to text, CSS, JavaScript, JSON, XML and SVG. The panel's own pages and API are compressed by the fixed part.
- Upload size defaults to 10 MB per site (up to 1024). The panel's own default site accepts larger bodies because application uploads are capped by the API at 256 MB.
- When no certificate exists, only port 80 is configured for the domain. Port 443 for that name refuses the connection.
- If the NGINX container itself is down, the panel and all sites are unreachable. Check it from the server with `docker compose ps` and `docker compose logs nginx`. See [Troubleshooting](/docs/troubleshooting).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "nginx rejected the configuration; the previous configuration is still live." | NGINX's test failed for the new files. | Read the text after it; open the rejected version to see the files. Fix the domain setting or snippet that caused it. |
| A version labelled "rejected by nginx" | The same, recorded for the record. | Open the row to see NGINX's error. |
| "The directive `x` is not allowed in custom snippets" | The snippet uses a forbidden directive. | Remove it, or use a domain option instead. |
| A rollback was rejected | The old version refers to a file (such as a certificate) that no longer exists. | Fix the current settings instead, or roll back to a more recent version. |
| The Live configuration tab shows nothing | No domain serves an application, panel, webmail or redirect. | Point a domain at something. |
| A change I made disappeared after a rollback and another edit | Rollback is temporary. | Change the settings, not just the files. |
| Error log shows `connect() failed` or 502 for a site | The application is stopped or its port is wrong. | Check the application, and its port in settings. |
| Logs show "Logs are limited to domain managers" | Missing `domains:manage`. | Ask an administrator. |
| The site shows the panel instead of the application | The domain has no site file (no port, not assigned), so the default site answers. | See [Domains](/docs/domains#point-a-domain-at-an-application). |
| Browser says the connection was refused or reset on HTTPS | The name has no certificate, so port 443 refuses it. | Get a certificate (see [SSL certificates](/docs/ssl)). |

## Related pages

- [Domains](/docs/domains): everything that produces site files.
- [SSL certificates](/docs/ssl): certificates that NGINX serves.
- [Audit log](/docs/audit-log): the record of applies and rollbacks.
- [Troubleshooting](/docs/troubleshooting): problems across the panel.
