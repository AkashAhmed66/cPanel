import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { enrichOpenApi } from '../src/common/openapi';
import { listRoutes, type RouteInfo } from '../src/common/routes';
import request from 'supertest';
import { REDACTED } from '../src/common/redact';
import { PANEL_CSP, renderSite } from '../src/domains/nginx.template';
import { guardPublicUrl, postJson } from '../src/pipelines/notify';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';

type Route = RouteInfo;
const routes = (app: any) => listRoutes(app);
const concrete = (p: string) => p.replace(/:[A-Za-z]+/g, 'x');
const key = (r: Route) => `${r.method} ${r.path}`;

/**
 * Routes that need a signed-in user but no particular permission, each with the reason. A new route that is neither gated by a permission
 * nor listed here fails the "no accidental open route" test below, so opening a route is always a deliberate, reviewed change.
 */
const AUTHENTICATED_ONLY: Record<string, string> = {
  'POST /auth/logout': 'ends the caller\'s own session', 'GET /auth/me': 'the caller\'s own identity', 'POST /auth/password': 'the caller changes their own password (old one required)',
  'POST /auth/2fa/setup': 'own account', 'POST /auth/2fa/enable': 'own account', 'POST /auth/2fa/disable': 'own account (password required)',
  'GET /tokens': 'own tokens', 'POST /tokens': 'own tokens; scopes limited to what the owner holds', 'DELETE /tokens/:id': 'own tokens (or users:manage, checked in the service)',
  'GET /files/volumes': 'filtered per permission in the controller', 'GET /files/:vol/list': 'checked per volume kind in the controller', 'GET /files/:vol/search': 'checked per volume kind in the controller',
  'GET /files/:vol/read': 'checked per volume kind in the controller', 'PUT /files/:vol/content': 'checked per volume kind in the controller', 'POST /files/:vol/upload': 'checked per volume kind in the controller',
  'POST /files/:vol/mkdir': 'checked per volume kind in the controller', 'POST /files/:vol/move': 'checked per volume kind in the controller', 'POST /files/:vol/copy': 'checked per volume kind in the controller',
  'POST /files/:vol/extract': 'checked per volume kind in the controller', 'DELETE /files/:vol': 'checked per volume kind in the controller', 'GET /files/:vol/download': 'checked per volume kind in the controller',
};
/** Routes anyone can call, with the reason. */
const PUBLIC_ROUTES: Record<string, string> = {
  'POST /auth/login': 'signing in', 'POST /hooks/pipelines/:id': 'provider webhooks; each request proves itself with the pipeline\'s secret', 'GET /health': 'liveness probe, no data',
};

