import { NAV, visibleNav } from './nav';

const labels = (p: string[]) => visibleNav(p).flatMap((g) => g.items.map((i) => i.label));

describe('visibleNav', () => {
  it('shows Documentation to everyone, highlighted for every page below it', () => {
    const doc = visibleNav([]).flatMap((g) => g.items).find((i) => i.label === 'Documentation'); expect(doc).toMatchObject({ href: '/docs', prefix: true }); expect(doc!.perm).toBeUndefined();
  });
  it('shows Overview to everyone', () => { expect(labels([])).toContain('Overview'); });
  it('hides Users & Permissions without users:view', () => {
    expect(labels(['server:view', 'docker:view'])).not.toContain('Users & Permissions');
    expect(labels(['users:view'])).toContain('Users & Permissions');
  });
  it('hides Containers without docker:view', () => {
    expect(labels(['server:view'])).not.toContain('Containers');
    expect(labels(['docker:view'])).toContain('Containers');
  });
  it('drops groups that end up empty', () => {
    const names = visibleNav([]).map((g) => g.title);
    expect(names).not.toContain('EMAIL'); expect(names).not.toContain('ADMINISTRATION'); expect(names).not.toContain('DOMAINS & NETWORK');
    expect(visibleNav([]).find((g) => g.title === 'SETTINGS')!.items.map((i) => i.label)).toEqual(['API Tokens']); // everyone can manage their own tokens, nothing else
  });
  it('Git Repositories and Deployment History are real pages now, not placeholders', () => {
    const all = visibleNav(['apps:view']).flatMap((g) => g.items);
    for (const l of ['Git Repositories', 'Deployment History']) { const item = all.find((i) => i.label === l); expect(item).toBeDefined(); expect(item!.soon).toBeFalsy(); }
  });
  it('every entry that is not a placeholder has a page behind it', async () => {
    const fs = await import('node:fs'); const path = await import('node:path');
    for (const g of NAV) for (const i of g.items) {
      if (i.soon) continue;
      expect([i.href, fs.existsSync(path.resolve(__dirname, '../app/(app)' + (i.href === '/' ? '' : i.href), 'page.tsx'))]).toEqual([i.href, true]);
    }
  });
  it('implemented entries are never flagged soon', () => {
    const all = visibleNav(['server:view', 'docker:view', 'users:view', 'apps:view', 'mail:view', 'pipelines:view']).flatMap((g) => g.items);
    for (const l of ['Overview', 'Containers', 'Users & Permissions', 'Applications', 'Mail Server', 'Mailboxes', 'CI/CD Pipelines', 'Git Repositories', 'Deployment History']) expect(all.find((i) => i.label === l)?.soon).toBeFalsy();
  });
  it('every nav permission exists in the shared catalog', async () => {
    const { PERMISSIONS } = await import('@panel/shared');
    for (const g of NAV) for (const i of g.items) if (i.perm) expect(PERMISSIONS).toContain(i.perm);
  });
});
