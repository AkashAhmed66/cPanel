export const PERMISSIONS = [
  'server:view', 'docker:view', 'docker:manage',
  'apps:view', 'apps:manage', 'apps:deploy',
  'databases:view', 'databases:manage',
  'mail:view', 'mail:manage',
  'pipelines:view', 'pipelines:manage', 'pipelines:run',
  'backups:view', 'backups:manage', 'backups:restore',
  'updates:view', 'updates:manage',
  'webhooks:view', 'webhooks:manage',
  'alerts:view', 'alerts:manage',
  'domains:view', 'domains:manage',
  'users:view', 'users:manage', 'roles:manage',
  'audit:view', 'settings:manage', 'terminal:use',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = ['super_admin', 'administrator', 'developer', 'database_admin', 'email_admin', 'viewer'] as const;
export type RoleName = (typeof ROLES)[number];

const SENSITIVE_VIEWS = ['users:view', 'audit:view', 'updates:view', 'webhooks:view'];
const views = PERMISSIONS.filter((p) => p.endsWith(':view') && !SENSITIVE_VIEWS.includes(p));

export const ROLE_DEFAULTS: Record<RoleName, readonly Permission[]> = {
  super_admin: PERMISSIONS,
  administrator: PERMISSIONS.filter((p) => p !== 'roles:manage' && p !== 'terminal:use' && p !== 'updates:manage'),
  developer: ['server:view', 'docker:view', 'apps:view', 'apps:manage', 'apps:deploy', 'databases:view', 'domains:view', 'pipelines:view', 'pipelines:manage', 'pipelines:run'],
  database_admin: ['server:view', 'docker:view', 'databases:view', 'databases:manage'],
  email_admin: ['server:view', 'mail:view', 'mail:manage', 'domains:view'],
  viewer: views,
};
