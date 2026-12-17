import request from 'supertest';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
describe('applications + deployment engine', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let dev: string; let viewer: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const post = (path: string, c: string, body?: any) => request(http).post('/api/' + path).set('Cookie', c).send(body);
  const get = (path: string, c = dev) => request(http).get('/api/' + path).set('Cookie', c);
  const mkApp = async (over: any = {}) => (await post('apps', dev, { name: 'My App', sourceType: 'image', image: 'nginx:1.27', port: 80, ...over }).expect(201)).body;
  const deploy = async (id: string, c = dev) => { const r = await post(`apps/${id}/deploy`, c).expect(202); await t.deploy.whenIdle(); return r.body; };
  const dep = async (id: string) => (await get(`deployments/${id}`).expect(200)).body;

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('dev@x.io', PW, 'developer'); await t.seed('v@x.io', PW, 'viewer');
    dev = await login('dev@x.io'); viewer = await login('v@x.io');
  });
  afterEach(() => t.app.close());

  describe('access control', () => {
    it('viewer can list but not create, deploy, stop or delete', async () => {
      const a = await mkApp();
      await get('apps', viewer).expect(200);
      await post('apps', viewer, { name: 'x', sourceType: 'image', image: 'nginx' }).expect(403);
      await post(`apps/${a.id}/deploy`, viewer).expect(403);
      await post(`apps/${a.id}/stop`, viewer).expect(403);
      await request(http).delete(`/api/apps/${a.id}`).set('Cookie', viewer).expect(403);
      expect(t.agent.pulls).toEqual([]);
    });
    it('is unauthenticated-safe', async () => { await request(http).get('/api/apps').expect(401); });
  });

  describe('create / validate', () => {
    it('creates an app in an auto-created Default project with a slug', async () => {
      const a = await mkApp();
      expect(a.slug).toBe('my-app'); expect(a.status).toBe('created');
      expect((await get('projects')).body.map((p: any) => p.name)).toEqual(['Default']);
    });
    it('rejects duplicates, bad input and unsafe sources', async () => {
      await mkApp();
      await post('apps', dev, { name: 'my app', sourceType: 'image', image: 'nginx' }).expect(409);
      await post('apps', dev, { name: 'a', sourceType: 'image' }).expect(400);
      await post('apps', dev, { name: 'b', sourceType: 'image', image: 'nginx; rm -rf /' }).expect(400);
      await post('apps', dev, { name: 'c', sourceType: 'image', image: 'nginx', hostPort: 22 }).expect(400);
      await post('apps', dev, { name: 'd', sourceType: 'git', gitUrl: 'https://user:pw@github.com/a/b' }).expect(400);
      await post('apps', dev, { name: 'e', sourceType: 'git', gitUrl: 'http://github.com/a/b' }).expect(400);
      await post('apps', dev, { name: '!!!', sourceType: 'image', image: 'nginx' }).expect(400);
    });
    it('does not allow two apps to claim the same host port', async () => {
      await mkApp({ hostPort: 8081 });
      await post('apps', dev, { name: 'other', sourceType: 'image', image: 'nginx', hostPort: 8081 }).expect(409);
    });
  });

  describe('deploying an image', () => {
    it('pulls, starts with decrypted env and labels, and goes live', async () => {
      const a = await mkApp();
      await request(http).put(`/api/apps/${a.id}/env`).set('Cookie', dev).send({ key: 'API_KEY', value: 'sup3r-secret', secret: true }).expect(200);
      const d = await deploy(a.id);
      const full = await dep(d.id);
      expect(full.status).toBe('live'); expect(full.number).toBe(1);
      expect(t.agent.pulls).toEqual(['nginx:1.27']);
      const run = t.agent.runs[0];
      expect(run.name).toBe('app-my-app-1'); expect(run.image).toBe('nginx:1.27');
      expect(run.env).toMatchObject({ API_KEY: 'sup3r-secret', PORT: '80' });
      expect(run.labels).toMatchObject({ 'panel.app': a.id, 'panel.deployment': d.id });
      const app = (await get(`apps/${a.id}`)).body;
      expect(app.status).toBe('running'); expect(app.live.hostPort).toBeGreaterThan(0); expect(app.live.number).toBe(1);
      expect(full.log).toContain('is live');
    });
    it('rejects a second deploy while one is running (409) then allows it after', async () => {
      const a = await mkApp(); let release!: () => void; t.agent.gate = new Promise<void>((r) => (release = r));
      await post(`apps/${a.id}/deploy`, dev).expect(202);
      await post(`apps/${a.id}/deploy`, dev).expect(409);
      await request(http).delete(`/api/apps/${a.id}`).set('Cookie', dev).expect(409);
      release(); await t.deploy.whenIdle();
      await deploy(a.id);
    });
    it('a new version starts before the old one is removed, and the old one becomes superseded', async () => {
      const a = await mkApp(); const d1 = await deploy(a.id); const d2 = await deploy(a.id);
      expect(t.agent.runs.map((r) => r.name)).toEqual(['app-my-app-1', 'app-my-app-2']);
      expect(t.agent.removed).toEqual(['app-my-app-1']);
      expect((await dep(d1.id)).status).toBe('superseded'); expect((await dep(d2.id)).status).toBe('live');
      expect((await get(`apps/${a.id}`)).body.live.number).toBe(2);
    });
  });

  describe('failure handling', () => {
    it('a crashing new version never replaces the working one', async () => {
      const a = await mkApp(); await deploy(a.id);
      t.agent.nextState = { state: 'exited', restartCount: 0 }; t.agent.logText = 'Error: cannot bind port\n';
      const d2 = await deploy(a.id); const f = await dep(d2.id);
      expect(f.status).toBe('failed'); expect(f.error).toMatch(/exited/); expect(f.log).toContain('cannot bind port');
      expect(t.agent.removed).toEqual(['app-my-app-2']); // only the failed one is cleaned up
      const app = (await get(`apps/${a.id}`)).body;
      expect(app.status).toBe('running'); expect(app.live.number).toBe(1);
    });
    it('crash-looping and unhealthy containers fail the deployment', async () => {
      const a = await mkApp();
      t.agent.nextState = { state: 'running', restartCount: 2 }; expect((await dep((await deploy(a.id)).id)).error).toMatch(/crashing/);
      t.agent.nextState = { state: 'running', restartCount: 0, health: 'unhealthy' }; expect((await dep((await deploy(a.id)).id)).error).toMatch(/health check/);
      expect((await get(`apps/${a.id}`)).body.status).toBe('failed');
    });
    it('a failed pull marks the deployment failed with the agent message', async () => {
      const a = await mkApp(); t.agent.pullResult = { ok: false, error: 'manifest unknown' };
      const f = await dep((await deploy(a.id)).id);
      expect(f.status).toBe('failed'); expect(f.error).toBe('manifest unknown'); expect(t.agent.runs).toEqual([]);
      expect((await get(`apps/${a.id}`)).body.status).toBe('failed');
    });
    it('agent unreachable during a deploy fails the deployment instead of crashing', async () => {
      const a = await mkApp(); t.agent.down = true;
      const f = await dep((await deploy(a.id)).id);
      expect(f.status).toBe('failed'); expect(f.error).toMatch(/unavailable/i);
      t.agent.down = false; await deploy(a.id);
    });
    it('with a fixed host port the old version is stopped first and restored if the new one fails', async () => {
      const a = await mkApp({ hostPort: 8085 }); await deploy(a.id);
      t.agent.nextState = { state: 'exited', restartCount: 0 };
      const f = await dep((await deploy(a.id)).id);
      expect(f.status).toBe('failed');
      expect(t.agent.calls).toEqual(['stop:app-my-app-1', 'start:app-my-app-1']);
      expect((await get(`apps/${a.id}`)).body.status).toBe('running');
    });
    it('interrupted deployments are failed on startup', async () => {
      const a = await mkApp(); const d = await t.appRepo.createDeployment({ appId: a.id, trigger: 'manual', imageRef: null, snapshot: { port: null, hostPort: null, memoryMb: null, cpus: null, restart: 'no', env: {} }, actorId: null, status: 'building' });
      await t.appRepo.updateApp(a.id, { status: 'deploying' });
      await t.deploy.onModuleInit();
      expect((await t.appRepo.getDeployment(d.id))?.status).toBe('failed');
      expect((await get(`apps/${a.id}`)).body.status).toBe('failed');
    });
  });

  describe('rollback', () => {
    it('redeploys a previous version with the env it had at the time', async () => {
      const a = await mkApp();
      const setEnv = (v: string) => request(http).put(`/api/apps/${a.id}/env`).set('Cookie', dev).send({ key: 'MODE', value: v, secret: false }).expect(200);
      await setEnv('one'); const d1 = await deploy(a.id); await setEnv('two'); await deploy(a.id);
      const rb = (await post(`apps/${a.id}/rollback`, dev, { deploymentId: d1.id }).expect(202)).body; await t.deploy.whenIdle();
      const r = await dep(rb.id);
      expect(r.status).toBe('live'); expect(r.trigger).toBe('rollback'); expect(r.number).toBe(3);
      expect(t.agent.runs[2].env.MODE).toBe('one'); expect(t.agent.pulls).toHaveLength(2); // no re-pull for rollback
      expect((await get(`apps/${a.id}`)).body.live.number).toBe(3);
    });
    it('refuses failed, live or foreign deployments', async () => {
      const a = await mkApp(); const b = await mkApp({ name: 'Other' });
      const d1 = await deploy(a.id); const live = await deploy(a.id);
      await post(`apps/${a.id}/rollback`, dev, { deploymentId: live.id }).expect(400);
      t.agent.pullResult = { ok: false, error: 'x' }; const bad = await deploy(a.id);
      await post(`apps/${a.id}/rollback`, dev, { deploymentId: bad.id }).expect(400);
      const other = await deploy(b.id);
      await post(`apps/${a.id}/rollback`, dev, { deploymentId: other.id }).expect(404);
      await post(`apps/${a.id}/rollback`, dev, { deploymentId: d1.id }).expect(202); await t.deploy.whenIdle();
    });
  });

  describe('uploads and git', () => {
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.alloc(100)]);
    const up = (id: string, body: Buffer, c = dev) => request(http).post(`/api/apps/${id}/deploy/upload`).set('Cookie', c).set('Content-Type', 'application/octet-stream').send(body);
    it('upload apps need an archive, and non-archives are rejected before the agent', async () => {
      const a = await mkApp({ name: 'Site', sourceType: 'upload', image: undefined, port: undefined });
      await post(`apps/${a.id}/deploy`, dev).expect(400);
      await up(a.id, Buffer.from('just some text that is not an archive')).expect(400);
      expect(t.agent.builds).toEqual([]);
    });
    it('builds from an uploaded archive and adopts the detected port', async () => {
      const a = await mkApp({ name: 'Site', sourceType: 'upload', image: undefined, port: undefined });
      const r = await up(a.id, zip).expect(202); await t.deploy.whenIdle();
      expect(t.agent.builds[0]).toMatchObject({ bytes: 104, opts: { tag: 'panel/site:1' } });
      expect((await dep(r.body.id)).status).toBe('live');
      expect(t.agent.runs[0].ports).toEqual([{ container: 80, host: 0 }]);
      expect((await get(`apps/${a.id}`)).body.port).toBe(80);
    });
    it('a build failure is reported on the deployment', async () => {
      const a = await mkApp({ name: 'Site', sourceType: 'upload', image: undefined, port: undefined });
      t.agent.buildResult = { ok: false, error: 'could not detect a framework' };
      const r = await up(a.id, zip).expect(202); await t.deploy.whenIdle();
      expect((await dep(r.body.id)).error).toMatch(/detect a framework/);
    });
    it('image apps refuse uploads', async () => { const a = await mkApp(); await up(a.id, zip).expect(400); });
    it('git apps pass the decrypted token to the agent and never expose it', async () => {
      const a = await mkApp({ name: 'Repo', sourceType: 'git', image: undefined, gitUrl: 'https://github.com/o/r.git', gitBranch: 'main', gitToken: 'ghp_SECRETTOKEN' });
      expect(JSON.stringify(a)).not.toContain('ghp_SECRETTOKEN'); expect(a.hasGitToken).toBe(true);
      await deploy(a.id);
      expect(t.agent.builds[0].git).toMatchObject({ url: 'https://github.com/o/r.git', branch: 'main', token: 'ghp_SECRETTOKEN', tag: 'panel/repo:1' });
      expect(JSON.stringify((await get(`apps/${a.id}`)).body)).not.toContain('ghp_SECRETTOKEN');
      expect(JSON.stringify(t.audit.rows)).not.toContain('ghp_SECRETTOKEN');
      expect(JSON.stringify([...t.appRepo.apps.values()])).not.toContain('ghp_SECRETTOKEN'); // stored encrypted
    });
  });

  describe('environment variables', () => {
    it('are encrypted at rest and secret values are never returned', async () => {
      const a = await mkApp();
      await request(http).put(`/api/apps/${a.id}/env`).set('Cookie', dev).send({ key: 'DB_PASSWORD', value: 'hunter2-hunter2', secret: true }).expect(200);
      await request(http).put(`/api/apps/${a.id}/env`).set('Cookie', dev).send({ key: 'LOG_LEVEL', value: 'debug', secret: false }).expect(200);
      const list = (await get(`apps/${a.id}/env`)).body;
      expect(list).toEqual([{ key: 'DB_PASSWORD', secret: true, value: null }, { key: 'LOG_LEVEL', secret: false, value: 'debug' }]);
      const stored = await t.appRepo.listEnv(a.id);
      expect(stored.every((e) => e.valueEnc.startsWith('v1.'))).toBe(true); expect(JSON.stringify(stored)).not.toContain('hunter2');
      const d = await deploy(a.id);
      expect(JSON.stringify(await dep(d.id))).not.toContain('hunter2'); // not in deployment view or log
      expect(JSON.stringify(t.audit.rows)).not.toContain('hunter2');
    });
    it('validates names and supports delete', async () => {
      const a = await mkApp(); const put = (k: string) => request(http).put(`/api/apps/${a.id}/env`).set('Cookie', dev).send({ key: k, value: 'x' });
      await put('1BAD').expect(400); await put('has space').expect(400); await put('OK_KEY').expect(200);
      await request(http).delete(`/api/apps/${a.id}/env/OK_KEY`).set('Cookie', dev).expect(200);
      await request(http).delete(`/api/apps/${a.id}/env/OK_KEY`).set('Cookie', dev).expect(404);
    });
    it('viewers cannot write env', async () => {
      const a = await mkApp(); await request(http).put(`/api/apps/${a.id}/env`).set('Cookie', viewer).send({ key: 'A', value: 'b' }).expect(403);
    });
  });

  describe('lifecycle, logs, delete', () => {
    it('stop / start / restart act on the live container and track status', async () => {
      const a = await mkApp(); await post(`apps/${a.id}/stop`, dev).expect(409); // nothing deployed yet
      await deploy(a.id);
      expect((await post(`apps/${a.id}/stop`, dev).expect(200)).body.status).toBe('stopped');
      expect((await post(`apps/${a.id}/start`, dev).expect(200)).body.status).toBe('running');
      await post(`apps/${a.id}/restart`, dev).expect(200);
      expect(t.agent.calls).toEqual(['stop:app-my-app-1', 'start:app-my-app-1', 'restart:app-my-app-1']);
    });
    it('runtime logs come from the live container; build log supports offsets', async () => {
      const a = await mkApp(); const d = await deploy(a.id);
      t.agent.logText = 'hello from app\n';
      expect((await get(`apps/${a.id}/logs?tail=10`)).text).toContain('hello from app');
      await get(`apps/${a.id}/logs?tail=-1`).expect(400);
      const full = await dep(d.id); const tail = (await get(`deployments/${d.id}?offset=${full.log.length - 5}`)).body;
      expect(tail.log).toHaveLength(5);
    });
    it('deleting an app removes its containers and audit records the actions', async () => {
      const a = await mkApp(); await deploy(a.id); await deploy(a.id);
      await request(http).delete(`/api/apps/${a.id}`).set('Cookie', dev).expect(200);
      expect(t.agent.removed).toContain('app-my-app-2');
      await get(`apps/${a.id}`).expect(404);
      const actions = t.audit.rows.map((r) => r.action);
      expect(actions).toEqual(expect.arrayContaining(['app.created', 'app.deploy', 'app.deploy.succeeded', 'app.deleted']));
    });
  });
});
