import type { Permission } from '@panel/shared';

export interface NavItem { label: string; href: string; perm?: Permission; soon?: boolean }
export interface NavGroup { title: string; items: NavItem[] }

// Mirrors SRS §4.3. Entries without a built page are `soon` (visible, disabled).
export const NAV: NavGroup[] = [
  { title: '', items: [{ label: 'Overview', href: '/' }] },
  { title: 'PROJECTS', items: [
    { label: 'Applications', href: '/apps', perm: 'apps:view' },
    { label: 'Git Repositories', href: '/git', perm: 'apps:view', soon: true } ] },
  { title: 'DEPLOYMENTS', items: [
    { label: 'Deployment History', href: '/deployments', perm: 'apps:view', soon: true },
    { label: 'CI/CD Pipelines', href: '/pipelines', perm: 'apps:view', soon: true } ] },
  { title: 'INFRASTRUCTURE', items: [
    { label: 'Containers', href: '/docker/containers', perm: 'docker:view' },
    { label: 'Images', href: '/docker/images', perm: 'docker:view', soon: true },
    { label: 'Volumes', href: '/docker/volumes', perm: 'docker:view', soon: true },
    { label: 'Databases', href: '/databases', perm: 'databases:view', soon: true } ] },
  { title: 'DOMAINS & NETWORK', items: [
    { label: 'Domains', href: '/domains', perm: 'domains:view' },
    { label: 'DNS Management', href: '/dns', perm: 'domains:view', soon: true },
    { label: 'SSL Certificates', href: '/ssl', perm: 'domains:view' },
    { label: 'NGINX', href: '/nginx', perm: 'domains:view' } ] },
  { title: 'EMAIL', items: [
    { label: 'Mailboxes', href: '/mail/mailboxes', perm: 'mail:view', soon: true },
    { label: 'Webmail', href: '/mail/webmail', perm: 'mail:view', soon: true } ] },
  { title: 'SETTINGS', items: [
    { label: 'Users & Permissions', href: '/settings/users', perm: 'users:view' },
    { label: 'Container Registries', href: '/settings/registries', perm: 'settings:manage' } ] },
];

export function visibleNav(permissions: string[]): NavGroup[] {
  return NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || permissions.includes(i.perm)) })).filter((g) => g.items.length > 0);
}
