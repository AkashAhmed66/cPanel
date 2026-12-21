The panel includes its own authoritative DNS server (PowerDNS), running as the `pdns` container. When a domain's nameservers point at your server, this server answers every DNS question about it, and you manage all the records from the panel. That makes setup much shorter for things that need DNS records: the domain ownership check, certificates that use the DNS challenge (including wildcards), and the mail records for a mail domain are all created for you.

Using it is optional. If your DNS is at your registrar or a DNS provider, leave this page alone and add the records there; the panel shows you what to add. Host DNS here when you want the panel to manage records for you, or when you need wildcard certificates (they require it).

## Before you start

| To do this | You need | Default roles that have it |
| --- | --- | --- |
| See zones, records, settings, propagation and delegation | `domains:view` | administrator, super admin, developer, email admin, viewer |
| Create and delete zones, add, edit and delete records, import a zone file | `domains:manage` | administrator, super admin |
| Change the nameserver settings | `settings:manage` | administrator, super admin |

You also need:

- **Port 53 (TCP and UDP) open to the internet** on the server, for any domain you delegate. The installer publishes the DNS server on port 53 by default (`PANEL_DNS_PORT`); the `.env.example` file uses 5300 for development. If another program holds port 53, the installer stops and offers `--fix-resolved` for the stub listener that Ubuntu's `systemd-resolved` runs on 127.0.0.53, or you can choose another port with `--dns-port`. On another port, public DNS cannot reach the server, so delegation will not work (see [Installing the panel](/docs/installation)).
- **A static public address** for the server, ideally set as `PANEL_PUBLIC_IP` in `.env`. The installer fills it in when it can detect the address. Behind NAT, change it to the public address.
- **A domain registrar where you can change nameservers**, and, if the nameservers are inside the domain itself (`ns1.example.com` for `example.com`), where you can register glue records.

Open [[DNS Management]] in the sidebar. The page is titled [[DNS]]. If the DNS server is not running or not configured, a red banner says "The DNS server is not reachable" followed by the reason (for example "No DNS server is configured for this panel" or "The DNS server rejected the panel's API key").

## When to host DNS here

| Situation | Host DNS here? |
| --- | --- |
| You want the panel to create verification, certificate and mail records for you | Yes |
| You want a wildcard certificate | Yes (it is the only way) |
| Your DNS provider already does what you need | No: add the records there |
| You cannot open port 53 to the internet | No |
| This server is not always on or not reachable | No: if it is down, your domain stops resolving |

The panel runs a single DNS server. For safety you should have at least two nameservers listed in the registrar; the panel warns when there is only one, but both can still point at the same server address if you have only one machine.

## Create a zone

A zone is the DNS data for one domain, such as `example.com`.

1. Open [[DNS Management]].
2. In [[New zone]], type the domain, for example `example.com`. Do not add `www`. Use the registered domain (or a subdomain you want to manage separately).
3. Click [[Create zone]].
4. The panel creates the zone and its starting records and shows "Zone created". Click the zone in the list to open it.

A new zone starts with:

