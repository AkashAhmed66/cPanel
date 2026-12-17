import request from 'supertest';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
const COMPOSE_V1 = 'services:\n  web:\n    image: nginx:1.27\n    environment:\n      DB: ${DB_URL}\n';
const COMPOSE_V2 = 'services:\n  web:\n    image: nginx:1.28\n';

describe('compose deployments', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let dev: string; let viewer: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const post = (path: string, c: string, body?: any) => request(http).post('/api/' + path).set('Cookie', c).send(body);
  const get = (path: string, c = dev) => request(http).get('/api/' + path).set('Cookie', c);
  const mk = async (over: any = {}) => (await post('apps', dev, { name: 'My Stack', sourceType: 'compose', compose: COMPOSE_V1, env: { DB_URL: 'postgres://u:s3cret@db/x' }, ...over }).expect(201)).body;
  const deploy = async (id: string) => { const r = await post(`apps/${id}/deploy`, dev).expect(202); await t.deploy.whenIdle(); return r.body; };
  const dep = async (id: string) => (await get(`deployments/${id}`).expect(200)).body;

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('dev@x.io', PW, 'developer'); await t.seed('v@x.io', PW, 'viewer');
    dev = await login('dev@x.io'); viewer = await login('v@x.io');
  });
  afterEach(() => t.app.close());

  describe('creating', () => {
    it('validates through the agent with the app variables, and stores the file encrypted', async () => {
      const a = await mk();
      expect(t.agent.validations[0]).toMatchObject({ name: 'panel-my-stack', spec: { compose: COMPOSE_V1, env: { DB_URL: 'postgres://u:s3cret@db/x' } } });
      const stored = [...t.appRepo.apps.values()][0];
      expect(stored.composeEnc).toMatch(/^v1\./); expect(JSON.stringify(stored)).not.toContain('nginx:1.27');
      expect(a.hasCompose).toBe(true); expect(JSON.stringify(a)).not.toContain('nginx'); // not in the generic view
      expect(JSON.stringify(await t.appRepo.listEnv(a.id))).not.toContain('s3cret');
    });
    it('refuses a file the agent policy rejects, and creates nothing', async () => {
      t.agent.stackValidation = { ok: false, errors: ['service "x": privileged containers are not allowed'], services: [] };
      const r = await post('apps', dev, { name: 'Evil', sourceType: 'compose', compose: 'services: {}' }).expect(400);
      expect(r.body.error.message).toMatch(/privileged/); expect(await t.appRepo.listApps()).toEqual([]);
    });
    it('requires a compose file, and agent downtime is a 503', async () => {
      await post('apps', dev, { name: 'NoFile', sourceType: 'compose' }).expect(400);
      t.agent.down = true; await post('apps', dev, { name: 'Down', sourceType: 'compose', compose: COMPOSE_V2 }).expect(503);
    });
    it('only apps:manage can read the compose text back', async () => {
      const a = await mk();
      expect((await get(`apps/${a.id}/compose`).expect(200)).body.compose).toBe(COMPOSE_V1);
      await get(`apps/${a.id}/compose`, viewer).expect(403);
    });
    it('has a preview endpoint that reports policy errors', async () => {
      await post('apps/validate-compose', dev, { compose: COMPOSE_V2 }).expect(200);
      await post('apps/validate-compose', viewer, { compose: COMPOSE_V2 }).expect(403);
      t.agent.stackValidation = { ok: false, errors: ['bind mounts of host paths are not allowed'], services: [] };
      expect((await post('apps/validate-compose', dev, { compose: COMPOSE_V2 }).expect(400)).body.error.message).toMatch(/host paths/);
    });
  });

  describe('deploying', () => {
    it('sends the decrypted file, env and app id to the agent, then goes live', async () => {
      const a = await mk(); const d = await deploy(a.id); const full = await dep(d.id);
      expect(full.status).toBe('live'); expect(full.hostPort).toBe(18081);
      expect(t.agent.stackDeploys[0]).toMatchObject({ name: 'panel-my-stack', compose: COMPOSE_V1, env: { DB_URL: 'postgres://u:s3cret@db/x' }, appId: a.id, pull: true });
      const app = (await get(`apps/${a.id}`)).body; expect(app.status).toBe('running'); expect(app.live).toMatchObject({ number: 1, containerName: 'panel-my-stack', hostPort: 18081 });
      expect(JSON.stringify(full)).not.toContain('s3cret'); expect(full.log).not.toContain('s3cret');
      expect((await get(`apps/${a.id}/services`)).body[0]).toMatchObject({ service: 'web', state: 'running' });
    });
    it('a service that crashes fails the deployment and restores the previous version', async () => {
      const a = await mk(); await deploy(a.id);
      await request(http).patch(`/api/apps/${a.id}`).set('Cookie', dev).send({ compose: COMPOSE_V2 }).expect(200);
      t.agent.stackServices = [{ service: 'web', container: 'c', state: 'exited', exitCode: 1, ports: [] }];
      const f = await dep((await deploy(a.id)).id);
      expect(f.status).toBe('failed'); expect(f.error).toMatch(/web.*exited with code 1/);
      expect(t.agent.stackDeploys).toHaveLength(3); expect(t.agent.stackDeploys[2]).toMatchObject({ compose: COMPOSE_V1, pull: false }); // old file redeployed
      expect(f.log).toContain('Previous version restored');
      const app = (await get(`apps/${a.id}`)).body; expect(app.status).toBe('running'); expect(app.live.number).toBe(1);
      expect(t.agent.removedStacks).toEqual([]);
    });
    it('a failed first deployment tears the stack down including its fresh volumes', async () => {
      const a = await mk(); t.agent.stackServices = [{ service: 'web', container: 'c', state: 'restarting', exitCode: 0, ports: [] }];
      const f = await dep((await deploy(a.id)).id);
      expect(f.status).toBe('failed'); expect(f.error).toMatch(/crashing/);
      expect(t.agent.removedStacks).toEqual([{ name: 'panel-my-stack', volumes: true }]);
      expect((await get(`apps/${a.id}`)).body.status).toBe('failed');
    });
    it('an agent-side compose failure is reported with its message', async () => {
      const a = await mk(); t.agent.stackResult = { ok: false, error: 'pull access denied for private/img' };
      expect((await dep((await deploy(a.id)).id)).error).toBe('pull access denied for private/img');
    });
    it('one-shot services that exit 0 do not fail the stack; unhealthy ones do', async () => {
      const a = await mk();
      t.agent.stackServices = [{ service: 'web', container: 'c', state: 'running', exitCode: 0, ports: [] }, { service: 'migrate', container: 'm', state: 'exited', exitCode: 0, ports: [] }];
      expect((await dep((await deploy(a.id)).id)).status).toBe('live');
      t.agent.stackServices = [{ service: 'web', container: 'c', state: 'running', health: 'unhealthy', exitCode: 0, ports: [] }];
      expect((await dep((await deploy(a.id)).id)).error).toMatch(/health check/);
    });
    it('policy is enforced again at deploy time', async () => {
      const a = await mk(); t.agent.stackValidation = { ok: false, errors: ['privileged containers are not allowed'], services: [] };
      const f = await dep((await deploy(a.id)).id); expect(f.status).toBe('failed'); expect(f.error).toMatch(/rejected.*privileged/);
      expect(t.agent.stackDeploys).toEqual([]);
    });
    it('registry credentials are passed along for private images', async () => {
      await t.appRepo.createRegistry({ name: 'GH', server: 'ghcr.io', username: 'bot', passwordEnc: t.secrets.encrypt('tok-123') });
      const a = await mk(); await deploy(a.id);
      expect(t.agent.stackDeploys[0].registries).toEqual([{ server: 'ghcr.io', username: 'bot', password: 'tok-123' }]);
    });
  });

  describe('rollback, lifecycle, logs, delete', () => {
    it('rolls back to the previous compose file without pulling', async () => {
      const a = await mk(); const d1 = await deploy(a.id);
      await request(http).patch(`/api/apps/${a.id}`).set('Cookie', dev).send({ compose: COMPOSE_V2 }).expect(200); await deploy(a.id);
      const rb = (await post(`apps/${a.id}/rollback`, dev, { deploymentId: d1.id }).expect(202)).body; await t.deploy.whenIdle();
      expect((await dep(rb.id)).status).toBe('live');
      expect(t.agent.stackDeploys[2]).toMatchObject({ compose: COMPOSE_V1, pull: false });
      expect((await get(`apps/${a.id}`)).body.live.number).toBe(3);
    });
    it('start/stop/restart act on the whole stack; logs can target one service', async () => {
      const a = await mk(); await post(`apps/${a.id}/stop`, dev).expect(409); await deploy(a.id);
      expect((await post(`apps/${a.id}/stop`, dev).expect(200)).body.status).toBe('stopped');
      await post(`apps/${a.id}/start`, dev).expect(200); await post(`apps/${a.id}/restart`, dev).expect(200);
      expect(t.agent.stackActions).toEqual(['stop:panel-my-stack', 'start:panel-my-stack', 'restart:panel-my-stack']);
      await get(`apps/${a.id}/logs?service=web&tail=7`).expect(200);
      expect(t.agent.stackLogsArgs.at(-1)).toEqual({ name: 'panel-my-stack', service: 'web', tail: 7 });
      await get(`apps/${a.id}/logs?service=a%3Bb`).expect(400);
    });
    it('deleting keeps data volumes unless asked, and viewers cannot delete', async () => {
      const a = await mk(); await deploy(a.id); const b = await mk({ name: 'Second Stack' }); await deploy(b.id);
      await request(http).delete(`/api/apps/${a.id}`).set('Cookie', viewer).expect(403);
      await request(http).delete(`/api/apps/${a.id}`).set('Cookie', dev).expect(200);
      await request(http).delete(`/api/apps/${b.id}?volumes=true`).set('Cookie', dev).expect(200);
      expect(t.agent.removedStacks).toEqual([{ name: 'panel-my-stack', volumes: false }, { name: 'panel-second-stack', volumes: true }]);
      expect(t.audit.rows.find((r) => r.action === 'app.deleted' && (r.meta as any).volumes === true)).toBeTruthy();
    });
    it('only compose apps accept a compose file update, and bad updates are refused', async () => {
      const img = (await post('apps', dev, { name: 'Img', sourceType: 'image', image: 'nginx' }).expect(201)).body;
      await request(http).patch(`/api/apps/${img.id}`).set('Cookie', dev).send({ compose: COMPOSE_V2 }).expect(400);
      const a = await mk(); t.agent.stackValidation = { ok: false, errors: ['host paths'], services: [] };
      await request(http).patch(`/api/apps/${a.id}`).set('Cookie', dev).send({ compose: 'services: {}' }).expect(400);
      expect((await t.appRepo.getApp(a.id))!.composeEnc).toBeTruthy();
    });
  });
});
