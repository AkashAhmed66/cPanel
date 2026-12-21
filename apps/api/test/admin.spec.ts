import { EventEmitter } from 'node:events';
import type { AddressInfo } from 'node:net';
import { authenticator } from 'otplib';
import request from 'supertest';
import WebSocket from 'ws';
import { AgentRejectedError } from '@panel/shared';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';

class FakeUpstream extends EventEmitter {
  sent: { data: Buffer | string; binary: boolean }[] = []; closed = false;
  send(data: Buffer | string, opts?: { binary: boolean }) { this.sent.push({ data, binary: opts?.binary ?? false }); }
  close() { if (!this.closed) { this.closed = true; this.emit('close'); } }
}

describe('docker inventory, files and terminal', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any;
  let root: string; let admin: string; let dev: string; let dba: string; let viewer: string; let mail: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, c = root, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('root@x.io', PW, 'super_admin'); await t.seed('admin@x.io', PW, 'administrator'); await t.seed('dev@x.io', PW, 'developer'); await t.seed('dba@x.io', PW, 'database_admin'); await t.seed('v@x.io', PW, 'viewer'); await t.seed('mail@x.io', PW, 'email_admin');
    root = await login('root@x.io'); admin = await login('admin@x.io'); dev = await login('dev@x.io'); dba = await login('dba@x.io'); viewer = await login('v@x.io'); mail = await login('mail@x.io');
  });
  afterEach(() => t.app.close());

  describe('Docker images, volumes and networks', () => {
    it('everyone who can see Docker can list; only managers can remove', async () => {
      for (const p of ['images', 'volumes', 'networks', 'containers/c1/top']) { await call('get', `docker/${p}`, viewer).expect(200); await call('get', `docker/${p}`, mail).expect(403); }
      for (const [m, p] of [['delete', 'docker/images/sha256:aaaaaaaaaaaa'], ['post', 'docker/images/prune'], ['delete', 'docker/volumes/foreign_vol'], ['delete', 'docker/networks/abcdef123456']] as any[]) { await call(m, p, viewer).expect(403); await call(m, p, dev).expect(403); }
      expect(t.agent.adminCalls).toEqual([]);
    });
    it('removes through the agent, audits it, and relays the agent\'s reason when it refuses', async () => {
      await call('delete', 'docker/images/sha256:aaaaaaaaaaaa', admin).expect(200); await call('delete', 'docker/volumes/foreign_vol', admin).expect(200); await call('delete', 'docker/networks/abcdef123456', admin).expect(200);
      expect((await call('post', 'docker/images/prune', admin).expect(200)).body).toEqual({ removed: 2, bytes: 2048 });
      expect(t.agent.adminCalls).toEqual(['image:sha256:aaaaaaaaaaaa', 'volume:foreign_vol', 'network:abcdef123456', 'prune']);
      expect(t.audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['docker.image.removed', 'docker.volume.removed', 'docker.network.removed', 'docker.images.pruned']));
      t.agent.adminError = new AgentRejectedError('in use: container web mounts this volume');
      expect((await call('delete', 'docker/volumes/foreign_vol', admin).expect(400)).body.error.message).toMatch(/in use: container web/);
    });
    it('validates identifiers before they reach the agent', async () => {
      for (const p of ['docker/images/not-an-id', 'docker/images/..%2Fx', 'docker/volumes/-bad', 'docker/volumes/a%20b', 'docker/networks/XYZ']) expect([400, 404]).toContain((await call('delete', p, admin)).status);
      expect(t.agent.adminCalls).toEqual([]);
    });
  });

  describe('file manager', () => {
    it('lists only the storage a user may touch: applications need apps:manage, databases need databases:manage', async () => {
      const names = async (c: string) => (await call('get', 'files/volumes', c).expect(200)).body.map((v: any) => v.name);
      expect(await names(dev)).toEqual(['panel-shop_data']); expect(await names(dba)).toEqual(['panel-db-blog']); expect((await names(root)).sort()).toEqual(['panel-db-blog', 'panel-shop_data']);
      await call('get', 'files/volumes', viewer).expect(403); await call('get', 'files/volumes', mail).expect(403);
      const v = (await call('get', 'files/volumes', root).expect(200)).body; expect(JSON.stringify(v)).not.toMatch(/cpanel_pgdata|foreign_vol/); // the panel's own and other projects' volumes are never offered
    });
    it('every operation checks permission by volume kind and refuses database writes before reaching the agent', async () => {
      for (const [m, p, b] of [['get', 'files/panel-shop_data/list'], ['get', 'files/panel-shop_data/read?path=a'], ['delete', 'files/panel-shop_data?path=a'], ['post', 'files/panel-shop_data/mkdir', { path: 'x' }], ['get', 'files/panel-shop_data/download?path=a']] as any[]) {
        await call(m, p, viewer, b).expect(403); await call(m, p, dba, b).expect(403); await call(m, p, mail, b).expect(403);
      }
      await call('get', 'files/panel-db-blog/list', dev).expect(403); await call('get', 'files/panel-db-blog/list', dba).expect(200);
      for (const [m, p, b] of [['put', 'files/panel-db-blog/content', { path: 'a', content: 'x' }], ['post', 'files/panel-db-blog/mkdir', { path: 'x' }], ['post', 'files/panel-db-blog/move', { from: 'a', to: 'b' }], ['post', 'files/panel-db-blog/copy', { from: 'a', to: 'b' }], ['delete', 'files/panel-db-blog?path=a'], ['post', 'files/panel-db-blog/extract', { path: 'a', dest: 'b' }]] as any[]) await call(m, p, root, b).expect(403);
      expect(t.agent.fileCalls.filter((c) => c.op !== 'list')).toEqual([]);
      for (const bad of ['..', '-x', 'a%2Fb', 'a b']) expect([400, 404]).toContain((await call('get', `files/${bad}/list`, root)).status);
    });
    it('browses, reads, edits, uploads, moves, copies, extracts, searches and deletes', async () => {
      const V = 'files/panel-shop_data';
      expect((await call('get', `${V}/list?path=sub`, dev).expect(200)).body[0].name).toBe('a.txt'); expect(t.agent.fileCalls.at(-1)).toEqual({ op: 'list', args: ['panel-shop_data', 'sub'] });
      expect((await call('get', `${V}/read?path=sub/a.txt`, dev).expect(200)).body).toMatchObject({ content: 'hello world' });
      expect((await call('put', `${V}/content`, dev, { path: 'sub/a.txt', content: 'new text ✓' }).expect(200)).body.bytes).toBe(Buffer.byteLength('new text ✓'));
      expect(t.agent.fileCalls.at(-1)).toEqual({ op: 'write', args: ['panel-shop_data', 'sub', 'a.txt', 12, true, 12] });
      await call('put', `${V}/content`, dev, { path: 'top.txt', content: 'x' }).expect(200); expect(t.agent.fileCalls.at(-1)!.args.slice(1, 3)).toEqual(['', 'top.txt']);
      await call('put', `${V}/content`, dev, { path: 'big', content: 'x'.repeat(2 * 1024 * 1024 + 1) }).expect(400);
      const up = await request(http).post(`/api/${V}/upload?dir=sub&name=photo.bin&overwrite=false`).set('Cookie', dev).set('content-type', 'application/octet-stream').send(Buffer.alloc(5000, 7)).expect(201);
      expect(up.body).toEqual({ ok: true }); expect(t.agent.fileCalls.at(-1)).toEqual({ op: 'write', args: ['panel-shop_data', 'sub', 'photo.bin', 5000, false, 5000] });
      await call('post', `${V}/mkdir`, dev, { path: 'new/dir' }).expect(200); await call('post', `${V}/move`, dev, { from: 'a', to: 'b' }).expect(200); await call('post', `${V}/copy`, dev, { from: 'a', to: 'c' }).expect(200);
      await call('post', `${V}/extract`, dev, { path: 'site.zip', dest: 'out' }).expect(200); await call('delete', `${V}?path=old.log`, dev).expect(200);
      expect((await call('get', `${V}/search?path=&q=needle`, dev).expect(200)).body[0].name).toBe('x/needle');
      expect(t.agent.fileCalls.map((c) => c.op).slice(-6)).toEqual(['mkdir', 'move', 'copy', 'extract', 'delete', 'search']);
      await call('delete', `${V}?path=`, dev).expect(400); await call('delete', `${V}?path=/`, dev).expect(400); // the volume root is never deletable
      await call('post', `${V}/move`, dev, { from: 'a' }).expect(400); await call('post', `${V}/mkdir`, dev, { path: 'x'.repeat(2000) }).expect(400);
    });
    it('downloads stream through with the agent\'s headers', async () => {
      t.agent.fileBody = 'the file contents';
      const r = await call('get', 'files/panel-shop_data/download?path=a.txt', dev).buffer(true).parse((res: any, cb: any) => { let d = ''; res.on('data', (c: Buffer) => (d += c)); res.on('end', () => cb(null, d)); }).expect(200);
      expect(r.body).toBe('the file contents'); expect(r.headers['content-disposition']).toMatch(/attachment; filename\*=UTF-8''a\.txt/); expect(r.headers['x-content-type-options']).toBe('nosniff'); expect(r.headers['cache-control']).toBe('no-store');
    });
    it('rejects an upload without a size or beyond the limit, and relays the agent\'s refusals', async () => {
      const V = '/api/files/panel-shop_data/upload?dir=&name=f';
      await request(http).post(V).set('Cookie', dev).set('content-type', 'application/octet-stream').set('content-length', String(513 * 1024 * 1024)).send(Buffer.alloc(10)).expect((r) => expect(r.status).toBeGreaterThanOrEqual(400));
      t.agent.fileError = new AgentRejectedError('a file with that name already exists');
      expect((await call('post', 'files/panel-shop_data/mkdir', dev, { path: 'x' }).expect(400)).body.error.message).toMatch(/already exists/);
    });
    it('audits what was done but never the contents of files', async () => {
      await call('put', 'files/panel-shop_data/content', dev, { path: '.env', content: 'DB_PASSWORD=topsecretvalue' }).expect(200); await call('get', 'files/panel-shop_data/read?path=.env', dev).expect(200); await call('delete', 'files/panel-shop_data?path=.env', dev).expect(200);
      const rows = t.audit.rows.filter((r) => r.action.startsWith('files.')); expect(rows.map((r) => r.action)).toEqual(['files.edit', 'files.read', 'files.delete']);
      expect(JSON.stringify(t.audit.rows)).not.toContain('topsecretvalue'); expect(rows[0].meta).toMatchObject({ path: '.env', bytes: 26 });
    });
  });

  describe('terminal', () => {
    const ticket = (c = root, body: any = { container: 'app-shop-1', password: PW }) => call('post', 'terminal/tickets', c, body);
    let port: number;
    const listen = async () => { await t.app.listen(0); port = (t.app.getHttpServer().address() as AddressInfo).port; };
    const connect = (tk: string, cookie: string, q = 'cols=100&rows=30') => new Promise<{ ws: WebSocket; closed: Promise<{ code: number; reason: string }>; msgs: Buffer[] } | { refused: number }>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminal/ws?ticket=${encodeURIComponent(tk)}&${q}`, { headers: { cookie } }); const msgs: Buffer[] = [];
      const closed = new Promise<{ code: number; reason: string }>((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })));
      ws.on('message', (d) => msgs.push(d as Buffer)); ws.once('open', () => resolve({ ws, closed, msgs })); ws.once('unexpected-response', (_q, res) => resolve({ refused: res.statusCode ?? 0 })); ws.once('error', () => undefined);
    });
    const upstream = () => { const u = new FakeUpstream(); t.shell.connect = async () => { t.shell.upstreams.push(u); return u; }; return u; };
    const until = async (f: () => boolean, ms = 2000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); };
    const cookieOf = (c: string) => c.split(';')[0];

    it('offers only running application and database containers, never the panel\'s own', async () => {
      const c = (name: string, labels: any, state = 'running') => ({ id: name, name, image: 'img', state, status: '', created: 1, ports: [], labels });
      t.agent.containerList = [c('app-shop-1', { 'panel.app': 'a1' }), c('db-blog', { 'panel.managed': 'true', 'panel.db.engine': 'postgres' }), c('cpanel-api-1', { 'com.docker.compose.project': 'cpanel' }), c('mail-server', { 'panel.managed': 'true', 'panel.service': 'mail' }), c('app-old-1', { 'panel.app': 'a2' }, 'exited'), c('web', {}), c('fake-db', { 'panel.db.engine': 'postgres' })];
      expect((await call('get', 'terminal/containers', root).expect(200)).body).toEqual([{ name: 'app-shop-1', image: 'img', kind: 'application' }, { name: 'db-blog', image: 'img', kind: 'database' }]);
      await call('get', 'terminal/containers', admin).expect(403);
    });
    it('only users with the terminal permission can ask for a ticket, and they must give their password again', async () => {
      for (const c of [admin, dev, dba, viewer, mail]) await ticket(c).expect(403); // administrators do not have it by default
      await request(http).post('/api/terminal/tickets').send({}).expect(401);
      await ticket(root, { container: 'app-shop-1', password: 'wrong-password-1' }).expect(401); await ticket(root, { container: 'app-shop-1' }).expect(400); await ticket(root, { container: 'bad name;x', password: PW }).expect(400);
      const ok = (await ticket().expect(200)).body; expect(ok.ticket.length).toBeGreaterThan(20); expect(ok.expiresIn).toBe(30);
      expect(t.audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['auth.reauth.failed', 'terminal.ticket.issued'])); expect(JSON.stringify(t.audit.rows)).not.toContain(PW);
    });
    it('locks out repeated wrong passwords', async () => {
      for (let i = 0; i < 5; i++) await ticket(root, { container: 'app-shop-1', password: 'nope-nope-nope' }).expect(401);
      await ticket().expect(429);
    });
    it('asks for the authenticator code when the account uses one', async () => {
      const setup = (await call('post', 'auth/2fa/setup', root).expect(201)).body; const gen = () => authenticator.generate(setup.secret);
      await call('post', 'auth/2fa/enable', root, { code: gen() }).expect(201);
      expect((await ticket().expect(401)).body.error.message).toBe('TOTP_REQUIRED');
      await ticket(root, { container: 'app-shop-1', password: PW, code: '000000' }).expect(401);
      await ticket(root, { container: 'app-shop-1', password: PW, code: gen() }).expect(200);
    });
    it('refuses a container that is missing or not running', async () => {
      t.agent.missing = true; await ticket().expect(404); t.agent.missing = false;
      t.agent.state.set('app-shop-1', { state: 'exited', restartCount: 0 }); await ticket().expect(409);
    });

    it('connects the browser to the shell, in both directions, with resize', async () => {
      await listen(); const up = upstream(); const tk = (await ticket().expect(200)).body.ticket;
      const c: any = await connect(tk, cookieOf(root)); expect(c.refused).toBeUndefined();
      expect(t.shell.requests).toEqual([{ c: 'app-shop-1', cols: 100, rows: 30 }]);
      c.ws.send(Buffer.from('ls -la\r'), { binary: true }); await until(() => up.sent.length === 1); expect(up.sent[0]).toEqual({ data: Buffer.from('ls -la\r'), binary: true });
      c.ws.send(JSON.stringify({ type: 'resize', cols: 120, rows: 40 })); await until(() => up.sent.length === 2); expect(JSON.parse(up.sent[1].data as string)).toEqual({ type: 'resize', cols: 120, rows: 40 }); expect(up.sent[1].binary).toBe(false);
      c.ws.send(JSON.stringify({ type: 'run', cmd: 'rm -rf /' })); c.ws.send('plain text'); await new Promise((r) => setTimeout(r, 60)); expect(up.sent).toHaveLength(2); // only a resize is ever forwarded as a control message
      up.emit('message', Buffer.from('total 0\r\n'), true); await until(() => c.msgs.length === 1); expect(c.msgs[0].toString()).toBe('total 0\r\n');
      c.ws.close(); await c.closed; await until(() => up.closed); expect(up.closed).toBe(true);
      await until(() => t.audit.rows.some((r) => r.action === 'terminal.session.ended'));
      const end = t.audit.rows.find((r) => r.action === 'terminal.session.ended')!; expect(end.meta).toMatchObject({ bytesIn: 7, bytesOut: 9, reason: 'browser disconnected' });
      expect(t.audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['terminal.session.started'])); expect(JSON.stringify(t.audit.rows)).not.toContain('rm -rf'); expect(JSON.stringify(t.audit.rows)).not.toContain('ls -la'); // sessions are audited, not recorded
    });
    it('ends the session when the shell exits', async () => {
      await listen(); const up = upstream(); const c: any = await connect((await ticket().expect(200)).body.ticket, cookieOf(root)); up.close();
      const r = await c.closed; expect(r.code).toBe(1000); expect(r.reason).toBe('the shell ended');
    });
    it('a ticket works once, only for the user it was issued to, and expires', async () => {
      await listen(); upstream(); const tk = (await ticket().expect(200)).body.ticket;
      expect((await connect(tk, cookieOf(admin)) as any).refused).toBe(403); // someone else's session cookie
      expect((await connect(tk, cookieOf(root)) as any).refused).toBe(401); // already used up, even by the failed attempt
      const tk2 = (await ticket().expect(200)).body.ticket; const ok: any = await connect(tk2, cookieOf(root)); expect(ok.refused).toBeUndefined(); ok.ws.close();
      expect((await connect(tk2, cookieOf(root)) as any).refused).toBe(401);
      expect((await connect('', cookieOf(root)) as any).refused).toBe(401); expect((await connect('made-up-ticket', cookieOf(root)) as any).refused).toBe(401);
      t.terminal.opts.ticketTtlSec = 1; const tk3 = (await ticket().expect(200)).body.ticket; t.clock.advance(2000); expect((await connect(tk3, cookieOf(root)) as any).refused).toBe(401);
    });
    it('needs the session cookie as well as the ticket', async () => {
      await listen(); upstream(); const tk = (await ticket().expect(200)).body.ticket; expect((await connect(tk, '') as any).refused).toBe(403);
    });
    it('is refused when the permission was taken away after the ticket was issued', async () => {
      await listen(); upstream(); const tk = (await ticket().expect(200)).body.ticket; await t.users.update((await t.users.findByEmail('root@x.io'))!.id, { role: 'viewer' } as any);
      expect((await connect(tk, cookieOf(root)) as any).refused).toBe(403);
    });
    it('closes after the idle time and after the time limit', async () => {
      await listen(); const up = upstream(); t.terminal.opts.idleMs = 120;
      const a: any = await connect((await ticket().expect(200)).body.ticket, cookieOf(root)); const r = await a.closed; expect(r.code).toBe(4408); expect(up.closed).toBe(true);
      t.terminal.opts.idleMs = 60_000; t.terminal.opts.maxMs = 150; upstream();
      const b: any = await connect((await ticket().expect(200)).body.ticket, cookieOf(root)); expect((await b.closed).code).toBe(4409);
      await until(() => t.audit.rows.filter((x) => x.action === 'terminal.session.ended').length === 2); expect(t.audit.rows.filter((x) => x.action === 'terminal.session.ended').map((x) => (x.meta as any).reason)).toEqual(['idle timeout', 'time limit reached']);
    });
    it('an open shell ends when its owner signs out, is disabled, or loses the permission', async () => {
      await listen(); t.terminal.opts.watchMs = 40;
      const openShell = async (cookie: string, body?: any) => { const up = upstream(); const c: any = await connect((await ticket(cookie, body).expect(200)).body.ticket, cookieOf(cookie)); return { up, c }; };
      // signing out (the session is revoked)
      let { up, c } = await openShell(root); await call('post', 'auth/logout', root).expect(201); let r = await c.closed; expect(r.code).toBe(4403); expect(r.reason).toMatch(/access to the terminal ended/); expect(up.closed).toBe(true);
      // the account is disabled by someone else
      root = await login('root@x.io'); ({ up, c } = await openShell(root)); const rootId = (await t.users.findByEmail('root@x.io'))!.id;
      await t.users.update(rootId, { disabled: true } as any); await t.app.get((await import('../src/auth/session.store')).SessionStore).revokeAll(rootId); r = await c.closed; expect(r.code).toBe(4403); expect(up.closed).toBe(true);
      await t.users.update(rootId, { disabled: false } as any);
      // terminal:use is taken away
      root = await login('root@x.io'); ({ up, c } = await openShell(root)); await t.users.update(rootId, { role: 'viewer' } as any); r = await c.closed; expect(r.code).toBe(4403); expect(up.closed).toBe(true);
      expect(t.audit.rows.filter((x) => x.action === 'terminal.session.ended').map((x) => (x.meta as any).reason)).toEqual(expect.arrayContaining(['your access to the terminal ended']));
    });
    it('a shell stays open while its owner is still allowed to have it', async () => {
      await listen(); t.terminal.opts.watchMs = 30; const up = upstream(); const c: any = await connect((await ticket().expect(200)).body.ticket, cookieOf(root));
      await new Promise((r) => setTimeout(r, 200)); expect(up.closed).toBe(false); c.ws.close();
    });
    it('typing keeps a session from idling out', async () => {
      await listen(); const up = upstream(); t.terminal.opts.idleMs = 250; const c: any = await connect((await ticket().expect(200)).body.ticket, cookieOf(root));
      for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 120)); c.ws.send(Buffer.from('x'), { binary: true }); } expect(up.closed).toBe(false); c.ws.close();
    });
    it('limits how many sessions one user can have open', async () => {
      await listen(); upstream(); t.terminal.opts.maxPerUser = 2; const open: any[] = [];
      for (let i = 0; i < 2; i++) open.push(await connect((await ticket().expect(200)).body.ticket, cookieOf(root)));
      await until(() => t.terminal.sessionCount((t.audit.rows.find((r) => r.action === 'terminal.ticket.issued')!.actorId as string)) === 2);
      expect((await connect((await ticket().expect(200)).body.ticket, cookieOf(root)) as any).refused).toBe(429); open.forEach((o) => o.ws.close());
    });
    it('tells the browser why when the agent refuses the container', async () => {
      await listen(); t.shell.connect = async () => { throw Object.assign(new Error('This container cannot be opened in a terminal'), { status: 403 }); };
      const c: any = await connect((await ticket().expect(200)).body.ticket, cookieOf(root)); const r = await c.closed; expect(r.code).toBe(4403); expect(r.reason).toMatch(/cannot be opened/);
      expect(t.audit.rows.some((x) => x.action === 'terminal.session.refused')).toBe(true);
      t.shell.connect = async () => { throw new Error('connect ECONNREFUSED'); }; const d: any = await connect((await ticket().expect(200)).body.ticket, cookieOf(root)); expect((await d.closed).code).toBe(4502);
    });
  });
});
