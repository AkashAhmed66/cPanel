import request from 'supertest';
import { AuditService } from '../src/audit/audit.service';
import { WEBHOOK_EVENTS } from '../src/webhooks/events';
import { SECRET_PREFIX, sign, verify } from '../src/webhooks/signature';
import { MAX_WEBHOOKS, WebhooksService } from '../src/webhooks/webhooks.service';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
const URL1 = 'https://hooks.example.com/services/T000/B000/SECRETPATHTOKEN';

describe('signatures', () => {
  it('match the Standard Webhooks reference example, so ordinary verification libraries accept them', () => {
    expect(sign('whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', 'msg_p5jXN8AQM9LWM0D4loKWxJek', 1614265330, '{"test": 2432232314}')).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  });
  it('are rejected when anything differs: body, secret, id, timestamp (replay)', () => {
    const secret = 'whsec_' + Buffer.from('k'.repeat(32)).toString('base64'); const now = 1_700_000_000_000; const ts = Math.floor(now / 1000);
    const headers = { 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': sign(secret, 'msg_1', ts, '{"a":1}') };
    expect(verify(secret, headers, '{"a":1}', 300, now)).toBe(true);
    expect(verify(secret, headers, '{"a":2}', 300, now)).toBe(false);
    expect(verify('whsec_' + Buffer.from('z'.repeat(32)).toString('base64'), headers, '{"a":1}', 300, now)).toBe(false);
    expect(verify(secret, { ...headers, 'webhook-id': 'msg_2' }, '{"a":1}', 300, now)).toBe(false);
    expect(verify(secret, headers, '{"a":1}', 300, now + 301_000)).toBe(false);
    expect(verify(secret, { ...headers, 'webhook-signature': 'v1,AAAA' }, '{"a":1}', 300, now)).toBe(false);
    expect(verify(secret, { ...headers, 'webhook-signature': 'v1,AAAA ' + headers['webhook-signature'] }, '{"a":1}', 300, now)).toBe(true); // several signatures may be listed
  });
});

describe('webhooks', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let admin: string; let dev: string; let viewer: string; let adminId: string; let svc: WebhooksService; let audit: AuditService;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'patch' | 'delete', path: string, c = admin, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);
  const create = async (over: any = {}) => (await call('post', 'webhooks', admin, { name: 'CI', url: URL1, events: ['app.deploy.succeeded', 'backup.failed'], ...over }).expect(201)).body;
  const emit = async (action: string, meta: any = {}, target: string | null = 'app-1') => { await audit.record({ actorId: adminId, action, target, meta }); await svc.whenIdle(); };
  const deliveries = (id: string) => t.webhookRepo.listDeliveries(id, 100);

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer(); svc = t.app.get(WebhooksService); audit = t.app.get(AuditService);
    await t.seed('adm@x.io', PW, 'administrator'); await t.seed('dev@x.io', PW, 'developer'); await t.seed('v@x.io', PW, 'viewer');
    admin = await login('adm@x.io'); dev = await login('dev@x.io'); viewer = await login('v@x.io'); adminId = (await t.users.findByEmail('adm@x.io'))!.id;
  });
  afterEach(() => t.app.close());

  describe('who may use them', () => {
    it('administrators manage them; developers and viewers see nothing; tokens never reach them', async () => {
      await call('get', 'webhooks', admin).expect(200); await call('get', 'webhooks/events', admin).expect(200);
      for (const c of [dev, viewer]) { await call('get', 'webhooks', c).expect(403); await call('post', 'webhooks', c, { name: 'x', url: URL1, events: ['backup.failed'] }).expect(403); }
      await request(http).get('/api/webhooks').expect(401);
      const tok = (await call('post', 'tokens', admin, { name: 't', scopes: ['apps:view'] }).expect(201)).body.token;
      expect((await request(http).get('/api/webhooks').set('Authorization', `Bearer ${tok}`).expect(403)).body.error.message).toMatch(/signed-in/i);
      for (const s of ['webhooks:view', 'webhooks:manage']) await call('post', 'tokens', admin, { name: 't', scopes: [s] }).expect(400);
    });
  });

  describe('creating', () => {
    it('shows the signing secret once and stores it encrypted', async () => {
      const w = await create();
      expect(w.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/); expect(w).toMatchObject({ name: 'CI', url: URL1, enabled: true, events: ['app.deploy.succeeded', 'backup.failed'] });
      const rec = (await t.webhookRepo.list())[0]; expect(rec.secretEnc).not.toContain(w.secret); expect(t.secrets.decrypt(rec.secretEnc)).toBe(w.secret);
      expect(JSON.stringify((await call('get', 'webhooks').expect(200)).body)).not.toContain(w.secret.slice(SECRET_PREFIX.length));
      expect(JSON.stringify((await call('get', `webhooks/${w.id}`).expect(200)).body)).not.toContain('secret');
    });
    it('checks the address the way notifications do, and the events against the catalog', async () => {
      t.hooks.guardError = 'that address is on a private network'; await call('post', 'webhooks', admin, { name: 'x', url: 'http://10.0.0.5/h', events: ['backup.failed'] }).expect(400); t.hooks.guardError = undefined;
      for (const b of [{ name: '', url: URL1, events: ['backup.failed'] }, { name: 'x', url: 'x', events: ['backup.failed'] }, { name: 'x', url: URL1, events: [] }, { name: 'x', url: URL1, events: ['auth.login.success'] }, { name: 'x', url: URL1, events: ['*'] }, { name: 'x', url: URL1, events: ['backup.failed'], secret: 'mine' }, { name: 'x', url: URL1 }])
        await call('post', 'webhooks', admin, b).expect(400);
      expect(await t.webhookRepo.list()).toHaveLength(0);
    });
    it('limits how many there are', async () => {
      for (let i = 0; i < MAX_WEBHOOKS; i++) await create({ name: `h${i}` });
      await call('post', 'webhooks', admin, { name: 'one more', url: URL1, events: ['backup.failed'] }).expect(400);
    });
    it('keeps the address (it may carry a secret) out of the audit log, and records the host', async () => {
      await create();
      const rows = JSON.stringify(t.audit.rows); expect(rows).not.toContain('SECRETPATHTOKEN'); expect(rows).toContain('hooks.example.com');
    });
    it('offers a catalog that holds nothing about sign-ins, passwords or tokens', () => {
      expect(WEBHOOK_EVENTS.map((e) => e.name).filter((n) => /^(auth|token|user|role|terminal|permission)\./.test(n))).toEqual([]);
    });
  });

  describe('delivering events', () => {
    it('sends a signed, well-formed request for an event the endpoint asked for, and only that', async () => {
      const w = await create();
      await emit('app.deploy.succeeded', { name: 'Shop', number: 4 });
      await emit('app.deploy.failed', {}); await emit('auth.login.success', { email: 'x' }); await emit('db.created', {});
      expect(t.wh.posts).toHaveLength(1);
      const p = t.wh.posts[0]; const body = JSON.parse(p.raw);
      expect(p.url).toBe(URL1);
      expect(body).toMatchObject({ type: 'app.deploy.succeeded', target: 'app-1', data: { name: 'Shop', number: 4 }, actor: { id: adminId, email: 'adm@x.io' } });
      expect(body.id).toMatch(/^evt_/); expect(new Date(body.createdAt).getTime()).toBeGreaterThan(Date.now() - 5000);
      expect(p.headers).toMatchObject({ 'content-type': 'application/json', 'x-panel-event': 'app.deploy.succeeded' });
      expect(verify(w.secret, p.headers, p.raw)).toBe(true);
      const [d] = await deliveries(w.id); expect(d).toMatchObject({ status: 'succeeded', attempts: 1, lastStatusCode: 200 }); expect(p.headers['webhook-id']).toBe(d.id);
      expect(await t.webhookRepo.get(w.id)).toMatchObject({ lastStatus: 'succeeded', consecutiveFails: 0 });
    });
    it('sends to every endpoint that subscribed, not to switched-off ones', async () => {
      const a = await create({ name: 'a' }); const b = await create({ name: 'b', events: ['app.deploy.succeeded'] }); const c = await create({ name: 'c' });
      await call('patch', `webhooks/${c.id}`, admin, { enabled: false }).expect(200);
      await emit('app.deploy.succeeded');
      expect(t.wh.posts.length).toBe(2); expect((await deliveries(a.id))).toHaveLength(1); expect((await deliveries(b.id))).toHaveLength(1); expect((await deliveries(c.id))).toHaveLength(0);
    });
    it('redacted values never leave: payload data is what the audit log holds', async () => {
      await create(); await emit('app.deploy.succeeded', { name: 'Shop', gitToken: 'ghp_REALSECRET', password: 'hunter2hunter2' });
      expect(t.wh.posts[0].raw).not.toContain('REALSECRET'); expect(t.wh.posts[0].raw).not.toContain('hunter2');
    });
    it('replaces an oversized payload instead of sending it', async () => {
      await create(); await emit('app.deploy.succeeded', { blob: 'x'.repeat(40_000) });
      expect(JSON.parse(t.wh.posts[0].raw).data).toEqual({ truncated: true });
    });
    it('does not let a webhook problem touch the audit write', async () => {
      audit.onRecord(() => { throw new Error('listener bug'); }); audit.onRecord(async () => { throw new Error('async listener bug'); });
      await expect(audit.record({ actorId: adminId, action: 'x.y' })).resolves.toBeUndefined();
    });
  });

  describe('failures and retries', () => {
    it('retries a failing delivery later, then succeeds and clears the failure count', async () => {
      const w = await create(); t.wh.script.push(500);
      await emit('backup.failed', { error: 'disk' });
      let [d] = await deliveries(w.id); expect(d).toMatchObject({ status: 'pending', attempts: 1, lastStatusCode: 500, lastError: 'The endpoint answered 500' });
      expect(d.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(55_000); expect(d.nextAttemptAt!.getTime() - Date.now()).toBeLessThan(61_000);
      await svc.tick(); expect(t.wh.posts).toHaveLength(1); // not due yet
      await t.webhookRepo.updateDelivery(d.id, { nextAttemptAt: new Date(Date.now() - 1000) }); await svc.tick();
      [d] = await deliveries(w.id); expect(d).toMatchObject({ status: 'succeeded', attempts: 2, nextAttemptAt: null });
      expect(JSON.parse(t.wh.posts[1].raw)).toEqual(JSON.parse(t.wh.posts[0].raw)); expect(t.wh.posts[1].headers['webhook-id']).toBe(d.id);
      expect((await t.webhookRepo.get(w.id))!.consecutiveFails).toBe(0);
    });
    it('gives up after the last attempt, and turns the endpoint off after enough deliveries in a row fail', async () => {
      svc.opts.retryDelaysSec = [1]; svc.opts.maxConsecutiveFailures = 2;
      const w = await create(); t.wh.status = 503;
      for (let i = 0; i < 2; i++) {
        await emit('backup.failed'); const d = (await deliveries(w.id)).find((x) => x.status === 'pending')!;
        await t.webhookRepo.updateDelivery(d.id, { nextAttemptAt: new Date(Date.now() - 1) }); await svc.tick();
      }
      const all = await deliveries(w.id); expect(all.every((d) => d.status === 'dead' && d.attempts === 2)).toBe(true);
      expect(await t.webhookRepo.get(w.id)).toMatchObject({ enabled: false, consecutiveFails: 2, lastStatus: 'failed', disabledReason: expect.stringMatching(/2 deliveries in a row/) });
      expect(t.audit.rows.some((r) => r.action === 'webhook.disabled')).toBe(true);
      const before = t.wh.posts.length; await emit('backup.failed'); expect(t.wh.posts.length).toBe(before); // nothing more is sent
    });
    it('a connection error or timeout counts as a failed attempt and is retried', async () => {
      const w = await create(); t.wh.script.push(new Error('timed out'));
      await emit('backup.failed'); const [d] = await deliveries(w.id);
      expect(d).toMatchObject({ status: 'pending', attempts: 1, lastError: 'timed out', lastStatusCode: null });
    });
    it('turns an endpoint off at once when it says 410 Gone', async () => {
      const w = await create(); t.wh.status = 410; await emit('backup.failed');
      expect((await deliveries(w.id))[0].status).toBe('dead'); expect(await t.webhookRepo.get(w.id)).toMatchObject({ enabled: false, disabledReason: 'The endpoint answered 410 Gone' });
    });
    it('checks the address again at delivery time, so a name that now points inside is not called', async () => {
      const w = await create(); t.hooks.guardError = 'that address is on a private network'; await emit('backup.failed');
      expect(t.wh.posts).toHaveLength(0); expect((await deliveries(w.id))[0]).toMatchObject({ status: 'pending', lastError: 'that address is on a private network' });
    });
    it('a delivery to an endpoint that was turned off meanwhile is not sent', async () => {
      const w = await create(); t.wh.script.push(500); await emit('backup.failed'); const [d] = await deliveries(w.id);
      await call('patch', `webhooks/${w.id}`, admin, { enabled: false }).expect(200);
      await t.webhookRepo.updateDelivery(d.id, { nextAttemptAt: new Date(Date.now() - 1) }); await svc.tick();
      expect(t.wh.posts).toHaveLength(1); expect((await deliveries(w.id))[0]).toMatchObject({ status: 'dead', lastError: 'The endpoint is turned off' });
    });
    it('does not send the same delivery twice at once', async () => {
      const w = await create(); let release!: () => void; const gate = new Promise<void>((r) => (release = r));
      const slowPost = async (url: string, raw: string, headers: any) => { t.wh.posts.push({ url, raw, headers }); await gate; return { status: 200, ms: 1 }; };
      (svc as any).post = slowPost; t.wh.posts.length = 0;
      await t.webhookRepo.addDelivery({ webhookId: w.id, event: 'backup.failed', payload: { type: 'backup.failed' }, status: 'pending', nextAttemptAt: new Date(Date.now() - 1) });
      const a = svc.tick(); const b = svc.tick(); await new Promise((r) => setTimeout(r, 30)); release(); await Promise.all([a, b]);
      expect(t.wh.posts).toHaveLength(1);
    });
  });

  describe('managing', () => {
    it('sends a test event on request, without counting it as a failure, and never retries it', async () => {
      const w = await create(); const ok = (await call('post', `webhooks/${w.id}/test`).expect(200)).body;
      expect(ok).toMatchObject({ event: 'webhook.test', status: 'succeeded', lastStatusCode: 200 }); expect(verify(w.secret, t.wh.posts[0].headers, t.wh.posts[0].raw)).toBe(true);
      t.wh.status = 500; const bad = (await call('post', `webhooks/${w.id}/test`).expect(200)).body;
      expect(bad).toMatchObject({ status: 'failed', attempts: 1, nextAttemptAt: null, lastError: 'The endpoint answered 500' });
      expect(await t.webhookRepo.get(w.id)).toMatchObject({ consecutiveFails: 0, enabled: true });
      await call('post', `webhooks/${w.id}/deliveries/${ok.id}/redeliver`, admin).expect(409);
    });
    it('re-sends an event as a new delivery with the same payload', async () => {
      const w = await create(); await emit('backup.failed', { n: 1 }); const [first] = await deliveries(w.id);
      const r = (await call('post', `webhooks/${w.id}/deliveries/${first.id}/redeliver`).expect(202)).body; await svc.whenIdle();
      expect(r.id).not.toBe(first.id); expect(t.wh.posts).toHaveLength(2); expect(JSON.parse(t.wh.posts[1].raw)).toEqual(JSON.parse(t.wh.posts[0].raw));
      await call('post', `webhooks/${w.id}/deliveries/nope/redeliver`).expect(404);
    });
    it('turns a new secret on for rotation: the old one stops verifying', async () => {
      const w = await create(); const { secret } = (await call('post', `webhooks/${w.id}/secret`).expect(200)).body;
      expect(secret).not.toBe(w.secret); await emit('backup.failed'); const p = t.wh.posts[0];
      expect(verify(secret, p.headers, p.raw)).toBe(true); expect(verify(w.secret, p.headers, p.raw)).toBe(false);
    });
    it('updates, re-checks a changed address, and re-enabling clears the failure state', async () => {
      const w = await create(); await t.webhookRepo.update(w.id, { enabled: false, disabledReason: 'x', consecutiveFails: 9 });
      t.hooks.guardError = 'nope'; await call('patch', `webhooks/${w.id}`, admin, { url: 'https://other.example.com/h' }).expect(400); t.hooks.guardError = undefined;
      const u = (await call('patch', `webhooks/${w.id}`, admin, { name: 'Renamed', enabled: true, events: ['cert.renewed'] }).expect(200)).body;
      expect(u).toMatchObject({ name: 'Renamed', enabled: true, disabledReason: null, consecutiveFails: 0, events: ['cert.renewed'] });
      await call('patch', `webhooks/${w.id}`, admin, { secret: 'x' }).expect(400); await call('patch', 'webhooks/nope', admin, { name: 'x' }).expect(404);
    });
    it('deletes an endpoint with its history, and lists deliveries newest first', async () => {
      const w = await create(); await emit('backup.failed', { n: 1 }); await new Promise((r) => setTimeout(r, 5)); await emit('backup.failed', { n: 2 });
      const list = (await call('get', `webhooks/${w.id}/deliveries?limit=1`).expect(200)).body; expect(list).toHaveLength(1); expect(list[0].payload.data.n).toBe(2);
      await call('delete', `webhooks/${w.id}`).expect(200); await call('get', `webhooks/${w.id}`).expect(404); expect(await deliveries(w.id)).toHaveLength(0);
    });
    it('clears old history: finished deliveries beyond the newest 200 or older than two weeks', async () => {
      const w = await create(); const old = new Date(Date.now() - 20 * 86400_000);
      for (let i = 0; i < 5; i++) await t.webhookRepo.addDelivery({ webhookId: w.id, event: 'backup.failed', payload: {}, status: 'succeeded', nextAttemptAt: null });
      const stale = await t.webhookRepo.addDelivery({ webhookId: w.id, event: 'backup.failed', payload: {}, status: 'dead', nextAttemptAt: null }); await t.webhookRepo.updateDelivery(stale.id, { createdAt: old });
      const pending = await t.webhookRepo.addDelivery({ webhookId: w.id, event: 'backup.failed', payload: {}, status: 'pending', nextAttemptAt: new Date(Date.now() + 1e6) }); await t.webhookRepo.updateDelivery(pending.id, { createdAt: old });
      expect(await t.webhookRepo.prune(new Date(Date.now() - 14 * 86400_000), 3)).toBe(3);
      expect((await deliveries(w.id)).length).toBe(4); expect(await t.webhookRepo.getDelivery(pending.id)).not.toBeNull(); expect(await t.webhookRepo.getDelivery(stale.id)).toBeNull();
    });
  });
});
