import request from 'supertest';
import { AlertsService, MAX_RULES } from '../src/alerts/alerts.service';
import { RECOMMENDED, RULE_TYPE, RULE_TYPES, type Facts } from '../src/alerts/rules';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
const BASE: Facts = { now: new Date('2026-12-21T12:00:00Z'), agent: { ok: true }, host: { cpuPercent: 10, memPercent: 40, disks: [{ mount: '/', usedPercent: 50 }, { mount: '/data', usedPercent: 91 }] }, containers: [], domains: [], certs: [], backups: { configured: false, lastSuccessAt: null } };
const ev = (type: string, params: any, f: Partial<Facts> = {}) => RULE_TYPE.get(type)!.evaluate({ ...RULE_TYPE.get(type)!.defaults.params, ...params }, { ...BASE, ...f });
const subjects = (type: string, params: any, f: Partial<Facts> = {}) => ev(type, params, f).violations.map((v) => v.subject);

describe('rule types', () => {
  it('host rules compare with the limit, and say nothing when the host cannot be seen', () => {
    expect(subjects('host.cpu', { threshold: 90 }, { host: { ...BASE.host!, cpuPercent: 90 } })).toEqual(['host']); expect(subjects('host.cpu', { threshold: 90 })).toEqual([]);
    expect(subjects('host.memory', { threshold: 80 }, { host: { ...BASE.host!, memPercent: 81 } })).toEqual(['host']);
    expect(ev('host.cpu', { threshold: 1 }, { host: null }).known).toBe(false); expect(ev('host.disk', { threshold: 1 }, { host: null }).known).toBe(false);
    expect(ev('host.cpu', { threshold: 90 }, { host: { ...BASE.host!, cpuPercent: 93.456 } }).violations[0].summary).toBe('CPU use is 93.5% (limit 90%)');
  });
  it('disk: every disk over the limit, or just the named one', () => {
    expect(subjects('host.disk', { threshold: 85 })).toEqual(['disk:/data']); expect(subjects('host.disk', { threshold: 40 })).toEqual(['disk:/', 'disk:/data']);
    expect(subjects('host.disk', { threshold: 40, mount: '/' })).toEqual(['disk:/']); expect(subjects('host.disk', { threshold: 99 })).toEqual([]);
  });
  const c = (over: any) => ({ name: 'app-shop', owner: 'Application Shop', state: 'running', unhealthy: false, ...over });
  it('containers: down means stopped, gone or crashed; restarting and unhealthy are the other rule; finished one-shot jobs are fine', () => {
    const list = [c({}), c({ name: 'a', state: 'exited' }), c({ name: 'b', state: 'missing' }), c({ name: 'r', state: 'restarting' }), c({ name: 'u', unhealthy: true }), c({ name: 'j', state: 'completed' })];
    expect(subjects('container.down', {}, { containers: list })).toEqual(['container:a', 'container:b']);
    expect(subjects('container.unhealthy', {}, { containers: list })).toEqual(['container:r', 'container:u']);
    expect(ev('container.down', {}, { containers: list }).violations[1].summary).toBe('Application Shop (b) is missing');
    expect(ev('container.down', {}, { containers: null }).known).toBe(false);
  });
  it('websites, certificates, backups, agent', () => {
    expect(subjects('domain.unreachable', {}, { domains: [{ name: 'a.test', ok: true, detail: '' }, { name: 'b.test', ok: false, detail: 'HTTP 502' }] })).toEqual(['domain:b.test']);
    const certs = [{ domain: 'a.test', daysLeft: 30 }, { domain: 'b.test', daysLeft: 14 }, { domain: 'c.test', daysLeft: -2 }];
    expect(subjects('cert.expiring', { days: 14 }, { certs })).toEqual(['cert:b.test', 'cert:c.test']);
    expect(ev('cert.expiring', { days: 14 }, { certs }).violations.map((v) => v.summary)).toEqual(['The certificate for b.test expires in 14 days', 'The certificate for c.test expired 2 days ago']);
    const h = 3600_000; const now = BASE.now.getTime();
    expect(ev('backup.stale', { hours: 48 }, { backups: { configured: false, lastSuccessAt: null } })).toEqual({ known: true, violations: [] }); // nothing set up: nothing to be late
    expect(subjects('backup.stale', { hours: 48 }, { backups: { configured: true, lastSuccessAt: new Date(now - 47 * h) } })).toEqual([]);
    expect(subjects('backup.stale', { hours: 48 }, { backups: { configured: true, lastSuccessAt: new Date(now - 49 * h) } })).toEqual(['backups']);
    expect(ev('backup.stale', { hours: 48 }, { backups: { configured: true, lastSuccessAt: null } }).violations[0].summary).toBe('No backup has ever succeeded');
    expect(subjects('agent.unreachable', {}, { agent: { ok: false, error: 'timeout' } })).toEqual(['agent']); expect(subjects('agent.unreachable', {})).toEqual([]);
  });
  it('every type has valid defaults and the recommended set is valid', () => {
    for (const t of RULE_TYPES) expect(t.params.safeParse(t.defaults.params).success).toBe(true);
    for (const r of RECOMMENDED) expect(RULE_TYPE.get(r.type)!.params.safeParse({ ...RULE_TYPE.get(r.type)!.defaults.params, ...r.params }).success).toBe(true);
  });
});

