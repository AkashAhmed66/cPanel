import request from 'supertest';
import { makeApp } from './helpers';

describe('rbac + users', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any;
  const cookie = async (email: string, pw: string) => (await request(http).post('/api/auth/login').send({ email, password: pw }).expect(201)).headers['set-cookie'][0];
  beforeEach(async () => { t = await makeApp(); http = t.app.getHttpServer(); await t.seed('root@x.io', 'password-root-1', 'super_admin'); await t.seed('view@x.io', 'password-view-1', 'viewer'); });
  afterEach(() => t.app.close());

  it('viewer gets 403 on users list and an audit row permission.denied', async () => {
    const c = await cookie('view@x.io', 'password-view-1');
    await request(http).get('/api/users').set('Cookie', c).expect(403);
    const row = t.audit.rows.find((r) => r.action === 'permission.denied'); expect(row).toBeTruthy(); expect(row!.meta).toMatchObject({ permission: 'users:view' });
  });
  it('unauthenticated request to a protected route is 401', async () => { await request(http).get('/api/users').expect(401); });
  it('super_admin can list users without password hashes', async () => {
    const c = await cookie('root@x.io', 'password-root-1');
    const r = await request(http).get('/api/users').set('Cookie', c).expect(200);
    expect(r.body).toHaveLength(2); expect(JSON.stringify(r.body)).not.toMatch(/passwordHash|argon2/);
  });
  it('creates a user with a hashed password who can log in; audit meta is redacted', async () => {
    const c = await cookie('root@x.io', 'password-root-1');
    await request(http).post('/api/users').set('Cookie', c).send({ email: 'dev@x.io', password: 'dev-password-123', role: 'developer' }).expect(201);
    await cookie('dev@x.io', 'dev-password-123');
    expect(JSON.stringify(t.audit.rows)).not.toMatch(/dev-password-123/);
  });
  it('rejects duplicate email with 409 and bad role with 400', async () => {
    const c = await cookie('root@x.io', 'password-root-1');
    await request(http).post('/api/users').set('Cookie', c).send({ email: 'view@x.io', password: 'dev-password-123', role: 'viewer' }).expect(409);
    await request(http).post('/api/users').set('Cookie', c).send({ email: 'q@x.io', password: 'dev-password-123', role: 'wizard' }).expect(400);
  });
  it('cannot delete the last super_admin', async () => {
    const c = await cookie('root@x.io', 'password-root-1');
    const me = await request(http).get('/api/auth/me').set('Cookie', c);
    await request(http).delete(`/api/users/${me.body.id}`).set('Cookie', c).expect(409);
  });
  it('role permissions are configurable, but super_admin is immutable', async () => {
    const c = await cookie('root@x.io', 'password-root-1');
    await request(http).put('/api/roles/viewer').set('Cookie', c).send({ permissions: ['server:view', 'docker:view'] }).expect(200);
    const v = await cookie('view@x.io', 'password-view-1');
    const me = await request(http).get('/api/auth/me').set('Cookie', v); expect(me.body.permissions.sort()).toEqual(['docker:view', 'server:view']);
    await request(http).put('/api/roles/super_admin').set('Cookie', c).send({ permissions: [] }).expect(403);
    await request(http).put('/api/roles/viewer').set('Cookie', c).send({ permissions: ['bogus:perm'] }).expect(400);
  });
  it('disabled users cannot use an existing session', async () => {
    const root = await cookie('root@x.io', 'password-root-1'); const v = await cookie('view@x.io', 'password-view-1');
    const list = await request(http).get('/api/users').set('Cookie', root); const viewer = list.body.find((u: any) => u.email === 'view@x.io');
    await request(http).patch(`/api/users/${viewer.id}`).set('Cookie', root).send({ disabled: true }).expect(200);
    await request(http).get('/api/auth/me').set('Cookie', v).expect(401);
  });
});
