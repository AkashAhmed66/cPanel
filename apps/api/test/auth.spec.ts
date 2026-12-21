import request from 'supertest';
import { authenticator } from 'otplib';
import { makeApp } from './helpers';

describe('auth', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any;
  beforeEach(async () => { t = await makeApp(); http = t.app.getHttpServer(); await t.seed('a@x.io', 'correct-horse-1', 'super_admin'); });
  afterEach(() => t.app.close());
  const login = (pw = 'correct-horse-1', extra: any = {}) => request(http).post('/api/auth/login').send({ email: 'a@x.io', password: pw, ...extra });

  it('good login sets an httpOnly cookie and /me works', async () => {
    const r = await login().expect(201);
    const c = r.headers['set-cookie'][0]; expect(c).toMatch(/sid=/); expect(c).toMatch(/HttpOnly/i); expect(c).toMatch(/SameSite=Lax/i);
    const me = await request(http).get('/api/auth/me').set('Cookie', c).expect(200);
    expect(me.body.email).toBe('a@x.io'); expect(me.body.permissions).toContain('users:manage'); expect(me.body.passwordHash).toBeUndefined();
  });
  it('wrong password is 401', async () => { await login('nope').expect(401); });
  it('6th failed attempt within 15 minutes is 429, even with the right password', async () => {
    for (let i = 0; i < 5; i++) await login('bad').expect(401);
    await login('correct-horse-1').expect(429);
  });
  it('rate limit window expires after 15 minutes', async () => {
    for (let i = 0; i < 5; i++) await login('bad').expect(401);
    t.clock.advance(16 * 60_000);
    await login().expect(201);
  });
  it('unknown session cookie is 401, not 500', async () => { await request(http).get('/api/auth/me').set('Cookie', 'sid=garbage').expect(401); });
  it('no cookie is 401', async () => { await request(http).get('/api/auth/me').expect(401); });
  it('session expires after 12h of inactivity', async () => {
    const c = (await login().expect(201)).headers['set-cookie'][0];
    t.clock.advance(13 * 3600_000);
    await request(http).get('/api/auth/me').set('Cookie', c).expect(401);
  });
  it('logout invalidates the session', async () => {
    const c = (await login().expect(201)).headers['set-cookie'][0];
    await request(http).post('/api/auth/logout').set('Cookie', c).expect(201);
    await request(http).get('/api/auth/me').set('Cookie', c).expect(401);
  });
  it('password change needs the old password and invalidates other sessions', async () => {
    const c1 = (await login().expect(201)).headers['set-cookie'][0];
    const c2 = (await login().expect(201)).headers['set-cookie'][0];
    await request(http).post('/api/auth/password').set('Cookie', c1).send({ oldPassword: 'wrong', newPassword: 'new-password-123' }).expect(401);
    const r = await request(http).post('/api/auth/password').set('Cookie', c1).send({ oldPassword: 'correct-horse-1', newPassword: 'new-password-123' }).expect(201);
    await request(http).get('/api/auth/me').set('Cookie', c2).expect(401);
    await request(http).get('/api/auth/me').set('Cookie', r.headers['set-cookie'][0]).expect(200);
    await login('new-password-123').expect(201);
  });
  it('rejects a weak new password', async () => {
    const c = (await login().expect(201)).headers['set-cookie'][0];
    await request(http).post('/api/auth/password').set('Cookie', c).send({ oldPassword: 'correct-horse-1', newPassword: 'short' }).expect(400);
  });
  it('writes login success and failure to the audit log without the password', async () => {
    await login('bad'); await login();
    const actions = t.audit.rows.map((r) => r.action);
    expect(actions).toContain('auth.login.failed'); expect(actions).toContain('auth.login.success');
    expect(JSON.stringify(t.audit.rows)).not.toMatch(/correct-horse|bad"/);
  });

  describe('2FA', () => {
    async function enable() {
      const c = (await login().expect(201)).headers['set-cookie'][0];
      const s = await request(http).post('/api/auth/2fa/setup').set('Cookie', c).expect(201);
      const e = await request(http).post('/api/auth/2fa/enable').set('Cookie', c).send({ code: authenticator.generate(s.body.secret) }).expect(201);
      return { secret: s.body.secret as string, codes: e.body.recoveryCodes as string[] };
    }
    it('cannot be restarted while it is on: that would switch it off without a password or code', async () => {
      const { secret } = await enable(); const c = (await login('correct-horse-1', { totp: authenticator.generate(secret) }).expect(201)).headers['set-cookie'][0];
      const r = await request(http).post('/api/auth/2fa/setup').set('Cookie', c).expect(409); expect(r.body.error.message).toMatch(/already on/);
      await login().expect(401); // still asks for a code
    });
    it('issues 10 recovery codes and then requires a code at login', async () => {
      const { secret, codes } = await enable();
      expect(codes).toHaveLength(10);
      const r = await login().expect(401); expect(r.body.error.message).toMatch(/TOTP_REQUIRED/);
      await login('correct-horse-1', { totp: '000000' }).expect(401);
      await login('correct-horse-1', { totp: authenticator.generate(secret) }).expect(201);
    });
    it('a recovery code works exactly once', async () => {
      const { codes } = await enable();
      await login('correct-horse-1', { totp: codes[0] }).expect(201);
      await login('correct-horse-1', { totp: codes[0] }).expect(401);
    });
    it('enabling with a wrong code fails', async () => {
      const c = (await login().expect(201)).headers['set-cookie'][0];
      await request(http).post('/api/auth/2fa/setup').set('Cookie', c).expect(201);
      await request(http).post('/api/auth/2fa/enable').set('Cookie', c).send({ code: '123456' }).expect(401);
    });
  });
});
