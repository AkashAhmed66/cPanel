import type { Permission } from '@panel/shared';

export interface NavItem { label: string; href: string; perm?: Permission; soon?: boolean; /** highlighted for every page below this one too */ prefix?: boolean }
export interface NavGroup { title: string; items: NavItem[] }

// Mirrors SRS §4.3. Entries without a built page are `soon` (visible, disabled).
export const NAV: NavGroup[] = [
  { title: '', items: [{ label: 'Overview', href: '/' }, { label: 'Documentation', href: '/docs', prefix: true }] }, // near the top so that it is found without scrolling
  { title: 'PROJECTS', items: [
    { label: 'Applications', href: '/apps', perm: 'apps:view' },
    { label: 'Git Repositories', href: '/git', perm: 'apps:view' } ] },
  { title: 'DEPLOYMENTS', items: [
    { label: 'Deployment History', href: '/deployments', perm: 'apps:view' },
    { label: 'CI/CD Pipelines', href: '/pipelines', perm: 'pipelines:view' } ] },
  { title: 'INFRASTRUCTURE', items: [
    { label: 'Containers', href: '/docker/containers', perm: 'docker:view' },
    { label: 'Images', href: '/docker/images', perm: 'docker:view' },
    { label: 'Volumes', href: '/docker/volumes', perm: 'docker:view' },
    { label: 'Networks', href: '/docker/networks', perm: 'docker:view' },
    { label: 'Databases', href: '/databases', perm: 'databases:view' } ] },
  { title: 'DOMAINS & NETWORK', items: [
    { label: 'Domains', href: '/domains', perm: 'domains:view' },
    { label: 'DNS Management', href: '/dns', perm: 'domains:view' },
    { label: 'SSL Certificates', href: '/ssl', perm: 'domains:view' },
    { label: 'NGINX', href: '/nginx', perm: 'domains:view' } ] },
  { title: 'EMAIL', items: [
    { label: 'Mail Server', href: '/mail', perm: 'mail:view' },
    { label: 'Mail Domains', href: '/mail/domains', perm: 'mail:view' },
    { label: 'Mailboxes', href: '/mail/mailboxes', perm: 'mail:view' },
    { label: 'Forwarders', href: '/mail/forwarders', perm: 'mail:view' },
    { label: 'Mail Queue', href: '/mail/queue', perm: 'mail:view' } ] },
  { title: 'MONITORING', items: [
    { label: 'Alerts', href: '/monitoring', perm: 'alerts:view' },
    { label: 'Alert rules', href: '/monitoring/rules', perm: 'alerts:view' },
    { label: 'Channels', href: '/monitoring/channels', perm: 'alerts:manage' } ] },
  { title: 'ADMINISTRATION', items: [
    { label: 'Terminal', href: '/terminal', perm: 'terminal:use' },
    { label: 'File Manager', href: '/files', perm: 'apps:manage' },
    { label: 'Processes & Ports', href: '/processes', perm: 'docker:view' } ] },
  { title: 'SETTINGS', items: [
    { label: 'Users & Permissions', href: '/settings/users', perm: 'users:view' },
    { label: 'Backups', href: '/backups', perm: 'backups:view' },
    { label: 'API Tokens', href: '/settings/tokens' },
    { label: 'Updates', href: '/settings/updates', perm: 'updates:view' },
    { label: 'Webhooks', href: '/settings/webhooks', perm: 'webhooks:view' },
    { label: 'Audit log', href: '/settings/audit', perm: 'audit:view' },
    { label: 'Container Registries', href: '/settings/registries', perm: 'settings:manage' } ] },
];

export function visibleNav(permissions: string[]): NavGroup[] {
  return NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || permissions.includes(i.perm)) })).filter((g) => g.items.length > 0);
}
