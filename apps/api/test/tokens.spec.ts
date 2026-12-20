import request from 'supertest';
import { hashToken } from '../src/tokens/tokens.service';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';

describe('API tokens and request origin', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let dev: string; let root: string; let viewer: string; let devId: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, c = dev, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);
  const bearer = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, tok: string, body?: any) => (request(http) as any)[m]('/api/' + path).set('Authorization', `Bearer ${tok}`).send(body);
  const mint = async (scopes: string[], over: any = {}, cookie = dev) => (await call('post', 'tokens', cookie, { name: 'ci', scopes, ...over }).expect(201)).body;

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('dev@x.io', PW, 'developer'); await t.seed('root@x.io', PW, 'super_admin'); await t.seed('v@x.io', PW, 'viewer');
    dev = await login('dev@x.io'); root = await login('root@x.io'); viewer = await login('v@x.io'); devId = (await t.users.findByEmail('dev@x.io'))!.id;
  });
  afterEach(() => t.app.close());

  describe('creating', () => {
    it('returns the secret once, stores only its hash, and never lists it again', async () => {
      const k = await mint(['apps:view', 'apps:manage']);
      expect(k.token).toMatch(/^pnl_[A-Za-z0-9_-]{43}$/); expect(k.prefix).toBe(k.token.slice(0, 12)); expect(k).toMatchObject({ name: 'ci', scopes: ['apps:view', 'apps:manage'], status: 'active', rateLimit: 120 });
      const rec = [...t.tokenRepo.items.values()][0]; expect(rec.tokenHash).toBe(hashToken(k.token)); expect(JSON.stringify(rec)).not.toContain(k.token);
      const list = (await call('get', 'tokens').expect(200)).body; expect(list).toHaveLength(1); expect(JSON.stringify(list)).not.toContain(k.token); expect(JSON.stringify(list)).not.toMatch(/tokenHash/);
      expect(JSON.stringify(t.audit.rows)).not.toContain(k.token); expect(t.audit.rows.some((r) => r.action === 'token.created')).toBe(true);
      expect(new Date(k.expiresAt).getTime() - Date.now()).toBeGreaterThan(89 * 86_400_000);
    });
    it('refuses permissions the owner lacks and the ones that must stay with a person', async () => {
      expect((await call('post', 'tokens', dev, { name: 'x', scopes: ['users:view'] }).expect(403)).body.error.message).toMatch(/do not have/);
      for (const s of ['roles:manage', 'users:manage', 'terminal:use']) expect((await call('post', 'tokens', root, { name: 'x', scopes: [s] }).expect(400)).body.error.message).toMatch(/signed-in person/);
      for (const b of [{ name: 'x', scopes: [] }, { name: 'x', scopes: ['made:up'] }, { name: '', scopes: ['apps:view'] }, { name: 'x', scopes: ['apps:view'], expiresInDays: 0 }, { name: 'x', scopes: ['apps:view'], expiresInDays: 4000 }, { name: 'x', scopes: ['apps:view'], rateLimit: 99999 }, { name: 'x', scopes: ['apps:view'], admin: true }]) await call('post', 'tokens', dev, b).expect(400);
    });
    it('limits how many active tokens one user can hold', async () => {
      for (let i = 0; i < 25; i++) await mint(['apps:view']); await call('post', 'tokens', dev, { name: 'one too many', scopes: ['apps:view'] }).expect(400);
    });
  });

  describe('using a token', () => {
    it('authenticates without a cookie, narrowed to its scopes', async () => {
      const k = await mint(['apps:view']);
      await bearer('get', 'apps', k.token).expect(200); expect(t.tokenRepo.items.get(k.id)!.lastUsedAt).not.toBeNull();
      await bearer('post', 'apps', k.token, { name: 'x', sourceType: 'image', image: 'nginx', port: 80 }).expect(403); // the owner may create apps, this token may not
      await bearer('get', 'databases', k.token).expect(403); // the owner may view databases, this token was not given that
      const w = await mint(['apps:view', 'apps:manage']); await bearer('post', 'apps', w.token, { name: 'Via token', sourceType: 'image', image: 'nginx:1.27', port: 80 }).expect(201);
    });
    it('follows the owner: losing a permission removes it from the token, and a disabled owner locks the token', async () => {
      const k = await mint(['apps:view', 'apps:manage']); await t.users.update(devId, { role: 'viewer' } as any);
      await bearer('post', 'apps', k.token, { name: 'x', sourceType: 'image', image: 'nginx', port: 80 }).expect(403); await bearer('get', 'apps', k.token).expect(200);
      await t.users.update(devId, { disabled: true } as any); await bearer('get', 'apps', k.token).expect(401);
    });
    it('rejects unknown, malformed, revoked and expired tokens alike', async () => {
      const k = await mint(['apps:view']);
      for (const bad of ['pnl_' + 'x'.repeat(43), 'not-a-token', 'pnl_', '', 'x'.repeat(300)]) await bearer('get', 'apps', bad).expect(401);
      await request(http).get('/api/apps').set('Authorization', 'Basic abc').expect(401);
      await call('delete', `tokens/${k.id}`).expect(200); const r = await bearer('get', 'apps', k.token).expect(401); expect(r.body.error.message).toBe('Not authenticated');
      const e = await mint(['apps:view']); t.tokenRepo.items.get(e.id)!.expiresAt = new Date(Date.now() - 1000); await bearer('get', 'apps', e.token).expect(401);
      expect((await call('get', 'tokens').expect(200)).body.map((x: any) => x.status).sort()).toEqual(['expired', 'revoked']);
    });
    it('is never accepted for account, token or terminal management', async () => {
      const k = await mint(['apps:view', 'apps:manage']);
      for (const [m, p, b] of [['get', 'auth/me'], ['post', 'auth/password', { oldPassword: PW, newPassword: 'another-long-password' }], ['post', 'auth/2fa/setup'], ['get', 'tokens'], ['post', 'tokens', { name: 'x', scopes: ['apps:view'] }], ['delete', `tokens/${k.id}`], ['post', 'terminal/tickets', { container: 'x', password: PW }]] as any[]) await bearer(m, p, k.token, b).expect(403);
      await call('get', 'tokens').expect(200); expect((await call('get', 'tokens').expect(200)).body[0].status).toBe('active'); // and it was not revoked by that attempt
    });
    it('is rate limited per token with the usual headers', async () => {
      const k = await mint(['apps:view'], { rateLimit: 3 }); const o = await mint(['apps:view'], { rateLimit: 3 });
      for (let i = 0; i < 3; i++) { const r = await bearer('get', 'apps', k.token).expect(200); expect(r.headers['x-ratelimit-limit']).toBe('3'); expect(r.headers['x-ratelimit-remaining']).toBe(String(2 - i)); }
      const over = await bearer('get', 'apps', k.token).expect(429); expect(Number(over.headers['retry-after'])).toBeGreaterThan(0); expect(Number(over.headers['retry-after'])).toBeLessThanOrEqual(60);
      await bearer('get', 'apps', o.token).expect(200); // another token is not affected
      await call('get', 'apps').expect(200); // a signed-in session is not limited by a token's budget
    });
  });

  describe('managing', () => {
    it('everyone sees their own; an administrator sees all and can revoke anyone\'s; others cannot touch them', async () => {
      const k = await mint(['apps:view']); const v = await mint(['server:view'], {}, viewer);
      expect((await call('get', 'tokens').expect(200)).body.map((x: any) => x.id)).toEqual([k.id]);
      await call('get', 'tokens/all', dev).expect(403); expect((await call('get', 'tokens/all', root).expect(200)).body).toHaveLength(2);
      await call('delete', `tokens/${v.id}`, dev).expect(404); await call('delete', `tokens/${k.id}`, viewer).expect(404);
      await call('delete', `tokens/${v.id}`, root).expect(200); await bearer('get', 'server/metrics', v.token).expect(401);
      await call('delete', 'tokens/00000000-0000-4000-8000-000000000000', dev).expect(404);
    });
  });

  describe('request origin (CSRF)', () => {
    const origin = (m: 'post' | 'put' | 'delete', path: string, o?: string, extra: Record<string, string> = {}, body: any = {}) => { let r = (request(http) as any)[m]('/api/' + path).set('Cookie', dev).set('Host', 'panel.example.com'); if (o) r = r.set('Origin', o); for (const [k, v] of Object.entries(extra)) r = r.set(k, v); return r.send(body); };
    it('refuses state-changing browser requests from another site, allows the panel\'s own origin and non-browser callers', async () => {
      const body = { name: 'CSRF', sourceType: 'image', image: 'nginx', port: 80 };
      expect((await origin('post', 'apps', 'https://evil.example', {}, body).expect(403)).body.error.message).toBe('Cross-site request refused');
      await origin('post', 'apps', 'null', {}, body).expect(403); await origin('post', 'apps', 'not a url', {}, body).expect(403);
      await origin('post', 'apps', undefined, { 'Sec-Fetch-Site': 'cross-site' }, body).expect(403);
      await origin('post', 'apps', 'https://panel.example.com', {}, body).expect(201);
      await origin('post', 'apps', undefined, {}, { ...body, name: 'No origin' }).expect(201);
      await origin('post', 'apps', 'https://evil.example', { 'X-Forwarded-Host': 'evil.example' }, { ...body, name: 'Proxied' }).expect(201); // the proxy says this is the host the browser used
    });
    it('does not interfere with reads, tokens or provider webhooks', async () => {
      await (request(http) as any).get('/api/apps').set('Cookie', dev).set('Origin', 'https://evil.example').expect(200); // a cross-site read cannot see the response (no CORS) and changes nothing
      const k = await mint(['apps:view', 'apps:manage']);
      await (request(http) as any).post('/api/apps').set('Authorization', `Bearer ${k.token}`).set('Origin', 'https://ci.example').send({ name: 'T', sourceType: 'image', image: 'nginx', port: 80 }).expect(201);
      await (request(http) as any).post('/api/hooks/pipelines/00000000-0000-4000-8000-000000000000').set('Origin', 'https://github.com').send({}).expect(404);
    });
    it('also covers login', async () => {
      await request(http).post('/api/auth/login').set('Origin', 'https://evil.example').set('Host', 'panel.example.com').send({ email: 'dev@x.io', password: PW }).expect(403);
    });
  });
});
