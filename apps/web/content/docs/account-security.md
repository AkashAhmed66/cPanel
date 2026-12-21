Every account is protected by a password and, if you turn it on, a second step: a six-digit code from an authenticator app on your phone. This page covers everything you can do for your own account (change your password, turn two-factor sign-in on and off), how signing in and sessions work, what the panel does against guessing attacks, and what to do when you are locked out.

Your own security settings are on the [[Security]] page, opened with the [[Security]] button in the bar at the top of every screen. Managing other people's accounts is in [Users, roles and permissions](/docs/users-permissions).

## Before you start

- **No permission is needed.** Every signed-in user can open [[Security]] and change their own password and two-factor settings. Nobody can change another person's password from the panel.
- For two-factor sign-in you need an authenticator app that supports time-based one-time passwords (TOTP), on a phone or computer you keep: for example a mobile authenticator app or a password manager that supports TOTP. The panel uses the standard settings (six digits, a new code every 30 seconds), so any such app works.
- Keep the phone's clock accurate (automatic time). A phone whose clock is wrong produces codes the panel rejects.
- For a password reset or a lost authenticator you need a shell on the server (see [If you lose your password or your authenticator](#if-you-lose-your-password-or-your-authenticator)).

## Sign in

1. Open the panel's address in a browser. The sign-in page says "Welcome back".
2. Type your email in the [[Email]] box and your password in the [[Password]] box. The eye button at the right of the password box shows or hides what you typed.
3. Select [[Sign in]].
4. If your account has two-factor sign-in, the form now shows a box named [[Authentication or recovery code]] and a message "Enter your authentication code or a recovery code." Type the current six-digit code from your authenticator app (or a recovery code, see below) and select [[Sign in]] again.
5. You land on [[Overview]].

If the email or password is wrong, or the account is disabled, the page says "Invalid email or password." It gives the same message in all three cases on purpose, so nobody can discover which addresses have accounts. After too many failures it says "Too many attempts. Try again in a few minutes." (see [The sign-in rate limit and lockout](#the-sign-in-rate-limit-and-lockout)).

A six-digit number is checked as an authenticator code. Anything else you type in that box is treated as a recovery code. See [Sign in with a recovery code](#sign-in-with-a-recovery-code).

## Change your password

1. Select [[Security]] in the top bar.
2. In the section [[Change password]], type your current password in [[Current password]].
3. Type the new password in [[New password]]. The panel requires at least 10 characters. There is no other rule, so a long phrase or a password-manager password is best. There is no second box to repeat it: type it carefully.
4. Select [[Update password]].
5. A message says "Password changed. Other sessions were signed out." Your current browser stays signed in.

What this does behind the scenes: every session you had (on other computers, other browsers and this one) is ended, and the panel gives this browser a new session. If you changed your password because you think someone else knew it, that person is signed out at once. The change is written to the [[Audit log]] as `auth.password.changed`.

Errors you may see:

| Message | Cause |
| --- | --- |
| `Invalid credentials` | The current password you typed is wrong. |
| `Password must be at least 10 characters` | The new password is too short. |

The new password is not checked against a list of common passwords, and the old password can be reused. Choose something you do not use elsewhere.

## Turn on two-factor sign-in

Two-factor sign-in means that knowing the password is not enough: whoever signs in also needs the code from your phone. Turn it on for every account that has more than read-only access.

1. Select [[Security]] in the top bar.
2. In the section [[Two-factor authentication]] select [[Set up 2FA]].
3. The page now shows a long key made of letters and digits (the secret) and the text "Add this key to your authenticator app, then enter the 6-digit code."
4. In your authenticator app choose to add an account and enter the key by hand (usually called "enter a setup key" or "manual entry"). Use any account name and choose the time-based type if the app asks. The panel does not show a QR code: you type the key. Select the key with the mouse to copy it if the authenticator runs on the same computer.
5. The app now shows a six-digit code that changes every 30 seconds. Type the current code into the box [[Authentication code]].
6. Select [[Verify and enable]].
7. The page shows ten recovery codes in a list and the text "Save these recovery codes now. Each works once and they will not be shown again."
8. Copy the codes and store them (see [Recovery codes: how to keep them](#recovery-codes-how-to-keep-them)). Only after that select [[I saved them]]. The codes are gone once you select it.

The page now says "Enabled." From your next sign-in the panel asks for a code after the password.

If you leave the page after step 3 without finishing, two-factor stays off. Starting again creates a new key; remove the old entry from your app, because it no longer works. A wrong code gives the message `Invalid code`: check the phone's clock and type the newest code.

## Recovery codes: how to keep them

- You get **ten** codes. Each looks like `3fa9c-21b7e` (five characters, a dash, five characters).
- **Each code works once.** After you use one, it is deleted. The panel records its use in the [[Audit log]] as `auth.recovery_code.used`, without the code.
- The panel stores only a hash of each code, so it cannot show them to you again. If you lose the list, nobody can recover it for you.
- Letter case and spaces around a code do not matter when you type one.
- There is no counter of how many codes are left and no button to create new ones. To get a fresh set, turn two-factor off and on again (the new set replaces the old one completely).
- Store the codes somewhere that is not the phone with the authenticator: in a password manager, or printed and kept in a safe place. If both the phone and the codes are lost, use the server-side reset described below.

## Sign in with a recovery code

Use this when your phone is not at hand.

1. Sign in as usual with your email and password. The form asks for [[Authentication or recovery code]].
2. Type one of your recovery codes, for example `3fa9c-21b7e`, and select [[Sign in]].
3. You are signed in and that code is used up. Go to [[Security]] and consider turning two-factor off and on again to get new codes and a new key, especially if the phone was lost.

A wrong recovery code counts as a failed attempt like a wrong password does.

## Turn off two-factor sign-in

1. Select [[Security]] in the top bar.
2. In the section [[Two-factor authentication]] (which says "Enabled."), type your password in [[Password to disable]].
3. Select [[Disable 2FA]].
4. A message says "Two-factor authentication disabled."

The secret key and all recovery codes are deleted. Turning it on again gives you a new key and new codes. Turning it off does not sign out your other sessions. The panel asks for your password but not for a code, so someone who is already signed in on your computer with your password could turn it off: lock your screen when you step away.

An administrator cannot turn off your two-factor sign-in from the panel. Only a person with a shell on the server can (see below).

## How sessions work

When you sign in, the panel creates a random session identifier of 256 bits, keeps it in its Redis store on the server and sends it to your browser in a cookie named `sid`.

| Property | Value |
| --- | --- |
| Cookie name | `sid` |
| Readable by scripts on the page | No (`HttpOnly`) |
| Sent on requests from other sites | Not on cross-site requests that change something (`SameSite=Lax`, and the panel also refuses state-changing browser requests that come from another origin, with `Cross-site request refused`) |
| Secure flag (HTTPS only) | Set when `COOKIE_SECURE=true` in `.env`; the installer writes `false` because a new server has no certificate yet |
| Lifetime of the session on the server | 12 hours, renewed on every request you make (idle timeout of 12 hours) |
| Lifetime of the browser cookie | 12 hours from the moment you signed in or changed your password |

Put together: you are signed out after 12 hours without any activity, and, because the browser's cookie is not renewed while you work, the browser also drops it 12 hours after you signed in. In practice expect to sign in again about once every 12 hours, whether or not you were active. There is no "remember me" and no setting to change the lifetime.

Things that end a session:

| What happens | Sessions ended |
| --- | --- |
| You select [[Sign out]] in the top bar | This browser's session only |
| You change your password | All of yours (this browser is signed in again at once) |
| An administrator disables or deletes your account | All of yours |
| Someone runs the `reset-password` command for you | All of yours |
| The 12 hours pass | That session |
| Redis is emptied on the server | Everybody |

Turning two-factor sign-in on or off and changing your role do not end sessions. The list of your sessions is not shown anywhere; the only way to end sessions you cannot reach is to change your password.

Sessions are not valid for API tokens or the other way round: [API tokens](/docs/api-tokens) are separate credentials and account actions refuse them.

## The password confirmation for sensitive actions

Some actions are powerful enough that being signed in is not enough. They ask for your password again at the moment you use them:

| Action | Where | What is asked |
| --- | --- | --- |
| Open a shell in a container | [[Terminal]] | [[Your password]], and [[Authenticator code]] if your account has two-factor sign-in (a six-digit code; a recovery code is not accepted here). Then [[Open terminal]]. |
| Apply an update or a rollback | [[Updates]] | [[Your password]], [[Authenticator code]] if two-factor is on, and typing the word `update` or `rollback`. Then [[Start the update]] or the rollback button. |

If your account has two-factor sign-in and you did not type a code, the form shows the code box and the message "Enter the 6-digit code from your authenticator app." Type the code and try again.

A wrong password or code gives `Invalid credentials`, is written to the [[Audit log]] as `auth.reauth.failed`, and counts toward a separate lock: five failures in fifteen minutes block further confirmations for your account from that address.

## The sign-in rate limit and lockout

To make guessing passwords impractical, the panel counts failed sign-ins for each combination of email address and the computer's network address.

- **Five failures lock that combination for 15 minutes.** The sixth attempt is refused with "Too many attempts. Try again in a few minutes." even if the password is right.
- The fifteen minutes run from the first failure in the window, not from the last. A successful sign-in clears the count.
- The lock is for the pair: a person typing a wrong password for your address from another network is counted separately and does not lock you out, and your mistakes do not lock others.
- A wrong password, a wrong authenticator code, a wrong recovery code, an unknown email and a disabled account all count as failures. Being asked for the code after a correct password does not.
- Every failure is recorded in the [[Audit log]] as `auth.login.failed` with a reason (`bad_credentials`, `bad_totp` or `bad_recovery_code`) and the address; every success as `auth.login.success`.

To clear a lockout early, a person with a shell on the server runs the reset command (it also clears the counter).

## If you lose your password or your authenticator

There is no "forgot password" email and no support team: the panel is yours. The way back in needs a shell on the server, which is itself proof you own it. From the folder with `docker-compose.yml` and `.env` run:

```bash
docker compose exec api pnpm --filter @panel/api reset-password admin@example.com
```

Replace the address with the account's email, written exactly as the account has it. The command:

1. Sets a new random password and prints it once on the terminal, as `New password for <email>: ...`.
2. Signs the account out everywhere.
3. Clears any sign-in lockout for that address.
4. Writes `auth.password.reset.cli` to the [[Audit log]] (with no actor, because it is a system action).

Sign in with the printed password, then immediately change it on the [[Security]] page.

Two flags can follow the address:

| Flag | What it does | When to use it |
| --- | --- | --- |
| `--clear-2fa` | Turns two-factor sign-in off and deletes the secret and the recovery codes | You lost the phone and the recovery codes. Set two-factor up again after you sign in. |
| `--enable` | Enables a disabled account | The account was disabled and you want it back. |

Both can be used together:

```bash
docker compose exec api pnpm --filter @panel/api reset-password admin@example.com --clear-2fa --enable
```

If you mistype something the command prints `Usage: reset-password <email> [--clear-2fa] [--enable]`; if the address has no account it prints `No account with the email <email>`. Anything other than those two flags is refused.

Use this command also when a person has left and you need to take over their account, or if you suspect a password leaked and the person cannot sign in to change it. For a lost phone, the quicker path when you still have a recovery code is to sign in with it and then turn two-factor off and on again.

## What happens behind the scenes

- Passwords are stored as Argon2id hashes. The panel cannot read a password, and nobody can recover it.
- The two-factor secret is stored encrypted with the installation's `MASTER_KEY`. Recovery codes are stored as SHA-256 hashes.
- Sessions live in Redis and nowhere else. A session is the key `sess:<id>`; "sign out everywhere" raises a counter that makes all older sessions invalid.
- The sign-in counters also live in Redis, with a 15-minute expiry. Emptying Redis clears sessions and counters.
- The panel always checks a password, even for an unknown address, so a wrong address and a wrong password take the same time.

## Limits and good to know

- Minimum password length: 10 characters. No maximum, no complexity rule, no expiry, no history.
- One authenticator per account. Ten recovery codes per setup.
- The setup page shows the key as text only: no QR code.
- No way to see or end individual sessions, and no list of devices.
- There are no email notifications for sign-ins or password changes. The [[Audit log]] is the record.
- You can turn off two-factor with your password alone while signed in.
- Two-factor cannot be required for all users: each person decides for themselves. Check the user table (the column named 2FA) in [[Users & Permissions]] to see who has it on.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| "Invalid email or password." | Wrong email, wrong password, or a disabled account | Check the address and caps lock; ask an administrator whether the account is disabled; or run the reset command. |
| "Too many attempts. Try again in a few minutes." | Five failures in 15 minutes for this address from this computer | Wait up to 15 minutes, or run the reset command on the server. |
| The code is always rejected: `Invalid code` on setup, or "Invalid email or password." on sign-in | The phone's clock is off, or you are reading the code of another account | Turn on automatic time on the phone; check the account name in the app; wait for a new code. |
| Phone lost | No authenticator | Sign in with a recovery code, or run the reset command with `--clear-2fa`. |
| Recovery codes lost too | Nothing to sign in with | Run the reset command with `--clear-2fa` on the server. |
| You are signed out again and again | The 12-hour limit, someone else changed your password, or the account was disabled | Sign in again; if it happens within minutes, change your password and ask an administrator. |
| `Cross-site request refused` | The request came from a page on a different address than the panel (for example through a proxy that changes the host) | Use the panel's own address. If you serve it behind a proxy, make sure the `Host` or `X-Forwarded-Host` header is the address in the browser. |
| `This action needs a signed-in session, not an API token` | An API token was used for an account action | Account, token and terminal routes accept a browser session only. |
| After enabling HTTPS, sign-in loops back to the sign-in page | `COOKIE_SECURE=true` but the panel is opened over plain HTTP | Open the panel over HTTPS, or set `COOKIE_SECURE=false` in `.env` and run `docker compose up -d`. |

## Related pages

- [Users, roles and permissions](/docs/users-permissions): adding people, roles and permissions.
- [Installing the panel on a server](/docs/installation): the first sign-in and `COOKIE_SECURE`.
- [Audit log](/docs/audit-log): sign-in and password events.
- [Troubleshooting](/docs/troubleshooting): more fixes for common problems.
