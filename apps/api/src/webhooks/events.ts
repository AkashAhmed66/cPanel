/**
 * The events a webhook can subscribe to. Each is the name of an audit entry the panel writes anyway, so the catalog is a deliberately short,
 * stable list of operational outcomes: nothing about sign-ins, passwords, tokens or other people's accounts can be sent out.
 */
export const WEBHOOK_EVENTS = [
  { name: 'app.deploy.succeeded', group: 'Applications', description: 'A deployment is live' },
  { name: 'app.deploy.failed', group: 'Applications', description: 'A deployment failed' },
  { name: 'app.created', group: 'Applications', description: 'An application was created' },
  { name: 'app.deleted', group: 'Applications', description: 'An application was deleted' },
  { name: 'app.rollback', group: 'Applications', description: 'An application was rolled back to an earlier deployment' },
  { name: 'pipeline.run.succeeded', group: 'Pipelines', description: 'A pipeline run succeeded' },
  { name: 'pipeline.run.failed', group: 'Pipelines', description: 'A pipeline run failed' },
  { name: 'db.provisioned', group: 'Databases', description: 'A database is ready' },
  { name: 'db.provision.failed', group: 'Databases', description: 'Creating a database failed' },
  { name: 'db.backup.completed', group: 'Databases', description: 'A database backup finished' },
  { name: 'db.backup.failed', group: 'Databases', description: 'A database backup failed' },
  { name: 'db.restore.completed', group: 'Databases', description: 'A database restore finished' },
  { name: 'db.restore.failed', group: 'Databases', description: 'A database restore failed' },
  { name: 'backup.completed', group: 'Backups', description: 'A panel backup run finished (it may have succeeded only in part: see data.status)' },
  { name: 'backup.failed', group: 'Backups', description: 'A panel backup run failed' },
  { name: 'backup.restore.completed', group: 'Backups', description: 'A restore from a panel backup finished' },
  { name: 'backup.restore.failed', group: 'Backups', description: 'A restore from a panel backup failed' },
  { name: 'cert.renewed', group: 'Certificates', description: 'A certificate was renewed' },
  { name: 'cert.renew.failed', group: 'Certificates', description: 'A certificate could not be renewed' },
  { name: 'domain.verified', group: 'Domains', description: 'Ownership of a domain was verified' },
  { name: 'nginx.apply.failed', group: 'Domains', description: 'The proxy configuration could not be applied' },
  { name: 'mail.provisioned', group: 'Mail', description: 'The mail server is ready' },
  { name: 'mail.provision.failed', group: 'Mail', description: 'Installing the mail server failed' },
  { name: 'alert.firing', group: 'Alerts', description: 'An alert started firing (see data.severity and data.summary)' },
  { name: 'alert.resolved', group: 'Alerts', description: 'An alert that was firing has cleared' },
  { name: 'update.finished', group: 'Updates', description: 'A panel update or rollback finished (see data.outcome)' },
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number]['name'];
const NAMES = new Set<string>(WEBHOOK_EVENTS.map((e) => e.name));
export const isWebhookEvent = (s: string): s is WebhookEvent => NAMES.has(s);
/** The test event is sent on request only; nobody subscribes to it. */
export const TEST_EVENT = 'webhook.test';

/** The webhook event an audit entry stands for, if any. */
export const eventForAudit = (action: string): WebhookEvent | null => (isWebhookEvent(action) ? action : null);
