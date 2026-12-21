import { FactsCollector } from '../src/alerts/facts';

const NOW = new Date('2026-12-21T12:00:00Z'); const DAY = 86_400_000;
const mk = (over: any = {}) => {
  const st = {
    metrics: { cpuPercent: 42, mem: { used: 3, total: 4 }, disk: [{ mount: '/', used: 50, total: 100 }, { mount: '/empty', used: 0, total: 0 }], net: {}, load: [], uptimeSec: 1 } as any, metricsError: undefined as Error | undefined,
    containers: [] as any[], apps: [] as any[], dbs: [] as any[], mail: null as any, domains: [] as any[], certs: [] as any[], schedules: [] as any[], runs: [] as any[],
    probes: [] as string[], probe: async (_h: string) => ({ status: 200, ms: 1 }),
  };
  Object.assign(st, over);
  const agent = { async metrics() { if (st.metricsError) throw st.metricsError; return st.metrics; }, async containers() { if (st.metricsError) throw st.metricsError; return st.containers; } };
  const c = new FactsCollector(agent as any, { listApps: async () => st.apps } as any, { list: async () => st.dbs } as any, { getServer: async () => st.mail } as any,
    { listDomains: async () => st.domains, listCerts: async () => st.certs } as any, { listSchedules: async () => st.schedules, listRuns: async () => st.runs } as any, ((h: string) => { st.probes.push(h); return st.probe(h); }) as any);
  return { c, st };
};
const ctr = (name: string, state: string, status: string, labels: any = {}) => ({ id: name, name, image: 'x', state, status, created: 1, ports: [], labels });

