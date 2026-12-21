A domain is a name such as `shop.example.com` that you point at something the panel serves: an application, the panel itself, the webmail, or another address. The panel puts a web server (NGINX) in front of everything it runs, and each domain you add here becomes one NGINX site that sends visitors to the right place, over HTTP or HTTPS.

Adding a domain is always the same short path: add the name, prove you own it, point it at an application, and (usually) turn on HTTPS. The **Add a domain** wizard walks you through these steps; the domain's own page lets you change anything afterwards. This page covers the names themselves and how they are routed. Certificates have their own page ([SSL certificates](/docs/ssl)), as do the DNS records ([DNS management](/docs/dns)) and the web server configuration the panel generates ([NGINX](/docs/nginx)).

## Before you start

| To do this | You need | Default roles that have it |
| --- | --- | --- |
| See domains, their status and the health check | `domains:view` | administrator, super admin, developer, email admin, viewer |
| Add, verify, change, assign and remove domains; read a domain's logs | `domains:manage` | administrator, super admin |
| Make a domain the panel's own address; write and approve custom NGINX snippets | `settings:manage` | administrator, super admin |

You also need:

- **A name you control.** For a real name you must be able to add a DNS record at wherever the name's DNS is hosted (your registrar, a DNS provider, or this panel's own DNS server, see [DNS management](/docs/dns)).
- **An application to point at**, if you want to serve one. It must have a container port set (open the application, then its settings), so the proxy knows where to send traffic. Applications made from a compose file also need a service to expose. See [Applications](/docs/applications).
- **A server that visitors can reach.** Ports 80 and 443 must be open to the internet, and the name's `A` record must point at the server's public address. The panel shows the address it expects when `PANEL_PUBLIC_IP` is set in the installation's `.env` file.

Open [[Domains]] in the sidebar to see the list. Each row shows the name, a coloured dot, what the domain does and its certificate.

| Dot | Meaning |
| --- | --- |
| Amber, text "waiting for DNS verification" | The name has been added but ownership is not proven yet. |
| Grey, text "not pointed at an application" | Verified, but nothing is served on it. |
| Amber with an application name | Served over plain HTTP (no certificate). |
| Green with an application name | Served and has a certificate. |

The second line of each row says "No certificate (HTTP only)" or shows the certificate type and how long it has left. The [[Open]] button appears on rows that point at an application and opens the site in a new tab.

## Add a domain

1. Open [[Domains]] in the sidebar and click [[Add domain]]. The page is titled **Add a domain** and shows five steps: Domain, Verify, Application, HTTPS and Done.
2. In **Domain name**, type the full name, for example `app.example.com`, and click [[Continue]].
3. The panel creates the domain and moves to verification (see the next section). Names ending in `.localhost` are verified automatically and skip that step.
4. After verification you choose an application, then a certificate. Each step is saved when it completes, so you can leave the wizard and carry on from the domain's page. The buttons [[Finish later]], [[Skip for now]] and [[Skip]] take you to the domain's page without completing the step.
5. On the last screen the panel shows what was done: ownership verified, the application the domain is routed to, whether HTTPS is on, and what the proxy answered when it was asked about the site. Use [[Open site]] to visit it, or [[Domain settings]] to open the domain's page.

### Rules for domain names

The panel lower-cases what you type, removes spaces at the ends and a trailing dot, and then checks it.

