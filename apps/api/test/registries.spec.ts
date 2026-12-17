import request from 'supertest';
import { registryOfImage, normalizeServer } from '../src/apps/registries.service';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
describe('registry helpers', () => {
  it('finds the registry an image lives on', () => {
    expect(registryOfImage('nginx')).toBe('docker.io'); expect(registryOfImage('library/nginx:1')).toBe('docker.io'); expect(registryOfImage('myorg/app')).toBe('docker.io');
    expect(registryOfImage('ghcr.io/o/app:1')).toBe('ghcr.io'); expect(registryOfImage('registry.gitlab.com/g/p/img')).toBe('registry.gitlab.com');
    expect(registryOfImage('localhost:5000/x')).toBe('localhost:5000'); expect(registryOfImage('reg.example.com:8443/a/b@sha256:abc')).toBe('reg.example.com:8443');
  });
  it('normalises server names', () => {
    expect(normalizeServer('https://GHCR.io/')).toBe('ghcr.io'); expect(normalizeServer('index.docker.io')).toBe('docker.io'); expect(normalizeServer('Registry-1.docker.io/v2')).toBe('docker.io');
  });
});

describe('registries', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let adm: string; let dev: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const addReg = (b: any, c = adm) => request(http).post('/api/registries').set('Cookie', c).send({ name: 'GH', server: 'ghcr.io', username: 'bot', password: 'tok-SECRET-1', ...b });
  const deploy = async (id: string) => { await request(http).post(`/api/apps/${id}/deploy`).set('Cookie', dev).expect(202); await t.deploy.whenIdle(); };
  const mkApp = async (body: any) => (await request(http).post('/api/apps').set('Cookie', dev).send(body).expect(201)).body;

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('adm@x.io', PW, 'administrator'); await t.seed('dev@x.io', PW, 'developer');
    adm = await login('adm@x.io'); dev = await login('dev@x.io');
  });
  afterEach(() => t.app.close());

  it('is administrative: developers and unauthenticated users are refused', async () => {
    await addReg({}, dev).expect(403); await request(http).get('/api/registries').set('Cookie', dev).expect(403); await request(http).get('/api/registries').expect(401);
    expect(t.agent.checked).toEqual([]);
  });
  it('verifies credentials with the registry before storing, encrypted, and never returns the password', async () => {
    const r = (await addReg({ server: 'https://GHCR.io/' }).expect(201)).body;
    expect(r).toMatchObject({ server: 'ghcr.io', username: 'bot' }); expect(JSON.stringify(r)).not.toContain('SECRET');
    expect(t.agent.checked).toEqual([{ server: 'ghcr.io', username: 'bot', password: 'tok-SECRET-1' }]);
    const stored = await t.appRepo.listRegistries(); expect(stored[0].passwordEnc).toMatch(/^v1\./); expect(JSON.stringify(stored)).not.toContain('SECRET');
    expect(JSON.stringify((await request(http).get('/api/registries').set('Cookie', adm).expect(200)).body)).not.toContain('SECRET');
    expect(JSON.stringify(t.audit.rows)).not.toContain('SECRET');
  });
  it('rejects bad credentials with the registry message and stores nothing', async () => {
    const r = await addReg({ password: 'bad' }).expect(400);
    expect(r.body.error.message).toMatch(/incorrect username or password/); expect(await t.appRepo.listRegistries()).toEqual([]);
    await addReg({ password: 'bad', verify: false }).expect(201); // explicit opt-out for registries that cannot be reached from the agent
  });
  it('one credential per server; invalid input refused; agent down is 503', async () => {
    await addReg({}).expect(201); await addReg({ name: 'again' }).expect(409);
    await addReg({ server: 'has space' }).expect(400); await addReg({ server: 'x.io', username: '' }).expect(400);
    t.agent.down = true; await addReg({ server: 'other.io' }).expect(503);
  });
  it('changing the password re-verifies; delete removes it', async () => {
    const r = (await addReg({}).expect(201)).body;
    await request(http).patch(`/api/registries/${r.id}`).set('Cookie', adm).send({ password: 'bad' }).expect(400);
    await request(http).patch(`/api/registries/${r.id}`).set('Cookie', adm).send({ password: 'new-good' }).expect(200);
    expect(t.secrets.decrypt((await t.appRepo.getRegistry(r.id))!.passwordEnc)).toBe('new-good');
    await request(http).delete(`/api/registries/${r.id}`).set('Cookie', adm).expect(200); await request(http).delete(`/api/registries/${r.id}`).set('Cookie', adm).expect(404);
  });

  it('pulls use the credentials of the image\'s own registry only', async () => {
    await addReg({}).expect(201); await addReg({ name: 'Hub', server: 'docker.io', username: 'hubuser', password: 'hub-pass' }).expect(201);
    const priv = await mkApp({ name: 'Private', sourceType: 'image', image: 'ghcr.io/o/app:1' }); await deploy(priv.id);
    const hub = await mkApp({ name: 'Hub App', sourceType: 'image', image: 'nginx:1.27' }); await deploy(hub.id);
    const other = await mkApp({ name: 'Other', sourceType: 'image', image: 'quay.io/x/y:1' }); await deploy(other.id);
    expect(t.agent.pullAuths[0]).toEqual({ server: 'ghcr.io', username: 'bot', password: 'tok-SECRET-1' });
    expect(t.agent.pullAuths[1]).toEqual({ server: 'docker.io', username: 'hubuser', password: 'hub-pass' });
    expect(t.agent.pullAuths[2]).toBeUndefined(); // never leak one registry's credentials to another
  });
  it('log lines mention the registry but never the password', async () => {
    await addReg({}).expect(201);
    const a = await mkApp({ name: 'Private', sourceType: 'image', image: 'ghcr.io/o/app:1' }); await deploy(a.id);
    const deps = await t.appRepo.listDeployments(a.id); expect(deps[0].log).toContain('signed in to ghcr.io'); expect(deps[0].log).not.toContain('SECRET');
  });
  it('builds receive the registries so private base images can be pulled', async () => {
    await addReg({}).expect(201);
    const a = await mkApp({ name: 'Repo', sourceType: 'git', gitUrl: 'https://github.com/o/r.git' }); await deploy(a.id);
    expect(t.agent.builds[0].git.registries).toEqual([{ server: 'ghcr.io', username: 'bot', password: 'tok-SECRET-1' }]);
  });
});