describe('alerts', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let admin: string; let viewer: string; let dev: string; let svc: AlertsService; let adminId: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'patch' | 'delete', path: string, c = admin, body?: any) => (request(http) as any)[m]('/api/alerts' + (path ? '/' + path : '')).set('Cookie', c).send(body);
  const TG = { botToken: '123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '-100123' };
  const channel = async (over: any = {}) => (await call('post', 'channels', admin, { name: 'Ops chat', kind: 'telegram', config: TG, ...over }).expect(201)).body;
  const rule = async (over: any = {}) => (await call('post', 'rules', admin, { name: 'CPU', type: 'host.cpu', params: { threshold: 90 }, durationMin: 5, repeatMin: 60, severity: 'critical', ...over }).expect(201)).body;
  const cpu = (n: number) => { t.factsState.facts = { ...t.factsState.healthy(), host: { cpuPercent: n, memPercent: 10, disks: [] } }; };
  let T0 = Date.now(); const at = (min: number) => new Date(T0 + min * 60_000); // simulated minutes from the start of the test, on the real clock the service also uses for silences and retries
  const sent = () => t.wh.posts.filter((p) => p.url.includes('api.telegram.org'));
  const alertsOf = async () => (await call('get', '').expect(200)).body;

  beforeEach(async () => {
    T0 = Date.now(); t = await makeApp(); http = t.app.getHttpServer(); svc = t.app.get(AlertsService);
    await t.seed('adm@x.io', PW, 'administrator'); await t.seed('v@x.io', PW, 'viewer'); await t.seed('dev@x.io', PW, 'developer');
    admin = await login('adm@x.io'); viewer = await login('v@x.io'); dev = await login('dev@x.io'); adminId = (await t.users.findByEmail('adm@x.io'))!.id;
  });
  afterEach(() => t.app.close());

  describe('who may do what', () => {
    it('viewers can look at alerts and rules; only managers see channels or change anything; developers see nothing; tokens cannot manage', async () => {
      for (const p of ['', 'summary', 'types', 'rules']) { await call('get', p, viewer).expect(200); await call('get', p, dev).expect(403); }
      await call('get', 'channels', viewer).expect(403); await call('post', 'rules', viewer, { name: 'x', type: 'host.cpu' }).expect(403); await call('post', 'rules/recommended', viewer).expect(403);
      await call('post', 'channels', viewer, { name: 'x', kind: 'telegram', config: TG }).expect(403); await call('get', '', admin).expect(200);
      await request(http).get('/api/alerts').expect(401);
      await request(http).post('/api/tokens').set('Cookie', admin).send({ name: 't', scopes: ['alerts:manage'] }).expect(400);
      const tok = (await request(http).post('/api/tokens').set('Cookie', admin).send({ name: 't', scopes: ['alerts:view'] }).expect(201)).body.token;
      await request(http).get('/api/alerts').set('Authorization', `Bearer ${tok}`).expect(200);
      await request(http).get('/api/alerts/channels').set('Authorization', `Bearer ${tok}`).expect(403);
    });
  });

  describe('rules and channels', () => {
    it('validates rule types, limits and channels', async () => {
      for (const b of [{ name: 'x', type: 'nope' }, { name: '', type: 'host.cpu' }, { name: 'x', type: 'host.cpu', params: { threshold: 0 } }, { name: 'x', type: 'host.cpu', params: { threshold: 101 } }, { name: 'x', type: 'host.cpu', params: { threshold: 90, extra: 1 } },
        { name: 'x', type: 'host.cpu', durationMin: -1 }, { name: 'x', type: 'host.cpu', repeatMin: 3 }, { name: 'x', type: 'host.cpu', channelIds: ['not-a-uuid'] }, { name: 'x', type: 'host.cpu', channelIds: ['00000000-0000-4000-8000-000000000000'] }, { name: 'x', type: 'host.cpu', severity: 'urgent' }, { name: 'x', type: 'container.down', params: { threshold: 5 } }, { name: 'x', type: 'cert.expiring', params: { days: 0 } }])
        await call('post', 'rules', admin, b).expect(400);
      const r = await rule({ type: 'cert.expiring', params: {}, name: 'Certs' }); expect(r.params).toEqual({ days: 14 }); // defaults filled in
      await call('patch', `rules/${r.id}`, admin, { params: { days: 200 } }).expect(400); expect((await call('patch', `rules/${r.id}`, admin, { params: { days: 7 }, severity: 'info' }).expect(200)).body).toMatchObject({ params: { days: 7 }, severity: 'info' });
      await call('patch', 'rules/00000000-0000-4000-8000-000000000000', admin, { name: 'x' }).expect(404);
    });
    it('limits the number of rules', async () => {
      for (let i = 0; i < MAX_RULES; i++) await t.alertRepo.createRule({ name: `r${i}`, type: 'host.cpu', params: { threshold: 90 }, severity: 'info', durationMin: 0, repeatMin: 0, channelIds: [], createdBy: null });
      await call('post', 'rules', admin, { name: 'one more', type: 'host.cpu' }).expect(400);
    });
    it('adds the recommended rules once', async () => {
      expect((await call('post', 'rules/recommended').expect(201)).body.created).toBe(RECOMMENDED.length); expect((await call('post', 'rules/recommended').expect(201)).body.created).toBe(0);
      expect((await call('get', 'rules').expect(200)).body).toHaveLength(RECOMMENDED.length);
    });
    it('checks channel settings, keeps secrets encrypted, and never shows them', async () => {
      for (const b of [{ kind: 'telegram', config: { botToken: 'nope', chatId: '1' } }, { kind: 'telegram', config: { ...TG, chatId: 'abc def' } }, { kind: 'discord', config: { url: 'https://evil.example.com/api/webhooks/1/x' } }, { kind: 'discord', config: { url: 'http://discord.com/api/webhooks/1/x' } },
        { kind: 'email', config: { host: 'smtp.example.com', port: 587, from: 'a@example.com', to: ['b@example.com'], username: 'u', password: 'p', security: 'none' } }, { kind: 'email', config: { host: 'smtp.example.com', port: 587, from: 'bad', to: ['b@example.com'] } }, { kind: 'email', config: { host: 'smtp.example.com', port: 587, from: 'a@example.com', to: [] } }, { kind: 'email', config: { host: 'a b', port: 587, from: 'a@example.com', to: ['b@example.com'] } }, { kind: 'sms', config: {} }])
        await call('post', 'channels', admin, { name: 'x', ...b }).expect(400);
      const tg = await channel(); const em = await channel({ name: 'Mail', kind: 'email', config: { host: 'smtp.example.com', port: 587, security: 'starttls', username: 'bot', password: 'SMTP-SECRET-PW', from: 'panel@example.com', to: ['ops@example.com'] } });
      const dc = await channel({ name: 'Discord', kind: 'discord', config: { url: 'https://discord.com/api/webhooks/123/SECRETDISCORDTOKEN' } });
      const listed = JSON.stringify((await call('get', 'channels').expect(200)).body);
      for (const s of [TG.botToken, 'SMTP-SECRET-PW', 'SECRETDISCORDTOKEN']) { expect(listed).not.toContain(s); expect(JSON.stringify(t.audit.rows)).not.toContain(s); expect([...t.alertRepo.channels.values()].some((c) => c.configEnc.includes(s))).toBe(false); }
      expect(JSON.parse(listed).map((c: any) => c.description)).toEqual(['Telegram chat -100123', 'Email to ops@example.com via smtp.example.com:587', 'Discord (discord.com)']); expect([tg, em, dc].every((c) => !JSON.stringify(c).includes('config'))).toBe(true);
    });
    it('checks the address of a Discord webhook or mail host like other notifications do', async () => {
      t.hooks.guardError = 'that address is on a private network';
      await call('post', 'channels', admin, { name: 'x', kind: 'discord', config: { url: 'https://discord.com/api/webhooks/1/x' } }).expect(400);
      await call('post', 'channels', admin, { name: 'x', kind: 'email', config: { host: 'mail.internal', port: 25, from: 'a@example.com', to: ['b@example.com'] } }).expect(400);
    });
    it('deleting a channel removes it from the rules that used it', async () => {
      const c = await channel(); const r = await rule({ channelIds: [c.id] }); await call('delete', `channels/${c.id}`).expect(200);
      expect((await call('get', 'rules').expect(200)).body.find((x: any) => x.id === r.id).channelIds).toEqual([]);
    });
    it('turning a rule off or changing it ends its open alerts without telling anyone', async () => {
      const c = await channel(); const r = await rule({ channelIds: [c.id], durationMin: 0 }); cpu(95); await svc.evaluate(at(0)); await svc.deliverDue(at(0)); expect(sent()).toHaveLength(1);
      await call('patch', `rules/${r.id}`, admin, { enabled: false }).expect(200); await svc.evaluate(at(1)); await svc.deliverDue(at(1));
      expect(sent()).toHaveLength(1); expect((await alertsOf()).firing).toHaveLength(0); expect((await alertsOf()).resolved[0].summary).toMatch(/turned off/);
    });
  });

  describe('firing and resolving', () => {
    it('waits out the duration, then notifies once; repeats while it lasts; tells when it clears', async () => {
      const c = await channel(); const r = await rule({ channelIds: [c.id] }); cpu(95);
      await svc.evaluate(at(0)); expect((await alertsOf()).pending).toHaveLength(1); expect((await alertsOf()).firing).toHaveLength(0);
      await svc.evaluate(at(4)); await svc.deliverDue(at(4)); expect(sent()).toHaveLength(0);
      await svc.evaluate(at(5)); await svc.deliverDue(at(5));
      expect((await alertsOf()).firing[0]).toMatchObject({ rule: 'CPU', subject: 'host', severity: 'critical', summary: 'CPU use is 95% (limit 90%)', state: 'firing' });
      expect(sent()).toHaveLength(1); const body = JSON.parse(sent()[0].raw); expect(body.chat_id).toBe('-100123'); expect(body.text).toContain('CRITICAL: CPU'); expect(body.text).toContain('CPU use is 95%');
      expect(sent()[0].url).toBe(`https://api.telegram.org/bot${TG.botToken}/sendMessage`);
      await svc.evaluate(at(30)); await svc.deliverDue(at(30)); expect(sent()).toHaveLength(1); // not due again yet
      await svc.evaluate(at(66)); await svc.deliverDue(at(66)); expect(sent()).toHaveLength(2); expect(JSON.parse(sent()[1].raw).text).toContain('still firing');
      cpu(10); await svc.evaluate(at(67)); await svc.deliverDue(at(67)); expect((await alertsOf()).firing).toHaveLength(1); expect(sent()).toHaveLength(2); // one good reading is not enough
      await svc.evaluate(at(68)); await svc.deliverDue(at(68)); expect((await alertsOf()).firing).toHaveLength(0); expect((await alertsOf()).resolved[0]).toMatchObject({ rule: 'CPU', state: 'resolved' });
      expect(sent()).toHaveLength(3); expect(JSON.parse(sent()[2].raw).text).toContain('RESOLVED: CPU'); expect(r.id).toBeTruthy();
    });
    it('a problem that goes away before its duration is forgotten without a word', async () => {
      const c = await channel(); await rule({ channelIds: [c.id] }); cpu(95); await svc.evaluate(at(0)); cpu(10); await svc.evaluate(at(2)); await svc.deliverDue(at(2));
      expect(await alertsOf()).toMatchObject({ firing: [], pending: [], resolved: [] }); expect(sent()).toHaveLength(0);
    });
    it('what cannot be seen neither fires nor clears', async () => {
      const c = await channel(); await rule({ channelIds: [c.id], durationMin: 0 }); cpu(95); await svc.evaluate(at(0));
      t.factsState.facts = { ...t.factsState.healthy(), agent: { ok: false, error: 'down' }, host: null }; await svc.evaluate(at(1)); await svc.evaluate(at(2)); await svc.evaluate(at(3));
      expect((await alertsOf()).firing).toHaveLength(1); // still firing, not "resolved" just because the host cannot be read
    });
    it('tracks each subject on its own', async () => {
      await rule({ type: 'host.disk', params: { threshold: 80 }, durationMin: 0, name: 'Disk' });
      t.factsState.facts = { ...t.factsState.healthy(), host: { cpuPercent: 1, memPercent: 1, disks: [{ mount: '/', usedPercent: 90 }, { mount: '/data', usedPercent: 85 }] } }; await svc.evaluate(at(0));
      expect((await alertsOf()).firing.map((a: any) => a.subject).sort()).toEqual(['disk:/', 'disk:/data']);
      t.factsState.facts = { ...t.factsState.healthy(), host: { cpuPercent: 1, memPercent: 1, disks: [{ mount: '/', usedPercent: 90 }, { mount: '/data', usedPercent: 10 }] } }; await svc.evaluate(at(1)); await svc.evaluate(at(2));
      expect((await alertsOf()).firing.map((a: any) => a.subject)).toEqual(['disk:/']); expect((await alertsOf()).resolved.map((a: any) => a.subject)).toEqual(['disk:/data']);
      expect(await svc.summary()).toEqual({ firing: 1, critical: 1, pending: 0 });
    });
    it('a silenced alert stays visible but sends nothing, repeats or resolution included', async () => {
      const c = await channel(); await rule({ channelIds: [c.id], durationMin: 0 }); cpu(95); await svc.evaluate(at(0)); await svc.deliverDue(at(0)); expect(sent()).toHaveLength(1);
      const id = (await alertsOf()).firing[0].id; await call('post', `${id}/silence`, admin, { minutes: 4 }).expect(400); await call('post', `${id}/silence`, admin, { minutes: 120 }).expect(200);
      await svc.evaluate(at(61)); await svc.deliverDue(at(61)); cpu(10); await svc.evaluate(at(62)); await svc.evaluate(at(63)); await svc.deliverDue(at(63));
      expect(sent()).toHaveLength(1); expect((await alertsOf()).resolved).toHaveLength(1);
      await call('post', 'nope/silence', admin, { minutes: 10 }).expect(404);
    });
    it('the dashboard summary counts firing alerts that are not silenced', async () => {
      await rule({ durationMin: 0 }); cpu(95); await svc.evaluate(at(0)); expect((await call('get', 'summary').expect(200)).body).toEqual({ firing: 1, critical: 1, pending: 0 });
      await call('post', `${(await alertsOf()).firing[0].id}/silence`, admin, { minutes: 60 }).expect(200); expect((await call('get', 'summary').expect(200)).body.firing).toBe(0);
    });
    it('tells webhooks when an alert fires and when it resolves (not on repeats)', async () => {
      const w = (await request(http).post('/api/webhooks').set('Cookie', admin).send({ name: 'hook', url: 'https://hooks.example.com/x', events: ['alert.firing', 'alert.resolved'] }).expect(201)).body;
      await rule({ durationMin: 0 }); cpu(95); await svc.evaluate(at(0)); await svc.evaluate(at(70)); cpu(10); await svc.evaluate(at(71)); await svc.evaluate(at(72)); await t.app.get((await import('../src/webhooks/webhooks.service')).WebhooksService).whenIdle();
      const posts = t.wh.posts.filter((p) => p.url === 'https://hooks.example.com/x').map((p) => JSON.parse(p.raw)); expect(posts.map((p) => p.type)).toEqual(['alert.firing', 'alert.resolved']);
      expect(posts[0].data).toMatchObject({ rule: 'CPU', type: 'host.cpu', severity: 'critical', subject: 'host', summary: 'CPU use is 95% (limit 90%)' }); expect(w.id).toBeTruthy();
    });
    it('the host agent being down is its own alert while container rules wait', async () => {
      await rule({ name: 'Agent', type: 'agent.unreachable', params: {}, durationMin: 0 }); await rule({ name: 'Down', type: 'container.down', params: {}, durationMin: 0 });
      t.factsState.facts = { ...t.factsState.healthy(), agent: { ok: false, error: 'Host agent unavailable' }, host: null, containers: null }; await svc.evaluate(at(0));
      expect((await alertsOf()).firing.map((a: any) => [a.rule, a.summary])).toEqual([['Agent', 'The host agent is not answering (Host agent unavailable)']]);
    });
  });

  describe('delivery', () => {
    it('retries a failed message, then gives up, and shows what went wrong', async () => {
      const c = await channel(); await rule({ channelIds: [c.id], durationMin: 0 }); t.wh.script.push(new Error('connect ETIMEDOUT'), 500); cpu(95); await svc.evaluate(at(0));
      await svc.deliverDue(at(0)); let n = [...t.alertRepo.notes.values()][0]; expect(n).toMatchObject({ status: 'pending', attempts: 1, lastError: 'connect ETIMEDOUT' }); expect(n.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(55_000);
      await svc.deliverDue(at(0)); expect([...t.alertRepo.notes.values()][0].attempts).toBe(1); // not due yet
      await t.alertRepo.updateNotification(n.id, { nextAttemptAt: new Date(Date.now() - 1) }); await svc.deliverDue(new Date()); n = [...t.alertRepo.notes.values()][0]; expect(n).toMatchObject({ attempts: 2, status: 'pending', lastError: 'Telegram answered 500' });
      await t.alertRepo.updateNotification(n.id, { nextAttemptAt: new Date(Date.now() - 1) }); await svc.deliverDue(new Date()); expect([...t.alertRepo.notes.values()][0]).toMatchObject({ status: 'sent', attempts: 3 });
      t.wh.status = 500; t.wh.script.length = 0; cpu(10); await svc.evaluate(at(1)); await svc.evaluate(at(2));
      for (let i = 0; i < 3; i++) { const p = [...t.alertRepo.notes.values()].find((x) => x.kind === 'resolved' && x.status === 'pending'); if (!p) break; await t.alertRepo.updateNotification(p.id, { nextAttemptAt: new Date(Date.now() - 1) }); await svc.deliverDue(new Date()); }
      expect([...t.alertRepo.notes.values()].find((x) => x.kind === 'resolved')).toMatchObject({ status: 'dead', attempts: 3 });
      expect((await alertsOf()).resolved[0].notifications.find((n: any) => n.kind === 'resolved')).toMatchObject({ kind: 'resolved', status: 'dead', lastError: 'Telegram answered 500' });
    });
    it('does not send to a channel that was turned off or deleted meanwhile', async () => {
      const c = await channel(); await rule({ channelIds: [c.id], durationMin: 0 }); cpu(95); await svc.evaluate(at(0));
      await call('patch', `channels/${c.id}`, admin, { enabled: false }).expect(200); await svc.deliverDue(at(0));
      expect(sent()).toHaveLength(0); expect([...t.alertRepo.notes.values()][0]).toMatchObject({ status: 'dead', lastError: 'The channel is turned off' });
    });
    it('sends email through the SMTP settings and Discord to its webhook', async () => {
      const em = await channel({ name: 'Mail', kind: 'email', config: { host: 'smtp.example.com', port: 587, username: 'bot', password: 'pw', from: 'panel@example.com', to: ['ops@example.com'] } });
      const dc = await channel({ name: 'D', kind: 'discord', config: { url: 'https://discord.com/api/webhooks/1/tok' } });
      await rule({ channelIds: [em.id, dc.id], durationMin: 0, name: 'Disk', type: 'host.disk', params: { threshold: 80 } });
      t.factsState.facts = { ...t.factsState.healthy(), host: { cpuPercent: 1, memPercent: 1, disks: [{ mount: '/', usedPercent: 91 }] } }; await svc.evaluate(at(0)); await svc.deliverDue(at(0));
      expect(t.mailer.sent).toHaveLength(1); expect(t.mailer.sent[0].cfg).toMatchObject({ host: 'smtp.example.com', port: 587, security: 'starttls', username: 'bot', to: ['ops@example.com'] }); expect(t.mailer.sent[0].m.subject).toMatch(/CRITICAL: Disk/); expect(t.mailer.sent[0].m.text).toContain('/ is 91% full');
      const d = t.wh.posts.find((p) => p.url === 'https://discord.com/api/webhooks/1/tok')!; expect(JSON.parse(d.raw).content).toContain('/ is 91% full');
    });
    it('tests a channel on demand and reports the reason when it fails', async () => {
      const c = await channel(); expect((await call('post', `channels/${c.id}/test`).expect(200)).body).toEqual({ ok: true }); expect(JSON.parse(sent()[0].raw).text).toContain('Test notification');
      t.wh.status = 401; expect((await call('post', `channels/${c.id}/test`).expect(200)).body).toEqual({ ok: false, error: 'Telegram answered 401' });
      const em = await channel({ name: 'Mail', kind: 'email', config: { host: 'smtp.example.com', port: 587, from: 'panel@example.com', to: ['ops@example.com'] } });
      t.mailer.error = new Error('Recipient ops@example.com: 550 no such user'); expect((await call('post', `channels/${em.id}/test`).expect(200)).body).toEqual({ ok: false, error: 'Recipient ops@example.com: 550 no such user' });
      t.hooks.guardError = 'that address is on a private network'; t.mailer.error = undefined; expect((await call('post', `channels/${em.id}/test`).expect(200)).body.ok).toBe(false); expect(t.mailer.sent).toHaveLength(0); // checked again at send time
    });
  });
});
