import request from 'supertest';
import { checkHeader, checkRedirectUrl, renderSite, type SiteInput } from '../src/domains/nginx.template';
import { RenewalService } from '../src/domains/renewal.service';
import { makeCert } from './certs';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';

describe('template: cache, headers, redirect, panel, aliases', () => {
  const base: SiteInput = { name: 'blog.example.com', target: { kind: 'app', alias: 'app-blog', port: 3000 }, hasCert: true, forceHttps: false, options: {} };
  it('static asset cache is a separate location with its own cache zone', () => {
    const c = renderSite({ ...base, options: { cacheStatic: true } });
    expect(c).toContain('proxy_cache panel_cache;'); expect(c).toContain('expires 7d;'); expect(c).toContain('X-Cache-Status'); expect(c).toMatch(/location ~\* \\\.\(\?:css\|js/);
    expect(renderSite(base)).not.toContain('proxy_cache');
  });
  it('custom headers are emitted quoted and validated', () => {
    const c = renderSite({ ...base, options: { headers: [{ name: 'X-Frame-Options', value: 'DENY' }, { name: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' }] } });
    expect(c).toContain('add_header X-Frame-Options "DENY" always;'); expect(c).toContain('add_header Referrer-Policy "strict-origin-when-cross-origin" always;');
    for (const bad of [{ name: 'X-A', value: 'v"; evil' }, { name: 'X-A', value: 'a;b' }, { name: 'X-A', value: '$host' }, { name: 'X A', value: 'v' }, { name: 'X-A', value: 'a\nb' }, { name: '1X', value: 'v' }, { name: 'X-A', value: 'a\\b' }, { name: 'X-A', value: '{' }])
      expect(() => renderSite({ ...base, options: { headers: [bad] } })).toThrow();
    expect(() => renderSite({ ...base, options: { headers: Array.from({ length: 11 }, (_, i) => ({ name: `X-${i}`, value: 'v' })) } })).toThrow(/At most 10/);
    expect(checkHeader('X-Ok', 'fine value 1')).toBeNull();
  });
  it('redirect sites have no backend and keep the request path', () => {
    const c = renderSite({ ...base, target: { kind: 'redirect', url: 'https://www.example.com', code: 301 } });
    expect(c).toContain('return 301 https://www.example.com$request_uri;'); expect(c).not.toContain('proxy_pass'); expect(renderSite({ ...base, target: { kind: 'redirect', url: 'https://x.example.org/base/', code: 302 } })).toContain('return 302 https://x.example.org/base$request_uri;');
    for (const bad of ['javascript:alert(1)', 'https://u:p@a.com', 'https://a.com/?q=1', 'https://a.com/#x', 'ftp://a.com', 'https://1.2.3.4', 'https://a.com/a b', 'https://a.com/;evil', 'not a url', 'https://a.com/a$b'])
      expect(checkRedirectUrl(bad), bad).not.toBeNull();
    expect(() => renderSite({ ...base, target: { kind: 'redirect', url: 'https://a.com', code: 307 as any } })).toThrow();
  });
  it('the panel target routes /api to the API and everything else to the web app', () => {
    const c = renderSite({ ...base, target: { kind: 'panel' } });
    expect(c).toContain('set $panel_api http://api:4000;'); expect(c).toContain('set $panel_web http://web:3000;'); expect(c).toMatch(/location \/api\/ \{\s+proxy_pass \$panel_api;/); expect(c).toContain('auth_request /_tool_auth;'); expect(c).toContain('tool-adminer-$tool_slug:8080'); expect(c).toMatch(/location \/ \{\s+proxy_pass \$panel_web;/);
  });
  it('alternative names share one server block; duplicates and bad names are refused', () => {
    expect(renderSite({ ...base, aliases: ['www.example.com', 'shop.example.com'] })).toContain('server_name blog.example.com www.example.com shop.example.com;');
    expect(() => renderSite({ ...base, aliases: ['bad name'] })).toThrow(); expect(() => renderSite({ ...base, aliases: ['blog.example.com'] })).toThrow(/Duplicate/); expect(() => renderSite({ ...base, aliases: ['a.com;x'] })).toThrow();
  });
});

describe('domains: aliases, wildcard certificates, shared certificates, panel, DNS assist', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let adm: string; let dev: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, c = adm, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);
  const mkApp = async (name = 'Blog') => (await call('post', 'apps', dev, { name, sourceType: 'image', image: 'nginx:1.27', port: 3000 }).expect(201)).body;
  const verified = async (name: string) => { const d = (await call('post', 'domains', adm, { name }).expect(201)).body; t.dns.records.set(d.verification.name, [[d.verification.value]]); return (await call('post', `domains/${d.id}/verify`).expect(200)).body; };
  const routed = async (name = 'example.com', appName = 'Blog') => { const a = await mkApp(appName); const d = await verified(name); await call('put', `domains/${d.id}/app`, adm, { appId: a.id }).expect(200); return { a, d }; };
  const live = () => t.agent.nginxLive;
  const hostZone = async (name: string) => call('post', 'dns/zones', adm, { name }).expect(201);

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('adm@x.io', PW, 'administrator'); await t.seed('dev@x.io', PW, 'developer');
    adm = await login('adm@x.io'); dev = await login('dev@x.io');
  });
  afterEach(() => t.app.close());

  describe('alternative names', () => {
    it('are served by the same site and included in certificates', async () => {
      const { d } = await routed(); await call('patch', `domains/${d.id}`, adm, { aliases: ['WWW.example.com', 'shop.example.com', 'www.example.com'] }).expect(200);
      expect(live()['example.com.conf']).toContain('server_name example.com www.example.com shop.example.com;');
      await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(201); expect([...t.domainRepo.certs.values()][0].names.sort()).toEqual(['example.com', 'shop.example.com', 'www.example.com']);
      await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(201); expect(t.agent.acmeCalls[0]).toMatchObject({ domains: ['example.com', 'www.example.com', 'shop.example.com'], challenge: 'http-01' });
    });
    it('are validated and cannot collide with other domains', async () => {
      const { d } = await routed(); await verified('other.org');
      const put = (aliases: string[]) => call('patch', `domains/${d.id}`, adm, { aliases });
      await put(['*.example.com']).expect(400); await put(['bad name']).expect(400); await put(['example.com']).expect(400); await put(['other.org']).expect(409); await put(['a.example.com', 'b.example.com', 'c.example.com', 'd.example.com', 'e.example.com', 'f.example.com']).expect(400);
      expect(live()['example.com.conf']).not.toContain('server_name example.com a.'); // nothing leaked from refused requests
    });
    it('a rejected config reverts the change', async () => {
      const { d } = await routed(); t.agent.nginxReject = 'emerg'; await call('patch', `domains/${d.id}`, adm, { aliases: ['www.example.com'] }).expect(400);
      expect((await call('get', `domains/${d.id}`).expect(200)).body.aliases).toEqual([]);
    });
  });

  describe('wildcard and DNS-01', () => {
    it('needs the domain to be hosted here, then issues [name, *.name] with dns-01 and remembers the method', async () => {
      const { d } = await routed();
      expect((await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme', wildcard: true }).expect(400)).body.error.message).toMatch(/hosted by this panel's DNS server/);
      expect((await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme', method: 'dns-01' }).expect(400)).body.error.message).toMatch(/hosted/);
      expect(t.agent.acmeCalls).toEqual([]);
      await hostZone('example.com');
      const c = (await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme', wildcard: true }).expect(201)).body;
      expect(t.agent.acmeCalls[0]).toMatchObject({ domains: ['example.com', '*.example.com'], challenge: 'dns-01' }); expect(c).toMatchObject({ method: 'dns-01', wildcard: true, names: ['example.com', '*.example.com'] });
      expect(live()['example.com.conf']).toContain('listen 443 ssl');
    });
    it('plain dns-01 works for non-wildcard names in a hosted zone; http-01 stays the default', async () => {
      const { d } = await routed(); await hostZone('example.com');
      await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme', method: 'dns-01' }).expect(201); expect(t.agent.acmeCalls[0]).toMatchObject({ domains: ['example.com'], challenge: 'dns-01' });
      await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme' }).expect(201); expect(t.agent.acmeCalls[1].challenge).toBe('http-01');
    });
    it('every alternative name must be in a hosted zone too', async () => {
      const { d } = await routed(); await hostZone('example.com'); await call('patch', `domains/${d.id}`, adm, { aliases: ['www.other.net'] }).expect(200);
      expect((await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme', method: 'dns-01' }).expect(400)).body.error.message).toMatch(/other\.net/);
    });
    it('renewal repeats the same names and method', async () => {
      const { d } = await routed(); await hostZone('example.com'); const c = (await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme', wildcard: true }).expect(201)).body;
      await t.domainRepo.updateCert(c.id, { notAfter: new Date(Date.now() + 5 * 86_400_000) });
      expect(await t.app.get(RenewalService).runOnce()).toMatchObject({ renewed: 1 }); expect(t.agent.acmeCalls[1]).toMatchObject({ domains: ['example.com', '*.example.com'], challenge: 'dns-01' });
    });
    it('a DNS problem reported by the CA is shown', async () => {
      const { d } = await routed(); await hostZone('example.com'); t.agent.acmeError = 'acme: error: 400 :: urn:ietf:params:acme:error:dns :: no TXT record found';
      expect((await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme', wildcard: true }).expect(400)).body.error.message).toMatch(/no TXT record found/);
    });
  });

  describe('one certificate on several domains', () => {
    const wildcardSetup = async () => {
      const { d } = await routed(); await hostZone('example.com'); const cert = (await call('post', `domains/${d.id}/certificate`, adm, { type: 'acme', wildcard: true }).expect(201)).body;
      const blog = await mkApp('Shop'); const sub = await verified('shop.example.com'); await call('put', `domains/${sub.id}/app`, adm, { appId: blog.id }).expect(200); return { d, sub, cert };
    };
    it('a wildcard certificate can serve a covered subdomain', async () => {
      const { sub, cert } = await wildcardSetup();
      await call('post', `domains/${sub.id}/certificate/use`, adm, { certificateId: cert.id }).expect(200);
      expect(t.agent.certFiles.has('shop.example.com')).toBe(true); expect(live()['shop.example.com.conf']).toContain('listen 443 ssl'); expect(t.domainRepo.certs.size).toBe(1);
      expect((await call('get', 'certificates').expect(200)).body[0].usedBy.sort()).toEqual(['example.com', 'shop.example.com']);
    });
    it('refuses names the certificate does not cover, revoked certificates and unverified domains', async () => {
      const { cert } = await wildcardSetup(); const deep = await verified('a.b.example.com'); const foreign = await verified('other.org');
      expect((await call('post', `domains/${deep.id}/certificate/use`, adm, { certificateId: cert.id }).expect(400)).body.error.message).toMatch(/does not cover a\.b\.example\.com/);
      await call('post', `domains/${foreign.id}/certificate/use`, adm, { certificateId: cert.id }).expect(400);
      const pending = (await call('post', 'domains', adm, { name: 'new.example.com' }).expect(201)).body; await call('post', `domains/${pending.id}/certificate/use`, adm, { certificateId: cert.id }).expect(400);
      await call('post', `domains/${foreign.id}/certificate/use`, adm, { certificateId: 'nope' }).expect(404);
    });
    it('renewing updates the files for every domain that uses it', async () => {
      const { sub, cert } = await wildcardSetup(); await call('post', `domains/${sub.id}/certificate/use`, adm, { certificateId: cert.id }).expect(200);
      await call('post', `certificates/${cert.id}/renew`, adm).expect(200);
      const stored = t.domainRepo.certs.get(cert.id)!; expect(t.agent.certFiles.get('example.com')!.fullchain).toBe(stored.fullchain); expect(t.agent.certFiles.get('shop.example.com')!.fullchain).toBe(stored.fullchain);
    });
    it('removing the issuing domain keeps a certificate another domain still serves', async () => {
      const { d, sub, cert } = await wildcardSetup(); await call('post', `domains/${sub.id}/certificate/use`, adm, { certificateId: cert.id }).expect(200);
      await call('delete', `domains/${d.id}`, adm).expect(200); expect(t.domainRepo.certs.has(cert.id)).toBe(true); expect(live()['shop.example.com.conf']).toContain('listen 443 ssl');
      await call('delete', `domains/${sub.id}`, adm).expect(200); expect(t.domainRepo.certs.size).toBe(0);
    });
    it('switching a domain to its own certificate does not delete the shared one', async () => {
      const { sub, cert } = await wildcardSetup(); await call('post', `domains/${sub.id}/certificate/use`, adm, { certificateId: cert.id }).expect(200);
      await call('post', `domains/${sub.id}/certificate`, adm, { type: 'selfsigned' }).expect(201); expect(t.domainRepo.certs.has(cert.id)).toBe(true); expect(t.domainRepo.certs.size).toBe(2);
    });
    it('revoking or deleting detaches and cleans up every domain', async () => {
      const { sub, cert } = await wildcardSetup(); await call('post', `domains/${sub.id}/certificate/use`, adm, { certificateId: cert.id }).expect(200);
      await call('post', `certificates/${cert.id}/revoke`, adm).expect(200); expect(t.agent.certsDeleted.sort()).toEqual(['example.com', 'shop.example.com']);
      expect(live()['shop.example.com.conf']).not.toContain('443'); expect(live()['example.com.conf']).not.toContain('443');
    });
    it('a rejected nginx config rolls the reuse back', async () => {
      const { sub, cert } = await wildcardSetup(); t.agent.nginxReject = 'emerg'; await call('post', `domains/${sub.id}/certificate/use`, adm, { certificateId: cert.id }).expect(400);
      expect((await call('get', `domains/${sub.id}`).expect(200)).body.certificate).toBeNull(); expect(t.agent.certFiles.has('shop.example.com')).toBe(false);
    });
  });

  describe('site options through the API', () => {
    it('cache, headers and max body size', async () => {
      const { d } = await routed(); await call('post', `domains/${d.id}/certificate`, adm, { type: 'selfsigned' }).expect(201);
      await call('patch', `domains/${d.id}`, adm, { options: { cacheStatic: true, headers: [{ name: 'X-Frame-Options', value: 'DENY' }] } }).expect(200);
      expect(live()['example.com.conf']).toContain('proxy_cache panel_cache'); expect(live()['example.com.conf']).toContain('add_header X-Frame-Options "DENY" always;');
      for (const bad of [{ headers: [{ name: 'X-A', value: 'a"b' }] }, { headers: [{ name: 'bad name', value: 'v' }] }, { redirectTo: 'javascript:alert(1)' }, { redirectCode: 307 }]) await call('patch', `domains/${d.id}`, adm, { options: bad }).expect(400);
    });
    it('a redirect domain needs no application, and clearing it restores proxying', async () => {
      const d = await verified('old.example.com'); expect(live()).toEqual({});
      await call('patch', `domains/${d.id}`, adm, { options: { redirectTo: 'https://www.example.com', redirectCode: 301 } }).expect(200);
      expect(live()['old.example.com.conf']).toContain('return 301 https://www.example.com$request_uri;');
      const a = await mkApp('App'); await call('put', `domains/${d.id}/app`, adm, { appId: a.id }).expect(200); expect(live()['old.example.com.conf']).toContain('return 301'); // redirect wins
      await call('patch', `domains/${d.id}`, adm, { options: { redirectTo: null } }).expect(200); expect(live()['old.example.com.conf']).toContain('proxy_pass');
    });
  });

  describe('the panel on its own domain', () => {
    it('only settings:manage can enable it; one domain at a time; needs verification', async () => {
      const a = await verified('panel.example.com'); const b = await verified('other.example.com'); const pending = (await call('post', 'domains', adm, { name: 'p2.example.com' }).expect(201)).body;
      await call('put', `domains/${a.id}/panel`, dev, { enabled: true }).expect(403); await call('put', `domains/${pending.id}/panel`, adm, { enabled: true }).expect(400);
      const r = (await call('put', `domains/${a.id}/panel`, adm, { enabled: true }).expect(200)).body; expect(r.isPanel).toBe(true);
      expect(live()['panel.example.com.conf']).toContain('http://api:4000'); expect(live()['panel.example.com.conf']).toContain('http://web:3000');
      expect((await call('put', `domains/${b.id}/panel`, adm, { enabled: true }).expect(409)).body.error.message).toMatch(/panel\.example\.com is already/);
      await call('put', `domains/${a.id}/panel`, adm, { enabled: false }).expect(200); expect(live()).toEqual({}); await call('put', `domains/${b.id}/panel`, adm, { enabled: true }).expect(200);
    });
    it('gets HTTPS like any other domain, and a failed apply is reverted', async () => {
      const a = await verified('panel.example.com'); await call('put', `domains/${a.id}/panel`, adm, { enabled: true }).expect(200);
      await call('post', `domains/${a.id}/certificate`, adm, { type: 'selfsigned' }).expect(201); expect(live()['panel.example.com.conf']).toContain('listen 443 ssl'); expect(live()['panel.example.com.conf']).toContain('return 301 https://$host$request_uri');
      await call('put', `domains/${a.id}/panel`, adm, { enabled: false }).expect(200); t.agent.nginxReject = 'emerg'; await call('put', `domains/${a.id}/panel`, adm, { enabled: true }).expect(400);
      expect((await call('get', `domains/${a.id}`).expect(200)).body.isPanel).toBe(false);
    });
  });

  describe('DNS assist for hosted domains', () => {
    it('creates the TXT record (and an A record when an address is known) so verification can succeed', async () => {
      await hostZone('example.com'); const d = (await call('post', 'domains', adm, { name: 'app.example.com' }).expect(201)).body; expect(d.hostedZone).toBe('example.com');
      const r = (await call('post', `domains/${d.id}/dns-assist`, adm, { ip: '203.0.113.7' }).expect(200)).body; expect(r.zone).toBe('example.com'); expect(r.created).toEqual([expect.stringContaining('TXT _panel-challenge.app.example.com'), expect.stringContaining('A app.example.com → 203.0.113.7')]);
      const txt = t.pdns.sets('example.com', 'TXT')[0]; expect(txt.name).toBe('_panel-challenge.app.example.com'); expect(txt.records[0].content).toBe(`"${d.verification.value}"`);
      expect(t.pdns.sets('example.com', 'A')[0].records[0].content).toBe('203.0.113.7');
      t.dns.records.set(d.verification.name, [[d.verification.value]]); expect((await call('post', `domains/${d.id}/verify`).expect(200)).body.status).toBe('verified');
    });
    it('explains when no address is configured, and when the zone is not hosted here', async () => {
      const d = (await call('post', 'domains', adm, { name: 'app.example.com' }).expect(201)).body;
      expect((await call('post', `domains/${d.id}/dns-assist`, adm, {}).expect(400)).body.error.message).toMatch(/not in a DNS zone hosted/);
      await hostZone('example.com'); const r = (await call('post', `domains/${d.id}/dns-assist`, adm, {}).expect(200)).body; expect(r.addressSkipped).toBe(true); expect(r.created).toHaveLength(1);
      await call('post', `domains/${d.id}/dns-assist`, dev, {}).expect(403);
    });
    it('the domain list shows the hosted zone, and tolerates the DNS server being down', async () => {
      await hostZone('example.com'); await verified('www.example.com'); await verified('other.org');
      const list = (await call('get', 'domains').expect(200)).body; expect(Object.fromEntries(list.map((x: any) => [x.name, x.hostedZone]))).toEqual({ 'www.example.com': 'example.com', 'other.org': null });
      t.pdns.down = true; expect((await call('get', 'domains').expect(200)).body.every((x: any) => x.hostedZone === null)).toBe(true);
    });
  });

  it('certificates made with the helpers still validate (sanity)', async () => { expect((await makeCert(['*.example.com'], 30)).fullchain).toContain('BEGIN CERTIFICATE'); });
});
