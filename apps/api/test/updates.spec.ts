import { AgentRejectedError, AgentUnavailableError, ROLE_DEFAULTS } from '@panel/shared';
import request from 'supertest';
import { outcomeOf, parseUpdaterLog } from '../src/updates/updates.service';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
const RESULT_OK = { action: 'apply', ok: true, from: 'a'.repeat(40), to: 'b'.repeat(40), migrationsApplied: 1 };
const exited = (over: any = {}, result: any = RESULT_OK, extra = '') => ({
  state: 'exited', exitCode: 0, action: 'apply', ref: '', actor: '', startedAt: '2026-12-20T10:00:00Z', finishedAt: '2026-12-20T10:05:00Z',
  log: `2026-12-20T10:00:01.123456789Z [10:00:01] Fetching from the remote\n2026-12-20T10:04:59.000000000Z [10:04:59] Updated\n${extra}2026-12-20T10:05:00.000000000Z RESULT ${JSON.stringify(result)}\n`,
  project: { dir: '/opt/panel', name: 'panel', mountable: true }, ...over,
});

describe('updates', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let root: string; let admin: string; let dev: string; let viewer: string; let rootId: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post', path: string, c = root, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('root@x.io', PW, 'super_admin'); await t.seed('adm@x.io', PW, 'administrator'); await t.seed('dev@x.io', PW, 'developer'); await t.seed('v@x.io', PW, 'viewer');
    root = await login('root@x.io'); admin = await login('adm@x.io'); dev = await login('dev@x.io'); viewer = await login('v@x.io'); rootId = (await t.users.findByEmail('root@x.io'))!.id;
  });
  afterEach(() => t.app.close());

  describe('who may do what', () => {
    it('is for super administrators by default: administrators can look but not run it; everyone else sees nothing', async () => {
      expect(ROLE_DEFAULTS.super_admin).toEqual(expect.arrayContaining(['updates:view', 'updates:manage']));
      expect(ROLE_DEFAULTS.administrator).toContain('updates:view'); expect(ROLE_DEFAULTS.administrator).not.toContain('updates:manage');
      for (const r of ['developer', 'database_admin', 'email_admin', 'viewer'] as const) expect(ROLE_DEFAULTS[r]).not.toContain('updates:view');
      await call('get', 'updates', root).expect(200); await call('get', 'updates', admin).expect(200);
      for (const c of [dev, viewer]) await call('get', 'updates', c).expect(403);
      await call('post', 'updates/check', admin, {}).expect(403);
      await call('post', 'updates/apply', admin, { password: PW, confirm: 'update' }).expect(403);
      await call('post', 'updates/rollback', admin, { password: PW, confirm: 'rollback' }).expect(403);
      expect(t.agent.updaterRequests).toEqual([]);
    });
    it('is never reachable with an API token, and no token can carry updates:manage', async () => {
      const mk = (c: string, scopes: string[]) => call('post', 'tokens', c, { name: 'x', scopes });
      await mk(root, ['updates:manage']).expect(400);
      const tok = (await mk(root, ['updates:view']).expect(201)).body.token;
      for (const [m, p] of [['get', 'updates'], ['post', 'updates/check'], ['post', 'updates/apply'], ['post', 'updates/rollback']] as const)
        expect((await (request(http) as any)[m]('/api/' + p).set('Authorization', `Bearer ${tok}`).send({}).expect(403)).body.error.message).toMatch(/signed-in/i);
      expect(t.agent.updaterRequests).toEqual([]);
    });
  });

  describe('status', () => {
    it('reports nothing yet when no updater has run', async () => {
      const r = (await call('get', 'updates').expect(200)).body;
      expect(r).toMatchObject({ supported: true, run: null, project: { dir: '/opt/panel', mountable: true } });
    });
    it('says updates are unsupported when the agent does not offer them', async () => {
      t.agent.updaterError = new AgentUnavailableError('Host agent error (501)');
      expect((await call('get', 'updates').expect(200)).body).toMatchObject({ supported: false, run: null });
    });
    it('shows the log without Docker timestamps and the parsed result, and a running updater as running', async () => {
      t.agent.updaterStatus = exited({ actor: rootId });
      const r = (await call('get', 'updates').expect(200)).body;
      expect(r.run).toMatchObject({ outcome: 'succeeded', state: 'exited', action: 'apply', result: RESULT_OK });
      expect(r.run.log).toEqual(['[10:00:01] Fetching from the remote', '[10:04:59] Updated']);
      t.agent.updaterStatus = { ...exited(), state: 'running', finishedAt: '', log: '2026-12-20T10:00:01Z [10:00:01] Building\n' };
      expect((await call('get', 'updates').expect(200)).body.run).toMatchObject({ outcome: 'running', result: null, finishedAt: null });
    });
    it('records the outcome of a finished update once, whichever request sees it first (the API restarts during an update)', async () => {
      t.agent.updaterStatus = exited({ actor: rootId });
      await call('get', 'updates').expect(200); await call('get', 'updates').expect(200);
      const rows = t.audit.rows.filter((r) => r.action === 'update.finished');
      expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ actorId: rootId, meta: { action: 'apply', outcome: 'succeeded', from: 'a'.repeat(40), to: 'b'.repeat(40) } });
    });
    it('does not audit a finished check', async () => {
      t.agent.updaterStatus = exited({ action: 'check', actor: rootId }, { action: 'check', ok: true });
      await call('get', 'updates').expect(200);
      expect(t.audit.rows.some((r) => r.action === 'update.finished')).toBe(false);
    });
  });

  describe('check', () => {
    it('starts the updater as the signed-in user, with the branch or tag asked for', async () => {
      await call('post', 'updates/check', root, {}).expect(202);
      await call('post', 'updates/check', root, { ref: 'v1.2.0' }).expect(202);
      expect(t.agent.updaterRequests).toEqual([{ action: 'check', actor: rootId }, { action: 'check', ref: 'v1.2.0', actor: rootId }]);
      expect(t.audit.rows.filter((r) => r.action === 'update.check')).toHaveLength(2);
    });
    it('refuses refs that are not plain branch or tag names', async () => {
      for (const ref of ['--upload-pack=evil', '-x', 'a b', 'a;rm -rf /', '$(id)', '../etc', 'a..b', 'main/', 'x.lock', 'a\nb', '', 'x'.repeat(101)]) {
        await call('post', 'updates/check', root, { ref }).expect(400);
      }
      await call('post', 'updates/check', root, { ref: 'main', extra: 1 }).expect(400);
      expect(t.agent.updaterRequests).toEqual([]);
    });
    it('says so when an update is already running, and when updates are not available', async () => {
      t.agent.updaterError = new AgentRejectedError('an update is already running');
      expect((await call('post', 'updates/check', root, {}).expect(409)).body.error.message).toMatch(/already running/);
      t.agent.updaterError = new AgentUnavailableError('Host agent error (501)');
      expect((await call('post', 'updates/check', root, {}).expect(503)).body.error.message).toMatch(/not available/);
    });
  });

  describe('apply and rollback', () => {
    it('ask for the password again and the exact confirmation, and do nothing without them', async () => {
      await call('post', 'updates/apply', root, { confirm: 'update' }).expect(400);
      await call('post', 'updates/apply', root, { password: PW }).expect(400);
      await call('post', 'updates/apply', root, { password: PW, confirm: 'yes' }).expect(400);
      await call('post', 'updates/apply', root, { password: 'wrong-password-1', confirm: 'update' }).expect(401);
      await call('post', 'updates/rollback', root, { password: PW, confirm: 'update' }).expect(400);
      await call('post', 'updates/rollback', root, { password: 'wrong-password-1', confirm: 'rollback' }).expect(401);
      expect(t.agent.updaterRequests).toEqual([]);
      expect(t.audit.rows.some((r) => r.action === 'auth.reauth.failed')).toBe(true);
    });
    it('apply starts the updater and records who asked', async () => {
      await call('post', 'updates/apply', root, { password: PW, confirm: 'update', ref: 'release/2026-12' }).expect(202);
      expect(t.agent.updaterRequests).toEqual([{ action: 'apply', ref: 'release/2026-12', actor: rootId }]);
      expect(t.audit.rows.find((r) => r.action === 'update.apply')).toMatchObject({ actorId: rootId, meta: { ref: 'release/2026-12' } });
      expect(JSON.stringify(t.audit.rows)).not.toContain(PW);
    });
    it('rollback passes through whether the database may be restored', async () => {
      await call('post', 'updates/rollback', root, { password: PW, confirm: 'rollback' }).expect(202);
      await call('post', 'updates/rollback', root, { password: PW, confirm: 'rollback', restoreDb: true }).expect(202);
      expect(t.agent.updaterRequests).toEqual([{ action: 'rollback', restoreDb: false, actor: rootId }, { action: 'rollback', restoreDb: true, actor: rootId }]);
    });
    it('a second update while one runs gets a clear conflict', async () => {
      t.agent.updaterError = new AgentRejectedError('an update is already running');
      await call('post', 'updates/apply', root, { password: PW, confirm: 'update' }).expect(409);
    });
  });
});

