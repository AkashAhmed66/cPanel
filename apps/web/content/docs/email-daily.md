Once the mail server is running and a mail domain has its DNS records (see [Mail server and mail domains](/docs/email-setup)), this page covers the everyday work: creating mailboxes for people, giving them extra addresses, forwarding an address to others, setting up a catch-all, connecting mail programs and webmail, and looking after messages that are waiting to be delivered.

## Before you start

- **Permissions.** Looking at the pages needs `mail:view`. Creating, changing or deleting anything needs `mail:manage`. Super administrator, Administrator and Email administrator have both by default; the Viewer role has `mail:view` and sees the lists without the buttons.
- **A running mail server and at least one mail domain.** If the server is not installed, each page says "The mail server is not installed" and points you to [[Mail Server]]. If it is stopped, you see "The mail server is stopped." Mailboxes and forwarders can only be created on a domain added under [[Mail Domains]].
- Every change on these pages is recorded in the [[Audit log]] (see [Limits and good to know](#limits-and-good-to-know)).

## Create a mailbox

A mailbox is one person's inbox, with its own address and password.

1. Open [[Mailboxes]] in the sidebar.
2. In [[Address]] type the part before the `@`, for example `alice`. Use lowercase letters, digits and the characters `.`, `_`, `+` and `-`. It may be up to 64 characters and must start and end with a letter or digit. Capitals are converted to lowercase.
3. In [[Domain]] choose the mail domain. It starts on the first domain in the list.
4. In [[Password]] either type a password or leave it blank to have the panel generate one. A password you type must be 12 to 128 printable characters with no spaces.
5. In [[Quota, MB]] type a size limit in megabytes, or leave it empty for no limit. The smallest quota is 1 MB and the largest is 1,000,000 MB.
6. Click [[Create mailbox]].

If you left the password blank, a green box appears with the generated password (20 characters, with upper and lower case letters, a digit and a symbol, and no look-alike characters such as `O` and `0`), a copy button, and a [[Done]] button. **It is shown once and cannot be looked up later.** Copy it and give it to the person by a safe route before clicking [[Done]]. If you typed a password yourself, the panel does not show it again and says "Mailbox created".

The form clears the address and password but keeps the domain and quota, so you can create several in a row. The create button is disabled until a mail domain exists: the page says "Add a mail domain first."

### Fields

| Field | What it does | Default | Allowed |
| --- | --- | --- | --- |
| Address | The local part of the address. | none | Lowercase letters, digits, `.` `_` `+` `-`; first and last character a letter or digit; up to 64 characters. |
| Domain | Which mail domain the address is on. | The first mail domain | Any mail domain. |
| Password | The mailbox password. | Blank: generated | 12 to 128 printable characters, no spaces. |
| Quota, MB | Maximum mailbox size. | None (unlimited) | Whole number from 1 to 1,000,000. |

If the address is already taken (as a mailbox, an alias or a forwarder), the panel answers "alice@example.com already exists" or "... is already in use".

## What the mailbox list shows

Each mailbox has a green dot, or a red dot and the word "suspended". Under the address is the space used: "812 KB used" with no quota, or "42 MB of 500 MB" with one, followed by a small bar. The bar is green below 70 percent, amber from 70 percent and red above 90 percent. The list refreshes every 15 seconds. Aliases appear as small tags under the address.

The mail server's own administrator account is never listed and cannot be changed here.

## Reset a password

Click [[New password]] beside the mailbox. The panel sets a new random password at once and shows it in the same green box, once. The old password stops working immediately.

There is no button to choose a password for an existing mailbox, and none to read the current one: passwords are not stored in a form the panel can show. If you want a specific password you can set one through the API (the mailbox update accepts `password`, with the same rules as above); see [API tokens and the API](/docs/api-tokens).

## Change a quota

The page has no control for editing a quota after the mailbox is created. The API accepts a new `quotaMb` (or `null` for none) on a mailbox update; see [API tokens and the API](/docs/api-tokens). If you need a bigger limit and prefer the interface, create the new mailbox with the right quota and move the mail with a mail program.

## Suspend and resume a mailbox

Click [[Suspend]] to stop a mailbox from being used without deleting it. Its sign-in stops working at once, in webmail and in mail programs, so the person cannot read or send. The mail already stored is kept. The dot turns red and the button becomes [[Resume]]; click it to allow sign-in again. Use it for someone who has left temporarily or for an account you suspect has been compromised while you investigate.

## Delete a mailbox

1. Click the red bin button on the mailbox (its label is "Delete" followed by the address).
2. Confirm in the dialog, which says "The mailbox and every message in it are deleted. This cannot be undone." The confirm button is [[Delete mailbox]].

> **Warning** Deleting removes the stored mail permanently. There is no recovery from the panel. Copy messages out through a mail program first if they matter.

A mail domain cannot be removed until its mailboxes are gone.

## Add and remove aliases

An alias is an extra address that delivers into an existing mailbox. Use it when one person should receive mail for `sales@example.com` and `alice@example.com` in the same inbox.

1. On the mailbox, click [[Add alias]].
2. Type the alias. A bare name such as `sales` is placed on the mailbox's own domain; a full address such as `sales@other-domain.com` uses that mail domain instead (it must be one of your mail domains).
3. Click [[Add]]. The alias appears as a tag under the address. Click [[Cancel]] to close the form without adding.

To remove an alias, click the small cross on its tag (its label reads "Remove alias" followed by the address). Mail to it is then rejected.

An alias fails with "... is already in use" if the same address is a mailbox, another alias or a forwarder. Aliases follow the same rules as addresses: lowercase letters, digits and `. _ + -`.

## Forward an address to other addresses

Open [[Forwarders]] in the sidebar (the page title is [[Forwarders & lists]]). One address can deliver to any number of other addresses, inside or outside your domains. Use it to send `info@example.com` to the people who answer it, or as a simple mailing list.

1. In [[Address]] type the part before the `@`, and choose the domain beside it.
2. In [[Deliver to]] type the recipients, separated by commas, semicolons, spaces or new lines. The panel converts them to lowercase and removes duplicates. You need at least one and at most 500.
3. Click [[Create forwarder]]. The message "Forwarder created" appears and the forwarder is listed with its recipients as tags.

If a recipient is not a valid address, nothing is created and the panel says "“bob@” is not an email address", naming the first bad one.

To change who receives the mail, click [[Edit recipients]] on the forwarder, edit the text (one address per line is easiest), then [[Save]] or [[Cancel]]. The new list replaces the old one. To delete the forwarder, use the red bin button and confirm; afterwards mail sent to that address is rejected.

A forwarder cannot share its address with a mailbox, alias or another forwarder ("... is already in use").

What a forwarder is, and is not: the mail server calls it a mailing list. A message to the address is delivered to every recipient. The panel does not provide subscribe and unsubscribe, moderation or archives, and it does not show who has read what.

## Set up a catch-all

A catch-all delivers mail sent to an address that does not exist in a domain to one mailbox, instead of rejecting it. It catches typing mistakes and addresses you did not plan, but it also catches a large amount of spam. Leave it off unless you need it.

1. Open [[Mail Domains]], choose the domain and open the [[Catch-all]] tab.
2. The text says either "Currently delivering to" an address, or "Off: unknown addresses are rejected."
3. In [[Deliver to]] choose a mailbox of this domain ("Choose a mailbox…") and click [[Turn on]].
4. To switch it off, click [[Turn off]] (it appears only while a catch-all is set).

Only one catch-all exists per domain; choosing another mailbox replaces the first. The target must be a mailbox, an alias or a forwarder in the same domain; otherwise the panel says "... is not a mailbox, alias or list in" followed by the domain.

## Connect a mail program

Mail programs (Outlook, Thunderbird, Apple Mail, phone mail apps) need the same details. The running [[Mail Server]] page shows them in a sentence under the status.

| Setting | Value |
| --- | --- |
| Incoming (IMAP) server | The mail host name, for example `mail.example.com` |
| IMAP port and security | 993, SSL/TLS |
| Incoming (POP3) server | The mail host name |
| POP3 port and security | 995, SSL/TLS (use IMAP unless you have a reason not to) |
| Outgoing (SMTP) server | The mail host name |
| SMTP port and security | 465, SSL/TLS (sometimes called SMTPS or "implicit TLS") |
| User name | The **full address**, such as `alice@example.com` |
| Password | The mailbox password |
| Authentication | Normal password, required for sending |

Notes:

- **The certificate is self-signed.** The first time you connect, the program warns that it cannot verify the server. Check that the host name and the certificate fingerprint are those of your server, then accept the certificate. Mail from other servers is not affected by this.
- **Port 587 and the "STARTTLS" ports 143 and 110 are not published** by the panel. If a program insists on port 587, it cannot be used with this server; choose a program or setting that supports 465 with SSL/TLS.
- If the server was installed with a port offset, add the offset to each port (for example 10993 for IMAP). This is for testing only; see [Ports and the port offset](/docs/email-setup#ports-and-the-port-offset).
- Some programs find these settings by themselves from the domain, using the client-discovery and auto-setup records the panel lists on the domain's DNS records tab. If they do not, enter them by hand.

## Use webmail

If webmail is on and served on a web address (see [Turn on webmail](/docs/email-setup#turn-on-webmail)), anyone with a mailbox can use it from a browser.

1. Open the webmail address, for example `https://webmail.example.com`.
2. Sign in with the **full address** and the mailbox password.
3. Read, write and organise mail. Attachments up to 25 MB can be uploaded. The interface is Roundcube with the Elastic theme, with archive and zip-download features.

A suspended mailbox cannot sign in. A wrong password is simply refused. Webmail connects to the mail server privately and sends mail through it with the signed-in person's own credentials, so it follows the same rules as any mail program.

## Read and manage the mail queue

When your server sends a message, it first goes into a queue and is then delivered to the recipient's server. Most messages leave within seconds. A message stays queued if the other server is busy, refuses it for now, or cannot be reached. The server retries on a schedule, and gives up after a time, when it sends a failure notice to the sender.

Open [[Mail Queue]] in the sidebar. The page title is [[Mail queue]]. It refreshes every 5 seconds. When nothing is waiting it says "The queue is empty: Everything has been delivered."

Each entry shows:

- **From**: the sender (or "(empty sender)" for a failure notice), and the size.
- **Recipients**, each with a status word in lowercase. The word is whatever the mail server reports for that recipient: `scheduled` is shown when the server gives no other state, and a recipient the server has already tried shows the server's own state, for example a temporary or a permanent failure.
- **Received**: when it was queued, and **next attempt**: when the server will try again. A dash means the time is not known.

Two actions are available with `mail:manage`:

- **Retry now.** Click [[Retry now]] to make the server try again immediately instead of waiting. The message "Retrying now" confirms it. It is useful after you have fixed the cause, for example after DNS has been corrected or a block list entry removed.
- **Remove from queue.** Click the red bin button, read the dialog ("It will not be delivered and no failure notice is sent."), and click [[Remove]]. Use it for spam you do not want to send or messages that can never be delivered. The sender is not told.

If the message is being delivered at that moment, either action is refused with a conflict message from the server ("being delivered" or "retry later"). Try again in a few seconds.

You cannot edit or read a queued message in the panel, and the page shows only what the server has queued for delivery to other servers. Bounce messages from other servers about mail you sent arrive in the sender's mailbox like any other message.

## What happens behind the scenes

- Mailbox, alias, forwarder and catch-all changes are made on the mail server through its management interface, as they are clicked. There is no separate copy in the panel: the page shows what the server holds.
- **Passwords** are sent to the mail server and never stored by the panel. A generated password is returned once, in the response to the request that created it. Audit entries record that a password was changed, not the password.
- **Suspending** works by making the mailbox's password expire in the past, so every sign-in is refused. Resuming removes the expiry; the same password works again.
- **Quota** is enforced by the mail server, not by the panel; the panel sets the limit and reads the space used.
- **Forwarders** are mailing lists on the server. Each recipient is stored as a plain address; external recipients receive mail like any other message from your server.
- The queue is read directly from the server's queue each time the page refreshes.

## Limits and good to know

- Address local part: up to 64 characters; recipients per forwarder: 1 to 500; quota: 1 to 1,000,000 MB; password: 12 to 128 printable characters without spaces.
- The panel hides the mail server's administrator account. You cannot create a mailbox with its address ("... already exists").
- Mail sent to an address that is not a mailbox, alias, forwarder or catch-all is rejected (unless a catch-all is on).
- Nothing on these pages backs up mail. Mail is included in a panel backup only when the Mail item is ticked there. See [Mail server and mail domains](/docs/email-setup#limits-and-good-to-know).
- **Audited actions.** `mail.mailbox.created`, `mail.mailbox.updated` (suspend and resume, quota, password), `mail.mailbox.password_reset`, `mail.mailbox.deleted`, `mail.alias.added`, `mail.alias.removed`, `mail.catchall.set`, `mail.list.created`, `mail.list.updated`, `mail.list.deleted`, `mail.queue.retry`, `mail.queue.deleted`. Passwords never appear: even the note that a password was changed is shown as `[REDACTED]`. See [Audit log](/docs/audit-log).

## Troubleshooting

**"alice@example.com already exists".** The address is a mailbox already (or is the administrator's). Pick another name.

**"Password must be 12-128 printable characters without spaces".** Lengthen the password, remove spaces, or leave the field blank to have one generated.

**"Use letters, digits and . _ + - in the address (no leading or trailing punctuation)".** The address contains a space or another character that is not allowed, or starts or ends with punctuation. Rename it.

**"Delete its 2 mailboxes first".** You tried to remove a mail domain that still has mailboxes. Delete the mailboxes, then remove the domain.

**A person cannot sign in.** Check the user name is the full address, not only `alice`. Check the mailbox is not suspended. Reset the password with [[New password]] and try the new one. Check the mail program uses 993 or 465 with SSL/TLS, not 143 or 587.

**The mail program says the certificate is not trusted.** Expected: the server's certificate is self-signed. Accept it after checking the host name.

**A mail program cannot send but can read.** Sending needs authentication on port 465. Switch on "my outgoing server requires authentication" and use the same user name and password.

**Mail you sent never arrives and the queue is full.** Open [[Mail Queue]] and read the recipient status. Then open the domain's [[Deliverability]] tab. The usual causes are outbound port 25 blocked, missing reverse DNS, a missing SPF or DKIM record, or the address on a block list. See [Mail server and mail domains](/docs/email-setup#check-deliverability).

**Mail sent to you never arrives.** The sender's server must find your MX record and connect to port 25. Check the MX record shows "Published", that the server is running, that port 25 is open to the world, and look at the [[Server log]] on [[Mail Server]].

**Mail goes to the recipient's spam folder.** Check SPF, DKIM and DMARC are all published, and that reverse DNS is set. A new sending address also has no reputation; send low volumes at first and ask recipients to mark your mail as not spam.

**"... is not a mailbox, alias or list in example.com" when turning on a catch-all.** Choose a mailbox from the list of the same domain.

**"Each recipient must be an email address" or "“x” is not an email address".** A forwarder recipient is malformed. Fix or remove that entry; separate addresses with commas, spaces or new lines.

**Retry now or Remove fails with a message about "being delivered" or "retry later".** The server is handling the message at that moment. Wait a few seconds and try again.

**Queue page shows "The mail server is stopped."** Start the server on [[Mail Server]].

## Related pages

- [Mail server and mail domains](/docs/email-setup)
- [Domains](/docs/domains)
- [SSL certificates](/docs/ssl)
- [Audit log](/docs/audit-log)
- [Users, roles and permissions](/docs/users-permissions)
- [Troubleshooting](/docs/troubleshooting)
