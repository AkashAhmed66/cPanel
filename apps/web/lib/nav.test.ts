import { NAV, visibleNav } from './nav';

const labels = (p: string[]) => visibleNav(p).flatMap((g) => g.items.map((i) => i.label));

describe('visibleNav', () => {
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
  it('flags modules not built yet as disabled "soon" entries, still visible', () => {
    const all = visibleNav(['apps:view', 'domains:view', 'mail:view', 'databases:view']).flatMap((g) => g.items);
    expect(all.find((i) => i.label === 'Git Repositories')?.soon).toBe(true);
  });
  it('implemented entries are never flagged soon', () => {
    const all = visibleNav(['server:view', 'docker:view', 'users:view', 'apps:view', 'mail:view', 'pipelines:view']).flatMap((g) => g.items);
    for (const l of ['Overview', 'Containers', 'Users & Permissions', 'Applications', 'Mail Server', 'Mailboxes', 'CI/CD Pipelines']) expect(all.find((i) => i.label === l)?.soon).toBeFalsy();
  });
  it('every nav permission exists in the shared catalog', async () => {
    const { PERMISSIONS } = await import('@panel/shared');
    for (const g of NAV) for (const i of g.items) if (i.perm) expect(PERMISSIONS).toContain(i.perm);
  });
});