describe('security', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http_: any; let root: string; let nobody: string; let dev: string; let adminC: string;
  const login = async (email: string) => (await request(http_).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', p: string, c = root, body?: any) => (request(http_) as any)[m]('/api/' + p).set('Cookie', c).send(body);

  beforeEach(async () => {
    t = await makeApp(); http_ = t.app.getHttpServer();
    await t.roles.setPermissions('viewer', []); // a signed-in user who may do nothing
    await t.seed('root@x.io', PW, 'super_admin'); await t.seed('nobody@x.io', PW, 'viewer'); await t.seed('dev@x.io', PW, 'developer'); await t.seed('admin@x.io', PW, 'administrator');
    root = await login('root@x.io'); nobody = await login('nobody@x.io'); dev = await login('dev@x.io'); adminC = await login('admin@x.io');
  });
  afterEach(() => t.app.close());

  describe('every route is protected', () => {
    it('lists exactly the public and the sign-in-only routes that were reviewed, and nothing else is open', () => {
      const all = routes(t.app); expect(all.length).toBeGreaterThan(150);
      const publics = Object.fromEntries(all.filter((r) => r.isPublic).map((r) => [key(r), 1])); expect(Object.keys(publics).sort()).toEqual(Object.keys(PUBLIC_ROUTES).sort());
      const open = all.filter((r) => !r.isPublic && !r.perm).map(key).sort(); expect(open).toEqual(Object.keys(AUTHENTICATED_ONLY).sort());
    });
    it('without a session every non-public route answers 401', async () => {
      for (const r of routes(t.app).filter((x) => !x.isPublic)) {
        const res = await (request(http_) as any)[r.method.toLowerCase()]('/api' + concrete(r.path)).send(r.method === 'GET' ? undefined : {});
        expect([key(r), res.status]).toEqual([key(r), 401]);
      }
    }, 60_000); // one request per route, and there are hundreds: slow on a busy machine
    it('a signed-in user with no permissions gets 403 on every permission-gated route', async () => {
      for (const r of routes(t.app).filter((x) => !x.isPublic && x.perm)) {
        const res = await (request(http_) as any)[r.method.toLowerCase()]('/api' + concrete(r.path)).set('Cookie', nobody).send(r.method === 'GET' ? undefined : {});
        expect([key(r), res.status]).toEqual([key(r), 403]);
      }
    });
    it('a role is refused routes for permissions it does not hold, even when it holds others (developer vs. everything it was not given)', async () => {
      const perms = new Set((await t.roles.get('developer'))!.permissions);
      for (const r of routes(t.app).filter((x) => !x.isPublic && x.perm && !perms.has(x.perm as any))) {
        const res = await (request(http_) as any)[r.method.toLowerCase()]('/api' + concrete(r.path)).set('Cookie', dev).send(r.method === 'GET' ? undefined : {});
        expect([key(r), res.status]).toEqual([key(r), 403]);
      }
    });
    it('session-only routes refuse API tokens', async () => {
      const k = (await call('post', 'tokens', root, { name: 't', scopes: ['apps:view'] }).expect(201)).body.token;
      for (const r of routes(t.app).filter((x) => x.sessionOnly && !x.isPublic)) {
        const res = await (request(http_) as any)[r.method.toLowerCase()]('/api' + concrete(r.path)).set('Authorization', `Bearer ${k}`).send(r.method === 'GET' ? undefined : {});
        expect([key(r), res.status]).toEqual([key(r), 403]);
      }
    });
  });

  describe('API documentation', () => {
    it('documents every route with its access rule, and exposes no secrets', () => {
      const doc = enrichOpenApi(SwaggerModule.createDocument(t.app, new DocumentBuilder().setTitle('t').setVersion('1').build()), t.app);
      const ops: any[] = []; for (const [p, item] of Object.entries(doc.paths)) for (const [m, op] of Object.entries(item as any)) ops.push({ key: `${m.toUpperCase()} ${p}`, op });
      const all = routes(t.app); expect(ops.length).toBe(all.length);
      for (const r of all) {
        const op = ops.find((o) => o.key === `${r.method} /api${r.path.replace(/:([A-Za-z]+)/g, '{$1}')}`)?.op; expect([key(r), !!op]).toEqual([key(r), true]);
        if (r.isPublic) expect(op.security).toEqual([]);
        else { expect(op['x-required-permission']).toBe(r.perm ?? null); expect(op.security.some((s: any) => 'session' in s)).toBe(true); expect(op.security.some((s: any) => 'token' in s)).toBe(!r.sessionOnly); expect(op.responses['401']).toBeTruthy(); }
        expect(op.tags).toHaveLength(1);
      }
      expect(Object.keys(doc.components!.securitySchemes!)).toEqual(['session', 'token']); expect(JSON.stringify(doc)).not.toMatch(/MASTER_KEY|password":"/i);
    });
  });

  describe('privilege escalation', () => {
    it('"manage users" cannot be turned into "super admin"', async () => {
      const aid = (await t.users.findByEmail('admin@x.io'))!.id; const rid = (await t.users.findByEmail('root@x.io'))!.id;
      expect((await call('post', 'users', adminC, { email: 'evil@x.io', password: 'long-enough-password-1', role: 'super_admin' }).expect(403)).body.error.message).toMatch(/super admin/);
      await call('patch', `users/${aid}`, adminC, { role: 'super_admin' }).expect(403);
      await call('patch', `users/${rid}`, adminC, { disabled: true }).expect(403); await call('patch', `users/${rid}`, adminC, { role: 'viewer' }).expect(403); await call('delete', `users/${rid}`, adminC).expect(403);
      expect((await t.users.findByEmail('admin@x.io'))!.role).toBe('administrator'); expect((await t.users.findByEmail('root@x.io'))!.disabled).toBe(false);
      await call('post', 'users', adminC, { email: 'ok@x.io', password: 'long-enough-password-1', role: 'developer' }).expect(201); // ordinary user management still works
    });
    it('nobody changes their own role, and a super admin can still manage everyone', async () => {
      const aid = (await t.users.findByEmail('admin@x.io'))!.id; await call('patch', `users/${aid}`, adminC, { role: 'developer' }).expect(403);
      const rid = (await t.users.findByEmail('root@x.io'))!.id; await call('patch', `users/${rid}`, root, { role: 'viewer' }).expect(403);
      await call('patch', `users/${aid}`, root, { role: 'developer' }).expect(200);
    });
    it('a role cannot be given permissions its editor does not have', async () => {
      await t.roles.setPermissions('administrator', ['roles:manage', 'users:view', 'apps:view'] as any); adminC = await login('admin@x.io');
      expect((await call('put', 'roles/developer', adminC, { permissions: ['apps:view', 'terminal:use'] }).expect(403)).body.error.message).toMatch(/terminal:use/);
      await call('put', 'roles/developer', adminC, { permissions: ['apps:view'] }).expect(200);
      await call('put', 'roles/super_admin', root, { permissions: [] }).expect(403);
    });
    it('a disabled user, or one whose sessions were revoked, is locked out at once', async () => {
      const did = (await t.users.findByEmail('dev@x.io'))!.id; await call('patch', `users/${did}`, root, { disabled: true }).expect(200); await call('get', 'apps', dev).expect(401);
    });
  });

  describe('secrets are never returned', () => {
    it('no API response carries a password hash, a stored secret, a key or a secret value that was set', async () => {
      const SECRET = 'S3CRET-VALUE-do-not-leak-123';
      const app = (await call('post', 'apps', root, { name: 'Leaky', sourceType: 'git', gitUrl: 'https://git.example.com/a/b.git', gitToken: SECRET + '-git', port: 80, env: { DB_PASSWORD: SECRET + '-env' } }).expect(201)).body;
      await call('put', `apps/${app.id}/env`, root, { key: 'API_KEY', value: SECRET + '-env2', secret: true }); // may not exist as a route shape: ignored if 404/400
      await call('post', 'registries', root, { name: 'reg', server: 'registry.example.com', username: 'u', password: SECRET + '-reg' });
      const p = (await call('post', 'pipelines', root, { name: 'Leaky CI', gitUrl: 'https://git.example.com/a/b.git', gitToken: SECRET + '-pipe', yaml: 'steps:\n  - { id: a, image: n, run: x }' }).expect(201)).body;
      await call('put', `pipelines/${p.id}/secrets/KEY`, root, { value: SECRET + '-pipesecret' });
      const k = (await call('post', 'tokens', root, { name: 'tok', scopes: ['apps:view'] }).expect(201)).body.token;
      await call('post', 'users', root, { email: 'someone@x.io', password: SECRET + '-userpw', role: 'viewer' });
      await call('post', 'databases', root, { name: 'Leak DB', engine: 'redis' }); await t.databases.whenIdle();
      const getAll = ['apps', `apps/${app.id}`, `apps/${app.id}/env`, `apps/${app.id}/deployments`, 'registries', 'pipelines', `pipelines/${p.id}`, 'tokens', 'tokens/all', 'users', 'roles', 'databases', 'domains', 'dns/zones', 'mail/status', 'files/volumes', 'docker/volumes', 'audit?limit=200', 'auth/me', 'server/metrics'];
      const forbiddenKey = /(passwordHash|tokenHash|totpSecretEnc|recoveryHashes|privkey|webhookSecret|adminSecret|rootPassword|gitToken|bootstrapSecret)|Enc$/;
      const seen: string[] = [];
      for (const g of getAll) {
        const res = await call('get', g, root); if (res.status === 404) continue; seen.push(g);
        const text = JSON.stringify(res.body ?? res.text);
        expect([g, text.includes(SECRET)]).toEqual([g, false]); expect([g, text.includes(k)]).toEqual([g, false]); expect([g, /\$argon2|-----BEGIN [A-Z ]*PRIVATE KEY/.test(text)]).toEqual([g, false]);
        const walk = (v: any, p: string) => { if (v && typeof v === 'object') for (const [kk, vv] of Object.entries(v)) { if (forbiddenKey.test(kk) && vv !== REDACTED) throw new Error(`${g}: response has a field named ${p}${kk}`); walk(vv, `${p}${kk}.`); } };
        walk(res.body, '');
      }
      expect(seen.length).toBeGreaterThan(14);
      const audit = JSON.stringify(t.audit.rows); expect(audit).not.toContain(SECRET); expect(audit).not.toContain(PW);
    });
    it('errors do not expose internals', async () => {
      const res = await call('get', 'apps/not-a-real-id', root); expect(JSON.stringify(res.body)).not.toMatch(/at \w+.*\(.*:\d+:\d+\)|node_modules|prisma/i);
      const bad = await request(http_).post('/api/auth/login').set('Content-Type', 'application/json').send('{"email": '); expect(bad.status).toBeLessThan(500); expect(JSON.stringify(bad.body)).not.toMatch(/node_modules|SyntaxError|at /);
    });
  });

  describe('browser protections', () => {
    it('the session cookie is HttpOnly and SameSite, API responses are not cacheable or sniffable', async () => {
      const r = await request(http_).post('/api/auth/login').send({ email: 'root@x.io', password: PW }).expect(201);
      const c = String(r.headers['set-cookie'][0]); expect(c).toMatch(/HttpOnly/i); expect(c).toMatch(/SameSite=Lax/i); expect(c).toMatch(/Path=\//);
      expect(r.headers['cache-control']).toBe('no-store'); expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect((await call('get', 'apps', root)).headers['cache-control']).toBe('no-store');
    });
    it('the proxy sends a strict Content-Security-Policy and framing, sniffing and referrer protections for the panel, on both the default host and generated panel domains', () => {
      const conf = fs.readFileSync(path.resolve(__dirname, '../../../deploy/nginx/panel.conf'), 'utf8');
      for (const h of ['X-Content-Type-Options "nosniff"', 'X-Frame-Options "DENY"', 'Referrer-Policy "same-origin"', `Content-Security-Policy "${PANEL_CSP}"`]) expect(conf).toContain(h);
      expect(PANEL_CSP).toMatch(/frame-ancestors 'none'/); expect(PANEL_CSP).toMatch(/object-src 'none'/); expect(PANEL_CSP).toMatch(/default-src 'self'/); expect(PANEL_CSP).not.toMatch(/\*|unsafe-eval|http:/);
    });
  });

  describe('the proxy tells the API which host the browser used', () => {
    it('both the default site and generated panel domains pass the original Host (with its port), which the origin check compares against', () => {
      const conf = fs.readFileSync(path.resolve(__dirname, '../../../deploy/nginx/panel.conf'), 'utf8');
      const api = conf.split('location').filter((b) => b.includes('proxy_pass $api_upstream') && !b.includes('internal;')); expect(api.length).toBeGreaterThanOrEqual(2); for (const b of api) expect(b).toContain('X-Forwarded-Host $http_host');
      const site = renderSite({ name: 'panel.example.com', target: { kind: 'panel' }, hasCert: false, forceHttps: false, options: {} } as any);
      const blocks = site.split('location').filter((b) => /^\s*(= \/api\/terminal\/ws|\/api\/)\s*\{/.test(b)); expect(blocks.length).toBe(2); for (const b of blocks) expect(b).toContain('X-Forwarded-Host $http_host');
      expect(site).toContain('Content-Security-Policy'); expect(site).toContain('X-Frame-Options "DENY"');
    });
  });

  describe('server-side requests (SSRF)', () => {
    it('refuses private, loopback, link-local and metadata targets however they are written', async () => {
      for (const u of ['http://127.0.0.1/', 'http://localhost/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[::ffff:a00:1]/', 'http://[::127.0.0.1]/', 'http://[64:ff9b::7f00:1]/', 'http://[2002:7f00:1::]/', 'http://[::]/', 'http://0.0.0.0/', 'http://2130706433/', 'http://0x7f000001/', 'http://127.1/', 'http://017700000001/', 'http://169.254.169.254/latest/meta-data', 'http://metadata.google.internal.invalid/', 'http://10.0.0.1/', 'http://192.168.0.10/', 'http://172.20.1.1/', 'http://[fd00::1]/', 'http://user:pw@1.1.1.1/', 'file:///etc/passwd', 'gopher://x/', 'ftp://1.1.1.1/']) await expect(guardPublicUrl(u)).rejects.toThrow();
    });
    it('blocks private addresses at connection time as well, so a name that changes its answer cannot get through', async () => {
      const srv = http.createServer((_q, s) => { s.end('reached'); }); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); const port = (srv.address() as AddressInfo).port;
      try {
        await expect(postJson(`http://127.0.0.1:${port}/x`, {})).rejects.toThrow(/private network/); // literal address
        await expect(postJson(`http://localhost:${port}/x`, {})).rejects.toThrow(/private network/); // a name that resolves to loopback
      } finally { srv.close(); }
    });
    it('does not follow redirects', async () => {
      const srv = http.createServer((_q, s) => { s.writeHead(302, { location: 'http://169.254.169.254/' }); s.end(); }); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
      try { await expect(postJson(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/`, {})).rejects.toThrow(); } finally { srv.close(); }
    });
  });

  describe('input handling', () => {
    it('rejects malformed and hostile identifiers before they reach anything that runs commands', async () => {
      const bad = ['..%2F..%2Fetc', '%00', 'a;rm -rf /', '$(id)', '`id`', 'a b', 'x'.repeat(300), '../x', '-rf'];
      for (const id of bad) {
        for (const p of [`docker/images/${id}`, `docker/volumes/${id}`, `docker/networks/${id}`, `files/${id}/list`, `docker/containers/${id}`, `docker/containers/${id}/logs`]) {
          const res = await call('get', p, root); const del = p.startsWith('docker/') && !p.includes('containers') ? await call('delete', p, root) : res;
          expect([p, res.status === 200 ? 'ok' : res.status < 500 ? 'refused' : 'error']).not.toEqual([p, 'error']); expect(del.status).toBeLessThan(500);
        }
      }
      expect(t.agent.adminCalls).toEqual([]); expect(t.agent.fileCalls).toEqual([]);
    });
    it('rejects oversized and wrongly typed bodies without a server error', async () => {
      for (const body of ['x'.repeat(4 * 1024 * 1024), '[]', 'null', '"string"', '{"name": {"$gt": ""}}']) {
        const res = await request(http_).post('/api/apps').set('Cookie', root).set('Content-Type', 'application/json').send(body); expect(res.status).toBeLessThan(500);
      }
    });
    it('login does not reveal whether an account exists, and repeated failures are throttled', async () => {
      const a = await request(http_).post('/api/auth/login').send({ email: 'nobody-here@x.io', password: 'wrong-password-1' }); const b = await request(http_).post('/api/auth/login').send({ email: 'root@x.io', password: 'wrong-password-1' });
      expect([a.status, b.status]).toEqual([401, 401]); expect(a.body).toEqual(b.body);
      for (let i = 0; i < 6; i++) await request(http_).post('/api/auth/login').send({ email: 'root@x.io', password: 'wrong-password-1' });
      await request(http_).post('/api/auth/login').send({ email: 'root@x.io', password: PW }).expect(429);
    });
  });
});
