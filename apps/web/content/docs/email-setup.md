The panel can run a complete mail server for you: it sends and receives mail for your own domains, stores mailboxes, and can offer webmail in the browser. This page covers the one-time work: installing the mail server, adding the domains you want addresses on, publishing the DNS records that make other servers trust your mail, and checking that everything is in place. Day-to-day work (mailboxes, forwarders, the queue) is on [Mailboxes, aliases, forwarders and the queue](/docs/email-daily).

Running your own mail server is more demanding than running a website. Other mail servers decide whether to accept your mail based on your DNS records, your server's address and its reputation, and many hosting providers block the port that mail servers need. The panel shows you each of these things and tells you what to fix, but it cannot change your provider's rules for you.

## Before you start

- **Permissions.** Viewing the pages needs `mail:view`; installing, changing or removing anything needs `mail:manage`. The default roles Super administrator, Administrator and Email administrator have both. The Viewer role has `mail:view` only. Developer and Database administrator see no email pages. Without `mail:manage` the buttons on these pages are hidden or disabled; the install form says "You need the “manage email” permission to install it."
- **A server that can run mail.** Ports 25, 465, 993 and 995 on the server must be free (no Postfix, Exim or other mail program running on the host), and your firewall must allow them in. The server also needs about 1 GB of memory for the mail server container (it is started with a 1,024 MB limit) and a little more for webmail (256 MB).
- **A host name for the server**, such as `mail.example.com`, with an `A` record pointing at the server's public IP address. If you host DNS for the domain in this panel, the panel can create that record for you (see [Publish the records when DNS is hosted here](#publish-the-records-when-dns-is-hosted-here)).
- **The public IP address in the panel's settings.** The installation setting `PANEL_PUBLIC_IP` (in the `.env` file next to `docker-compose.yml`) tells the panel the server's public address. Without it the panel cannot create the host address record or check reverse DNS and block lists.
- **Outbound port 25 open.** This is the most common blocker; see [What to ask your hosting provider](#what-to-ask-your-hosting-provider).

## Check what your host provides

Open [[Mail Server]] in the sidebar. Before the server is installed, the page shows two cards: [[Set up the mail server]] and [[Before you start]]. The second card lists checks the panel runs against your machine. Each has a coloured dot (green passes, amber is a warning, red is a failure, grey is information). The same checks stay on the page after installation under [[Server checks]].

| Check | What it tests | Result |
| --- | --- | --- |
| Public IP address | Whether `PANEL_PUBLIC_IP` is set. | Green with the address, or amber if it is not set. |
| Outbound port 25 | Whether this machine can open a connection to another mail server (Google's `gmail-smtp-in.l.google.com`) on port 25 and receive its greeting. It waits up to 8 seconds. | Green, or red with the reason ("Outbound port 25 appears blocked"). |
| Mail ports | Whether the published ports are shifted (see [Ports and the port offset](#ports-and-the-port-offset)). | Grey information normally; amber if a port offset is set. |
| Reverse DNS (PTR) | The name your IP address maps back to. | Green with the name, or amber "has no reverse DNS". |
| Block lists | Whether the IP address is listed on `zen.spamhaus.org`, `bl.spamcop.net` or `b.barracudacentral.org`. Only IPv4 addresses are checked. | Green, or red with the lists that name you. |

These are warnings, not blocks: you can install with any result. Red on outbound port 25 means you can receive mail but not send it to other servers.

## Install the mail server

1. Open [[Mail Server]]. If the server is not installed you see [[Set up the mail server]].
2. In [[Mail server host name]] type the name other servers will connect to, for example `mail.example.com`. It must be a fully qualified name with at least two parts and a top-level domain of letters. Capitals are converted to lowercase. The page explains that it needs a DNS record pointing at this server, and ideally reverse DNS set to the same name.
3. Click [[Install mail server]]. The button reads "Starting…" briefly and a message says the installation has begun. The page changes to "Installing the mail server…" with a log that refreshes every two seconds.
4. Wait. The first install downloads the mail server image and takes a minute or two. The log shows each step: pulling the image, starting the server, waiting for its management interface, configuring it as your host name, restarting with the permanent configuration, and a final restart that sends the server's log to the container output so the panel can show it.
5. When the log ends with `Ready`, the page shows the running server: its host name, its state, its version (it is Stalwart, pinned to one version by the panel) and the ports it listens on.

The mail server's administrator account is created by the server during setup. The panel stores its password encrypted and never shows it. The temporary credential used only during setup is not kept: the container is recreated without it. The administrator account is hidden from the mailbox list and cannot be changed through the panel.

The domain part of your host name also becomes the server's first domain. If you install as `mail.example.com`, the server treats `example.com` as its default domain; when you later add `example.com` as a mail domain the panel adopts it instead of failing as a duplicate.

### If the installation fails

The page shows "The installation failed:" followed by the reason, and the log, which ends with the last lines the mail server printed. The panel removes the half-installed container and its volumes. Fix the cause (for example a port that is already in use, or no network access to pull the image), then click [[Discard and try again]]. That button is shown only for a failed installation. It clears the failed record so the install form returns.

If the server never becomes ready, the panel waits up to 90 attempts, two seconds apart (three minutes), and then reports "The mail server did not become ready" with the last error it saw.

## Ports and the port offset

The mail server publishes these ports on all addresses of the host. The running page lists them as small boxes.

| Port | Name in the panel | Used for |
| --- | --- | --- |
| 25 | SMTP | Other mail servers delivering mail to you, and your server delivering to theirs. |
| 465 | SMTPS (submission) | Your people's mail programs sending mail, over TLS from the first byte. |
| 993 | IMAPS | Mail programs reading mail, over TLS. |
| 995 | POP3S | Mail programs downloading mail, over TLS. |

The panel does not publish ports 587, 143 or 110. Mail programs must use port 465 with SSL/TLS for sending and 993 for reading. See [Connecting mail programs](/docs/email-daily#connect-a-mail-program).

**The port offset.** Some machines already use 25, 465, 993 or 995. The setting `MAIL_PORT_OFFSET` in the panel's `.env` file (a whole number from 0 to 60000, default 0) adds a number to every published port. With `10000`, SMTP is on 10025, SMTPS on 10465, IMAPS on 10993 and POP3S on 10995, and a port box reads for example "port 10025 (→ 25)". Other mail servers only ever deliver to port 25, so an offset is for testing only: a server with an offset cannot receive mail from the internet. Set the offset before you install; the ports are fixed when the container is created.

## Run, stop, restart and read the log

The running page has a header with the host name, the status word (`running`, `stopped`, or a health note such as `(starting)` or `(unhealthy)`), and a coloured dot: green is running and healthy, amber is starting or installing, red is failed or unhealthy, grey is stopped.

- Click [[Restart]] to restart the container, or [[Stop]] to stop it. While it is stopped, other servers cannot deliver to you (a well-behaved sender retries for some days) and mail clients cannot connect. The button then changes to [[Start]].
- [[Server log]] shows the last 120 lines of the mail server's output and refreshes every 8 seconds while it is running. It is the first place to look when mail does not arrive.
- The container is set to restart automatically unless you stopped it, so it comes back after a reboot of the host.

Start, stop and restart need the server to be running or stopped; during installation they answer "The mail server is installing".

## Turn on webmail

Webmail is Roundcube, a mail program that runs in a browser. Anyone with a mailbox can use it; they sign in with their full address and password. There is no single sign-on from the panel.

1. On [[Mail Server]], find the [[Webmail]] card and click [[Turn on]]. The panel downloads the Roundcube image the first time and starts a container. The message "Webmail started" appears and the button changes to [[Turn off]].
2. Webmail is now running but not reachable from a web address. Add the name you want, for example `webmail.example.com`, under [[Domains]] and verify it (see [Domains](/docs/domains)).
3. Back on [[Mail Server]], pick that name in [[Serve it on]] (the list shows only verified domains that do not already serve the panel, an application or webmail) and click [[Serve webmail here]]. The panel rewrites the web server configuration.
4. Get an HTTPS certificate for the name under [[SSL Certificates]] (see [SSL certificates](/docs/ssl)). The link on the Webmail card is a plain `http://` address; use `https://` once the certificate is issued.
5. To stop serving on a name, click [[Stop serving]] beside it.

Turning webmail off removes the Roundcube container and takes it off all web addresses, but keeps its small database of people's preferences and address books in the volume `panel-webmail-db`. Turning it on again brings them back.

## Remove the mail server

At the bottom of the running page, [[Remove the mail server]] stops the server and webmail.

1. Decide about the data. Tick [[Also delete all mailboxes and stored mail]] to discard everything. Leave it unticked to remove the server but keep the data on disk.
2. Click [[Remove]] and confirm. The confirmation states what will happen.

> **Warning** With the box ticked, every mail domain, mailbox and stored message is deleted, together with the webmail database. This cannot be undone. Back up anything you need first.

Without the box, removal is refused while mail domains exist: "Mail domains exist. Remove them first, or uninstall with deleteData=true to discard all mail." Remove the domains first (see [Remove a mail domain](#remove-a-mail-domain)). When the server is removed without deleting data, its volumes `panel-mail-etc` and `panel-mail-data` stay on the host; you can see them under [[Volumes]]. Removal is refused while the server is still installing.

## Add a mail domain

A mail domain is a domain you want addresses on, such as `example.com` for `alice@example.com`. The mail server must be running.

1. Open [[Mail Domains]] in the sidebar. The page title is [[Mail domains]].
2. In [[Add a domain for email]] type the domain, for example `example.com`, and click [[Add domain]]. Use the plain domain, not the mail host name. It is converted to lowercase.
3. The panel creates the domain on the mail server and opens its page with the message "Domain added. Next, publish its DNS records."
4. Publish the DNS records (next sections).

Each domain in the list shows whether its DNS is hosted here ("DNS is hosted here") or elsewhere ("DNS is hosted elsewhere: records are added by hand") and a badge, "DNS published" or "DNS not published". A domain does not have to be listed under [[Domains]] to be a mail domain, and the mail server does not have to share the domain of any website.

If the domain is already a mail domain, you see "This domain is already set up for mail".

### Remove a mail domain

Open the domain and click [[Remove domain]]. All of its mailboxes must be deleted first ("Delete its 3 mailboxes first"). The panel also deletes the domain's forwarders and lists. If DNS for the domain is hosted on this server, it removes the domain's SPF, DKIM and DMARC values from the zone, and leaves other values in the same records alone. It does not remove the MX record, the client-discovery records or the host address record.

The domain that hosts the mail server's own administrator account cannot be removed ("... hosts the mail server's own administrator account, so it cannot be removed. Uninstall the mail server instead.").

## The DNS records the panel generates

Open a mail domain. The [[DNS records]] tab lists every record the domain needs, grouped by purpose. The records come from the mail server itself, so they always match the keys it actually signs with. Each record shows its type, its name, its value with a copy button, and a status.

| Group | Type | What it is for |
| --- | --- | --- |
| Mail delivery (MX) | `MX` | Tells other servers where to deliver mail for the domain: to your mail host name. |
| Mail host address | `A` or `AAAA` | The address of the mail host name. Shown only when `PANEL_PUBLIC_IP` is set and the host name is the domain itself or a name under it. |
| SPF | `TXT` | Lists which servers may send mail for the domain. Begins `v=spf1`. |
| DKIM | `TXT` | A public key at a name like `selector._domainkey.example.com`. The server signs each message; receivers use the key to check the signature. There can be more than one (one per key the server signs with), and the values are long. |
| DMARC | `TXT` | Begins `v=dmarc1`, at `_dmarc.example.com`. Tells receivers what to do when SPF and DKIM do not pass, and where to send reports. |
| Client discovery (SRV) | `SRV` | Lets some mail programs find the server's ports from the domain alone. |
| Client auto-setup | `CNAME` | Names beginning `autoconfig.` or `autodiscover.` that some mail programs use to configure themselves. |

The status of each record is checked against the public resolvers (and against this server's own DNS if the zone is hosted here) and refreshes by itself every 15 seconds:

| Status | Meaning |
| --- | --- |
| Published | Every resolver checked returns the expected value. |
| Not visible everywhere yet | At least one resolver returns it and another does not. DNS changes take time to spread; wait and look again. |
| Missing | No resolver returned the expected value. |
| Could not check | Every lookup failed (for example the server has no internet access). |

> **Note** Long DKIM values are shown in one piece for copying. Some DNS providers have their own rules for long text records; if yours rejects the value, split it at your provider's limit, usually 255 characters per string, as its documentation describes.

## Publish the records when DNS is hosted here

If the domain's zone exists under [[DNS Management]] (see [DNS management](/docs/dns)), the tab shows "DNS is hosted on this server" and a button [[Publish DNS records]].

1. Click [[Publish DNS records]]. The button reads "Publishing…".
2. A message reports how many record sets were published, or "Everything is already published" if nothing needed changing.
3. The domain's badge changes to "DNS published", and the statuses turn green as they are confirmed.

Publishing is a deliberate click. Adding a domain does not publish anything by itself.

Publishing merges into the zone; it does not replace it. Existing MX hosts, other TXT values and web records stay. It adds the panel's MX and SRV values without duplicating one that is already there, and replaces an existing SPF, DMARC or DKIM value for the same name (a name can have only one SPF record). For the host address, an existing set of the same type (`A` or `AAAA`) at that name is replaced because a host has one address. If a `CNAME` already exists at that name, the DNS rules refuse the new address record ("... is a CNAME, so it cannot also have A records") and the publish stops with that message; remove the `CNAME` first. Running it again changes nothing if everything is already right.

The records only matter to the world if the domain's name servers point at this server. If the domain is still delegated elsewhere, the records exist here but public resolvers do not see them. The statuses then say "Not visible everywhere yet", and the deliverability check warns that the domain "is not delegated to this server". Change the name servers at your registrar (see [DNS management](/docs/dns)).

## Publish the records when DNS is hosted elsewhere

If the zone is not hosted here, the tab says "DNS is hosted elsewhere" and shows the records without a publish button.

1. At your DNS provider, add each record exactly as shown: the type, the name and the value. Use the copy button next to each value.
2. Many providers want the name relative to the domain (`_dmarc`, not `_dmarc.example.com`), and some add the domain for you. Check how the record appears afterwards.
3. Come back to the page. The statuses update by themselves as the records appear. Allow time for propagation, usually minutes, sometimes longer.
4. Add the host address record yourself: an `A` record for the mail host name pointing at the server's public IP address.

Be careful with an existing SPF record at your provider. A name may have only one SPF record; if you already send mail from another service, merge them into a single `v=spf1 ...` value instead of adding a second one.

## Check deliverability

On a mail domain, open the [[Deliverability]] tab. The panel runs the checks when the tab opens and again when you click [[Check again]]. A box at the top says "Not a guarantee of delivery." and explains why: large providers such as Gmail, Microsoft and Yahoo also judge your address's reputation, history and content, and a new server address often starts with a poor reputation. Warm it up slowly, and use a dedicated sending service if delivery is business-critical.

The summary reads "Set up correctly" when nothing fails or warns, "Mostly ready" with only warnings, and "Needs attention" when anything fails, followed by the number of problems and warnings. Each check has a dot, a detail line, and for anything not passing a line "How to fix: ...".

| Check | Passes when | If not |
| --- | --- | --- |
| MX record | The MX record is visible from the public resolvers. | Add an MX record for the domain pointing to your mail host name. |
| SPF record | The SPF record is visible publicly. | Publish the SPF record shown on the DNS records tab. |
| DKIM signature | The DKIM records are visible publicly. | Publish the DKIM records; receivers use them to verify your signature. |
| DMARC record | The DMARC record is visible publicly. | Publish the DMARC record. |
| Mail host address | The mail host name resolves, and to this server's address. | Create an `A` record for the mail host name pointing at the server. Amber if it resolves to a different address. |
| Outbound port 25 | This machine can reach other mail servers. | Ask your provider (below). |
| Reverse DNS (PTR) | The public IP maps back to a name. | Ask your provider to set it to your mail host name. |
| Block lists | The address is on none of the three lists. | Follow the removal process of each list named. |
| SMTP on port 25 | The mail server answers on port 25 and offers STARTTLS. | Amber if STARTTLS is missing (mail is then sent unencrypted); red if there is no answer: read the [[Server log]]. |
| Server certificate | Always information. | The server uses a self-signed certificate: mail programs ask you to trust it, and delivery between servers is unaffected. |

A record counts as passing for a domain whose DNS is hosted elsewhere when the public resolvers return it. When the zone is hosted here, the record must be visible on the public resolvers, not only on this server, to pass; being visible only here gives an amber warning.

## What to ask your hosting provider

Most providers need to be asked for two things. Some also hold a third.

1. **Open outbound port 25.** Cloud providers usually block it by default to stop spam. Without it, the panel can receive mail but cannot deliver to anyone else. The usual route is a support request or a form in your provider's console, stating the domain you will send from and that you run your own mail server. Some providers refuse on new or low-cost accounts; if yours does, you cannot send mail directly from that server.
2. **Set reverse DNS (a PTR record) for your IP address** to your mail host name, for example `mail.example.com`. You cannot set this at your domain's DNS provider; it belongs to whoever owns the IP address. Make sure `mail.example.com` also resolves forward to the same address.
3. **Check that incoming ports 25, 465, 993 and 995 are open** in the provider's firewall, if it has one in front of the server, as well as in the server's own firewall.

If the address is on a block list, many providers will also help you request removal, though the list operators decide.

## What happens behind the scenes

- The mail server is [Stalwart](https://stalw.art) running in a container named `mail-server` on its own Docker network, `panel-mail`, with two volumes: `panel-mail-etc` (configuration) and `panel-mail-data` (mail). It restarts automatically unless you stop it.
- The panel manages it through its management interface on the private network, using an administrator account whose password is stored encrypted in the panel's database.
- Webmail is Roundcube in a container named `mail-webmail`, on the web network and the mail network. It reaches the mail server privately over IMAPS and SMTPS. Because the server's certificate is issued for the public host name, not the private name `mail-server`, Roundcube does not verify it for that one private connection. People sign in with their own address and password; Roundcube never receives the administrator credential.
- Webmail uploads are limited to 25 MB.
- The DNS records come from the mail server's own record set for each domain; the panel only adds the host address record.
- Everything you do on these pages is recorded in the [[Audit log]]: `mail.install`, `mail.provisioned`, `mail.start`, `mail.stop`, `mail.restart`, `mail.uninstall`, `mail.reset`, `mail.domain.added`, `mail.domain.removed`, `mail.dns.published`, `mail.webmail.enabled`, `mail.webmail.disabled`, `mail.webmail.domain_on`, `mail.webmail.domain_off`. See [Audit log](/docs/audit-log).

## Limits and good to know

- **The server certificate is self-signed.** Mail programs must be told to trust it. The panel's own certificates are not used by the mail server.
- **Spam filtering, message size limits and rate limits are the mail server's defaults.** The panel does not offer controls for them, nor for greylisting, DKIM key rotation, MTA-STS or TLS reports.
- **One mail server per panel.** You cannot install a second one.
- **Mail backups are optional.** A panel backup includes the mail volumes (`panel-mail-etc` and `panel-mail-data`) only when you tick [[Mail]] in the backup form, and the mail server is paused while they are copied. The webmail database volume is not included. See [Backups and restore](/docs/backups).
- A domain name is limited to a valid host name pattern: letters, digits and hyphens, with at least two parts.
- When the mail server finishes installing or fails, the panel can send a webhook (`mail.provisioned` or `mail.provision.failed`; see [Webhooks](/docs/webhooks)).

## Troubleshooting

**"The mail server is not installed yet" or an empty page that says "The mail server is not installed."** Install it from [[Mail Server]] first. The domain, mailbox, forwarder and queue pages all wait for a running server.

**"The mail server is stopped" on Mail Domains, Mailboxes, Forwarders or Mail Queue.** Start it from [[Mail Server]] with [[Start]].

**"The mail server is not reachable" (HTTP 503) or "Host agent is unavailable".** The mail container or the panel's host agent is not answering. Look at the [[Server log]] and at the container under [[Containers]]; restart the server.

**"The mail server rejected the panel's credentials".** The administrator account stored by the panel no longer matches the server's. This can happen if the configuration volume was replaced. Remove the server (without deleting data) and install again, or reinstall with deleting data if you have nothing to keep.

**The installation fails with "Could not pull the image".** The server cannot reach the image registry. Check its internet access and DNS.

**The installation fails and the log shows a port that is "already allocated" or "address already in use".** Another program holds one of ports 25, 465, 993 or 995. Stop it, or install with a port offset for testing.

**Outbound port 25 is red.** Ask your provider to open it. Until then you can receive but not send.

**Reverse DNS is amber.** Ask your provider to set the PTR record. Many receivers reject or penalise mail from an address without one.

**Block lists is red.** The address is listed. Open the list operator's site, search for your address and follow its removal steps. A new server on a previously abused address is the usual cause.

**All records show "Missing" even though you added them.** Either they have not propagated yet, or they were added at a DNS provider that is not the one your registrar delegates to. Look up your domain's name servers and add the records there.

**DKIM shows "Missing" but the other records are fine.** The value is long. Check that your provider kept all of it, and that the name is exactly as shown, including the `_domainkey` part.

**Publish DNS records answers "DNS for example.com is not hosted on this server. Add the records shown on the page at your DNS provider."** The domain's zone is not under [[DNS Management]]. Create the zone there, or add the records by hand.

**"Webmail" says "Turn webmail on first" when you serve it on a name.** Click [[Turn on]] before choosing a domain.

**Serving webmail on a name fails with "Verify ownership of the domain first" or "... already serves an application".** The name must be a verified domain not used by anything else. Add a new name such as `webmail.example.com`.

**Webmail loads but sign-in says the login failed.** Use the full address and the mailbox password. A suspended mailbox cannot sign in.

## Related pages

- [Mailboxes, aliases, forwarders and the queue](/docs/email-daily)
- [Domains](/docs/domains) for adding and verifying the webmail name
- [DNS management](/docs/dns) for hosting a domain's DNS in this panel
- [SSL certificates](/docs/ssl) for the webmail address
- [Audit log](/docs/audit-log)
- [Troubleshooting](/docs/troubleshooting)
