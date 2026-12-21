This walks you from the first sign-in to a website that answers on your own domain over HTTPS, with a database next to it and a backup of everything. It takes about half an hour, most of it waiting for DNS. Each step names the page that explains the details, so you can stop at any step and come back.

The example puts the web server image `nginx:1.27` online as `www.example.com`. Use your own domain, and replace the image with your own application when you are ready (the same steps work for any application, see [Applications](/docs/applications)).

## Before you start

- The panel is installed and you can sign in ([Installing the panel](/docs/installation)). The first account is a super administrator and can do everything in this guide.
- You control the DNS of a domain, at your registrar or DNS provider, so you can add two records.
- The server's ports 80 and 443 are reachable from the internet, and the server can reach the internet (to pull images and to get a certificate).

## 1. Protect your account

1. Sign in, then choose [[Security]] in the bar at the top.
2. Change the password the installer gave you to one only you know.
3. Turn on two-factor sign-in: scan or type the key into an authenticator app, enter the six-digit code, and **keep the recovery codes somewhere safe**. They are shown once.

The full steps and what to do if you lose the authenticator are in [Your account and sign-in security](/docs/account-security).

> **Important** On the server, delete the `ADMIN_PASSWORD` line from `.env` now that you have signed in, and copy the `MASTER_KEY` line to a password manager or another safe place that is not this server. Backups and every stored secret depend on that key and it is in no backup ([Installing the panel](/docs/installation#next-steps-after-the-installer-finishes)).

## 2. Deploy your first application

1. Open [[Applications]] in the sidebar and choose [[New application]].
2. Under **Deployment method** choose [[Docker image]].
3. Type a [[Name]], for example `My website`, and the [[Image]] `nginx:1.27`.
4. Type `80` as the container port (the port your program listens on inside its container).
5. Leave [[Deploy immediately]] ticked and choose [[Create & deploy]].

The application page opens on its [[Overview]] tab. Open the [[Deployments]] tab to see the log: the image is pulled, the container started, and the status changes to **live**. If it fails, the last lines of the log say why ([Troubleshooting](/docs/troubleshooting#an-application-will-not-deploy)).

At this point the application runs, but only on a random port of the server. The next step gives it a name.

To deploy from a Git repository instead, choose [[Git repository]] in step 2 and see [Git repositories and deployment history](/docs/git-and-deployments).

## 3. Put your domain on it

1. At your DNS provider, create an `A` record for `www.example.com` that points to the server's public IP address.
2. Open [[Domains]] in the sidebar and choose [[Add domain]].
3. The wizard has five steps (Domain, Verify, Application, HTTPS, Done). Type the [[Domain name]] and choose [[Continue]].
4. **Verify.** The panel shows a `TXT` record (a name and a value, each with a copy button). Add it at your DNS provider, wait a few minutes, then choose [[Check now]]. This proves you own the domain.
5. **Application.** Choose the application you just created, then [[Continue]].
6. **HTTPS.** Keep [[Let's Encrypt]] selected and keep the tick on [[Redirect HTTP to HTTPS]], then choose [[Finish]]. The panel asks Let's Encrypt for a certificate; this works only if the `A` record already points at this server and port 80 is reachable.
7. The last step lists what was done and offers [[Open site]]. Open it: you should see your site on `https://www.example.com` with a padlock.

If the certificate step fails, the wizard shows the error and stays on the HTTPS step; choose [[Skip]] to leave it. The domain still works over plain HTTP; fix the cause and get the certificate later from the domain's page. Details and options: [Domains](/docs/domains), [SSL certificates](/docs/ssl), [DNS management](/docs/dns) (if you want the panel to host your DNS).

## 4. Add a database

1. Open [[Databases]] in the sidebar and choose [[New database]].
2. Choose an engine (for a typical website, PostgreSQL or MySQL), give it a name and choose [[Create database]].
3. When its status is running, open its page to see the connection details (host, port, user, password) and give them to your application as environment variables ([Databases](/docs/databases), [Applications](/docs/applications)).

## 5. Back everything up

1. Open [[Backups]]. It asks you to choose where backups go first.
2. Choose [[Where backups go]] at the top of the page and add a target. The simplest is [[Folder on this server]], but it is on the same machine, so a lost server loses the backups too; for real safety add [[S3-compatible storage]] or an [[SFTP server]] on another machine as well. Press [[Test connection]], then [[Save target]].
3. Choose the target under [[Back up to]], tick everything, and press [[Back up now]]. Wait for the run to show **Succeeded** and **Verified**.
4. Open [[Schedules]] and create a schedule so it happens by itself every night ([[Save schedule]]).

How restores work, and the one command-line step for the panel's own database, is in [Backups and restore](/docs/backups).

## 6. Know when something breaks

Open [[Alerts]] and choose [[Create recommended rules]]. The panel then watches CPU, memory, disks, containers, websites, certificates, backups and its own agent. Add a place to send the messages (Telegram, Discord or email) under [[Channels]] and tick it on each rule under [[Alert rules]] ([Monitoring and alerts](/docs/monitoring-alerts)).

## What next

- Give colleagues their own accounts with just the access they need: [Users, roles and permissions](/docs/users-permissions).
- Deploy automatically when you push code: [CI/CD pipelines](/docs/pipelines).
- Run your own email on the same server: [Mail server and mail domains](/docs/email-setup).
- Keep the panel itself up to date: [Updating the panel](/docs/updates).
- Something did not work: [Troubleshooting](/docs/troubleshooting).
