import request from 'supertest';
import { genMailPassword } from '../src/mail/mail.service';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';

describe('genMailPassword', () => {
  it('always mixes character classes and avoids spaces and look-alikes', () => {
    for (let i = 0; i < 200; i++) { const p = genMailPassword(); expect(p).toHaveLength(20); expect(p).toMatch(/[A-Z]/); expect(p).toMatch(/[a-z]/); expect(p).toMatch(/[0-9]/); expect(p).toMatch(/[-_.!#]/); expect(p).not.toMatch(/[0Ol1I\s]/); }
  });
});

describe('mail', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let mail: string; let root: string; let viewer: string; let dev: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, c = mail, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);
  const install = async () => { await call('post', 'mail/server', mail, { hostname: 'mail.example.test' }).expect(202); await t.mail.whenIdle(); };
  const addDomain = async (name = 'example.test') => (await call('post', 'mail/domains', mail, { name }).expect(201)).body;
  const box = async (localPart: string, extra: any = {}, domain = 'example.test') => (await call('post', 'mail/mailboxes', mail, { localPart, domain, ...extra }).expect(201)).body;

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('mail@x.io', PW, 'email_admin'); await t.seed('root@x.io', PW, 'super_admin'); await t.seed('v@x.io', PW, 'viewer'); await t.seed('dev@x.io', PW, 'developer');
    mail = await login('mail@x.io'); root = await login('root@x.io'); viewer = await login('v@x.io'); dev = await login('dev@x.io');
  });
  afterEach(() => t.app.close());

  describe('access control', () => {
    it('viewers read; only mail managers change anything; developers see nothing', async () => {
      await install(); await addDomain(); await box('alice');
      for (const p of ['mail/status', 'mail/domains', 'mail/mailboxes', 'mail/lists', 'mail/queue', 'mail/domains/example.test/records']) await call('get', p, viewer).expect(200);
      for (const [m, p, b] of [['post', 'mail/domains', { name: 'b.test' }], ['post', 'mail/mailboxes', { localPart: 'x', domain: 'example.test' }], ['patch', 'mail/mailboxes/alice@example.test', { suspended: true }], ['delete', 'mail/mailboxes/alice@example.test'],
        ['post', 'mail/domains/example.test/publish-dns'], ['put', 'mail/webmail', { enabled: true }], ['post', 'mail/server/stop'], ['delete', 'mail/server?deleteData=true'], ['post', 'mail/queue/x/retry']] as any[]) await call(m, p, viewer, b).expect(403);
      await call('get', 'mail/status', dev).expect(403);
      await request(http).get('/api/mail/status').expect(401);
    });
  });

  describe('server installation', () => {
    it('reports not installed, and refuses mail operations until it is running', async () => {
      expect((await call('get', 'mail/status').expect(200)).body).toMatchObject({ installed: false });
      await call('get', 'mail/mailboxes').expect(404); await call('post', 'mail/domains', mail, { name: 'example.test' }).expect(404);
    });
    it('validates the host name', async () => {
      for (const h of ['localhost', 'bad host.com', 'x', '']) await call('post', 'mail/server', mail, { hostname: h }).expect(400);
    });
    it('starts the server with a temporary admin, sets it up, then recreates it without that credential', async () => {
      await install();
      const st = (await call('get', 'mail/status').expect(200)).body;
      expect(st).toMatchObject({ installed: true, status: 'running', hostname: 'mail.example.test' });
      expect(t.agent.pulls[0]).toMatch(/^stalwartlabs\/stalwart:/);
      const [first, second] = t.agent.runs.filter((r) => r.name === 'mail-server');
      expect(first.env.STALWART_RECOVERY_ADMIN).toMatch(/^admin:.{20,}/);
      expect(second.env).toEqual({}); // the recovery credential is gone from the final container
      for (const r of [first, second]) {
        expect(r).toMatchObject({ network: 'panel-mail', aliases: ['mail-server'], labels: { 'panel.service': 'mail' }, restart: 'unless-stopped' });
        expect(r.ports.map((p: any) => p.host)).toEqual([25, 465, 993, 995]);
        expect(r.volumes.map((v: any) => v.name)).toEqual(['panel-mail-etc', 'panel-mail-data']);
      }
      expect(t.mailServer.consoleLogs).toBe(true); // the server's log is sent to the container output
      expect(t.mailRepo.server!.log).not.toMatch(/Could not enable log output/); expect(t.agent.calls).toContain('restart:mail-server'); // log settings apply on restart
      expect(t.mailServer.bootstraps).toEqual([{ hostname: 'mail.example.test', defaultDomain: 'example.test' }]);
      // admin credentials are stored encrypted, never in the clear
      const rec = t.mailRepo.server!; expect(rec.adminSecretEnc).not.toContain(t.mailServer.adminSecret); expect(t.secrets.decrypt(rec.adminSecretEnc!)).toBe(t.mailServer.adminSecret);
      expect(JSON.stringify(st)).not.toContain(t.mailServer.adminSecret); expect(JSON.stringify(st)).not.toContain('Enc');
      expect(JSON.stringify((await call('get', 'mail/server/install-log').expect(200)).body)).not.toContain(t.mailServer.adminSecret);
      // the final connection used the permanent credential
      expect(t.mailServer.auths).toContain(`${t.mailServer.adminUser}:${t.mailServer.adminSecret}`);
      await call('post', 'mail/server', mail, { hostname: 'mail.example.test' }).expect(409);
    });
    it('waits while the server starts up', async () => {
      t.mailServer.pingFailures = 2; await install();
      expect((await call('get', 'mail/status').expect(200)).body.status).toBe('running');
    });
    it('cleans up and can be retried after a failure, keeping the reason', async () => {
      t.mailServer.bootstrapError = 'Cannot modify server set property'; await install();
      const st = (await call('get', 'mail/status').expect(200)).body;
      expect(st).toMatchObject({ status: 'failed' }); expect(st.lastError).toMatch(/Cannot modify/);
      expect(t.agent.removed).toContain('mail-server');
      await call('post', 'mail/domains', mail, { name: 'example.test' }).expect(409);
      t.agent.removedVolumes.length = 0; await call('post', 'mail/server/reset', mail).expect(200);
      expect(t.agent.removedVolumes).toEqual(expect.arrayContaining(['panel-mail-etc', 'panel-mail-data'])); // a retry starts from a clean first run
      t.mailServer.bootstrapError = undefined; await install();
      expect((await call('get', 'mail/status').expect(200)).body.status).toBe('running');
    });
    it('fails clearly when the image cannot be pulled', async () => {
      t.agent.pullResult = { ok: false, error: 'manifest unknown' }; await install();
      expect((await call('get', 'mail/status').expect(200)).body).toMatchObject({ status: 'failed', lastError: 'manifest unknown' });
    });
    it('start/stop/restart and logs go through the agent', async () => {
      await install();
      await call('post', 'mail/server/stop').expect(200); expect(t.agent.calls).toContain('stop:mail-server');
      expect((await call('get', 'mail/status').expect(200)).body.status).toBe('stopped');
      await call('get', 'mail/mailboxes').expect(409);
      await call('post', 'mail/server/start').expect(200); await call('post', 'mail/server/explode').expect(400);
      expect((await call('get', 'mail/server/logs?tail=10').expect(200)).text).toBe('line1\n'); await call('get', 'mail/server/logs?tail=99999').expect(400);
    });
    it('uninstall keeps mail data unless told otherwise', async () => {
      await install(); await addDomain();
      await call('delete', 'mail/server').expect(400); await call('delete', 'mail/server?deleteData=false').expect(409);
      await call('delete', 'mail/server?deleteData=true').expect(200);
      expect(t.agent.removed).toContain('mail-server'); expect(t.mailRepo.server).toBeNull(); expect(t.agent.removedVolumes).toEqual(expect.arrayContaining(['panel-mail-etc', 'panel-mail-data', 'panel-webmail-db'])); expect(t.mailRepo.domains.size).toBe(0);
    });
    it('preflight explains what the host must provide', async () => {
      t.mailProbes.egress = { ok: false, error: 'timed out' };
      const p = (await call('get', 'mail/preflight').expect(200)).body;
      expect(p.checks.find((c: any) => c.id === 'egress-25')).toMatchObject({ status: 'fail' });
      expect(p.checks.find((c: any) => c.id === 'egress-25').detail).toMatch(/blocked/);
      expect(p.checks.find((c: any) => c.id === 'public-ip').status).toBe('warn');
      expect(p.ports.map((x: any) => x.hostPort)).toEqual([25, 465, 993, 995]);
    });
  });

  describe('domains and DNS', () => {
    beforeEach(install);
    it('adds a domain and returns the records the server derived from its own keys', async () => {
      const r = await addDomain();
      expect(r.mode).toBe('external'); expect(r.records.map((x: any) => x.purpose).sort()).toEqual(['dkim', 'dkim', 'dmarc', 'mx', 'spf', 'srv', 'srv']);
      expect(r.records.find((x: any) => x.purpose === 'mx')).toMatchObject({ name: 'example.test', content: '10 mail.example.test.' });
      expect(r.records.every((x: any) => x.ok === false)).toBe(true); // nothing is published yet, and it says so
      await call('post', 'mail/domains', mail, { name: 'example.test' }).expect(409); await call('post', 'mail/domains', mail, { name: 'nope' }).expect(400);
      expect((await call('get', 'mail/domains').expect(200)).body.map((d: any) => d.name)).toEqual(['example.test']);
    });
    it('adopts the domain the server created for itself during setup instead of failing on a duplicate', async () => {
      expect(t.mailServer.domains.has('example.test')).toBe(true); // first-run setup made it
      const before = [...t.mailServer.domains.values()].find((d) => d.name === 'example.test')!.id;
      await addDomain(); expect(t.mailRepo.domains.get('example.test')!.providerId).toBe(before); expect(t.mailServer.domains.size).toBe(1);
    });
    it('external DNS: publishing is refused, and live checks light up once the records appear', async () => {
      await addDomain();
      await call('post', 'mail/domains/example.test/publish-dns').expect(400);
      t.answers.set('1.1.1.1|example.test|MX', ['10 mail.example.test']);
      const r = (await call('get', 'mail/domains/example.test/records').expect(200)).body;
      expect(r.records.find((x: any) => x.purpose === 'mx').ok).toBe(false); // Google's resolver still says missing
      t.answers.set('8.8.8.8|example.test|MX', ['10 mail.example.test.']);
      const r2 = (await call('get', 'mail/domains/example.test/records').expect(200)).body;
      expect(r2.records.find((x: any) => x.purpose === 'mx').ok).toBe(true);
    });
    it('hosted DNS: publishes by merging, leaving unrelated records alone', async () => {
      await call('post', 'dns/zones', root, { name: 'example.test' }).expect(201);
      await call('put', 'dns/zones/example.test/records', root, { name: '@', type: 'MX', ttl: 3600, records: [{ content: '20 backup.other.test.' }] }).expect(200);
      await call('put', 'dns/zones/example.test/records', root, { name: '@', type: 'TXT', ttl: 3600, records: [{ content: 'google-site-verification=abc' }, { content: 'v=spf1 include:old.test -all' }] }).expect(200);
      await call('put', 'dns/zones/example.test/records', root, { name: 'www', type: 'A', ttl: 3600, records: [{ content: '203.0.113.9' }] }).expect(200);
      const r = await addDomain(); expect(r.mode).toBe('managed');
      const pub = (await call('post', 'mail/domains/example.test/publish-dns').expect(200)).body;
      expect(pub.dnsPublished).toBe(true); expect(pub.changed).toBeGreaterThan(0);
      const sets = (type: string, name = 'example.test') => t.pdns.sets('example.test', type).find((s) => s.name === name)!.records.map((x) => x.content);
      expect(sets('MX')).toEqual(expect.arrayContaining(['20 backup.other.test.', '10 mail.example.test.'])); // the other MX host survives
      const txt = sets('TXT'); expect(txt).toContain('"google-site-verification=abc"'); expect(txt.some((c) => c.includes('v=spf1 mx -all'))).toBe(true); expect(txt.some((c) => c.includes('include:old.test'))).toBe(false); // one SPF only
      expect(sets('A', 'www.example.test')).toEqual(['203.0.113.9']);
      expect(sets('TXT', '_dmarc.example.test')[0]).toContain('v=DMARC1');
      const dkim = sets('TXT', '202601r._domainkey.example.test')[0]; expect(dkim).toContain('v=DKIM1; k=rsa'); expect(dkim.split('" "').length).toBeGreaterThan(1); // long key split into 255-byte strings
      // idempotent
      const again = (await call('post', 'mail/domains/example.test/publish-dns').expect(200)).body; expect(again.changed).toBe(0);
    });
    it('shows records as matching once the authoritative server answers', async () => {
      await call('post', 'dns/zones', root, { name: 'example.test' }).expect(201);
      await addDomain(); t.answers.set('authoritative|example.test|MX', ['10 mail.example.test']);
      const r = (await call('get', 'mail/domains/example.test/records').expect(200)).body;
      expect(r.records.find((x: any) => x.purpose === 'mx').results.map((x: any) => [x.server, x.status])).toEqual([['This server (PowerDNS)', 'match'], ['Cloudflare (1.1.1.1)', 'missing'], ['Google (8.8.8.8)', 'missing']]);
    });
    it('only removes a domain with no mailboxes, and takes its own DNS values with it', async () => {
      await call('post', 'dns/zones', root, { name: 'other.test' }).expect(201);
      await call('put', 'dns/zones/other.test/records', root, { name: '@', type: 'TXT', ttl: 3600, records: [{ content: 'keep-me' }] }).expect(200);
      await addDomain('other.test'); await call('post', 'mail/domains/other.test/publish-dns').expect(200); await box('alice', {}, 'other.test');
      await call('delete', 'mail/domains/other.test').expect(409);
      await call('delete', 'mail/mailboxes/alice@other.test').expect(200);
      await call('delete', 'mail/domains/other.test?removeDns=true').expect(200);
      expect(t.mailRepo.domains.has('other.test')).toBe(false); expect(t.mailServer.domains.has('other.test')).toBe(false);
      expect(t.pdns.sets('other.test', 'TXT').flatMap((s) => s.records.map((r) => r.content))).toEqual(['"keep-me"']);
      expect(t.pdns.sets('other.test', 'TXT').some((s) => s.name.startsWith('_dmarc'))).toBe(false);
    });
    it('refuses to remove the domain that hosts the server\'s own administrator account', async () => {
      await addDomain(); const r = await call('delete', 'mail/domains/example.test').expect(409); expect(r.body.error.message).toMatch(/administrator account/);
      expect(t.mailServer.domains.has('example.test')).toBe(true);
    });
  });

  describe('mailboxes', () => {
    beforeEach(async () => { await install(); await addDomain(); });
    it('creates with a generated password shown once, or with a chosen one', async () => {
      const a = await box('alice', { quotaMb: 100 });
      expect(a).toMatchObject({ email: 'alice@example.test', quotaMb: 100, suspended: false }); expect(a.generatedPassword).toHaveLength(20);
      expect([...t.mailServer.accounts.values()].find((x) => x.name === 'alice')!.password).toBe(a.generatedPassword);
      const b = await box('bob', { password: 'my-own-password-1' }); expect(b.generatedPassword).toBeUndefined();
      expect(JSON.stringify((await call('get', 'mail/mailboxes').expect(200)).body)).not.toMatch(/password|my-own/i);
      expect(t.audit.rows.some((r) => r.action === 'mail.mailbox.created')).toBe(true); expect(JSON.stringify(t.audit.rows)).not.toContain('my-own-password-1');
    });
    it('validates addresses, passwords and duplicates', async () => {
      const bad = (b: any) => call('post', 'mail/mailboxes', mail, b).expect(400);
      await bad({ localPart: 'a b', domain: 'example.test' }); await bad({ localPart: '.x', domain: 'example.test' }); await bad({ localPart: 'x', domain: 'example.test', password: 'short' }); await bad({ localPart: 'x', domain: 'example.test', password: 'has space in it 123' }); await bad({ localPart: 'x', domain: 'example.test', quotaMb: 0 });
      await call('post', 'mail/mailboxes', mail, { localPart: 'x', domain: 'other.test' }).expect(404);
      await box('alice'); await call('post', 'mail/mailboxes', mail, { localPart: 'ALICE', domain: 'example.test' }).expect(409);
    });
    it('changes password, quota and suspension, and can reset a password', async () => {
      await box('alice', { password: 'first-password-123' }); const acc = () => [...t.mailServer.accounts.values()].find((x) => x.name === 'alice')!;
      await call('patch', 'mail/mailboxes/alice@example.test', mail, { password: 'second-password-123' }).expect(200); expect(acc().password).toBe('second-password-123');
      expect((await call('patch', 'mail/mailboxes/alice@example.test', mail, { quotaMb: 50 }).expect(200)).body.quotaMb).toBe(50); expect(acc().quota).toBe(50 * 1048576);
      expect((await call('patch', 'mail/mailboxes/alice@example.test', mail, { suspended: true }).expect(200)).body.suspended).toBe(true);
      expect((await call('patch', 'mail/mailboxes/alice@example.test', mail, { suspended: false }).expect(200)).body.suspended).toBe(false);
      expect((await call('patch', 'mail/mailboxes/alice@example.test', mail, { quotaMb: null }).expect(200)).body.quotaMb).toBeNull();
      const r = (await call('post', 'mail/mailboxes/alice@example.test/reset-password').expect(200)).body; expect(acc().password).toBe(r.generatedPassword);
      await call('patch', 'mail/mailboxes/alice@example.test', mail, { admin: true }).expect(400); await call('patch', 'mail/mailboxes/nobody@example.test', mail, { suspended: true }).expect(404);
    });
    it('never lists, exposes or lets anyone touch the server\'s own administrator account', async () => {
      expect([...t.mailServer.accounts.values()].some((a) => a.name === 'admin')).toBe(true); // it exists on the server...
      expect((await call('get', 'mail/mailboxes').expect(200)).body).toEqual([]); // ...but not in the panel
      for (const [m, b] of [['patch', { suspended: true }], ['patch', { password: 'hijacked-password-1' }], ['delete', undefined], ['post', undefined]] as any[]) {
        await call(m, `mail/mailboxes/admin@example.test${m === 'post' ? '/reset-password' : ''}`, mail, b).expect(404);
      }
      await call('post', 'mail/mailboxes', mail, { localPart: 'admin', domain: 'example.test' }).expect(409);
      expect(t.mailServer.accounts.get('admin-acct')).toMatchObject({ suspended: false, password: t.mailServer.adminSecret });
    });
    it('shows usage and deletes', async () => {
      await box('alice', { quotaMb: 10 }); [...t.mailServer.accounts.values()].find((a) => a.name === 'alice')!.used = 2_097_152;
      expect((await call('get', 'mail/mailboxes?domain=example.test').expect(200)).body[0]).toMatchObject({ email: 'alice@example.test', usedBytes: 2_097_152, quotaMb: 10 });
      await call('delete', 'mail/mailboxes/alice@example.test').expect(200); await call('delete', 'mail/mailboxes/alice@example.test').expect(404);
      expect((await call('get', 'mail/mailboxes').expect(200)).body).toEqual([]);
    });
    it('audits changes without recording passwords', async () => {
      await box('alice', { password: 'audit-secret-1234' }); await call('patch', 'mail/mailboxes/alice@example.test', mail, { password: 'audit-secret-5678', suspended: true }).expect(200);
      expect(t.audit.rows.filter((r) => r.action.startsWith('mail.mailbox')).length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(t.audit.rows)).not.toMatch(/audit-secret/);
    });
  });

  describe('aliases, forwarders, catch-all, lists', () => {
    beforeEach(async () => { await install(); await addDomain(); await box('alice'); await box('bob'); });
    it('adds and removes aliases, refusing addresses already in use', async () => {
      const r = (await call('post', 'mail/mailboxes/alice@example.test/aliases', mail, { localPart: 'sales', domain: 'example.test' }).expect(201)).body;
      expect(r.aliases).toEqual(['sales@example.test']);
      await call('post', 'mail/mailboxes/bob@example.test/aliases', mail, { localPart: 'sales', domain: 'example.test' }).expect(409);
      await call('post', 'mail/mailboxes/bob@example.test/aliases', mail, { localPart: 'alice', domain: 'example.test' }).expect(409);
      await call('delete', 'mail/mailboxes/alice@example.test/aliases/sales@example.test').expect(200);
      await call('delete', 'mail/mailboxes/alice@example.test/aliases/sales@example.test').expect(404);
    });
    it('catch-all must point at something that exists, and can be cleared', async () => {
      expect((await call('get', 'mail/domains/example.test/catch-all').expect(200)).body.address).toBeNull();
      await call('put', 'mail/domains/example.test/catch-all', mail, { address: 'ghost@example.test' }).expect(400);
      await call('put', 'mail/domains/example.test/catch-all', mail, { address: 'not-an-email' }).expect(400);
      expect((await call('put', 'mail/domains/example.test/catch-all', mail, { address: 'Alice@example.test' }).expect(200)).body.address).toBe('alice@example.test');
      expect((await call('put', 'mail/domains/example.test/catch-all', mail, { address: null }).expect(200)).body.address).toBeNull();
    });
    it('forwarders deliver to local and external recipients and can be edited and deleted', async () => {
      const l = (await call('post', 'mail/lists', mail, { localPart: 'team', domain: 'example.test', recipients: ['alice@example.test', 'Ext@Gmail.com', 'ext@gmail.com'] }).expect(201)).body;
      expect(l).toMatchObject({ email: 'team@example.test', recipients: ['alice@example.test', 'ext@gmail.com'] });
      await call('post', 'mail/lists', mail, { localPart: 'team', domain: 'example.test', recipients: ['a@b.co'] }).expect(409);
      await call('post', 'mail/lists', mail, { localPart: 'alice', domain: 'example.test', recipients: ['a@b.co'] }).expect(409);
      await call('post', 'mail/lists', mail, { localPart: 'x', domain: 'example.test', recipients: ['nope'] }).expect(400); await call('post', 'mail/lists', mail, { localPart: 'x', domain: 'example.test', recipients: [] }).expect(400);
      expect((await call('put', 'mail/lists/team@example.test', mail, { recipients: ['bob@example.test'] }).expect(200)).body.recipients).toEqual(['bob@example.test']);
      expect((await call('get', 'mail/lists?domain=example.test').expect(200)).body).toHaveLength(1);
      await call('put', 'mail/domains/example.test/catch-all', mail, { address: 'team@example.test' }).expect(200);
      await call('delete', 'mail/lists/team@example.test').expect(200); await call('delete', 'mail/lists/team@example.test').expect(404);
    });
  });

  describe('queue', () => {
    beforeEach(install);
    it('lists, retries and deletes queued messages', async () => {
      t.mailServer.queue = [{ id: 'q1', from: 'a@example.test', recipients: [{ address: 'x@gmail.com', status: 'temp_fail' }], size: 1200, nextRetry: null, createdAt: null }];
      expect((await call('get', 'mail/queue').expect(200)).body[0]).toMatchObject({ id: 'q1', size: 1200 });
      await call('post', 'mail/queue/q1/retry').expect(200); expect(t.mailServer.queue[0].nextRetry).toBe('now');
      await call('post', 'mail/queue/nope/retry').expect(400);
      await call('delete', 'mail/queue/q1').expect(200); expect(t.mailServer.queue).toEqual([]);
    });
    it('a message the server is delivering right now answers 409 (try again), not a validation error', async () => {
      t.mailServer.queue = [{ id: 'q1', from: 'a@example.test', recipients: [], size: 1, nextRetry: null, createdAt: null }]; t.mailServer.queueBusy = true;
      expect((await call('delete', 'mail/queue/q1').expect(409)).body.error.message).toMatch(/retry later/); t.mailServer.queueBusy = false; await call('delete', 'mail/queue/q1').expect(200);
    });
    it('reports an unreachable mail server as 503', async () => { t.mailServer.down = true; await call('get', 'mail/queue').expect(503); });
  });

  describe('deliverability', () => {
    beforeEach(async () => { await install(); await addDomain(); });
    it('lists every problem with a fix, and carries the disclaimer', async () => {
      t.mailProbes.egress = { ok: false, error: 'timed out' };
      const r = (await call('get', 'mail/domains/example.test/deliverability').expect(200)).body;
      expect(r.summary).toBe('needs_attention'); expect(r.disclaimer).toMatch(/cannot guarantee/);
      const by = (id: string) => r.checks.find((c: any) => c.id === id);
      for (const id of ['mx', 'spf', 'dkim', 'dmarc']) expect(by(id)).toMatchObject({ status: 'fail' });
      expect(by('mx').fix).toMatch(/mail\.example\.test/); expect(by('egress-25').status).toBe('fail'); expect(by('smtp').status).toBe('pass'); expect(by('tls-cert').status).toBe('info');
      expect(t.mailProbes.ehlos).toEqual(['mail.example.test']); // greets with the server's own name: it ignores clients that greet with an invalid one
    });
    it('turns green when everything is published and visible', async () => {
      t.mailProbes.ptrs = ['mail.example.test'];
      const recs = (await call('get', 'mail/domains/example.test/records').expect(200)).body.records;
      for (const r of recs) for (const s of ['1.1.1.1', '8.8.8.8']) t.answers.set(`${s}|${r.name}|${r.type}`, [r.content]);
      t.answers.set('1.1.1.1|mail.example.test|A', ['203.0.113.10']);
      const r = (await call('get', 'mail/domains/example.test/deliverability').expect(200)).body;
      expect(r.checks.filter((c: any) => c.status === 'fail')).toEqual([]);
      expect(['ready', 'mostly_ready']).toContain(r.summary);
    });
    it('flags a missing STARTTLS offer, a dead SMTP port and block-listed addresses', async () => {
      t.mailProbes.smtpResult = { ok: true, banner: '220 x', starttls: false };
      expect((await call('get', 'mail/domains/example.test/deliverability').expect(200)).body.checks.find((c: any) => c.id === 'smtp').status).toBe('warn');
      t.mailProbes.smtpResult = { ok: false, banner: '', starttls: false, error: 'ECONNREFUSED' };
      expect((await call('get', 'mail/domains/example.test/deliverability').expect(200)).body.checks.find((c: any) => c.id === 'smtp')).toMatchObject({ status: 'fail' });
    });
  });

  describe('webmail', () => {
    beforeEach(async () => { await install(); });
    it('starts Roundcube on the apps and mail networks and refuses a second start', async () => {
      await call('put', 'mail/webmail', mail, { enabled: true }).expect(200);
      const run = t.agent.runs.find((r) => r.name === 'mail-webmail');
      expect(run).toMatchObject({ network: 'panel-apps', aliases: ['mail-webmail'], extraNetworks: ['panel-mail'] });
      expect(run.env).toMatchObject({ ROUNDCUBEMAIL_DEFAULT_HOST: 'ssl://mail-server', ROUNDCUBEMAIL_DEFAULT_PORT: '993' });
      expect(Object.values(run.env).join(' ')).not.toContain(t.mailServer.adminSecret); // webmail never gets the admin credential
      expect(run.command[0]).toBe('sh'); expect(run.command[2]).toMatch(/verify_peer.*false.*> \/var\/roundcube\/config\/panel\.php && exec \/docker-entrypoint\.sh apache2-foreground$/);
      await call('put', 'mail/webmail', mail, { enabled: true }).expect(200); expect(t.agent.runs.filter((r) => r.name === 'mail-webmail')).toHaveLength(1);
      expect((await call('get', 'mail/status').expect(200)).body.webmail.enabled).toBe(true);
    });
    it('serves webmail on a verified domain through nginx, and stops serving it when turned off', async () => {
      const d = (await call('post', 'domains', root, { name: 'webmail.example.test' }).expect(201)).body;
      await call('put', `mail/webmail/domains/${d.id}`, mail, { enabled: true }).expect(409); // webmail not running yet
      await call('put', 'mail/webmail', mail, { enabled: true }).expect(200);
      await call('put', `mail/webmail/domains/${d.id}`, mail, { enabled: true }).expect(400); // not verified
      await t.domainRepo.updateDomain(d.id, { status: 'verified' });
      await call('put', `mail/webmail/domains/${d.id}`, mail, { enabled: true }).expect(200);
      const conf = Object.values(t.agent.nginxLive).join('\n'); expect(conf).toContain('webmail.example.test'); expect(conf).toContain('mail-webmail');
      await call('put', 'mail/webmail', mail, { enabled: false }).expect(200); expect(t.agent.removedVolumes).not.toContain('panel-webmail-db'); // turning it off keeps users' preferences and contacts
      expect(Object.values(t.agent.nginxLive).join('\n')).not.toContain('mail-webmail'); expect(t.agent.removed).toContain('mail-webmail');
    });
    it('will not take over a domain that already serves the panel or an app', async () => {
      await call('put', 'mail/webmail', mail, { enabled: true }).expect(200);
      const d = (await call('post', 'domains', root, { name: 'panel.example.test' }).expect(201)).body; await t.domainRepo.updateDomain(d.id, { status: 'verified', isPanel: true });
      await call('put', `mail/webmail/domains/${d.id}`, mail, { enabled: true }).expect(409);
    });
    it('rolls the flag back when nginx rejects the configuration', async () => {
      await call('put', 'mail/webmail', mail, { enabled: true }).expect(200);
      const d = (await call('post', 'domains', root, { name: 'webmail.example.test' }).expect(201)).body; await t.domainRepo.updateDomain(d.id, { status: 'verified' });
      t.agent.nginxReject = 'bad config'; await call('put', `mail/webmail/domains/${d.id}`, mail, { enabled: true });
      expect((await t.domainRepo.getDomain(d.id))!.isWebmail).toBe(false);
    });
  });
});