describe('facts for alert rules', () => {
  it('host figures are percentages; disks with no size are ignored', async () => {
    const { c } = mk(); const f = await c.collect(NOW);
    expect(f.agent.ok).toBe(true); expect(f.host).toEqual({ cpuPercent: 42, memPercent: 75, disks: [{ mount: '/', usedPercent: 50 }] });
  });
  it('lists what should be running and what Docker says about it', async () => {
    const { c } = mk({
      apps: [{ id: 'a1', name: 'Shop', slug: 'shop', status: 'running' }, { id: 'a2', name: 'Blog', slug: 'blog', status: 'running' }, { id: 'a3', name: 'Old', slug: 'old', status: 'stopped' }],
      dbs: [{ name: 'Main', containerName: 'db-main', status: 'running' }, { name: 'Gone', containerName: 'db-gone', status: 'running' }, { name: 'Off', containerName: 'db-off', status: 'stopped' }],
      mail: { status: 'running', containerName: 'mail-server' },
      containers: [ctr('shop-web', 'running', 'Up 2 hours', { 'panel.app': 'a1' }), ctr('shop-worker', 'exited', 'Exited (1) 3 minutes ago', { 'panel.app': 'a1' }), ctr('shop-migrate', 'exited', 'Exited (0) 2 hours ago', { 'panel.app': 'a1' }),
        ctr('old-web', 'exited', 'Exited (0) 1 day ago', { 'panel.app': 'a3' }), ctr('db-main', 'running', 'Up 5 hours (unhealthy)'), ctr('mail-server', 'restarting', 'Restarting (1) 5 seconds ago'), ctr('unrelated', 'exited', 'Exited (1)')],
    });
    const f = await c.collect(NOW); const by = Object.fromEntries(f.containers!.map((x) => [x.name, x]));
    expect(Object.keys(by).sort()).toEqual(['blog', 'db-gone', 'db-main', 'mail-server', 'shop-migrate', 'shop-web', 'shop-worker']);
    expect(by['shop-web']).toMatchObject({ state: 'running', unhealthy: false, owner: 'Application Shop' }); expect(by['shop-worker'].state).toBe('exited'); expect(by['shop-migrate'].state).toBe('completed');
    expect(by.blog).toMatchObject({ state: 'missing', owner: 'Application Blog' }); expect(by['db-gone']).toMatchObject({ state: 'missing', owner: 'Database Gone' });
    expect(by['db-main'].unhealthy).toBe(true); expect(by['mail-server']).toMatchObject({ state: 'restarting', owner: 'The mail server' });
  });
  it('when the agent cannot be reached, host and containers are unknown and the rest still works', async () => {
    const { c } = mk({ metricsError: new Error('Host agent unavailable'), certs: [{ domain: 'a.test', status: 'active', notAfter: new Date(NOW.getTime() + 10 * DAY) }] });
    const f = await c.collect(NOW); expect(f.agent).toEqual({ ok: false, error: 'Host agent unavailable' }); expect(f.host).toBeNull(); expect(f.containers).toBeNull(); expect(f.certs).toEqual([{ domain: 'a.test', daysLeft: 10 }]);
  });
  it('certificates count whole days left and skip revoked ones; backups use the last fully successful run', async () => {
    const { c } = mk({
      certs: [{ domain: 'a.test', status: 'active', notAfter: new Date(NOW.getTime() + 2.5 * DAY) }, { domain: 'b.test', status: 'active', notAfter: new Date(NOW.getTime() - 1.2 * DAY) }, { domain: 'c.test', status: 'revoked', notAfter: new Date(NOW.getTime() + DAY) }],
      schedules: [{ enabled: false }, { enabled: true }], runs: [{ status: 'succeeded', finishedAt: new Date('2026-12-19T00:00:00Z') }, { status: 'succeeded', finishedAt: new Date('2026-12-20T00:00:00Z') }, { status: 'partial', finishedAt: new Date('2026-12-21T00:00:00Z') }, { status: 'failed', finishedAt: new Date('2026-12-21T06:00:00Z') }, { status: 'running', finishedAt: null }],
    });
    const f = await c.collect(NOW); expect(f.certs).toEqual([{ domain: 'a.test', daysLeft: 2 }, { domain: 'b.test', daysLeft: -2 }]);
    expect(f.backups).toEqual({ configured: true, lastSuccessAt: new Date('2026-12-20T00:00:00Z') });
    expect((await mk({ schedules: [{ enabled: false }] }).c.collect(NOW)).backups).toEqual({ configured: false, lastSuccessAt: null });
  });
  it('requests only verified websites that serve something, not more often than every two minutes, and drops the ones that are gone', async () => {
    const { c, st } = mk({ domains: [{ name: 'app.test', status: 'verified', appId: 'a1', isPanel: false }, { name: 'panel.test', status: 'verified', appId: null, isPanel: true }, { name: 'idle.test', status: 'verified', appId: null, isPanel: false }, { name: 'new.test', status: 'pending', appId: 'a2', isPanel: false }] });
    let f = await c.collect(NOW); expect(st.probes.sort()).toEqual(['app.test', 'panel.test']); expect(f.domains).toEqual([{ name: 'app.test', ok: true, detail: 'HTTP 200' }, { name: 'panel.test', ok: true, detail: 'HTTP 200' }]);
    await c.collect(new Date(NOW.getTime() + 60_000)); expect(st.probes).toHaveLength(2); // too soon
    st.probe = async () => ({ status: 503, ms: 1 }); c.opts.probeEveryMs = 0; f = await c.collect(NOW); expect(f.domains!.find((d) => d.name === 'app.test')).toEqual({ name: 'app.test', ok: false, detail: 'HTTP 503' });
    st.probe = async (h: string) => { if (h === 'app.test') throw Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' }); throw new Error('ECONNREFUSED'); };
    f = await c.collect(NOW); expect(f.domains).toEqual([{ name: 'app.test', ok: false, detail: 'timed out' }, { name: 'panel.test', ok: false, detail: 'ECONNREFUSED' }]);
    st.domains = [st.domains[0]]; f = await c.collect(NOW); expect(f.domains!.map((d) => d.name)).toEqual(['app.test']);
  });
});