describe('reading the updater output', () => {
  it('takes the last RESULT line and drops it from the log; a damaged line is not a result', () => {
    const p = parseUpdaterLog('2026-12-20T10:00:00.1Z hello\nRESULT {"ok":false}\n2026-12-20T10:00:02Z RESULT {"ok":true,"x":1}\n');
    expect(p.result).toEqual({ ok: true, x: 1 }); expect(p.lines).toEqual(['hello']);
    expect(parseUpdaterLog('RESULT {not json').result).toBeNull();
    expect(parseUpdaterLog('').lines).toEqual([]);
  });
  it('keeps only the last 400 lines', () => {
    const raw = Array.from({ length: 1000 }, (_, i) => `line ${i}`).join('\n');
    const p = parseUpdaterLog(raw); expect(p.lines).toHaveLength(400); expect(p.lines[399]).toBe('line 999');
  });
  it('classifies outcomes', () => {
    expect(outcomeOf('running', 0, null)).toBe('running');
    expect(outcomeOf('exited', 1, null)).toBe('interrupted');
    expect(outcomeOf('exited', 0, { ok: true, action: 'apply' })).toBe('succeeded');
    expect(outcomeOf('exited', 0, { ok: true, action: 'rollback' })).toBe('rolled_back');
    expect(outcomeOf('exited', 2, { ok: false, refused: true })).toBe('refused');
    expect(outcomeOf('exited', 3, { ok: false, rollbackFailed: true })).toBe('rollback_failed');
    expect(outcomeOf('exited', 1, { ok: false, rolledBack: true })).toBe('failed');
  });
});
