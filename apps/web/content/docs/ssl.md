A certificate is what lets browsers connect to your site over HTTPS and show the padlock. The panel can get a free, trusted certificate from Let's Encrypt, create a self-signed one for testing, or take one you bought and import. It installs the certificate in NGINX, renews the automatic ones before they expire, and warns you when something needs attention.

There are two places to work with certificates. The [[SSL Certificates]] page in the sidebar is an overview of every certificate on the server, with the one action you need most: renewing. The **HTTPS** tab on a domain's page ([Domains](/docs/domains)) is where you get, import, share, replace and remove the certificate for that domain.

## Before you start

| To do this | You need | Default roles that have it |
| --- | --- | --- |
| See certificates and their expiry | `domains:view` | administrator, super admin, developer, email admin, viewer |
| Get, import, share, renew, revoke, remove, switch auto-renewal | `domains:manage` | administrator, super admin |

You also need:

- **A verified domain.** Every certificate action says "Verify ownership of the domain first" until DNS ownership is proven (see [Domains](/docs/domains#prove-you-own-the-domain)).
- For a **Let's Encrypt certificate with the HTTP challenge** (the default): the name's `A` record points at this server and ports 80 and 443 are reachable from the internet.
- For a **DNS challenge or a wildcard**: the domain's DNS is hosted on this panel's DNS server ([DNS management](/docs/dns)), and the zone is delegated to it.
- A **contact email** for Let's Encrypt. The panel uses the installation's `ACME_EMAIL` setting; if that is empty it uses the email address of the person who requests the certificate.

Local names (ending in `.localhost`) can only use a self-signed certificate.

## Read the SSL Certificates page

Open [[SSL Certificates]] in the sidebar. The page refreshes every 15 seconds and lists one row per certificate:

| Column | Shows |
| --- | --- |
| Domain | The domain the certificate was first issued for, with "revoked" next to it when it was revoked. |
| Type | Let's Encrypt, Self-signed or Custom (imported). |
| Issuer | Who signed it. For Let's Encrypt this is the Let's Encrypt authority. |
| Expires | Days left (or "expires today", or "expired N days ago") and the date. |
| Auto-renew | On, Off, or "manual" for imported certificates; under it, the date of the last renewal attempt (it is also set when a renewal failed). |
| Actions | [[Renew]] (for active automatic certificates, with `domains:manage`) and a [[Domains]] link. |

The colour of the expiry text is a quick status:

| Colour | Days left |
| --- | --- |
| Green | more than 30 |
| Amber | 8 to 30 |
| Red | 7 or fewer, or already expired |

Banners appear above the table when something needs you:

- "N certificates expire within 14 days" followed by the domains (active certificates only).
- "Automatic renewal of `domain` failed: ..." with the last error. It stays until a renewal succeeds.

The same information is available as alerts: the rule "A certificate is about to expire" fires at 14 days by default (see [Monitoring and alerts](/docs/monitoring-alerts)), and webhook events `cert.renewed` and `cert.renew.failed` exist (see [Webhooks](/docs/webhooks)).

## Get a trusted free certificate

1. Open the domain's page and go to the [[HTTPS]] tab. It shows "No certificate yet, so the site is served over plain HTTP" when there is none.
2. Click [[Get a Let's Encrypt certificate]]. The button reads "Requesting..." while the panel works; this normally takes some seconds.
3. When it finishes you see "Certificate installed". The **Certificate** box now shows the type, what it covers, the issuer, the expiry date and the automatic renewal switch.

If the domain has alternative names (aliases), they are all in the certificate. A domain that already has a certificate shows [[Re-issue with Let's Encrypt]] instead, which gets a fresh one and replaces the old.

The wizard in [[Add domain]] offers the same choice on its HTTPS step: "Let's Encrypt", "Self-signed" or "No certificate". The wizard always uses the HTTP challenge.

### The HTTP challenge (default)

Let's Encrypt asks for a file at `http://your-domain/.well-known/acme-challenge/...`. The panel places the file in a shared folder that NGINX serves for every host on port 80, so no application is involved. It works if:

- the name resolves to this server from the internet,
- port 80 is open (and not blocked by a firewall or your provider),
- nothing between the internet and this server blocks `/.well-known/acme-challenge/`. The generated NGINX site answers that path itself on port 80, even when the domain redirects to HTTPS or to another address.

It cannot issue wildcard names.

### The DNS challenge

With the DNS challenge, Let's Encrypt checks a TXT record instead of a web page, so port 80 does not need to be reachable. The panel creates that record in its own DNS server and removes it afterwards, with a short TTL of 60 seconds.

The extra options appear in the Certificate box only when the domain's DNS is hosted by this panel (the domain page shows "Hosted here") and the domain is not local:

1. Tick [[Validate through DNS instead of HTTP]].
2. Click [[Get a Let's Encrypt certificate]].

Every name in the certificate, aliases included, must be in a zone hosted here. If one is not, the request is refused: "The DNS challenge needs `name` to be hosted by this panel's DNS server. Add the zone under DNS, or use the HTTP challenge for non-wildcard names." Let's Encrypt asks public DNS, so the domain must actually be delegated to this server (see [DNS management](/docs/dns#delegate-a-domain-to-this-server)). If the server's DNS is not configured the agent reports: "dns-01 needs the panel's DNS server, which is not configured on this agent".

### Wildcard certificates

A wildcard certificate such as `*.example.com` covers every name exactly one level below `example.com`, so `a.example.com` and `b.example.com` but not `x.y.example.com`.

1. On the domain `example.com`, open the [[HTTPS]] tab.
2. Tick the box "Include a wildcard" for `*.example.com`. The DNS challenge is selected for you and cannot be turned off.
3. Click [[Get a Let's Encrypt certificate]].

The certificate covers the domain, its aliases and `*.` followed by the domain. You can then serve other domains with it (next section). Wildcards always need DNS hosted on this panel.

### Rate limits and staging

Let's Encrypt limits repeated failed requests and how many certificates it issues for the same name within a period; the exact numbers are set by Let's Encrypt and can change. When it refuses, the panel shows: "The certificate authority refused the request:" followed by its message, such as a rate-limit message or "could not validate". Fix the cause before you try again, because each failed attempt counts against you. The usual causes are the name not pointing at the server, port 80 being blocked, or a wildcard whose zone is not delegated here.

To practise without using up the real limits, an administrator can set `ACME_STAGING=true` in the installation's `.env` file and restart the stack. The panel then uses Let's Encrypt's staging service. Staging certificates are issued normally but browsers do not trust them. `ACME_DIRECTORY_URL` can point at any other ACME service instead. The panel keeps a separate ACME account for each directory, so switching does not mix accounts. Certificates you already have stay as they are until you re-issue them. Set the variable back and re-issue to get real ones.

## Create a self-signed certificate

A self-signed certificate is created by the server itself and signed by itself. It encrypts traffic but browsers show a warning because nobody they trust vouches for it. Use it for local testing, or briefly before DNS is ready.

1. On the domain's [[HTTPS]] tab, click [[Create self-signed]].
2. The panel creates a certificate valid for 365 days covering the domain and its aliases, installs it and shows "Certificate installed".

It is the only type available for local names. It is renewed automatically like the others (it is a new self-signed certificate each time).

## Import a certificate you already have

Use this for a certificate bought from a commercial authority or issued by your organisation.

1. On the domain's [[HTTPS]] tab, find [[Import your own certificate]].
2. Paste the full chain in [[Certificate chain (PEM)]]: your certificate first, then any intermediate certificates, in PEM text starting with `-----BEGIN CERTIFICATE-----`.
3. Paste the key in [[Private key (PEM)]], starting with `-----BEGIN PRIVATE KEY-----` (or another PEM key header).
4. Click [[Import]]. The button is enabled when both fields have plausible content.

The key is stored encrypted and never shown again. The panel refuses the import when:

| Message | Cause |
| --- | --- |
| The certificate and private key are not valid PEM, or the key does not belong to the certificate | Wrong file, wrong key, or damaged text. |
| The certificate does not cover `name` (it is valid for: ...) | None of its names match the domain. A wildcard matches one level only. |
| The certificate has already expired | Expiry date is in the past. |

Sizes: certificate chain 50 to 100,000 characters, private key 20 to 20,000 characters. Only the domain's own name is checked against the certificate; aliases are not.

Imported certificates are never renewed by the panel. The switch for automatic renewal reads "Not available for imported certificates", the SSL page shows "manual", and the [[Renew]] button is hidden. Import a new one before the old one expires; the expiry colour and the alert rule still warn you.

## Share one certificate between domains

A certificate that covers several names (a wildcard, or one requested with aliases) can serve more than one domain, so you do not need a separate request for each.

1. Open the second domain's page and its [[HTTPS]] tab.
2. If a suitable active certificate exists, the box [[Use an existing certificate]] appears. Choose it in the list (each entry lists the names it covers) and click [[Use it]].
3. You see "Certificate applied". The domain now serves that certificate.

The list only shows active (not revoked) certificates that cover the domain's name. If the domain has aliases, the certificate must cover them too, otherwise: "That certificate does not cover `name` and its alternative names (it is valid for: ...)".

A shared certificate is renewed once and the new files are given to every domain that uses it. It is deleted only when the last domain stops using it. The SSL page shows the domain it was first issued for.

## Automatic renewal

Automatic renewal is on by default for Let's Encrypt and self-signed certificates.

- The panel checks all certificates **2 minutes after it starts** and then **every 6 hours**.
- It renews a certificate when it is active, automatic renewal is on, it is not an imported certificate, and it has **30 days or fewer** left.
- If a renewal fails, the error is recorded and shown on the SSL Certificates page, and the panel does not try that certificate again for **6 hours**. A later success clears the error.
- Renewal gets a new certificate for the same names and, for the DNS challenge, uses the DNS challenge again. A fresh private key is created each time. NGINX is reloaded so the new certificate is served at once.
- Only one renewal check runs at a time.

You can switch renewal on or off per certificate with the checkbox "Renew 30 days before expiry" under **Automatic renewal** on the domain's [[HTTPS]] tab. Turning it off means the certificate will expire unless you renew it by hand.

> **Important** Renewals reuse the names recorded in the certificate. If you add an alias to a domain after the certificate was issued, the alias is not covered until you re-issue the certificate. Renewing does not change what it covers.

### Renew by hand

Click [[Renew now]] on the domain's [[HTTPS]] tab, or [[Renew]] on the [[SSL Certificates]] page. A success shows "Certificate renewed". A failure shows the reason, and it is also recorded as the last renewal error. A renewal request is refused with "A certificate request for this domain is already running" if one is in progress, and with "This certificate is not used by any domain" if every domain that used it was removed.

## Revoke or remove a certificate

- **Remove** ([[Remove]] on the HTTPS tab) deletes the certificate and takes it away from every domain that uses it (all of them, for a shared certificate). The site goes back to plain HTTP at once. Nothing is told to Let's Encrypt, so the certificate stays valid until it expires.
- **Revoke** ([[Revoke]], Let's Encrypt certificates only) asks Let's Encrypt to declare the certificate invalid, marks it revoked, turns off its automatic renewal, and removes it from every domain that used it, so those sites fall back to HTTP. Use it if the private key may have leaked. The revoked certificate stays in the list on the SSL page with a "revoked" label. Get a new certificate afterwards.

Revoking an imported or self-signed certificate is refused: "Only Let's Encrypt certificates can be revoked". Neither action asks for confirmation, so be sure first. Both are recorded in the [[Audit log]].

## Options on a certificate

Once a domain has a certificate, the **Options** box on its [[HTTPS]] tab shows two settings:

- [[Redirect HTTP to HTTPS]]: send plain HTTP visitors to the HTTPS address with a 301 redirect. On by default.
- [[Send HSTS header]]: tell browsers to remember to use HTTPS for a year.

## What happens behind the scenes

- The panel's host agent talks to Let's Encrypt. It keeps an ACME account (an EC P-256 key) that the panel stores encrypted and hands back for each request, and it requests EC P-256 certificates.
- For the HTTP challenge it writes the challenge token to a shared folder that NGINX serves on port 80, and deletes it afterwards. For the DNS challenge it adds a TXT record named `_acme-challenge` to the zone through PowerDNS and waits until its own DNS server serves it.
- Certificates are saved in the panel's database (the private key encrypted) and as files `fullchain.pem` and `privkey.pem` in a per-domain folder that NGINX reads. The agent refuses a pair where the key does not match the certificate.
- Installing a certificate regenerates the site, tests it with `nginx -t` and reloads. If NGINX rejects the result, the panel puts the previous certificate files back and the domain keeps the old certificate.
- NGINX serves TLS 1.2 and 1.3, HTTP/2, with a session cache. For a name without a certificate, port 443 refuses the connection rather than presenting another site's certificate.
- Installing, sharing, renewing, failed renewals, revoking, removing and switching auto-renewal are all in the [[Audit log]].
- Certificates and the ACME account are part of the panel backup (see [Backups and restore](/docs/backups)), and the private keys are encrypted with the installation's `MASTER_KEY`.

## Limits and good to know

- A certificate request covers a domain, its 5 aliases at most, and optionally the wildcard. The agent accepts up to 10 names per certificate.
- Only one certificate action per domain runs at a time.
- A domain with a certificate but no application, panel or redirect has nothing to serve, so no site is generated and the certificate is not used until you point it somewhere.
- Let's Encrypt certificates are valid for a fixed period set by Let's Encrypt. The panel renews them by the days left, not by age.
- The panel never shows private keys, not even to administrators.
- The domain page shows who the certificate covers under "Covers": check it after changing aliases.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "Verify ownership of the domain first" | The domain is pending. | Verify it in [Domains](/docs/domains#prove-you-own-the-domain). |
| "Let's Encrypt cannot issue certificates for local domains. Use a self-signed certificate for local testing." | The name (or an alias) ends in `.localhost`. | Use [[Create self-signed]]. |
| "The certificate authority refused the request: ..." | Let's Encrypt could not validate the name, or rate-limited you. | Read its message. Check the `A` record, port 80, and that nothing blocks `/.well-known/acme-challenge/`. Wait if you hit a limit. |
| "The DNS challenge needs `name` to be hosted by this panel's DNS server. ..." | The zone is not on this server. | Add the zone under [DNS management](/docs/dns) and delegate it, or use the HTTP challenge. |
| The wildcard and DNS options are missing | The domain's DNS is not hosted here, or it is a local name. | Create the zone first. |
| "A certificate request for this domain is already running" | A request or renewal is in progress. | Wait a minute and try again. |
| "Automatic renewal of `domain` failed: ..." banner | The last scheduled renewal failed. | Fix the cause, then press [[Renew]]. The error clears on success. |
| Browser warns "not secure" for a Let's Encrypt site | The certificate came from staging, or the site is on a different name than the certificate covers. | Check `ACME_STAGING`, re-issue, and check "Covers". |
| "The certificate does not cover `name` ..." on import | Wrong certificate for this domain. | Import the right one, or use a wildcard that is one level above. |
| "That certificate was revoked" when sharing | The chosen certificate is revoked. | Get a new one. |
| After revoking, the site is plain HTTP | Revoking removes the certificate from every domain using it. | Get a new certificate. |
| "nginx rejected the configuration; the previous configuration is still live." | NGINX refused the site with the new certificate. | The old certificate stays. See [NGINX](/docs/nginx). |

## Related pages

- [Domains](/docs/domains): verification, routing and per-domain options.
- [DNS management](/docs/dns): host zones here for DNS-based and wildcard certificates.
- [NGINX](/docs/nginx): what is generated and how it is applied.
- [Monitoring and alerts](/docs/monitoring-alerts): the certificate expiry rule.
- [Troubleshooting](/docs/troubleshooting): common problems across the panel.
