import request from 'supertest';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';

describe('audit log', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let admin: string; let dev: string; let adminId: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const get = (q: string, c = admin) => request(http).get('/api/audit' + q).set('Cookie', c);

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('adm@x.io', PW, 'administrator'); await t.seed('dev@x.io', PW, 'developer');
    admin = await login('adm@x.io'); dev = await login('dev@x.io'); adminId = (await t.users.findByEmail('adm@x.io'))!.id;
    t.audit.emails.set(adminId, 'adm@x.io');
  });
  afterEach(() => t.app.close());

  it('is for people with audit:view only', async () => {
    await get('', admin).expect(200); await get('', dev).expect(403);
    await request(http).get('/api/audit').expect(401);
  });

  it('lists newest first with who did it, and pages with a cursor until the end', async () => {
    for (let i = 0; i < 7; i++) { await t.app.get((await import('../src/audit/audit.service')).AuditService).record({ actorId: adminId, action: `thing.${i}`, target: `t${i}` }); await new Promise((r) => setTimeout(r, 3)); }
    t.audit.rows = t.audit.rows.filter((r) => r.action.startsWith('thing.'));
    const p1 = (await get('?limit=3').expect(200)).body;
    expect(p1.items.map((r: any) => r.action)).toEqual(['thing.6', 'thing.5', 'thing.4']); expect(p1.items[0]).toMatchObject({ actorId: adminId, actorEmail: 'adm@x.io', target: 't6' }); expect(p1.next).toBeTruthy();
    const p2 = (await get('?limit=3&before=' + encodeURIComponent(p1.next)).expect(200)).body; expect(p2.items.map((r: any) => r.action)).toEqual(['thing.3', 'thing.2', 'thing.1']);
    const p3 = (await get('?limit=3&before=' + encodeURIComponent(p2.next)).expect(200)).body; expect(p3.items.map((r: any) => r.action)).toEqual(['thing.0']); expect(p3.next).toBeNull();
  });

  it('filters by action prefix and by person', async () => {
    const { AuditService } = await import('../src/audit/audit.service'); const svc = t.app.get(AuditService);
    await svc.record({ actorId: adminId, action: 'backup.run.started' }); await svc.record({ actorId: adminId, action: 'update.apply' }); await svc.record({ actorId: null, action: 'backup.run.finished' });
    t.audit.rows = t.audit.rows.filter((r) => /^(backup|update)\./.test(r.action));
    expect((await get('?action=backup.').expect(200)).body.items.map((r: any) => r.action).sort()).toEqual(['backup.run.finished', 'backup.run.started']);
    expect((await get(`?actor=${adminId}`).expect(200)).body.items.map((r: any) => r.action).sort()).toEqual(['backup.run.started', 'update.apply']);
    expect((await get('?action=nothing.like.this').expect(200)).body.items).toEqual([]);
  });

  it('never shows secrets: they are redacted when the entry is written', async () => {
    const { AuditService } = await import('../src/audit/audit.service');
    await t.app.get(AuditService).record({ actorId: adminId, action: 'x.secret', meta: { password: 'hunter2-hunter2', token: 'pnl_abc', name: 'ok' } });
    const body = JSON.stringify((await get('?action=x.secret').expect(200)).body);
    expect(body).not.toContain('hunter2'); expect(body).not.toContain('pnl_abc'); expect(body).toContain('"name":"ok"');
  });

  it('refuses nonsense in the query', async () => {
    for (const q of ['?limit=0', '?limit=500', '?limit=abc', '?actor=not-a-uuid', '?action=a%20b', '?action=%3Bdrop', '?before=garbage', '?before=2026-01-01T00:00:00Z', '?extra=1']) await get(q).expect(400);
  });
});
