import request from 'supertest';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
describe('DNS zones and records', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let adm: string; let dev: string; let viewer: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, c = adm, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);
  const zone = async (name = 'example.com', body: any = {}) => (await call('post', 'dns/zones', adm, { name, ...body }).expect(201)).body;
  const rec = (z: string, body: any, c = adm) => call('put', `dns/zones/${z}/records`, c, body);

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('adm@x.io', PW, 'administrator'); await t.seed('dev@x.io', PW, 'developer'); await t.seed('v@x.io', PW, 'viewer');
    adm = await login('adm@x.io'); dev = await login('dev@x.io'); viewer = await login('v@x.io');
  });
  afterEach(() => t.app.close());

  describe('access control', () => {
    it('viewers read, managers write, only settings:manage changes nameserver settings', async () => {
      await zone(); await call('get', 'dns/zones', viewer).expect(200); await call('get', 'dns/zones/example.com', viewer).expect(200); await call('get', 'dns/zones/example.com/export', viewer).expect(200);
      await call('post', 'dns/zones', viewer, { name: 'x.com' }).expect(403); await rec('example.com', { name: 'a', type: 'A', records: [{ content: '1.1.1.1' }] }, viewer).expect(403);
      await call('delete', 'dns/zones/example.com', dev).expect(403); await call('put', 'dns/settings', dev, { nameservers: ['ns1.a.com'] }).expect(403);
      await request(http).get('/api/dns/zones').expect(401);
    });
  });

  describe('zones', () => {
    it('creates a zone with SOA, NS and an address record for an in-zone nameserver', async () => {
      process.env.X = ''; const z = await zone('example.com');
      expect(z.name).toBe('example.com');
      const soa = t.pdns.sets('example.com', 'SOA')[0].records[0].content; expect(soa).toMatch(/^ns1\.example\.com\. hostmaster\.example\.com\. 1 /);
      expect(t.pdns.sets('example.com', 'NS')[0].records.map((r) => r.content)).toEqual(['ns1.example.com.']);
    });
    it('uses configured nameservers and hostmaster; out-of-zone nameservers get no address record', async () => {
      await call('put', 'dns/settings', adm, { nameservers: ['ns1.hosting.net', 'ns2.hosting.net'], hostmaster: 'ops@hosting.net' }).expect(200);
      await zone('example.org'); expect(t.pdns.sets('example.org', 'NS')[0].records.map((r) => r.content)).toEqual(['ns1.hosting.net.', 'ns2.hosting.net.']);
      expect(t.pdns.sets('example.org', 'SOA')[0].records[0].content).toMatch(/^ns1\.hosting\.net\. ops\.hosting\.net\. 1 /); expect(t.pdns.sets('example.org', 'A')).toEqual([]);
      expect((await call('get', 'dns/settings').expect(200)).body).toEqual({ nameservers: ['ns1.hosting.net', 'ns2.hosting.net'], hostmaster: 'ops@hosting.net' });
      expect([...t.domainRepo.settings.values()][0]).toMatch(/^v1\./);
    });
    it('rejects bad names, duplicates and bad settings', async () => {
      for (const n of ['x', 'a b.com', '-a.com', 'a..com', 'http://a.com', '1.2.3.4']) await call('post', 'dns/zones', adm, { name: n }).expect(400);
      await zone(); await call('post', 'dns/zones', adm, { name: 'example.com' }).expect(409);
      await call('put', 'dns/settings', adm, { nameservers: ['bad host'] }).expect(400); await call('put', 'dns/settings', adm, { hostmaster: 'nope' }).expect(400); await call('put', 'dns/settings', adm, { evil: 1 }).expect(400);
    });
    it('lists, deletes and 404s', async () => {
      await zone('b.com'); await zone('a.com');
      expect((await call('get', 'dns/zones').expect(200)).body.map((z: any) => z.name)).toEqual(['a.com', 'b.com']);
      await call('delete', 'dns/zones/a.com').expect(200); await call('get', 'dns/zones/a.com').expect(404); await call('delete', 'dns/zones/a.com').expect(404);
    });
    it('reports the DNS server being down as 503, and status says so', async () => {
      t.pdns.down = true; expect((await call('get', 'dns/zones').expect(503)).body.error.message).toMatch(/unavailable/i);
      expect((await call('get', 'dns/status').expect(200)).body).toMatchObject({ available: false });
      t.pdns.down = false; expect((await call('get', 'dns/status').expect(200)).body).toMatchObject({ available: true, zones: 0 });
    });
  });

  describe('records', () => {
    it('creates every supported type with normalised content', async () => {
      await zone();
      const add = async (name: string, type: string, content: string, ttl = 300) => (await rec('example.com', { name, type, ttl, records: [{ content }] }).expect(200)).body;
      expect((await add('www', 'A', '192.0.2.1')).records[0].content).toBe('192.0.2.1'); await add('v6', 'AAAA', '2001:DB8::1'); await add('blog', 'CNAME', 'www');
      expect((await add('@', 'MX', '10 mail')).records[0].content).toBe('10 mail.example.com.'); expect((await add('@', 'TXT', 'v=spf1 -all')).records[0]).toMatchObject({ content: '"v=spf1 -all"', display: 'v=spf1 -all' });
      await add('_sip._tcp', 'SRV', '10 5 5060 sip.example.org.'); await add('@', 'CAA', '0 issue letsencrypt.org'); await add('1.2.0.192.in-addr', 'PTR', 'www.example.com.');
      expect(t.pdns.sets('example.com', 'CAA')[0].records[0].content).toBe('0 issue "letsencrypt.org"'); expect(t.pdns.sets('example.com', 'AAAA')[0].records[0].content).toBe('2001:db8::1');
      const view = (await call('get', 'dns/zones/example.com').expect(200)).body; expect(view.rrsets[0].type).toBe('SOA'); expect(view.rrsets[1]).toMatchObject({ type: 'NS', label: '@' });
      expect(view.rrsets.find((r: any) => r.type === 'A' && r.label === 'www')).toMatchObject({ name: 'www.example.com', ttl: 300 });
    });
    it('multiple values per name, and replace semantics', async () => {
      await zone(); await rec('example.com', { name: 'rr', type: 'A', records: [{ content: '1.1.1.1' }, { content: '2.2.2.2' }] }).expect(200);
      expect(t.pdns.sets('example.com', 'A')[0].records).toHaveLength(2); await rec('example.com', { name: 'rr', type: 'A', records: [{ content: '3.3.3.3' }] }).expect(200);
      expect(t.pdns.sets('example.com', 'A').find((s) => s.name === 'rr.example.com')!.records.map((r) => r.content)).toEqual(['3.3.3.3']);
    });
    it('validation errors are specific and nothing is sent to the DNS server', async () => {
      await zone(); const patches = t.pdns.patches.length;
      const bad = async (body: any, re: RegExp) => expect((await rec('example.com', body).expect(400)).body.error.message).toMatch(re);
      await bad({ name: 'a', type: 'A', records: [{ content: '999.1.1.1' }] }, /not a valid IPv4/); await bad({ name: 'a', type: 'MX', records: [{ content: 'mail.example.com' }] }, /MX must look like/);
      await bad({ name: 'a', type: 'A', ttl: 5, records: [{ content: '1.1.1.1' }] }, /TTL/); await bad({ name: 'other.org.', type: 'A', records: [{ content: '1.1.1.1' }] }, /outside the zone/);
      await bad({ name: '@', type: 'CNAME', records: [{ content: 'x.org.' }] }, /apex/); await bad({ name: 'a', type: 'TXT', records: [{ content: '   ' }] }, /empty/);
      await rec('example.com', { name: 'a', type: 'BOGUS', records: [{ content: 'x' }] }).expect(400); await rec('example.com', { name: 'a', type: 'A', records: [] }).expect(400);
      expect(t.pdns.patches.length).toBe(patches);
    });
    it('CNAME cannot coexist with other records at the same name', async () => {
      await zone(); await rec('example.com', { name: 'app', type: 'A', records: [{ content: '1.1.1.1' }] }).expect(200);
      expect((await rec('example.com', { name: 'app', type: 'CNAME', records: [{ content: 'x.example.org.' }] }).expect(400)).body.error.message).toMatch(/cannot share a name/);
      await rec('example.com', { name: 'cn', type: 'CNAME', records: [{ content: 'x.example.org.' }] }).expect(200);
      expect((await rec('example.com', { name: 'cn', type: 'TXT', records: [{ content: 'x' }] }).expect(400)).body.error.message).toMatch(/is a CNAME/);
    });
    it('delete removes the set; the SOA is protected; unknown records are 404', async () => {
      await zone(); await rec('example.com', { name: 'tmp', type: 'A', records: [{ content: '1.1.1.1' }] }).expect(200);
      await call('delete', 'dns/zones/example.com/records?name=tmp&type=A').expect(200); expect(t.pdns.sets('example.com', 'A')).toEqual([]);
      await call('delete', 'dns/zones/example.com/records?name=tmp&type=A').expect(404); await call('delete', 'dns/zones/example.com/records?name=@&type=SOA').expect(400); await call('delete', 'dns/zones/example.com/records?name=x').expect(400);
    });
    it('search and type filters', async () => {
      await zone(); await rec('example.com', { name: 'www', type: 'A', records: [{ content: '192.0.2.1' }] }); await rec('example.com', { name: 'api', type: 'A', records: [{ content: '192.0.2.2' }] }); await rec('example.com', { name: 'www', type: 'TXT', records: [{ content: 'hello' }] });
      const names = async (q: string) => (await call('get', `dns/zones/example.com?${q}`).expect(200)).body.rrsets.map((r: any) => `${r.label}/${r.type}`);
      expect(await names('q=www')).toEqual(['www/A', 'www/TXT']); expect(await names('q=192.0.2.2')).toEqual(['api/A']); expect(await names('type=TXT')).toEqual(['www/TXT']); expect(await names('q=nothing')).toEqual([]);
    });
    it('every change is audited', async () => {
      await zone(); await rec('example.com', { name: 'a', type: 'A', records: [{ content: '1.1.1.1' }] }); await call('delete', 'dns/zones/example.com/records?name=a&type=A');
      expect(t.audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['dns.zone.created', 'dns.record.set', 'dns.record.deleted']));
    });
  });

  describe('import / export', () => {
    const file = `$ORIGIN example.com.\n$TTL 1h\n@ IN SOA ns1 hostmaster 5 3h 1h 1w 1h\n@ IN A 192.0.2.1\nwww IN CNAME @\n@ IN MX 10 mail\nmail IN A 192.0.2.10\n@ IN TXT "v=spf1 mx -all"\nlist IN LOC 1 2 3\n`;
    it('exports a BIND file and imports it into another zone-state (round trip)', async () => {
      await zone(); await call('post', 'dns/zones/example.com/import', adm, { text: file }).expect(200);
      const text = (await call('get', 'dns/zones/example.com/export').expect(200)).text; expect(text).toContain('$ORIGIN example.com.'); expect(text).toMatch(/www\s+3600\s+IN\s+CNAME\s+example\.com\./); expect(text).toContain('"v=spf1 mx -all"');
      await zone('copy.com'); const copy = text.replace(/example\.com/g, 'copy.com');
      const r = (await call('post', 'dns/zones/copy.com/import', adm, { text: copy }).expect(200)).body; expect(r.added).toBeGreaterThanOrEqual(5);
      expect(t.pdns.sets('copy.com', 'MX')[0].records[0].content).toBe('10 mail.copy.com.');
    });
    it('imports, reports skipped lines, and never imports the SOA', async () => {
      await zone(); const r = (await call('post', 'dns/zones/example.com/import', adm, { text: file }).expect(200)).body;
      expect(r).toMatchObject({ added: 5, updated: 0, removed: 0 }); expect(r.skipped.map((s: any) => s.reason).join('|')).toMatch(/LOC.*not supported|SOA/);
      expect(t.pdns.sets('example.com', 'SOA')[0].records[0].content).toMatch(/ 1 10800/); // serial untouched
      expect(t.pdns.sets('example.com', 'A')[0].records[0].content).toBe('192.0.2.1');
      const again = (await call('post', 'dns/zones/example.com/import', adm, { text: file }).expect(200)).body; expect(again).toMatchObject({ added: 0, updated: 5 });
    });
    it('is all-or-nothing: one bad record imports nothing', async () => {
      await zone(); const patches = t.pdns.patches.length;
      const r = await call('post', 'dns/zones/example.com/import', adm, { text: '@ IN A 192.0.2.1\nbad IN A 999.9.9.9\nok IN A 192.0.2.2\n' }).expect(400);
      expect(r.body.error.message).toMatch(/Nothing was imported.*bad\.example\.com A/); expect(t.pdns.patches.length).toBe(patches); expect(t.pdns.sets('example.com', 'A')).toEqual([]);
      expect((await call('post', 'dns/zones/example.com/import', adm, { text: '@ IN A\n' }).expect(400)).body.error.message).toMatch(/Line 1/);
      await call('post', 'dns/zones/example.com/import', adm, { text: '$INCLUDE /etc/passwd\n' }).expect(400);
    });
    it('catches CNAME conflicts inside the file', async () => {
      await zone(); expect((await call('post', 'dns/zones/example.com/import', adm, { text: 'x IN A 1.1.1.1\nx IN CNAME y.example.org.\n' }).expect(400)).body.error.message).toMatch(/cannot share a name/);
    });
    it('replace mode removes records that are not in the file but keeps SOA and apex NS', async () => {
      await zone(); await rec('example.com', { name: 'old', type: 'A', records: [{ content: '9.9.9.9' }] }); await rec('example.com', { name: 'keep', type: 'A', records: [{ content: '8.8.8.8' }] });
      const r = (await call('post', 'dns/zones/example.com/import', adm, { text: 'keep IN A 8.8.4.4\nnew IN A 7.7.7.7\n', mode: 'replace' }).expect(200)).body;
      expect(r).toMatchObject({ added: 1, updated: 1, removed: 1 }); const names = t.pdns.sets('example.com', 'A').map((s) => s.name).sort(); expect(names).toEqual(['keep.example.com', 'new.example.com']);
      expect(t.pdns.sets('example.com', 'SOA')).toHaveLength(1); expect(t.pdns.sets('example.com', 'NS')).toHaveLength(1);
    });
    it('merge mode leaves other records alone; large files are refused', async () => {
      await zone(); await rec('example.com', { name: 'old', type: 'A', records: [{ content: '9.9.9.9' }] });
      await call('post', 'dns/zones/example.com/import', adm, { text: 'new IN A 7.7.7.7\n' }).expect(200); expect(t.pdns.sets('example.com', 'A')).toHaveLength(2);
      await call('post', 'dns/zones/example.com/import', adm, { text: 'x'.repeat(2_100_000) }).expect(400);
    });
  });

  describe('propagation check', () => {
    it('compares what each server answers with what the zone says', async () => {
      await zone(); await rec('example.com', { name: 'www', type: 'A', records: [{ content: '192.0.2.1' }] });
      t.answers.set('authoritative|www.example.com|A', ['192.0.2.1']); t.answers.set('1.1.1.1|www.example.com|A', ['192.0.2.1']); t.answers.set('8.8.8.8|www.example.com|A', ['198.51.100.9']);
      let r = (await call('get', 'dns/zones/example.com/check?name=www&type=A').expect(200)).body;
      expect(r.expected).toEqual(['192.0.2.1']); expect(r.results.map((x: any) => x.status)).toEqual(['match', 'match', 'differs']); expect(r.propagated).toBe(false);
      t.answers.set('8.8.8.8|www.example.com|A', ['192.0.2.1']); r = (await call('get', 'dns/zones/example.com/check?name=www&type=A').expect(200)).body; expect(r.propagated).toBe(true);
    });
    it('reports missing answers and unreachable servers per resolver, and normalises TXT/MX', async () => {
      await zone(); await rec('example.com', { name: '@', type: 'TXT', records: [{ content: 'hello world' }] }); t.answers.set('authoritative|example.com|TXT', ['hello world']); t.answers.set('1.1.1.1|example.com|TXT', new Error('timeout'));
      const r = (await call('get', 'dns/zones/example.com/check?name=@&type=TXT').expect(200)).body;
      expect(r.results.map((x: any) => x.status)).toEqual(['match', 'error', 'missing']); expect(r.results[1].error).toBe('timeout'); expect(r.expected).toEqual(['hello world']);
      await call('get', 'dns/zones/example.com/check?name=a&type=BOGUS').expect(400); await call('get', 'dns/zones/nope.com/check').expect(404);
    });
  });

  describe('delegation', () => {
    it('explains what to set at the registrar, including glue for in-zone nameservers', async () => {
      await zone(); const r = (await call('get', 'dns/zones/example.com/delegation').expect(200)).body;
      expect(r).toMatchObject({ status: 'not_delegated', expected: ['ns1.example.com'] }); expect(r.glue[0]).toMatchObject({ host: 'ns1.example.com', hasAddress: false });
      expect(r.issues.join(' ')).toMatch(/no A\/AAAA record/); expect(r.issues.join(' ')).toMatch(/at least two nameservers/); expect(r.issues.join(' ')).toMatch(/Set the nameservers for example\.com/);
    });
    it('detects delegated, partial and unknown states and glue that is not published yet', async () => {
      await zone('example.com', { nameservers: ['ns1.example.com', 'ns2.example.com'] });
      await rec('example.com', { name: 'ns1', type: 'A', records: [{ content: '203.0.113.5' }] }); await rec('example.com', { name: 'ns2', type: 'A', records: [{ content: '203.0.113.6' }] });
      t.answers.set('1.1.1.1|example.com|NS', ['ns1.example.com.', 'ns2.example.com.']); t.answers.set('1.1.1.1|ns1.example.com|A', ['203.0.113.5']);
      let r = (await call('get', 'dns/zones/example.com/delegation').expect(200)).body; expect(r.status).toBe('delegated'); expect(r.glue.map((g: any) => g.publishedMatches)).toEqual([true, false]);
      expect(r.issues.join(' ')).toMatch(/Register ns2\.example\.com → 203\.0\.113\.6 as a glue record/); expect(r.registrar.glue).toHaveLength(2);
      t.answers.set('1.1.1.1|example.com|NS', ['ns1.example.com.', 'ns.other.net.']); r = (await call('get', 'dns/zones/example.com/delegation').expect(200)).body; expect(r.status).toBe('partial'); expect(r.issues.join(' ')).toMatch(/should list exactly/);
      t.answers.set('1.1.1.1|example.com|NS', new Error('timeout')); expect((await call('get', 'dns/zones/example.com/delegation').expect(200)).body.status).toBe('unknown');
    });
  });
});