| Rule | Detail |
| --- | --- |
| Length | At most 253 characters. |
| Labels | Letters, digits and hyphens, at most 63 characters each, not starting or ending with a hyphen. |
| Last label (the top-level domain) | Letters only, 2 to 63 characters. A name whose last label contains digits or hyphens (such as `xn--` forms) is refused. |
| Local names | `localhost` and any name ending in `.localhost` are accepted. |
| Wildcards | A name containing `*` is refused: "A domain name cannot contain *. Add the plain name (for example example.com); a wildcard certificate for *.example.com is requested from its HTTPS settings". Wildcards are for certificates, not for domain names (see [SSL certificates](/docs/ssl#get-a-trusted-free-certificate)). |
| Duplicates | "That domain is already added". |

An invalid name gives: "Enter a valid domain name such as app.example.com".

## Prove you own the domain

Before a domain can serve anything or get a certificate, you prove you control its DNS. The panel gives you a TXT record to publish.

1. After you add a domain, the wizard shows **Prove you own** the name, with a **Type** (always `TXT`), a **Name** and a **Value**. On the domain's page the same details are in the **Verify ownership** box on the [[Overview]] tab. The name is `_panel-challenge.<your domain>` and the value is `panel-verify=` followed by a random token that belongs to this domain.
2. At your DNS provider, create a TXT record with exactly that name and value. Use the copy buttons next to each field to avoid typing mistakes. Many providers want only the part before your domain in the name field (`_panel-challenge.app` for `app.example.com` in the zone `example.com`).
3. While you are there, also create an `A` record for the domain pointing at the server. The wizard shows the address when the panel knows it. Let's Encrypt needs this to issue a certificate later.
4. Click [[Check now]]. The panel asks DNS for the TXT record, using the DNS resolver of the server the panel runs on, and compares what it finds.
5. On success the domain becomes **Verified** and the wizard moves to the next step. On the domain's page you see "Domain verified".

DNS changes can take a few minutes to be visible. You can leave and click [[Check now]] again later; nothing expires. Verification is a one-way step: a verified domain does not go back to pending.

If this domain's DNS is hosted on this panel's own DNS server (see [DNS management](/docs/dns)), the Verify ownership box offers a button named after the zone, "Create this record in" followed by the zone name. It creates the TXT record for you, and an `A` (or `AAAA`) record pointing to `PANEL_PUBLIC_IP` when that is set, both with a TTL of 5 minutes. If no server address is configured the panel tells you that no `A` record was created. The check itself still goes through public DNS, so the domain's nameservers must already point at this server.

### Local names

Names ending in `.localhost` resolve to your own computer in browsers, so there is nothing to prove. They are verified immediately. They are useful to try the panel on a laptop or in a test installation. Local names cannot get a Let's Encrypt certificate (use a self-signed one) and are not reachable from other machines.

## Point a domain at an application

1. Open the domain's page (click it in the [[Domains]] list). On the [[Overview]] tab, the **Application** box lists your applications. It appears once the domain is verified.
2. Choose the application. Applications with a container port show it, for example "(port 3000)".
3. Click [[Point domain here]].
4. The panel connects the application's running container to the shared network the proxy uses, regenerates the NGINX configuration, tests it and reloads NGINX. The row in the Status box now shows the application and a **Proxy** line that says "Answering" with the HTTP status and response time once the proxy gets an answer.

To stop serving a domain without deleting it, click [[Stop serving]]. The site goes away, the domain stays verified and keeps its certificate.

The panel refuses to assign in these cases:

| Message | Cause and fix |
| --- | --- |
| Verify ownership of the domain before pointing it at an application | The domain is still pending. |
| Set the application's container port first (Application > Settings), so the proxy knows where to send traffic | The application has no port. Set it in the application's settings. |
| Choose which compose service to expose (Application > Settings > Service to expose) | A compose application needs a service to be named. |
| Application not found | The application was deleted. |

If NGINX rejects the new configuration, the assignment is undone and you see "nginx rejected the configuration; the previous configuration is still live", followed by NGINX's own message.

If an application is deleted, the panel removes it from every domain that pointed at it and regenerates the configuration. A domain whose application is stopped still answers, but the proxy returns an error (usually 502) until the application runs again.

> **Note** A domain serves one thing. If the domain is also the panel's address, the webmail address, or has a redirect, that takes priority over the application. The order is: redirect first, then panel, then webmail, then the application.

## HTTPS and force-HTTPS

The **HTTPS** tab of a domain is where certificates are managed. See [SSL certificates](/docs/ssl) for the full guide. Two settings there affect how the domain behaves:

- **Redirect HTTP to HTTPS** (on by default for new domains). When the domain has a certificate, every plain HTTP request is answered with a permanent redirect (301) to the same address over HTTPS. The status is shown on the [[Overview]] tab as "HTTP → HTTPS redirect". It has no effect while the domain has no certificate, and the page shows "—" in that case.
- **Send HSTS header** tells browsers to use HTTPS for this domain for one year (`max-age=31536000`). Turn it on only when you are sure HTTPS will keep working: browsers that have seen the header refuse plain HTTP for the whole year.

Both options appear on the **HTTPS** tab once a certificate exists.

## Alternative names (aliases)

An alias is another name that is served by the same site, for example `www.example.com` next to `example.com`.

1. Open the domain's page and go to the [[Advanced]] tab.
2. In **Alternative names** enter one name per line (spaces also separate names).
3. Click [[Save names]].

Rules, enforced by the panel:

- At most **5** alternative names per domain ("At most 5 alternative names").
- Each must be a valid domain name, and it cannot be the domain itself.
- Wildcards are refused: "Wildcard alternative names are not supported; use a wildcard certificate instead".
- A name cannot already be used by another domain or alias: "`name` is already used by `other`".

Aliases are written into the site's `server_name` and are included in certificates you request **afterwards**. A certificate that already exists does not change when you add an alias; re-issue it (the [[HTTPS]] tab) so it covers the new name. An alias does not need its own ownership check, so only add names whose DNS you control and that point at this server.

> **Tip** To send `www` to the main name instead of serving the same site on both, make `www.example.com` its own domain and give it a redirect (see below).

## Per-domain options

All of these are on the domain's [[Advanced]] tab and need `domains:manage`. Each change regenerates the site, tests it with NGINX, and reloads NGINX. If NGINX rejects it, the change is undone and the NGINX message is shown.

### Proxy options

| Setting | What it does | Default | Allowed values |
| --- | --- | --- | --- |
| [[WebSocket support]] | Passes the upgrade headers so WebSocket connections reach the application. | On | On or off |
| [[Gzip compression]] | Compresses text, CSS, JavaScript, JSON, XML and SVG responses. | On | On or off |
| Rate limit | One setting, labelled "Rate limit (10 requests/s per visitor, bursts of 20)": limits each visitor address to 10 requests per second, allowing a burst of 20 extra before the rest are refused. | Off | On or off |
| [[Max upload size]] | Largest request body NGINX accepts for this site, in MB. Larger uploads get HTTP 413. | 10 | Whole number from 1 to 1024 |

The upload size is saved when you leave the field. Rate limiting is shared across the whole site, not per URL.

### Response headers and caching

- **Cache static files (css, js, images, fonts) for 7 days.** Off by default. When on, NGINX caches responses for files ending in `css`, `js`, `mjs`, `png`, `jpg`, `jpeg`, `gif`, `svg`, `ico`, `webp`, `avif`, `woff`, `woff2`, `ttf` or `otf` and tells browsers to keep them for 7 days. It can also serve a stale copy if the application errors or times out. Responses carry an `X-Cache-Status` header showing HIT, MISS and so on.
- **Extra headers.** One header per line in the form `Name: value`, for example `X-Frame-Options: DENY`. Click [[Save headers]]. At most 10 headers. Header names are letters, digits and hyphens, starting with a letter. Values may not contain quotes, a backslash, `$`, `;`, `{`, `}` or control characters, and are limited to 512 characters. Headers are added to every response, including errors.

### Redirect this domain

Use this to move a domain, or to send `www` to the main site.

1. On the [[Advanced]] tab, find **Redirect this domain**.
2. Enter the target in [[Redirect target]], for example `https://www.example.com`.
3. Choose [[Redirect type]]: [[Permanent (301)]] (the default, cached by browsers and search engines) or [[Temporary (302)]].
4. Click [[Save redirect]]. To go back to serving the application, click [[Remove redirect]].

Every request is answered with the redirect to the target followed by the original path and query string. While a redirect is set it replaces the application, the panel and the webmail on this name, and none of the other proxy options apply to it. The target must be an `http://` or `https://` address with a real domain name (no IP address), without credentials, query string or fragment, and a plain path; it must be under 300 characters. Messages you may see include "Enter a full URL such as https://www.example.com" and "The redirect target must use a domain name".

> **Warning** A redirect takes priority over everything on that name. If you set one on the domain that serves the panel, that address stops showing the panel. The address you installed with (the server's own address) keeps working, because unknown hosts get the panel.

## Custom NGINX snippets

When the options above are not enough you can add your own NGINX directives to a domain, for example `add_header X-Frame-Options DENY;` or a `limit_except` block. This is deliberately a two-step process so that a mistake cannot take a site down.

1. Open the domain's [[Advanced]] tab. The section **Custom nginx snippet** is visible with `settings:manage`; without it you see "Custom configuration requires settings access".
2. Type the directives in the box and click [[Save draft]]. The panel checks the text (see below). A saved draft is not live: the label above the box says "Draft (not live)".
3. Click [[Approve & apply]]. The panel regenerates the site with your snippet inside the domain's **HTTPS** server block, tests the full configuration with `nginx -t`, and reloads NGINX. The label changes to "Live". If the test fails the snippet is not approved, the previous configuration stays, and you see NGINX's message.

Editing a live snippet withdraws its approval and reverts the live site until you approve again. To remove a snippet, empty the box and save the draft.

What the panel checks before accepting a draft:

- At most 16 KB.
- No control characters.
- Braces and quotes must balance (a snippet cannot close a block it did not open).
- A list of directives is refused with the message "The directive `x` is not allowed in custom snippets": `include`, `alias`, `root`, `load_module`, all `ssl_*` file settings, `access_log`, `error_log`, `server_name`, `listen`, `server`, `upstream`, `http`, `events`, `resolver`, `user`, `pid`, `env`, `daemon`, the `*_pass` directives for FastCGI, uwsgi and SCGI, `auth_request`, `auth_basic_user_file`, the cache and temp path settings, `perl`, `perl_set`, `js_import`, `js_content`, `js_set`, `lock_file`, `working_directory` and any Lua directive. These could read or write arbitrary files, load code or change what the generated site listens on.
- The check is on the text: a forbidden word followed by a space is refused even inside a quoted string.

NGINX itself has the final say through `nginx -t`. See [NGINX](/docs/nginx#how-custom-snippets-are-validated) for how this fits with the rest of the configuration.

Limits to know:

- The snippet applies to the HTTPS site only. A domain without an active certificate cannot use it (the help text says "Needs an active certificate").
- Saving and approving need the same permission (`settings:manage`). The panel does not require a second person to approve.

## Make a domain the panel's own address

By default the panel answers on the server's address on ports 80 and 443. To use a proper name with HTTPS instead:

1. Add the domain, verify it and (recommended) get a certificate for it.
2. Open the domain's [[Advanced]] tab. The section **Serve the control panel here** appears for verified domains when you have `settings:manage`.
3. Tick [[This domain is the control panel]].

NGINX now serves the panel (interface, API, terminal sockets and database tools) on this name, with the browser protections the panel always sends. The address you used before keeps working. Only one domain can be the panel: if another already is, you get "`name` is already the panel's domain; turn it off there first". On such a domain the Status box shows "This control panel" in the **Application** row. Untick the box to switch it off.

## Serve webmail on a domain

Webmail is turned on in the mail server page ([[Mail Server]] in the sidebar), not here. There, the Webmail box lists your verified domains that serve nothing yet and offers [[Serve webmail here]]. The domain must be verified, must not be the panel and must not point at an application. Issue its certificate from the domain's [[HTTPS]] tab as usual. See [Mail server and mail domains](/docs/email-setup).

## Check that a domain works

On the [[Overview]] tab, the **Proxy** line of the Status box reports what NGINX answers for this name. The panel asks NGINX from inside its own network, so public DNS is not involved. It is refreshed every 15 seconds.

| Shown | Meaning |
| --- | --- |
| Answering (status, ms) | NGINX answered with a status below 500. |
| HTTP followed by a number | NGINX answered with a server error, for example 502 when the application is stopped or still starting. |
| No response | NGINX did not answer at all. |
| A dash | The domain points at no application, so no check runs. |

The check does not run for domains that serve only the panel or the webmail. The same check feeds the alert rule "A website does not answer" (see [Monitoring and alerts](/docs/monitoring-alerts)).

The status box also shows **DNS** as "Hosted here" with the zone name (a link to [DNS management](/docs/dns)) when this server's DNS holds the domain, or "External" when it does not.

## Read a domain's logs

The [[Logs]] tab shows the last 300 lines of NGINX's logs and refreshes every 5 seconds. Choose in **Log type** between [[Access log (this domain)]] (each request to this name) and [[Error log (all)]] (NGINX errors for the whole proxy). Reading logs needs `domains:manage`; others see "Logs are limited to domain managers".

## Delete a domain

1. Open the domain's page and click [[Remove]] at the top.
2. Confirm with [[Remove domain]]. The dialog says the site stops being served and its certificate is deleted, and that the application itself is not affected.

The panel removes the domain, deletes its certificate (a certificate that other domains also use, such as a shared wildcard, stays until the last one is gone), regenerates the NGINX configuration and removes the certificate files. The DNS records you created at your provider are not touched; remove them yourself. The action is audited.

## What happens behind the scenes

- Each verified domain that serves something becomes one file, `<domain>.conf`, in the panel's NGINX site folder. Domains with nothing to serve produce no file. The panel generates all files from its database after every change, so hand edits are overwritten.
- Every change goes through one queue: write the files, run `nginx -t`, reload NGINX gracefully, and restore the previous files if either step fails. Each outcome is saved as a version (see [NGINX](/docs/nginx#version-history-and-rollback)).
- Port 80 answers Let's Encrypt HTTP challenges for every host from a shared folder, and redirects to HTTPS when force-HTTPS applies. Port 443 serves TLS 1.2 and 1.3 with HTTP/2. Requests for an unknown name on port 80 get the panel itself; on port 443 the connection is refused rather than showing the wrong certificate.
- Applications are reached by an alias on a shared Docker network (`panel-apps`), not by a published host port. That is why an application's own container port matters, and why a deployed application is attached to the network when you assign it.
- Domains, verification tokens and options are stored in the panel's database. Creating, verifying, assigning, updating, removing and approving snippets are all written to the [[Audit log]].

## Limits and good to know

- Alternative names: 5 per domain. Extra headers: 10 per domain. Snippet: 16 KB. Upload size: 1 to 1024 MB. Redirect URL: 300 characters.
- A domain cannot have a wildcard name. Wildcard certificates are issued for a domain and cover its direct subdomains.
- Verification checks the TXT record once per click. It is not retried automatically.
- Verification proves control of DNS, not that the name points at this server. Point the `A` record at the server before you request a certificate.
- Domain health and certificate expiry feed monitoring: see [Monitoring and alerts](/docs/monitoring-alerts).
- Webhook events exist for a verified domain and for a failed NGINX apply (see [Webhooks](/docs/webhooks)).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "No TXT record found on `_panel-challenge.name` yet. DNS changes can take a few minutes to propagate." | The record is not published or not visible yet. | Check the exact name and value, wait a few minutes, click [[Check now]]. |
| "Found 1 TXT record(s) on ..., but none match. Expected: panel-verify=..." | A record exists with a different value (for example an old token). | Replace its value with the one shown. |
| "DNS lookup failed (...). Try again in a moment." | The server could not reach a DNS resolver. | Check the server's own DNS and network, then try again. |
| The domain is verified but the site shows the panel instead of your application | The name does not have a site yet (no application, or the application has no port). | Point it at an application; set the application's port. |
| The browser shows a 502 error | The application is stopped, still starting, or listens on a different port from the one in its settings. | Start the application, check its port and logs. |
| "nginx rejected the configuration; the previous configuration is still live." | The change produced a configuration NGINX refuses. | Read the NGINX message after it. For a snippet, fix the directive. See [NGINX](/docs/nginx). |
| "`name` is already used by `other`" | The alias is another domain's name or alias. | Remove it there first. |
| Visitors get HTTP 413 | The upload is larger than [[Max upload size]]. | Raise the limit, up to 1024 MB. |
| Visitors get HTTP 503 | Rate limiting is on and a visitor exceeded it (NGINX answers 503 to requests over the limit). | Turn the rate limit off or expect it for abusive clients. |
| The domain's page says "Domain not found" | It was removed. | Go back to [[Domains]]. |

## Related pages

- [SSL certificates](/docs/ssl): HTTPS for your domains.
- [DNS management](/docs/dns): host the DNS for your domains on this server.
- [NGINX](/docs/nginx): what the panel generates, version history and logs.
- [Applications](/docs/applications): create the application a domain points at.
- [Mail server and mail domains](/docs/email-setup): webmail and mail DNS records.
