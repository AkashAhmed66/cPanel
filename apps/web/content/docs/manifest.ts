// The documentation's table of contents. The Markdown for each page is content/docs/<slug>.md; `loaders.ts` imports it.
export interface DocMeta { slug: string; title: string; section: string; summary: string }
export const SECTIONS = ['Getting started', 'Deploy', 'Domains & network', 'Email', 'Infrastructure', 'Operations', 'Access & security', 'Help'] as const;
export const DOCS: DocMeta[] = [
  { slug: 'welcome', title: 'Welcome to the panel', section: 'Getting started', summary: 'What the panel is, how the interface is laid out, and the ideas the rest of the documentation builds on.' },
  { slug: 'quick-start', title: 'Quick start: your first site', section: 'Getting started', summary: 'From the first sign-in to a website on your own domain with HTTPS, a database and a backup.' },
  { slug: 'installation', title: 'Installing the panel on a server', section: 'Getting started', summary: 'Requirements, the installer, its options, what it changes on the server and what to do afterwards.' },
  { slug: 'applications', title: 'Applications', section: 'Deploy', summary: 'Create, deploy, configure, run, roll back and delete applications from an image, an upload, Git or a compose file.' },
  { slug: 'git-and-deployments', title: 'Git repositories and deployment history', section: 'Deploy', summary: 'Deploy from Git, private repositories, which commit is running, and the history of every deployment.' },
  { slug: 'pipelines', title: 'CI/CD pipelines', section: 'Deploy', summary: 'Build, test and deploy automatically: stages, triggers, secrets, approvals, caches and notifications.' },
  { slug: 'databases', title: 'Databases', section: 'Deploy', summary: 'Create PostgreSQL, MySQL, Redis and other engines, manage users, connect applications, back up and restore.' },
  { slug: 'domains', title: 'Domains', section: 'Domains & network', summary: "Add a domain, prove you own it, point it at an application, aliases, redirects and the panel's own address." },
  { slug: 'dns', title: 'DNS management', section: 'Domains & network', summary: "Host your domains' DNS on this server: zones, records, importing, and delegation." },
  { slug: 'ssl', title: 'SSL certificates', section: 'Domains & network', summary: 'Get, import, renew and revoke HTTPS certificates, including wildcard certificates.' },
  { slug: 'nginx', title: 'NGINX', section: 'Domains & network', summary: 'See and control the web server configuration the panel generates, its history and its logs.' },
  { slug: 'email-setup', title: 'Mail server and mail domains', section: 'Email', summary: 'Install the mail server, add mail domains, publish the DNS records and check deliverability.' },
  { slug: 'email-daily', title: 'Mailboxes, aliases, forwarders and the queue', section: 'Email', summary: 'Create and manage mailboxes, aliases, forwarders, catch-all, mailing lists, webmail and the mail queue.' },
  { slug: 'containers', title: 'Containers, images, volumes and networks', section: 'Infrastructure', summary: 'Inspect and control everything Docker runs on the server, safely.' },
  { slug: 'terminal-files-processes', title: 'Terminal, file manager and processes', section: 'Infrastructure', summary: 'Open a shell in a container, edit files in volumes, and see what is running and listening.' },
  { slug: 'backups', title: 'Backups and restore', section: 'Operations', summary: 'Encrypted backups to local disk, S3 or SFTP, schedules, retention, verification and restoring.' },
  { slug: 'monitoring-alerts', title: 'Monitoring and alerts', section: 'Operations', summary: 'Rules that watch the server, containers, websites, certificates and backups, and where the alerts go.' },
  { slug: 'webhooks', title: 'Webhooks', section: 'Operations', summary: 'Send signed events to your own systems, verify them, and handle retries.' },
  { slug: 'api-tokens', title: 'API tokens and the API', section: 'Operations', summary: 'Use the panel from scripts: tokens, scopes, rate limits, examples and the API reference.' },
  { slug: 'updates', title: 'Updating the panel', section: 'Operations', summary: 'Check for and apply updates, what protects you, and how to roll back.' },
  { slug: 'users-permissions', title: 'Users, roles and permissions', section: 'Access & security', summary: 'Add people, give them exactly the access they need, and understand every permission.' },
  { slug: 'account-security', title: 'Your account and sign-in security', section: 'Access & security', summary: 'Change your password, turn on two-factor sign-in, recovery codes and sessions.' },
  { slug: 'registries', title: 'Container registries', section: 'Access & security', summary: 'Sign in to private registries so applications can use private images.' },
  { slug: 'audit-log', title: 'Audit log', section: 'Access & security', summary: 'Who did what and when, how to search it and what is never recorded.' },
  { slug: 'troubleshooting', title: 'Troubleshooting', section: 'Help', summary: 'Symptoms, causes and fixes for the problems people meet most.' },
  { slug: 'reference', title: 'Reference', section: 'Help', summary: 'Permissions, ports, limits, command-line tools, files and a glossary.' },
];

export const docBySlug = (slug: string) => DOCS.find((d) => d.slug === slug);