- an **SOA** record (the zone's authority record, with a serial that increases on every change),
- **NS** records for the nameservers: the ones in your settings, or `ns1.<your domain>` when the settings are empty,
- an **A** (or **AAAA**) record for each nameserver that lives inside the zone, pointing at `PANEL_PUBLIC_IP`, when that is set. If it is not set, you must add the address records yourself.

The name must look like `example.com` (letters, digits, hyphens, a last label of letters). Otherwise: "Enter a domain name such as example.com". Creating a zone that exists gives a conflict error from the DNS server.

## Nameserver settings

At the bottom of the DNS page, [[Nameserver settings]] sets the defaults for new zones. Changing them does not alter existing zones. You need `settings:manage` to edit; others see the values disabled.

| Field | What it does | Default | Rules |
| --- | --- | --- | --- |
| [[Nameservers]] | The nameserver names written into new zones' NS records, one per line. | Empty, meaning `ns1.<zone>` | Up to 8; each a valid host name (for example `ns1.example.com`). |
| [[Hostmaster email]] | The contact address stored in the zone's SOA record. | `hostmaster@<zone>` | A valid email address, or empty. |

Click [[Save]]. The message "Saved. New zones will use these nameservers." appears. Under the field, the page tells you which server address is used for nameserver address records, or reminds you to set `PANEL_PUBLIC_IP` so that in-zone nameservers get an address record automatically.

A common setup is to host several domains and use the same two names for all of them, for example `ns1.myhost.example` and `ns2.myhost.example`, set once here. Then each zone's NS records are the same and you only enter those two names at every registrar.

## Work with records

Open a zone to see its page. The header shows the zone name, the number of record sets and the serial. The tabs are [[Records]], [[Import / export]], [[Propagation]] and [[Delegation]].

On the [[Records]] tab, each row is a record set: a name, a type, a TTL and one or more values. Search with the box that has the placeholder "Search names and values", or narrow by type with **Filter by type** ([[All types]] by default). The SOA is shown first and the zone's NS records next.

### Add or edit a record

1. Click [[Add record]]. To change one, click the pencil button on its row (the type and name cannot be changed when editing: delete and add a new one for that).
2. Choose the [[Type]].
3. In [[Name]], type `@` for the zone itself, or a name relative to the zone such as `www`. Typing the full name (`www.example.com`) or a name ending in a dot also works. Leaving it empty means `@`.
4. In **Value** (or **Values**), one per line. A help line under the box shows the format for the type.
5. Choose [[TTL]].
6. Click [[Save]]. The dialog stays open with a red message when something is invalid.

Saving replaces the whole record set for that name and type. A name and type can have several values (one per line), for example two `A` addresses or several `MX` servers.

### Record types and their formats

| Type | Value format | Example | Notes |
| --- | --- | --- | --- |
| A | An IPv4 address | `192.0.2.1` | |
| AAAA | An IPv6 address | `2001:db8::1` | |
| CNAME | A host name | `target.example.com` | An alias to another name. Not allowed at the zone apex. A name can have only one CNAME and a CNAME cannot share its name with any other record type. |
| MX | Priority, then mail server | `10 mail.example.com` | Priority 0 to 65535. |
| TXT | Plain text | `v=spf1 mx -all` | Quoting and splitting into 255-byte pieces is done for you. Up to 4000 bytes. Already-quoted text is kept. |
| NS | A name server host name | `ns1.example.com` | |
| SRV | Priority, weight, port, target | `10 5 5060 sip.example.com` | Each number 0 to 65535. |
| CAA | Flags, tag, value | `0 issue letsencrypt.org` | Tags: `issue`, `issuewild`, `iodef`, `contactemail`, `contactphone`. Flags 0 to 255. |
| PTR | A host name | `host.example.com` | For reverse-lookup zones. |
| SOA | Seven fields: primary-ns hostmaster serial refresh retry expire minimum | | Only at the apex. It can be edited but not deleted. Normally leave it alone. |

For host names in a value: a bare label such as `mail` means "inside this zone" (`mail.example.com.`), anything containing a dot is taken as complete, and `@` means the zone itself. A trailing dot is accepted.

### TTL

The TTL (time to live) tells resolvers how long to cache an answer. A short TTL makes changes show up sooner and costs more queries; a long one is the reverse. The choices are 1 minute (60), 5 minutes (300), 1 hour (3600, the default), 4 hours (14400) and 1 day (86400). The panel accepts 60 to 604800 seconds (one week); other values already in a zone are shown in seconds. Lower the TTL a day before a planned move so the change takes effect quickly.

### Validation rules

The panel checks each record set before it reaches the DNS server, and shows the message in the dialog.

| Message | Cause |
| --- | --- |
| `"x"` is not a valid IPv4 address / IPv6 address | A wrong value for A or AAAA. |
| `"x"` is outside the zone example.com | The name does not belong to this zone. |
| `"x"` is not a valid DNS name | Characters other than letters, digits, hyphen and underscore, or a label over 63 characters. A `*` is allowed only as the first label (a wildcard record). |
| A CNAME cannot be placed at the zone apex (use A/AAAA records) | CNAME on `@`. |
| name already has A/TXT records; a CNAME cannot share a name with other records | Conflict between CNAME and other types. |
| name is a CNAME, so it cannot also have MX records | The reverse conflict. |
| Duplicate value: x | The same value twice in one set. |
| TTL must be between 60 and 604800 seconds | Outside the range. |
| At most 50 values per record set | Too many values. |
| MX must look like "10 mail.example.com." | Wrong MX layout. |
| SOA needs: primary-ns hostmaster serial refresh retry expire minimum | Wrong SOA layout. |

### Delete a record

Click the trash button on the row and confirm with [[Delete]]. The record set is removed from the zone. The SOA record cannot be deleted. Deleting the NS records of a zone that is delegated here breaks it, so check [[Delegation]] afterwards.

### Delete a zone

On the zone list, click the trash button on the zone and confirm [[Delete zone]]. All its records are removed and the domain stops resolving from this server. This cannot be undone. Domains in the panel that used the zone return to "External" DNS. Take an export first if you may need the records (see below).

## Import and export a zone

Open the [[Import / export]] tab.

- **Export:** [[Download]] saves the zone as a standard BIND zone file named `<zone>.zone`. Disabled records are left out.
- **Import a zone file:** use [[Choose a file]] or paste text into the **Zone file** box. The format is a normal master file: `$ORIGIN`, `$TTL`, records with or without a TTL, `IN`, comments starting with `;`, quoted text, and parentheses across lines. Pick a mode:
  - [[Merge]] keeps the records you already have and adds or updates the ones in the file.
  - [[Replace]] also deletes records that are not in the file (it keeps the SOA, and keeps the apex NS records if the file has none).
  Click [[Import]].

The import is **all or nothing**. The panel checks every record set against the same rules as the dialog, and if any fails you get "Nothing was imported." with the first 10 problems, and the zone is unchanged. When it succeeds you see how many were added, updated and removed. Lines that are skipped are listed with the reason: record types that are not supported, names outside the zone, and the SOA ("managed by the server"). Other `$` directives such as `$INCLUDE` or `$GENERATE` stop the import with an error. If a name has several TTLs in the file, the lowest one is used. The file can be at most 2 MB.

> **Tip** To move a domain from another provider, export or copy its zone file there, import it here in [[Merge]] mode, check the result on the [[Records]] tab, and only then change the nameservers.

## Check propagation

The [[Propagation]] tab compares what the zone says with what servers answer. Enter a [[Name]] (`@` for the apex) and a [[Type]], then click [[Check]]. It shows "Zone says" with the expected values and one line per server: this server itself (PowerDNS), Cloudflare (1.1.1.1) and Google (8.8.8.8). Each line is **match**, **differs**, **missing** or **error**, and the summary reads "Fully propagated" or "Not everywhere yet".

Public resolvers only match once the domain's nameservers point here and their caches have expired, which can take up to the previous TTL. "Missing" on a public resolver right after you create a zone is normal until delegation is done.

## Delegate a domain to this server

DNS answers come from this server only after the registrar says so. Open the zone's [[Delegation]] tab. It shows:

- **Registrar nameservers:** the nameservers you must set at the registrar (these are the zone's own NS records), and the current state: "Delegated to this server", "Partly delegated", "Not delegated yet" or "Could not check". The check asks public DNS (Cloudflare's resolver) which nameservers are published for the domain right now, and shows them.
- **Glue records:** for any nameserver inside the zone (for example `ns1.example.com` for the zone `example.com`) the registrar needs its address, otherwise nobody can find the nameserver to ask it. The list (shown for in-zone nameservers that have an address record) gives each host with its address and whether it is "published" or "not published" in public DNS; a host with no address appears in the To do list instead.
- **To do:** a list of concrete next steps.

Follow it step by step:

1. Make sure the zone's NS records are what you want, and that each in-zone nameserver has an `A` record. When `PANEL_PUBLIC_IP` is set, new zones get this automatically.
2. At your registrar, change the domain's nameservers to the ones listed. Registrars usually require at least two.
3. For in-zone nameservers, register **glue records** (some registrars call them "child nameservers" or "host records") with the addresses shown.
4. Click [[Check again]]. Delegation can take from minutes to a day or more to spread, depending on the registry. The state should become "Delegated to this server".
5. Use [[Propagation]] to confirm that the records resolve from public resolvers.

The messages in the To do list include: "The zone has no NS records.", "Registrars usually require at least two nameservers; add a second NS record for redundancy.", "`host` is inside this zone but has no A/AAAA record. Add one, then register it as a glue record at your registrar.", "Set the nameservers for `zone` at your registrar to: ..." and "The registrar lists X; it should list exactly Y."

Delegation changes are made at the registrar, not in the panel: the panel cannot do it for you.

## How DNS ties into the rest of the panel

- **Domains.** A domain whose name is in a zone hosted here shows "Hosted here" with a link, and gets the button that creates the ownership TXT record (and the `A` record) for it. See [Domains](/docs/domains#prove-you-own-the-domain). Verification itself still reads public DNS, so verify after delegation.
- **Certificates.** The DNS challenge and wildcard certificates write a temporary `_acme-challenge` TXT record in the zone through the DNS server's own API, with no action from you. The zone must be hosted here and delegated. See [SSL certificates](/docs/ssl#the-dns-challenge).
- **Mail.** When a mail domain's DNS is hosted here, the panel can publish its MX, SPF, DKIM, DMARC and client discovery records for you, merging with what already exists, and shows live status. See [Mail server and mail domains](/docs/email-setup). If DNS is elsewhere, it shows the records for you to add by hand.
- **Backups.** Hosted zones can be included in a backup when you choose the DNS item (see [Backups and restore](/docs/backups)).

## What happens behind the scenes

- PowerDNS runs in the `pdns` container with a PostgreSQL backend (a separate database named `pdns` in the panel's Postgres). Its web API is only reachable on the internal network; only DNS itself (port 53, TCP and UDP) is published. The panel and the host agent talk to the API with the key in `PDNS_API_KEY`.
- Zones are created as native zones with the serial managed automatically: it increases on every change, so you never edit it.
- Every change to a zone (create, delete, set records, delete records, import) is validated by the panel first and recorded in the [[Audit log]]. Settings are stored encrypted.
- The list of zones, their serial and records are read live from the DNS server, not from the panel's database.

## Limits and good to know

- Record types supported: A, AAAA, CNAME, MX, TXT, NS, SRV, CAA, PTR and SOA. Others in an imported file are skipped with a message. There is no DNSSEC, no zone transfer (AXFR) and no secondary DNS in the panel.
- A record set holds at most 50 values; TXT data up to 4000 bytes; a value up to 5000 characters.
- Zone names are limited to 253 characters. Subdomain zones are possible; the panel uses the longest matching zone for a name.
- The search box and the type filter run on the zone's record sets as the server reports them.
- If the DNS container is stopped, the panel shows the unreachable banner and domains keep their records, but your registrar's nameservers cannot answer until it is back. Treat the server as production infrastructure.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "The DNS server is not reachable." | The `pdns` container is not running, or the API key does not match. | On the server, run `docker compose ps` and `docker compose logs pdns`. Check `PDNS_API_KEY` in `.env`. |
| The installer says port 53 is in use | Another program, usually `systemd-resolved`, holds it. | Re-run the installer with `--fix-resolved`, or free the port. |
| Zone shows "Not delegated yet" | The registrar still has the old nameservers, or has not spread yet. | Change them at the registrar, wait, click [[Check again]]. |
| Zone shows "Partly delegated" | The registrar lists some of your nameservers, or extra ones. | List exactly the zone's NS records. |
| "Could not check" | The panel could not reach the public resolver. | Check the server's outbound DNS and try again. |
| Glue records "not published" | The registrar has no address for the in-zone nameserver. | Register the glue record with the address shown. |
| Propagation shows "differs" for a public resolver | An old answer is cached, or the domain's other nameservers serve different data. | Wait for the old TTL to expire; make sure only this server is listed at the registrar. |
| "Nothing was imported. ..." | One or more records are invalid. | Fix the lines named in the message and import again. |
| "`name` already has A records; a CNAME cannot share a name with other records" | CNAME rule. | Remove the other records first, or use A records. |
| A site resolves but shows the wrong server | The `A` record points elsewhere, or a cached answer is used. | Check the record and the TTL. |

## Related pages

- [Domains](/docs/domains): verify and serve names; the button that creates verification records.
- [SSL certificates](/docs/ssl): DNS challenge and wildcard certificates.
- [Mail server and mail domains](/docs/email-setup): publishing mail records.
- [Installing the panel](/docs/installation): ports, the installer and `PANEL_PUBLIC_IP`.
- [Backups and restore](/docs/backups): DNS zones are backed up and restored.
