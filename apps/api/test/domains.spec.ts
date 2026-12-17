import { X509Certificate } from 'node:crypto';
import request from 'supertest';
import { RenewalService } from '../src/domains/renewal.service';
import { makeCert } from './certs';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
describe('domains, nginx and certificates', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let adm: string; let dev: string; let viewer: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, c = adm, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);
  const mkApp = async (over: any = {}) => (await call('post', 'apps', dev, { name: 'Blog', sourceType: 'image', image: 'nginx:1.27', port: 3000, ...over }).expect(201)).body;
  const deploy = async (id: string) => { await call('post', `apps/${id}/deploy`, dev).expect(202); await t.deploy.whenIdle(); };
  const mkDomain = async (name = 'blog.example.com') => (await call('post', 'domains', adm, { name }).expect(201)).body;
  const verified = async (name = 'blog.example.com') => { const d = await mkDomain(name); t.dns.records.set(d.verification.name, [[d.verification.value]]); return (await call('post', `domains/${d.id}/verify`).expect(200)).body; };
  const routed = async (name = 'blog.example.com', appOver: any = {}) => { const a = await mkApp(appOver); const d = await verified(name); await call('put', `domains/${d.id}/app`, adm, { appId: a.id }).expect(200); return { a, d }; };
  const live = () => t.agent.nginxLive;

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('adm@x.io', PW, 'administrator'); await t.seed('dev@x.io', PW, 'developer'); await t.seed('v@x.io', PW, 'viewer');
    adm = await login('adm@x.io'); dev = await login('dev@x.io'); viewer = await login('v@x.io');
  });
  afterEach(() => t.app.close());

  it('test certificates are real (sanity for the helpers below)', async () => {
    const c = await makeCert(['a.example.com', 'b.example.com'], 10); const x = new X509Certificate(c.fullchain);
    expect(x.subjectAltName).toContain('DNS:a.example.com'); expect(new Date(x.validTo).getTime() - Date.now()).toBeLessThan(11 * 86_400_000);
  });

  describe('access control', () => {
    it('viewer can read but not change; developer can read (domains:view) but not manage', async () => {
      const d = await mkDomain();
      await call('get', 'domains', viewer).expect(200); await call('get', 'certificates', viewer).expect(200); await call('get', 'nginx/versions', viewer).expect(200);
      await call('post', 'domains', viewer, { name: 'x.example.com' }).expect(403); await call('post', `domains/${d.id}/verify`, dev).expect(403);
      await call('post', `domains/${d.id}/certificate`, dev, { type: 'selfsigned' }).expect(403); await call('get', 'nginx/logs', viewer).expect(403);
      await request(http).get('/api/domains').expect(401);
    });
    it('rollback and custom snippets need settings:manage', async () => {
      const d = await verified(); await call('put', `domains/${d.id}/snippet`, dev, { snippet: 'expires 1d;' }).expect(403); await call('post', 'nginx/versions/x/rollback', dev).expect(403);
    });
  });

  describe('adding and verifying', () => {
    it('normalises names, rejects junk and duplicates, shows the TXT record to create', async () => {
      const d = (await call('post', 'domains', adm, { name: '  Blog.Example.COM. ' }).expect(201)).body;
      expect(d.name).toBe('blog.example.com'); expect(d.status).toBe('pending'); expect(d.verification).toMatchObject({ type: 'TXT', name: '_panel-challenge.blog.example.com' }); expect(d.verification.value).toMatch(/^panel-verify=[0-9a-f]{32}$/);
      await call('post', 'domains', adm, { name: 'blog.example.com' }).expect(409);
      for (const bad of ['*.example.com', 'a b.com', 'x', 'a.com;evil', 'http://a.com', '1.2.3.4']) await call('post', 'domains', adm, { name: bad }).expect(400);
    });
    it('verifies by TXT record and explains what is wrong otherwise', async () => {
      const d = await mkDomain();
      expect((await call('post', `domains/${d.id}/verify`).expect(400)).body.error.message).toMatch(/No TXT record found on _panel-challenge\.blog\.example\.com/);
      t.dns.records.set(d.verification.name, [['panel-verify=wrong']]);
      expect((await call('post', `domains/${d.id}/verify`).expect(400)).body.error.message).toMatch(/none match/);
      t.dns.records.set(d.verification.name, [['v=spf1 -all'], [d.verification.value.slice(0, 20), d.verification.value.slice(20)]]); // split TXT chunks are joined
      const v = (await call('post', `domains/${d.id}/verify`).expect(200)).body; expect(v.status).toBe('verified'); expect(v.verification).toBeNull();
    });
    it('local domains need no proof', async () => { expect((await mkDomain('demo.localhost')).status).toBe('verified'); });
    it('an unverified domain cannot be assigned, certified or served', async () => {
      const a = await mkApp(); const d = await mkDomain();
      await call('put', `domains/${d.id}/app`, adm, { appId: a.id }).expect(400); await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(400);
      expect(t.agent.nginxApplied).toEqual([]);
    });
  });

  describe('routing an app', () => {
    it('assigning generates an nginx site, applies it, and attaches the running app to the routing network', async () => {
      const a = await mkApp(); await deploy(a.id); const d = await verified();
      await call('put', `domains/${d.id}/app`, adm, { appId: a.id }).expect(200);
      expect(Object.keys(live())).toEqual(['blog.example.com.conf']); expect(live()['blog.example.com.conf']).toContain('http://app-blog:3000');
      expect(t.agent.attached).toEqual(['app-blog-1:panel-apps:app-blog']);
      expect(t.agent.runs[0]).toMatchObject({ network: 'panel-apps', aliases: ['app-blog'] }); // new deployments join on their own
      const v = (await call('get', 'nginx/versions').expect(200)).body; expect(v[0]).toMatchObject({ number: 1, status: 'applied', fileCount: 1 });
    });
    it('needs a port (and, for compose, a service to expose)', async () => {
      const noPort = await mkApp({ name: 'NoPort', port: undefined }); const d = await verified();
      expect((await call('put', `domains/${d.id}/app`, adm, { appId: noPort.id }).expect(400)).body.error.message).toMatch(/container port/);
      const c = await mkApp({ name: 'Stack', sourceType: 'compose', compose: 'services:\n  web:\n    image: nginx\n', image: undefined, port: 80 });
      expect((await call('put', `domains/${d.id}/app`, adm, { appId: c.id }).expect(400)).body.error.message).toMatch(/service to expose/);
      await call('patch', `apps/${c.id}`, dev, { routeService: 'web' }).expect(200);
      await call('put', `domains/${d.id}/app`, adm, { appId: c.id }).expect(200);
    });
    it('compose apps: the exposed service joins the apps network (now, and on every deploy)', async () => {
      const c = await mkApp({ name: 'Stack', sourceType: 'compose', compose: 'services:\n  web:\n    image: nginx\n', image: undefined, port: 80, routeService: 'web' });
      await deploy(c.id); expect(t.agent.stackDeploys[0].route).toEqual({ service: 'web', alias: 'app-stack' });
      const d = await verified(); await call('put', `domains/${d.id}/app`, adm, { appId: c.id }).expect(200);
      expect(t.agent.attached).toEqual(['panel-x-web-1:panel-apps:app-stack']);
    });
    it('a rejected nginx config reverts the assignment and reports nginx\'s message', async () => {
      const a = await mkApp(); const d = await verified(); t.agent.nginxReject = 'nginx: [emerg] unexpected "}" in /etc/nginx/panel.d/blog.example.com.conf:9';
      const r = await call('put', `domains/${d.id}/app`, adm, { appId: a.id }).expect(400);
      expect(r.body.error.message).toMatch(/previous configuration is still live.*unexpected "}"/);
      expect((await call('get', `domains/${d.id}`).expect(200)).body.appId).toBeNull();
      const v = (await call('get', 'nginx/versions').expect(200)).body; expect(v[0]).toMatchObject({ status: 'failed' });
    });
    it('unassigning removes the site; deleting the app detaches its domains', async () => {
      const { a, d } = await routed(); await call('put', `domains/${d.id}/app`, adm, { appId: null }).expect(200); expect(live()).toEqual({});
      await call('put', `domains/${d.id}/app`, adm, { appId: a.id }).expect(200); expect(Object.keys(live())).toHaveLength(1);
      await call('delete', `apps/${a.id}`, dev).expect(200); expect(live()).toEqual({}); expect((await call('get', `domains/${d.id}`).expect(200)).body.appId).toBeNull();
    });
    it('changing the app port re-applies nginx', async () => {
      const { a } = await routed(); await call('patch', `apps/${a.id}`, dev, { port: 8080 }).expect(200);
      expect(live()['blog.example.com.conf']).toContain('app-blog:8080');
    });
    it('identical config does not create a new version, but is still pushed (self-healing)', async () => {
      await routed(); const n = t.agent.nginxApplied.length; await call('post', 'nginx/apply').expect(200);
      expect(t.agent.nginxApplied.length).toBe(n + 1); expect((await call('get', 'nginx/versions').expect(200)).body).toHaveLength(1);
    });
    it('options and the HTTPS redirect are rendered; bad options are refused', async () => {
      const { d } = await routed(); await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(201);
      await call('patch', `domains/${d.id}`, adm, { options: { hsts: true, clientMaxBodyMb: 50 } }).expect(200);
      const c = live()['blog.example.com.conf']; expect(c).toContain('Strict-Transport-Security'); expect(c).toContain('client_max_body_size 50m'); expect(c).toContain('return 301 https://$host$request_uri');
      await call('patch', `domains/${d.id}`, adm, { forceHttps: false }).expect(200); expect(live()['blog.example.com.conf']).not.toContain('return 301');
      await call('patch', `domains/${d.id}`, adm, { options: { clientMaxBodyMb: 99999 } }).expect(400); await call('patch', `domains/${d.id}`, adm, { options: { evil: true } }).expect(400);
    });
    it('health probe reports reachability and status', async () => {
      const { d } = await routed();
      expect((await call('get', `domains/${d.id}/health`).expect(200)).body).toMatchObject({ reachable: true, status: 200, ok: true });
      t.probe.status = 502; expect((await call('get', `domains/${d.id}/health`).expect(200)).body).toMatchObject({ status: 502, ok: false });
      t.probe.down = true; expect((await call('get', `domains/${d.id}/health`).expect(200)).body).toMatchObject({ reachable: false });
    });
  });

  describe('certificates', () => {
    it('Let\'s Encrypt issuance: account is saved encrypted, the key never leaves, HTTPS goes live', async () => {
      const { d } = await routed(); const r = (await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(201)).body;
      expect(r).toMatchObject({ kind: 'acme', domain: 'blog.example.com', status: 'active', autoRenew: true }); expect(r.daysLeft).toBeGreaterThan(85); expect(JSON.stringify(r)).not.toMatch(/PRIVATE KEY|privkey/i);
      expect(t.agent.acmeCalls[0]).toMatchObject({ domains: ['blog.example.com'], email: 'adm@x.io', directoryUrl: 'https://acme-v02.api.letsencrypt.org/directory' });
      expect(t.agent.certFiles.has('blog.example.com')).toBe(true); expect(live()['blog.example.com.conf']).toContain('listen 443 ssl');
      const stored = [...t.domainRepo.certs.values()][0]; expect(stored.privkeyEnc).toMatch(/^v1\./); expect(stored.privkeyEnc).not.toContain('PRIVATE');
      expect([...t.domainRepo.settings.values()][0]).toMatch(/^v1\./); // ACME account encrypted
      await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(201); expect(t.agent.acmeCalls[1].account).toMatchObject({ keyPem: 'ACCOUNT-KEY' }); // reused
      expect(t.domainRepo.certs.size).toBe(1); // replaced, not accumulated
    });
    it('recovers when the CA no longer knows the saved account: registers a new one and retries once', async () => {
      const { d } = await routed(); await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(201); // saves an account
      t.agent.acmeErrorOnce = 'certificate request failed: urn:ietf:params:acme:error:accountDoesNotExist :: Account not found';
      await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(201);
      expect(t.agent.acmeCalls[1].account).toMatchObject({ keyPem: 'ACCOUNT-KEY' }); expect(t.agent.acmeCalls[2].account).toBeUndefined(); // retry without the stale account
    });
    it('surfaces the CA\'s refusal and leaves things as they were', async () => {
      const { d } = await routed(); t.agent.acmeError = 'acme: error: 403 :: unauthorized :: Invalid response from http://blog.example.com/.well-known/acme-challenge/x';
      expect((await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(400)).body.error.message).toMatch(/certificate authority refused.*Invalid response/);
      expect(t.domainRepo.certs.size).toBe(0); expect(live()['blog.example.com.conf']).not.toContain('443');
    });
    it('local domains get self-signed only; unreachable agent is a 503', async () => {
      const d = await mkDomain('demo.localhost'); await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(400);
      await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(201); t.agent.down = true; await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(503);
    });
    it('if nginx rejects the HTTPS config the certificate is rolled back', async () => {
      const { d } = await routed(); t.agent.nginxReject = 'emerg: bad ssl'; await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(400);
      expect(t.domainRepo.certs.size).toBe(0); expect((await call('get', `domains/${d.id}`).expect(200)).body.certificate).toBeNull(); expect(t.agent.certFiles.size).toBe(0);
    });
    it('custom import: validates the pair, the names and the expiry', async () => {
      const { d } = await routed(); const good = await makeCert(['blog.example.com'], 200); const other = await makeCert(['other.example.com'], 200); const old = await makeCert(['blog.example.com'], -5, 400);
      const imp = (b: any) => call('post', `domains/${d.id}/certificate/import`, adm, b);
      await imp({ fullchain: good.fullchain, privkey: other.privkey }).expect(400);
      expect((await imp({ fullchain: other.fullchain, privkey: other.privkey }).expect(400)).body.error.message).toMatch(/does not cover blog\.example\.com/);
      expect((await imp({ fullchain: old.fullchain, privkey: old.privkey }).expect(400)).body.error.message).toMatch(/expired/);
      await imp({ fullchain: 'x'.repeat(60), privkey: 'y'.repeat(40) }).expect(400);
      const r = (await imp(good).expect(201)).body; expect(r).toMatchObject({ kind: 'custom', autoRenew: false });
      await call('patch', `certificates/${r.id}`, adm, { autoRenew: true }).expect(400); await call('post', `certificates/${r.id}/renew`, adm).expect(400);
    });
    it('wildcard names in an imported certificate cover one label', async () => {
      const { d } = await routed(); const w = await makeCert(['*.example.com'], 100);
      await call('post', `domains/${d.id}/certificate/import`, adm, w).expect(201);
      const d2 = await verified('a.b.example.com'); await call('post', `domains/${d2.id}/certificate/import`, adm, w).expect(400);
    });
    it('revoke contacts the CA, stops serving it and removes the files; delete works for any kind', async () => {
      const { d } = await routed(); const c = (await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(201)).body;
      await call('post', `certificates/${c.id}/revoke`, adm).expect(200);
      expect(t.agent.revoked[0]).toMatchObject({ directoryUrl: 'https://acme-v02.api.letsencrypt.org/directory', account: { keyPem: 'ACCOUNT-KEY' } }); expect(t.agent.revoked[0].fullchain).toContain('BEGIN CERTIFICATE');
      expect(live()['blog.example.com.conf']).not.toContain('443'); expect(t.agent.certsDeleted).toContain('blog.example.com');
      expect((await call('get', 'certificates').expect(200)).body[0].status).toBe('revoked');
      const ss = (await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(201)).body; await call('post', `certificates/${ss.id}/revoke`, adm).expect(400);
      await call('delete', `certificates/${ss.id}`, adm).expect(200); expect((await call('get', `domains/${d.id}`).expect(200)).body.certificate).toBeNull();
    });
    it('removing a domain removes its certificate and site', async () => {
      const { d } = await routed(); await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(201);
      await call('delete', `domains/${d.id}`, adm).expect(200); expect(t.domainRepo.certs.size).toBe(0); expect(live()).toEqual({}); expect(t.agent.certsDeleted).toContain('blog.example.com');
    });
  });

  describe('auto-renewal', () => {
    const renewer = () => t.app.get(RenewalService);
    const setExpiry = async (days: number) => { const c = [...t.domainRepo.certs.values()][0]; await t.domainRepo.updateCert(c.id, { notAfter: new Date(Date.now() + days * 86_400_000) }); return c.id; };
    it('renews certificates inside the 30-day window and leaves the rest', async () => {
      const { d } = await routed(); await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(201);
      expect(await renewer().runOnce()).toEqual({ renewed: 0, failed: 0, skipped: 1 }); expect(t.agent.acmeCalls).toHaveLength(1);
      const id = await setExpiry(12); const reloads = t.agent.nginxApplied.length;
      expect(await renewer().runOnce()).toEqual({ renewed: 1, failed: 0, skipped: 0 });
      const c = t.domainRepo.certs.get(id)!; expect(c.notAfter.getTime() - Date.now()).toBeGreaterThan(80 * 86_400_000); expect(c.lastRenewAt).toBeTruthy(); expect(c.lastRenewError).toBeNull();
      expect(t.agent.nginxApplied.length).toBe(reloads + 1); // nginx reloaded to serve the new certificate
      expect(t.agent.certFiles.get('blog.example.com')!.fullchain).toBe(c.fullchain); expect(t.audit.rows.some((r) => r.action === 'cert.renewed')).toBe(true);
    });
    it('records failures, retries after 6 hours, and never touches imported or disabled certificates', async () => {
      const { d } = await routed(); await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(201); const id = await setExpiry(5);
      t.agent.acmeError = 'rate limited'; expect(await renewer().runOnce()).toEqual({ renewed: 0, failed: 1, skipped: 0 });
      expect(t.domainRepo.certs.get(id)!.lastRenewError).toMatch(/rate limited/); expect((await call('get', 'certificates').expect(200)).body[0].lastRenewError).toMatch(/rate limited/);
      expect(await renewer().runOnce()).toEqual({ renewed: 0, failed: 0, skipped: 1 }); // within the backoff window
      t.agent.acmeError = undefined; expect(await renewer().runOnce(new Date(Date.now() + 7 * 3600_000))).toEqual({ renewed: 1, failed: 0, skipped: 0 });
      await setExpiry(3); await call('patch', `certificates/${id}`, adm, { autoRenew: false }).expect(200); expect(await renewer().runOnce()).toEqual({ renewed: 0, failed: 0, skipped: 1 });
    });
    it('self-signed certificates are regenerated; custom ones are only reported', async () => {
      const { d } = await routed(); const c = (await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(201)).body; await setExpiry(10);
      expect((await renewer().runOnce()).renewed).toBe(1); expect(t.domainRepo.certs.get(c.id)!.notAfter.getTime() - Date.now()).toBeGreaterThan(300 * 86_400_000);
      const imp = await makeCert(['blog.example.com'], 5); await call('post', `domains/${d.id}/certificate/import`, adm, imp).expect(201);
      expect((await renewer().runOnce()).renewed).toBe(0); expect((await call('get', 'certificates').expect(200)).body[0].daysLeft).toBeLessThanOrEqual(5);
    });
    it('a run in progress blocks a second one', async () => {
      await t.kv.set('renewal:lock', '1', 60); expect(await renewer().runOnce()).toEqual({ renewed: 0, failed: 0, skipped: 0 });
    });
  });

  describe('nginx config management', () => {
    it('lists versions, shows the live config, and rolls back (needs settings:manage)', async () => {
      const { a } = await routed(); await call('patch', `apps/${a.id}`, dev, { port: 4000 }).expect(200);
      const versions = (await call('get', 'nginx/versions').expect(200)).body; expect(versions.map((v: any) => v.number)).toEqual([2, 1]);
      expect(live()['blog.example.com.conf']).toContain(':4000');
      const v1 = (await call('get', `nginx/versions/${versions[1].id}`).expect(200)).body; expect(v1.files['blog.example.com.conf']).toContain(':3000');
      await call('post', `nginx/versions/${versions[1].id}/rollback`, adm).expect(200); expect(live()['blog.example.com.conf']).toContain(':3000');
      expect((await call('get', 'nginx/versions').expect(200)).body[0].note).toMatch(/rollback to #1/); expect((await call('get', 'nginx/config').expect(200)).body['blog.example.com.conf']).toContain(':3000');
    });
    it('a rollback target that nginx rejects changes nothing', async () => {
      const { a } = await routed(); await call('patch', `apps/${a.id}`, dev, { port: 4000 }).expect(200); const [, v1] = (await call('get', 'nginx/versions').expect(200)).body;
      t.agent.nginxReject = 'emerg: certificate missing'; await call('post', `nginx/versions/${v1.id}/rollback`, adm).expect(400); expect(live()['blog.example.com.conf']).toContain(':4000');
    });
    it('log viewer validates and forwards to the agent', async () => {
      await call('get', 'nginx/logs?kind=access&domain=blog.example.com&tail=20').expect(200); expect(t.agent.logsCalls[0]).toEqual({ kind: 'access', domain: 'blog.example.com', tail: 20 });
      for (const q of ['kind=shadow', 'tail=-1', 'tail=99999']) await call('get', `nginx/logs?${q}`).expect(400);
    });
    it('everything is audited, and no key material reaches the audit trail', async () => {
      const { d } = await routed(); await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(201);
      expect(t.audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['domain.created', 'domain.verified', 'domain.assigned', 'nginx.applied', 'cert.selfsigned.installed']));
      expect(JSON.stringify(t.audit.rows)).not.toMatch(/PRIVATE KEY/);
    });
  });

  describe('custom snippet approval', () => {
    it('a saved snippet is inert until approved; editing withdraws approval; unsafe snippets are refused', async () => {
      const { d } = await routed(); await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(201);
      const put = (s: string | null) => call('put', `domains/${d.id}/snippet`, adm, { snippet: s });
      await put('add_header X-Frame-Options DENY;').expect(200); expect(live()['blog.example.com.conf']).not.toContain('X-Frame-Options');
      expect((await call('get', `domains/${d.id}/snippet`).expect(200)).body).toEqual({ snippet: 'add_header X-Frame-Options DENY;', approved: false });
      await call('post', `domains/${d.id}/snippet/approve`, adm).expect(200); expect(live()['blog.example.com.conf']).toContain('X-Frame-Options DENY');
      await put('add_header X-Frame-Options SAMEORIGIN;').expect(200); expect(live()['blog.example.com.conf']).not.toContain('X-Frame-Options'); // withdrawn until re-approved
      for (const bad of ['root /;', 'include /etc/passwd;', '} server { listen 80;', 'location / {']) await put(bad).expect(400);
      await put(null).expect(200); await call('post', `domains/${d.id}/snippet/approve`, adm).expect(400);
    });
    it('if nginx rejects an approved snippet it is not approved and the live config is untouched', async () => {
      const { d } = await routed(); await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(201);
      await call('put', `domains/${d.id}/snippet`, adm, { snippet: 'add_header X-A 1;' }).expect(200); t.agent.nginxReject = 'emerg: unknown directive "add_hedaer"';
      expect((await call('post', `domains/${d.id}/snippet/approve`, adm).expect(400)).body.error.message).toMatch(/unknown directive/);
      expect((await call('get', `domains/${d.id}/snippet`).expect(200)).body.approved).toBe(false);
    });
  });
});
