import request from 'supertest';
import { stripCredentials } from '../src/apps/apps.service';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'; const SHA2 = '0123456789abcdef0123456789abcdef01234567';

describe('deployment history and git repositories', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let dev: string; let viewer: string; let dba: string; let devId: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const post = (path: string, c: string, body?: any) => request(http).post('/api/' + path).set('Cookie', c).send(body);
  const get = (path: string, c = dev) => request(http).get('/api/' + path).set('Cookie', c);
  const mkApp = async (over: any = {}) => (await post('apps', dev, { name: 'My App', sourceType: 'image', image: 'nginx:1.27', port: 80, ...over }).expect(201)).body;
  const deploy = async (id: string) => { const r = await post(`apps/${id}/deploy`, dev).expect(202); await t.deploy.whenIdle(); return r.body; };
  const snap = { port: 80, hostPort: null, memoryMb: null, cpus: null, restart: 'unless-stopped', env: {} };
  const wait = (ms = 4) => new Promise((r) => setTimeout(r, ms));

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('dev@x.io', PW, 'developer'); await t.seed('v@x.io', PW, 'viewer'); await t.seed('db@x.io', PW, 'database_admin');
    dev = await login('dev@x.io'); viewer = await login('v@x.io'); dba = await login('db@x.io'); devId = (await t.users.findByEmail('dev@x.io'))!.id;
  });
  afterEach(() => t.app.close());

  describe('who can see them', () => {
    it('anyone who can see applications can; others and signed-out visitors cannot', async () => {
      for (const p of ['deployments', 'git']) { await get(p, viewer).expect(200); await get(p, dev).expect(200); await get(p, dba).expect(403); await request(http).get('/api/' + p).expect(401); }
    });
  });

  describe('deployment history', () => {
    it('lists every application\'s deployments newest first, without logs or environment, and says which is live', async () => {
      const a = await mkApp({ name: 'Shop' }); const b = await mkApp({ name: 'Blog', image: 'ghost:5' });
      await deploy(a.id); await wait(); await deploy(b.id); await wait(); const second = await deploy(a.id);
      const feed = (await get('deployments').expect(200)).body;
      expect(feed.items.map((d: any) => [d.appName, d.number])).toEqual([['Shop', 2], ['Blog', 1], ['Shop', 1]]); expect(feed.next).toBeNull();
      expect(feed.items[0]).toMatchObject({ appId: a.id, appSlug: 'shop', status: 'live', trigger: 'manual', actorEmail: 'dev@x.io', isCurrent: true, imageRef: 'nginx:1.27' });
      expect(feed.items[2]).toMatchObject({ status: 'superseded', isCurrent: false }); expect(typeof feed.items[0].durationMs).toBe('number'); expect(feed.items[0].id).toBe(second.id);
      const text = JSON.stringify(feed); for (const k of ['"log"', '"snapshot"', 'valueEnc', 'envKeys']) expect(text).not.toContain(k);
    });
    it('filters by application and status, and pages with a cursor', async () => {
      const a = await mkApp({ name: 'Shop' }); const b = await mkApp({ name: 'Blog' });
      for (let i = 0; i < 4; i++) { await t.appRepo.createDeployment({ appId: a.id, trigger: 'manual', imageRef: 'x', snapshot: snap as any, actorId: devId }); await wait(); }
      const failed = await t.appRepo.createDeployment({ appId: b.id, trigger: 'pipeline', imageRef: 'y', snapshot: snap as any, actorId: null, status: 'failed' }); await t.appRepo.updateDeployment(failed.id, { error: 'Build failed' });
      expect((await get(`deployments?app=${a.id}`).expect(200)).body.items).toHaveLength(4);
      expect((await get('deployments?status=failed').expect(200)).body.items).toMatchObject([{ appName: 'Blog', trigger: 'pipeline', error: 'Build failed', actorEmail: null }]);
      const p1 = (await get('deployments?limit=2').expect(200)).body; expect(p1.items).toHaveLength(2); expect(p1.next).toBeTruthy();
      const p2 = (await get('deployments?limit=2&before=' + encodeURIComponent(p1.next)).expect(200)).body; const p3 = (await get('deployments?limit=2&before=' + encodeURIComponent(p2.next)).expect(200)).body;
      const all = [...p1.items, ...p2.items, ...p3.items].map((d: any) => d.id); expect(new Set(all).size).toBe(5); expect(p3.items).toHaveLength(1); expect(p3.next).toBeNull();
    });
    it('refuses nonsense in the query, and an application that does not exist', async () => {
      for (const q of ['limit=0', 'limit=500', 'limit=x', 'app=not-a-uuid', 'status=melting', 'before=junk', 'before=2026-01-01T00:00:00Z', 'sort=asc']) await get('deployments?' + q).expect(400);
      await get('deployments?app=00000000-0000-4000-8000-000000000000').expect(404);
    });
  });

  describe('git repositories', () => {
    const git = (over: any = {}) => mkApp({ name: 'Repo', sourceType: 'git', image: undefined, gitUrl: 'https://github.com/o/r.git', gitBranch: 'main', ...over });
    it('records which commit each Git deployment built, and shows the live one and the latest attempt', async () => {
      const a = await git(); await mkApp({ name: 'Plain' });
      t.agent.buildResult = { ok: true, detected: 'node', port: 3000, commit: SHA, commitSubject: 'Add the checkout page' }; const d1 = await deploy(a.id);
      expect((await get(`deployments/${d1.id}`).expect(200)).body).toMatchObject({ commit: SHA, commitSubject: 'Add the checkout page' });
      expect((await get(`apps/${a.id}`).expect(200)).body.live).toMatchObject({ number: 1, commit: SHA });
      await wait(); t.agent.buildResult = { ok: false, error: 'Build failed', commit: SHA2, commitSubject: 'Break the build' }; await deploy(a.id);
      const repos = (await get('git').expect(200)).body; expect(repos).toHaveLength(1);
      expect(repos[0]).toMatchObject({ name: 'Repo', slug: 'repo', url: 'https://github.com/o/r.git', branch: 'main', hasToken: false,
        live: { number: 1, commit: SHA, commitSubject: 'Add the checkout page' }, latest: { number: 2, status: 'failed', error: 'Build failed', commit: SHA2, commitSubject: 'Break the build' } });
      expect((await get('deployments').expect(200)).body.items.map((d: any) => [d.number, d.commit])).toEqual([[2, SHA2], [1, SHA]]); // a failed build still says which commit it was
    });
    it('a rollback brings the old deployment\'s commit back with it', async () => {
      const a = await git(); t.agent.buildResult = { ok: true, port: 80, commit: SHA, commitSubject: 'First' }; const d1 = await deploy(a.id); await wait();
      t.agent.buildResult = { ok: true, port: 80, commit: SHA2, commitSubject: 'Second' }; await deploy(a.id); await wait();
      const rb = (await post(`apps/${a.id}/rollback`, dev, { deploymentId: d1.id }).expect(202)).body; await t.deploy.whenIdle();
      expect((await get(`deployments/${rb.id}`).expect(200)).body).toMatchObject({ trigger: 'rollback', commit: SHA, commitSubject: 'First' });
      expect((await get('git').expect(200)).body[0].live).toMatchObject({ number: 3, commit: SHA });
    });
    it('ignores a commit value that is not a commit id', async () => {
      const a = await git(); t.agent.buildResult = { ok: true, port: 80, commit: 'not-a-sha; rm -rf /', commitSubject: 'x' }; const d = await deploy(a.id);
      expect((await get(`deployments/${d.id}`).expect(200)).body.commit).toBeNull();
    });
    it('never shows a token or credentials in a repository address', async () => {
      const a = await git({ gitToken: 'ghp_SECRETTOKEN' });
      expect((await get('git').expect(200)).body[0]).toMatchObject({ hasToken: true }); expect(JSON.stringify((await get('git').expect(200)).body)).not.toContain('ghp_SECRETTOKEN');
      await t.appRepo.updateApp(a.id, { gitUrl: 'https://user:pw@gitlab.com/g/p.git' }); const text = JSON.stringify((await get('git').expect(200)).body); expect(text).not.toContain('pw@'); expect(text).toContain('https://gitlab.com/g/p.git');
      expect(stripCredentials('https://x-token:abc@host.example/r.git')).toBe('https://host.example/r.git'); expect(stripCredentials(null)).toBeNull(); expect(stripCredentials('not a url')).toBe('not a url');
    });
    it('lists only applications that deploy from Git, and an application that was never deployed has no history yet', async () => {
      await mkApp({ name: 'Plain' }); await git({ name: 'Zeta' }); await git({ name: 'Alpha' });
      const repos = (await get('git').expect(200)).body; expect(repos.map((r: any) => r.name)).toEqual(['Alpha', 'Zeta']); expect(repos[0]).toMatchObject({ live: null, latest: null });
    });
  });
});
