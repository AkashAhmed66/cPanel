import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, BASE, Client, adminClient, uniq } from './client';

/** Sign-in, roles, API tokens, headers and the published API description, against the running stack. */
describe('access: sign-in, roles, tokens', () => {
  let admin: Client;
  const created = { users: [] as string[], tokens: [] as string[] };

  beforeAll(async () => { admin = await adminClient(); });
  afterAll(async () => {
    const a = await adminClient();
    for (const t of created.tokens) await a.del(`/tokens/${t}`);
    for (const u of created.users) await a.del(`/users/${u}`);
  });

  it('is healthy and sends the security headers through the proxy', async () => {
    const h = await fetch(`${BASE}/api/health`);
    expect(h.status).toBe(200);
    expect(await h.json()).toEqual({ status: 'ok' });
    expect(h.headers.get('x-content-type-options')).toContain('nosniff');
    expect(h.headers.get('cache-control')).toContain('no-store');
    const page = await fetch(`${BASE}/`, { redirect: 'manual' });
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(page.headers.get('x-frame-options')).toMatch(/DENY/);
    expect(page.headers.get('referrer-policy')).toBeTruthy();
  });

  it('refuses requests with no session and wrong passwords, and accepts the real login', async () => {
    expect((await new Client().get('/apps')).status).toBe(401);
    expect((await new Client().login(ADMIN.email, 'definitely-not-the-password')).status).toBe(401);
    const c = new Client();
    expect([200, 201]).toContain((await c.login(ADMIN.email, ADMIN.password)).status);
    const me = await c.get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.email).toBe(ADMIN.email);
    expect((await c.post('/auth/logout')).status).toBeLessThan(300);
    expect((await c.get('/auth/me')).status).toBe(401);
  });

  it('refuses a cross-site write made with the session cookie (CSRF)', async () => {
    const c = new Client(undefined, 'https://evil.example');
    // the cookie is taken from a normal login, then replayed from a foreign origin
    const ok = new Client(); await ok.login(ADMIN.email, ADMIN.password);
    const cookie = (ok as any).cookie as string;
    const r = await fetch(`${BASE}/api/projects`, { method: 'POST', headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, body: JSON.stringify({ name: uniq('csrf') }) });
    expect(r.status).toBe(403);
    void c;
    const sameOrigin = await fetch(`${BASE}/api/auth/me`, { headers: { cookie } });
    expect(sameOrigin.status).toBe(200); // reads are not affected
  });

  it('enforces roles: a viewer can look but not change, and cannot raise their own access', async () => {
    const email = `${uniq('viewer')}@e2e.test`; const password = 'Viewer-Passw0rd!x';
    const mk = await admin.post('/users', { email, password, role: 'viewer' });
    expect(mk.status).toBeLessThan(300); created.users.push(mk.body.id);

    const v = new Client(); expect([200, 201]).toContain((await v.login(email, password)).status);
    expect((await v.get('/apps')).status).toBe(200);
    expect((await v.post('/projects', { name: uniq('nope') })).status).toBe(403);
    expect((await v.get('/users')).status).toBe(403);
    expect((await v.put('/roles/viewer', { permissions: ['apps:manage'] })).status).toBe(403);
    expect((await v.patch(`/users/${mk.body.id}`, { role: 'super_admin' })).status).toBe(403);

    // a disabled account is signed out and cannot sign in again
    expect((await admin.patch(`/users/${mk.body.id}`, { disabled: true })).status).toBeLessThan(300);
    expect((await new Client().login(email, password)).status).toBeGreaterThanOrEqual(400);
  });

  it('keeps administrators from creating a super administrator', async () => {
    const email = `${uniq('adm')}@e2e.test`; const password = 'Admin-Passw0rd!xyz';
    const mk = await admin.post('/users', { email, password, role: 'administrator' });
    expect(mk.status).toBeLessThan(300); created.users.push(mk.body.id);
    const a = new Client(); await a.login(email, password);
    const r = await a.post('/users', { email: `${uniq('root')}@e2e.test`, password: 'Root-Passw0rd!xyz', role: 'super_admin' });
    expect(r.status).toBe(403);
  });

  it('issues a scoped token, shown once, that works only inside its scopes and can be revoked', async () => {
    const made = await admin.post('/tokens', { name: uniq('e2e'), scopes: ['apps:view'], expiresInDays: 1, rateLimit: 600 });
    expect(made.status).toBe(201);
    const token = made.body.token as string; created.tokens.push(made.body.id);
    expect(token).toMatch(/^pnl_/);

    const list = await admin.get('/tokens');
    expect(JSON.stringify(list.body)).not.toContain(token); // the secret is never listed again

    const t = new Client(token, null); // no cookies, no Origin: a script
    const read = await t.get('/apps');
    expect(read.status).toBe(200);
    expect(read.headers.get('x-ratelimit-limit')).toBe('600');
    expect((await t.post('/projects', { name: uniq('nope') })).status).toBe(403); // outside its scopes
    expect((await t.get('/users')).status).toBe(403);
    expect((await t.get('/tokens')).status).toBe(403); // token management needs a signed-in session
    expect((await t.post('/tokens', { name: 'x', scopes: ['apps:view'] })).status).toBe(403);

    expect((await new Client('pnl_not-a-real-token', null).get('/apps')).status).toBe(401);
    expect((await admin.del(`/tokens/${made.body.id}`)).status).toBe(200);
    expect((await t.get('/apps')).status).toBe(401);
  });

  it('refuses to put the highest permissions in a token', async () => {
    for (const scope of ['roles:manage', 'users:manage', 'terminal:use']) {
      expect((await admin.post('/tokens', { name: uniq('bad'), scopes: [scope] })).status).toBe(400);
    }
  });

  it('answers 429 with Retry-After once a token passes its rate limit', async () => {
    const made = await admin.post('/tokens', { name: uniq('rate'), scopes: ['apps:view'], expiresInDays: 1, rateLimit: 3 });
    created.tokens.push(made.body.id);
    const t = new Client(made.body.token, null);
    const codes: number[] = []; let retry: string | null = null;
    for (let i = 0; i < 6; i++) { const r = await t.get('/apps'); codes.push(r.status); if (r.status === 429) retry = r.headers.get('retry-after'); }
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]);
    expect(codes).toContain(429);
    expect(Number(retry)).toBeGreaterThan(0);
  });

  it('publishes an API description generated from the real routes', async () => {
    const r = await fetch(`${BASE}/api/docs-json`);
    expect(r.status).toBe(200);
    const doc: any = await r.json();
    expect(Object.keys(doc.paths).length).toBeGreaterThan(100);
    expect(Object.keys(doc.components.securitySchemes)).toEqual(expect.arrayContaining(['session', 'token']));
    expect(JSON.stringify(doc.paths['/api/apps'] ?? doc.paths['/apps'])).toContain('x-required-permission');
  });
});
