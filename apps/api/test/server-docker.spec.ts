import request from 'supertest';
import { makeApp } from './helpers';

describe('server + docker routes', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any;
  const cookie = async (email: string, pw: string) => (await request(http).post('/api/auth/login').send({ email, password: pw }).expect(201)).headers['set-cookie'][0];
  beforeEach(async () => { t = await makeApp(); http = t.app.getHttpServer(); await t.seed('v@x.io', 'viewer-password-1', 'viewer'); await t.seed('adm@x.io', 'admin-password-1', 'administrator'); });
  afterEach(() => t.app.close());

  it('viewer can read metrics and containers', async () => {
    const c = await cookie('v@x.io', 'viewer-password-1');
    expect((await request(http).get('/api/server/metrics').set('Cookie', c).expect(200)).body.cpuPercent).toBe(10);
    expect((await request(http).get('/api/docker/containers').set('Cookie', c).expect(200)).body[0].name).toBe('web');
  });
  it('viewer cannot restart a container (403) and agent is never called', async () => {
    const c = await cookie('v@x.io', 'viewer-password-1');
    await request(http).post('/api/docker/containers/web/restart').set('Cookie', c).expect(403);
    expect(t.agent.calls).toEqual([]);
  });
  it('administrator can restart; action is audited with the container as target', async () => {
    const c = await cookie('adm@x.io', 'admin-password-1');
    await request(http).post('/api/docker/containers/web/restart').set('Cookie', c).expect(200);
    expect(t.agent.calls).toEqual(['restart:web']);
    expect(t.audit.rows.find((r) => r.action === 'docker.container.restart')?.target).toBe('web');
  });
  it('rejects unknown actions and unsafe ids with 400 before reaching the agent', async () => {
    const c = await cookie('adm@x.io', 'admin-password-1');
    await request(http).post('/api/docker/containers/web/exec').set('Cookie', c).expect(400);
    await request(http).post('/api/docker/containers/a%3Brm/restart').set('Cookie', c).expect(400);
    expect(t.agent.calls).toEqual([]);
  });
  it('agent down returns 503 with SERVICE_UNAVAILABLE', async () => {
    const c = await cookie('v@x.io', 'viewer-password-1'); t.agent.down = true;
    const r = await request(http).get('/api/server/metrics').set('Cookie', c).expect(503);
    expect(r.body.error.code).toBe('SERVICE_UNAVAILABLE');
    await request(http).get('/api/docker/containers').set('Cookie', c).expect(503);
  });
  it('unknown container is 404', async () => {
    const c = await cookie('v@x.io', 'viewer-password-1'); t.agent.missing = true;
    await request(http).get('/api/docker/containers/ghost').set('Cookie', c).expect(404);
  });
  it('logs are returned as text with tail validation', async () => {
    const c = await cookie('v@x.io', 'viewer-password-1');
    expect((await request(http).get('/api/docker/containers/web/logs?tail=20').set('Cookie', c).expect(200)).text).toContain('line1');
    await request(http).get('/api/docker/containers/web/logs?tail=-5').set('Cookie', c).expect(400);
  });
  it('metrics history validates range and returns stored samples', async () => {
    const c = await cookie('v@x.io', 'viewer-password-1');
    await t.metrics.append({ ts: Date.now() - 1000, snapshot: await t.agent.metrics() });
    await request(http).get('/api/server/metrics/history?range=2y').set('Cookie', c).expect(400);
    const r = await request(http).get('/api/server/metrics/history?range=1h').set('Cookie', c).expect(200);
    expect(r.body).toHaveLength(1); expect(r.body[0].snapshot.cpuPercent).toBe(10);
  });
});
