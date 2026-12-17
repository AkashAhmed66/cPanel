import request from 'supertest';
import { genPassword } from '../src/databases/databases.service';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';

describe('genPassword', () => {
  it('always mixes character classes and only uses characters every engine and the agent accept', () => {
    for (let i = 0; i < 300; i++) {
      const p = genPassword();
      expect(p).toHaveLength(28); expect(p).toMatch(/[A-Z]/); expect(p).toMatch(/[a-z]/); expect(p).toMatch(/[0-9]/); expect(p).toMatch(/[-_.]/); expect(p).toMatch(/^[A-Za-z0-9!#%^*()_+=.,:@-]{12,128}$/);
    }
    expect(new Set(Array.from({ length: 50 }, () => genPassword())).size).toBe(50);
  });
});

describe('databases', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let mgr: string; let dev: string; let viewer: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, c = mgr, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);
  const create = async (over: any = {}) => { const r = (await call('post', 'databases', mgr, { name: 'Blog DB', engine: 'postgres', ...over }).expect(202)).body; await t.databases.whenIdle(); return r; };
  const get = async (id: string) => (await call('get', `databases/${id}`).expect(200)).body;
  const mkApp = async (name = 'Blog', over: any = {}) => (await call('post', 'apps', dev, { name, sourceType: 'image', image: 'nginx:1.27', port: 3000, ...over }).expect(201)).body;
  const deployApp = async (id: string) => { await call('post', `apps/${id}/deploy`, dev).expect(202); await t.deploy.whenIdle(); };
  const rootPw = (id: string) => t.secrets.decrypt(t.dbRepo.items.get(id)!.rootPasswordEnc);

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('db@x.io', PW, 'database_admin'); await t.seed('dev@x.io', PW, 'developer'); await t.seed('v@x.io', PW, 'viewer');
    mgr = await login('db@x.io'); dev = await login('dev@x.io'); viewer = await login('v@x.io');
    // developers manage applications; give them what linking needs without database rights
  });
  afterEach(() => t.app.close());

  it('lists the nine engines with their capabilities', async () => {
    const e = (await call('get', 'databases/engines', viewer).expect(200)).body;
    expect(e.map((x: any) => x.id).sort()).toEqual(['clickhouse', 'elasticsearch', 'mariadb', 'mongodb', 'mysql', 'opensearch', 'postgres', 'redis', 'valkey']);
    expect(e.find((x: any) => x.id === 'postgres')).toMatchObject({ defaultVersion: '16', capabilities: { users: 'sql', backup: 'logical' }, envName: 'DATABASE_URL' });
    expect(JSON.stringify(e)).not.toMatch(/healthcheck|\$\{/); // definitions' internals stay internal
  });

  describe('access control', () => {
    it('viewers read; only database managers change anything or see secrets', async () => {
      const d = await create(); await call('get', 'databases', viewer).expect(200); await call('get', `databases/${d.id}`, viewer).expect(200); await call('get', `databases/${d.id}/stats`, viewer).expect(200);
      for (const [m, p, b] of [['post', 'databases', { name: 'x', engine: 'postgres' }], ['post', `databases/${d.id}/stop`], ['get', `databases/${d.id}/connection`], ['post', `databases/${d.id}/users`, { name: 'a' }], ['post', `databases/${d.id}/backups`, {}], ['delete', `databases/${d.id}?deleteData=true`]] as any[]) {
        await call(m, p, viewer, b).expect(403); await call(m, p, dev, b).expect(403);
      }
      await request(http).get('/api/databases').expect(401);
    });
  });

  describe('creating', () => {
    it('validates engine, version, memory and database name', async () => {
      const bad = async (body: any, re: RegExp) => expect((await call('post', 'databases', mgr, { name: 'X', engine: 'postgres', ...body }).expect(400)).body.error.message).toMatch(re);
      await bad({ engine: 'oracle' }, /Unknown database engine/); await bad({ version: '3' }, /not available/); await bad({ memoryMb: 64 }, /at least 128 MB/); await bad({ database: 'Bad-Name' }, /lowercase/);
      await bad({ engine: 'redis', database: 'x' }, /no separate databases/); await bad({ name: '!!!' }, /letters or digits/); await bad({ memoryMb: 10 }, /memoryMb/);
      await create(); await call('post', 'databases', mgr, { name: 'blog db', engine: 'mysql' }).expect(409);
    });
    it('provisions a container with the engine\'s settings, a private network and a persistent volume', async () => {
      const d = await create({ version: '15', memoryMb: 600, cpus: 0.5 }); const v = await get(d.id);
      expect(v).toMatchObject({ status: 'running', engine: 'postgres', version: '15', database: 'blog_db', memoryMb: 600, externalEnabled: false, health: 'healthy', containerName: 'db-blog-db', networkName: 'panel-db-blog-db' });
      const run = t.agent.runs.at(-1);
      expect(run).toMatchObject({ name: 'db-blog-db', image: 'postgres:15', restart: 'unless-stopped', memoryMb: 600, cpus: 0.5, network: 'panel-db-blog-db', aliases: ['db-blog-db'], volumes: [{ name: 'panel-db-blog-db', target: '/var/lib/postgresql/data' }], ports: [] });
      expect(run.env).toMatchObject({ POSTGRES_DB: 'blog_db', POSTGRES_PASSWORD: rootPw(d.id) }); expect(run.labels).toMatchObject({ 'panel.db.engine': 'postgres', 'panel.db.id': d.id });
      expect(run.healthcheck.test[0]).toBe('CMD-SHELL'); expect(run.healthcheck.test[1]).toContain('select 1'); // a real query
      expect(t.agent.pulls).toContain('postgres:15');
    });
    it('keeps the root password encrypted and out of every view, log and audit record', async () => {
      const d = await create(); const pw = rootPw(d.id);
      expect(t.dbRepo.items.get(d.id)!.rootPasswordEnc).toMatch(/^v1\./); expect(pw).toMatch(/^[A-Za-z0-9._-]{28}$/);
      expect(JSON.stringify(await get(d.id))).not.toContain(pw); expect(JSON.stringify((await call('get', `databases/${d.id}/log`).expect(200)).body)).not.toContain(pw);
      expect(JSON.stringify(t.audit.rows)).not.toContain(pw); expect(JSON.stringify((await call('get', 'databases').expect(200)).body)).not.toContain(pw);
    });
    it('each engine renders its own container (command, env, limits)', async () => {
      await create({ name: 'Cache', engine: 'redis' }); const redis = t.agent.runs.at(-1);
      expect(redis.command[0]).toBe('sh'); expect(redis.command[2]).toContain('requirepass'); expect(redis.env.REDIS_PASSWORD).toMatch(/^[A-Za-z0-9._-]{28}$/); expect(redis.volumes[0].target).toBe('/data');
      await create({ name: 'Search', engine: 'elasticsearch' }); const es = t.agent.runs.at(-1);
      expect(es.image).toBe('docker.elastic.co/elasticsearch/elasticsearch:8.17.0'); expect(es.env['discovery.type']).toBe('single-node'); expect(es.nofile).toBe(65536); expect(es.memoryMb).toBe(1536);
      await create({ name: 'Mongo', engine: 'mongodb' }); expect(t.agent.runs.at(-1).env).toMatchObject({ MONGO_INITDB_ROOT_USERNAME: 'root' });
    });
    it('reports a log and the server version once ready', async () => {
      const d = await create(); const log = (await call('get', `databases/${d.id}/log`).expect(200)).body; expect(log.log).toContain('Pulling postgres:16'); expect(log.log).toContain('Server: PostgreSQL 16.4'); expect(log.log).toContain('Ready');
    });
  });

  describe('provisioning failures', () => {
    it('an unhealthy database is reported and everything half-created is removed', async () => {
      t.agent.dbHealth = 'unhealthy'; const d = await create(); const v = await get(d.id);
      expect(v.status).toBe('failed'); expect(v.lastError).toMatch(/health check keeps failing/);
      expect(t.agent.removed).toContain('db-blog-db'); expect(t.agent.removedVolumes).toContain('panel-db-blog-db'); expect(t.agent.removedNetworks).toContain('panel-db-blog-db');
    });
    it('a failed image pull and a database that never becomes healthy are explained', async () => {
      t.agent.pullResult = { ok: false, error: 'manifest unknown' }; expect((await get((await create()).id)).lastError).toBe('manifest unknown');
      t.agent.pullResult = { ok: true }; t.agent.dbHealth = 'starting'; expect((await get((await create({ name: 'Slow' })).id)).lastError).toMatch(/did not become healthy in time/);
    });
    it('an agent outage during provisioning fails cleanly', async () => { t.agent.down = true; const d = await create(); expect((await get(d.id)).status).toBe('failed'); });
    it('a failed database can be removed', async () => { t.agent.dbHealth = 'unhealthy'; const d = await create(); t.agent.dbHealth = 'healthy'; await call('delete', `databases/${d.id}?deleteData=true`).expect(200); expect(t.dbRepo.items.size).toBe(0); });
  });

  describe('lifecycle and settings', () => {
    it('stop, start and restart act on the container and track status', async () => {
      const d = await create(); expect((await call('post', `databases/${d.id}/stop`).expect(200)).body.status).toBe('stopped'); expect((await call('post', `databases/${d.id}/start`).expect(200)).body.status).toBe('running'); await call('post', `databases/${d.id}/restart`).expect(200);
      expect(t.agent.calls).toEqual(['stop:db-blog-db', 'start:db-blog-db', 'restart:db-blog-db']);
    });
    it('is refused while the database is still being created', async () => {
      t.agent.gate = new Promise(() => undefined); const r = (await call('post', 'databases', mgr, { name: 'Slow', engine: 'postgres' }).expect(202)).body;
      await call('post', `databases/${r.id}/stop`).expect(409); await call('delete', `databases/${r.id}?deleteData=true`).expect(409); t.agent.gate = undefined;
    });
    it('external access publishes a port through a recreate that keeps the same data volume', async () => {
      const d = await create(); expect((await call('patch', `databases/${d.id}`, mgr, { externalAccess: true }).expect(202)).body.status).toBe('updating'); await t.databases.whenIdle();
      const v = await get(d.id); expect(v).toMatchObject({ status: 'running', externalEnabled: true }); expect(v.externalPort).toBeGreaterThan(0);
      expect(t.agent.removed).toContain('db-blog-db'); const run = t.agent.runs.at(-1); expect(run.ports).toEqual([{ container: 5432, host: 0, bind: '0.0.0.0' }]); expect(run.volumes[0].name).toBe('panel-db-blog-db');
      expect(t.agent.removedVolumes).toEqual([]); // data untouched
      await call('patch', `databases/${d.id}`, mgr, { externalAccess: false, memoryMb: 900 }).expect(202); await t.databases.whenIdle(); expect(await get(d.id)).toMatchObject({ externalEnabled: false, externalPort: null, memoryMb: 900, status: 'running' });
    });
    it('a change that cannot start restores the previous settings', async () => {
      const d = await create(); t.agent.runError = new Error('port conflict'); // first recreate fails, then the rollback also fails
      await call('patch', `databases/${d.id}`, mgr, { memoryMb: 900 }).expect(202); await t.databases.whenIdle(); const v = await get(d.id); expect(v.status).toBe('failed'); expect(v.lastError).toMatch(/port conflict.*Restoring the previous settings also failed/);
      t.agent.runError = undefined;
    });
    it('rolls back gracefully when only the new settings fail', async () => {
      const d = await create(); t.agent.runErrorOnce = new Error('port conflict'); await call('patch', `databases/${d.id}`, mgr, { memoryMb: 900 }).expect(202); await t.databases.whenIdle(); const v = await get(d.id); expect(v.status).toBe('running'); expect(v.memoryMb).toBe(512); expect(v.lastError).toMatch(/The change was not applied: port conflict/); expect(t.agent.runs.at(-1)).toMatchObject({ name: 'db-blog-db', memoryMb: 512 }); // the old settings are running again
    });
    it('validates update input and no-ops identical settings', async () => {
      const d = await create(); await call('patch', `databases/${d.id}`, mgr, { memoryMb: 16 }).expect(400); await call('patch', `databases/${d.id}`, mgr, { engine: 'mysql' }).expect(400);
      const runs = t.agent.runs.length; await call('patch', `databases/${d.id}`, mgr, { memoryMb: 512 }).expect(202); await t.databases.whenIdle(); expect(t.agent.runs.length).toBe(runs);
    });
  });

  describe('connection details', () => {
    it('returns internal and external strings for the root account, URL-encoding special characters', async () => {
      const d = await create({ externalAccess: true }); const c = (await call('get', `databases/${d.id}/connection`).expect(200)).body; const pw = rootPw(d.id);
      expect(c).toMatchObject({ user: 'postgres', database: 'blog_db', envName: 'DATABASE_URL' }); expect(c.internal.url).toBe(`postgresql://postgres:${pw}@db-blog-db:5432/blog_db`);
      expect(c.external.port).toBeGreaterThan(0); expect(c.external.url).toContain(`:${c.external.port}/blog_db`);
      expect((await call('get', `databases/${(await create({ name: 'Private' })).id}/connection`).expect(200)).body.external).toBeNull(); // not exposed unless asked
      expect(t.audit.rows.some((r) => r.action === 'db.connection.viewed')).toBe(true); expect(JSON.stringify(t.audit.rows)).not.toContain(pw);
    });
    it('uses redis-style URLs without a user for single-credential engines', async () => {
      const d = await create({ name: 'Cache', engine: 'redis' }); const c = (await call('get', `databases/${d.id}/connection`).expect(200)).body; expect(c.internal.url).toBe(`redis://:${rootPw(d.id)}@db-cache:6379`); expect(c.envName).toBe('REDIS_URL');
    });
  });

  describe('users and databases', () => {
    it('creates a user through the engine, returns the password once, and stores it encrypted', async () => {
      const d = await create(); const u = (await call('post', `databases/${d.id}/users`, mgr, { name: 'reporting', privilege: 'readonly' }).expect(201)).body;
      expect(u).toMatchObject({ name: 'reporting', privilege: 'readonly', database: 'blog_db' }); expect(u.password).toMatch(/^[A-Za-z0-9._-]{28}$/);
      expect(t.agent.dbOps.at(-1)).toEqual({ container: 'db-blog-db', op: 'create-user', args: { name: 'reporting', password: u.password, database: 'blog_db', privilege: 'readonly' } });
      expect(t.dbRepo.users[0].passwordEnc).toMatch(/^v1\./); expect(JSON.stringify((await call('get', `databases/${d.id}/users`).expect(200)).body)).not.toContain(u.password);
      const list = (await call('get', `databases/${d.id}/users`).expect(200)).body; expect(list).toMatchObject({ managed: true, users: [{ name: 'reporting', privilege: 'readonly', inEngine: true }] });
      const conn = (await call('get', `databases/${d.id}/connection?user=reporting`).expect(200)).body; expect(conn.internal.url).toBe(`postgresql://reporting:${u.password}@db-blog-db:5432/blog_db`);
      expect(JSON.stringify(t.audit.rows)).not.toContain(u.password);
    });
    it('updating an existing user changes its password and privilege', async () => {
      const d = await create(); const a = (await call('post', `databases/${d.id}/users`, mgr, { name: 'reporting' }).expect(201)).body; const b = (await call('post', `databases/${d.id}/users`, mgr, { name: 'reporting', privilege: 'readonly' }).expect(201)).body;
      expect(b.password).not.toBe(a.password); expect(t.dbRepo.users).toHaveLength(1); expect(t.dbRepo.users[0].privilege).toBe('readonly'); expect(t.audit.rows.some((r) => r.action === 'db.user.updated')).toBe(true);
    });
    it('validates names, passwords and reserved accounts; engine errors are shown', async () => {
      const d = await create(); const post = (b: any) => call('post', `databases/${d.id}/users`, mgr, b);
      await post({ name: 'Bad Name' }).expect(400); await post({ name: 'root' }).expect(400); await post({ name: 'postgres' }).expect(400); await post({ name: 'pg_admin' }).expect(400); await post({ name: 'ok', password: 'short' }).expect(400); await post({ name: 'ok', password: "has'quote-123456" }).expect(400); await post({ name: 'ok', privilege: 'root' }).expect(400);
      t.agent.dbOpError = 'command failed (exit 1): ERROR: role exists'; expect((await post({ name: 'ok' }).expect(400)).body.error.message).toMatch(/role exists/); expect(t.dbRepo.users).toHaveLength(0);
    });
    it('engines with a single credential refuse user management but still report cleanly', async () => {
      const d = await create({ name: 'Cache', engine: 'redis' }); expect((await call('post', `databases/${d.id}/users`, mgr, { name: 'x' }).expect(400)).body.error.message).toMatch(/single admin credential/);
      expect((await call('get', `databases/${d.id}/users`).expect(200)).body).toEqual({ managed: false, users: [] }); expect((await call('get', `databases/${d.id}/databases`).expect(200)).body.managed).toBe(false);
    });
    it('needs a running database', async () => { const d = await create(); await call('post', `databases/${d.id}/stop`).expect(200); await call('post', `databases/${d.id}/users`, mgr, { name: 'ok' }).expect(409); });
    it('deletes users, but not while an application is linked with them', async () => {
      const d = await create(); const app = await mkApp(); await call('post', `databases/${d.id}/users`, mgr, { name: 'tmp' }).expect(201); await call('delete', `databases/${d.id}/users/tmp`).expect(200); expect(t.agent.dbOps.at(-1)?.op).toBe('drop-user'); await call('delete', `databases/${d.id}/users/tmp`).expect(404);
      const l = (await call('post', `databases/${d.id}/links`, mgr, { appId: app.id }).expect(201)).body; await call('delete', `databases/${d.id}/users/${l.userName}`).expect(409);
    });
    it('manages additional databases and protects the original one', async () => {
      const d = await create(); t.agent.dbItems['db-blog-db'] = ['blog_db', 'extra'];
      expect((await call('get', `databases/${d.id}/databases`).expect(200)).body).toEqual({ managed: true, databases: ['blog_db', 'extra'] });
      await call('post', `databases/${d.id}/databases`, mgr, { name: 'analytics' }).expect(201); expect(t.agent.dbOps.at(-1)).toMatchObject({ op: 'create-database', args: { name: 'analytics' } }); await call('post', `databases/${d.id}/databases`, mgr, { name: 'Bad' }).expect(400);
      await call('delete', `databases/${d.id}/databases/blog_db`).expect(409); await call('post', `databases/${d.id}/users`, mgr, { name: 'u1', database: 'analytics' }).expect(201); await call('delete', `databases/${d.id}/databases/analytics`).expect(409);
      await call('delete', `databases/${d.id}/databases/extra`).expect(200);
    });
  });

  describe('stats and logs', () => {
    it('reports health, usage and the server version', async () => {
      const d = await create(); expect((await call('get', `databases/${d.id}/stats`).expect(200)).body).toMatchObject({ state: 'running', health: 'healthy', cpuPercent: 1, version: 'PostgreSQL 16.4 on x86_64' });
      t.agent.logText = 'database system is ready\n'; expect((await call('get', `databases/${d.id}/logs?tail=10`).expect(200)).text).toContain('ready'); await call('get', `databases/${d.id}/logs?tail=-1`).expect(400);
      await call('post', `databases/${d.id}/stop`).expect(200); expect((await call('get', `databases/${d.id}/stats`).expect(200)).body).toMatchObject({ status: 'stopped', cpuPercent: null });
    });
    it('an unreachable agent shows as an unknown state, not an error, in lists', async () => { await create(); t.agent.down = true; const l = (await call('get', 'databases').expect(200)).body; expect(l[0].health).toBeNull(); expect(l[0].status).toBe('running'); });
  });

  describe('backups', () => {
    it('takes a logical backup in the background and lists it', async () => {
      const d = await create(); const b = (await call('post', `databases/${d.id}/backups`, mgr, { note: 'before upgrade' }).expect(202)).body; expect(b.status).toBe('running'); await t.databases.whenIdle();
      const list = (await call('get', `databases/${d.id}/backups`, viewer).expect(200)).body; expect(list[0]).toMatchObject({ status: 'ready', kind: 'logical', sizeBytes: 1234, note: 'before upgrade' }); expect(list[0].file).toMatch(/^db-blog-db-.*\.dump\.gz$/);
    });
    it('does not allow two at once, and reports failures', async () => {
      const d = await create(); let release!: () => void; t.agent.backupGate = new Promise<void>((r) => (release = r));
      await call('post', `databases/${d.id}/backups`, mgr, {}).expect(202); await call('post', `databases/${d.id}/backups`, mgr, {}).expect(409); release(); await t.databases.whenIdle();
      t.agent.backupGate = undefined; t.agent.backupError = 'command failed (exit 1): pg_dump: connection refused'; await call('post', `databases/${d.id}/backups`, mgr, {}).expect(202); await t.databases.whenIdle();
      const failed = (await call('get', `databases/${d.id}/backups`).expect(200)).body.find((x: any) => x.status === 'failed'); expect(failed.error).toMatch(/connection refused/);
    });
    it('a logical backup needs a running database; engines with only volume backups do not', async () => {
      const d = await create(); await call('post', `databases/${d.id}/stop`).expect(200); await call('post', `databases/${d.id}/backups`, mgr, {}).expect(409);
      const c = await create({ name: 'Cache', engine: 'redis' }); await call('post', `databases/${c.id}/stop`).expect(200); t.agent.backupKind = 'volume'; await call('post', `databases/${c.id}/backups`, mgr, {}).expect(202); await t.databases.whenIdle();
      expect((await call('get', `databases/${c.id}/backups`).expect(200)).body[0]).toMatchObject({ status: 'ready', kind: 'volume' });
    });
    it('a cold backup is reported ready only after the database is healthy again, and says so if it is not', async () => {
      const c = await create({ name: 'Cache', engine: 'redis' }); t.agent.backupKind = 'volume';
      const seen: string[] = []; const realContainer = t.agent.container.bind(t.agent); t.agent.container = async (id: string) => { seen.push(id); return realContainer(id); };
      await call('post', `databases/${c.id}/backups`, mgr, {}).expect(202); await t.databases.whenIdle(); expect(seen).toContain('db-cache'); // it polled the database before finishing
      expect((await get(c.id)).lastError).toBeNull();
      t.agent.container = realContainer; t.agent.state.set('db-cache', { state: 'running', restartCount: 0, health: 'unhealthy' });
      await call('post', `databases/${c.id}/backups`, mgr, {}).expect(202); await t.databases.whenIdle();
      expect((await get(c.id)).lastError).toMatch(/backup was saved, but the database did not come back healthy/); expect((await call('get', `databases/${c.id}/backups`).expect(200)).body[0].status).toBe('ready');
    });
    it('downloads, deletes and is scoped to its own database', async () => {
      const d = await create(); const other = await create({ name: 'Other' }); const b = (await call('post', `databases/${d.id}/backups`, mgr, {}).expect(202)).body; await t.databases.whenIdle();
      const dl = await call('get', `databases/${d.id}/backups/${b.id}/download`).expect(200); expect(dl.headers['content-type']).toContain('gzip'); expect(dl.headers['content-disposition']).toMatch(/attachment; filename="db-blog-db-/); expect(dl.body.toString()).toBe('gz-bytes');
      await call('get', `databases/${d.id}/backups/${b.id}/download`, viewer).expect(403); await call('get', `databases/${other.id}/backups/${b.id}/download`).expect(404); await call('delete', `databases/${other.id}/backups/${b.id}`).expect(404);
      await call('delete', `databases/${d.id}/backups/${b.id}`).expect(200); expect(t.agent.backupFiles.size).toBe(0); expect(t.dbRepo.backups.size).toBe(0);
      expect(t.audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['db.backup.started', 'db.backup.completed', 'db.backup.downloaded', 'db.backup.deleted']));
    });
  });

  describe('restore', () => {
    const withBackup = async () => { const d = await create(); const b = (await call('post', `databases/${d.id}/backups`, mgr, {}).expect(202)).body; await t.databases.whenIdle(); return { d, b }; };
    it('requires explicit confirmation, replaces the data and re-applies the panel\'s users', async () => {
      const { d, b } = await withBackup(); await call('post', `databases/${d.id}/users`, mgr, { name: 'reporting' }).expect(201); t.agent.dbOps.length = 0;
      await call('post', `databases/${d.id}/backups/${b.id}/restore`, mgr, {}).expect(400); await call('post', `databases/${d.id}/backups/${b.id}/restore`, mgr, { confirm: false }).expect(400); expect(t.agent.dbRestores).toEqual([]);
      const r = (await call('post', `databases/${d.id}/backups/${b.id}/restore`, mgr, { confirm: true }).expect(202)).body; expect(r.status).toBe('restoring'); await t.databases.whenIdle();
      expect(t.agent.dbRestores).toEqual([{ container: 'db-blog-db', file: expect.stringMatching(/\.dump\.gz$/) }]); expect(t.agent.dbOps.filter((o) => o.op === 'create-user').map((o) => o.args.name)).toEqual(['reporting']);
      expect(await get(d.id)).toMatchObject({ status: 'running', lastError: null });
    });
    it('a failed restore leaves the database running with the reason shown', async () => {
      const { d, b } = await withBackup(); t.agent.restoreError = 'restore failed: ERROR: syntax error'; await call('post', `databases/${d.id}/backups/${b.id}/restore`, mgr, { confirm: true }).expect(202); await t.databases.whenIdle();
      expect(await get(d.id)).toMatchObject({ status: 'running', lastError: expect.stringMatching(/Restore failed.*syntax error/) }); expect(t.audit.rows.some((r) => r.action === 'db.restore.failed')).toBe(true);
    });
    it('only ready backups of the same database can be restored', async () => {
      const { d, b } = await withBackup(); const other = await create({ name: 'Other' });
      await call('post', `databases/${other.id}/backups/${b.id}/restore`, mgr, { confirm: true }).expect(404); await call('post', `databases/${d.id}/backups/nope/restore`, mgr, { confirm: true }).expect(404);
      t.agent.backupError = 'x'; const bad = (await call('post', `databases/${d.id}/backups`, mgr, {}).expect(202)).body; await t.databases.whenIdle(); await call('post', `databases/${d.id}/backups/${bad.id}/restore`, mgr, { confirm: true }).expect(400);
    });
    it('volume-backed engines wait for health after the restore', async () => {
      const c = await create({ name: 'Cache', engine: 'redis' }); t.agent.backupKind = 'volume'; const b = (await call('post', `databases/${c.id}/backups`, mgr, {}).expect(202)).body; await t.databases.whenIdle();
      await call('post', `databases/${c.id}/backups/${b.id}/restore`, mgr, { confirm: true }).expect(202); await t.databases.whenIdle(); expect((await get(c.id)).status).toBe('running');
    });
  });

  describe('linking to applications', () => {
    it('creates a dedicated user, a private connection string and puts the application on the database network', async () => {
      const d = await create(); const app = await mkApp(); await deployApp(app.id);
      const l = (await call('post', `databases/${d.id}/links`, mgr, { appId: app.id }).expect(201)).body;
      expect(l).toMatchObject({ appName: 'Blog', envName: 'DATABASE_URL', userName: 'app_blog', needsRedeploy: true });
      const env = await t.appRepo.listEnv(app.id); expect(env).toHaveLength(1); expect(env[0]).toMatchObject({ key: 'DATABASE_URL', secret: true }); const url = t.secrets.decrypt(env[0].valueEnc);
      expect(url).toMatch(/^postgresql:\/\/app_blog:[A-Za-z0-9._-]{28}@db-blog-db:5432\/blog_db$/); expect(url).not.toContain(rootPw(d.id)); // never the root credential
      expect(t.agent.attached).toContain('app-blog-1:panel-db-blog-db:app-blog'); expect(t.dbRepo.users[0]).toMatchObject({ name: 'app_blog', appId: app.id, privilege: 'readwrite' });
      expect((await call('get', `databases/${d.id}/links`, viewer).expect(200)).body).toEqual([expect.objectContaining({ appName: 'Blog', userName: 'app_blog' })]); expect((await get(d.id)).linkedApps).toBe(1);
    });
    it('later deployments of the application join the database network on their own', async () => {
      const d = await create(); const app = await mkApp(); await call('post', `databases/${d.id}/links`, mgr, { appId: app.id }).expect(201); await deployApp(app.id);
      expect(t.agent.runs.at(-1).extraNetworks).toEqual(['panel-db-blog-db']);
    });
    it('single-credential engines hand out the admin credential and a custom variable name', async () => {
      const d = await create({ name: 'Cache', engine: 'redis' }); const app = await mkApp(); const l = (await call('post', `databases/${d.id}/links`, mgr, { appId: app.id, envName: 'CACHE_URL' }).expect(201)).body;
      expect(l).toMatchObject({ envName: 'CACHE_URL', userName: null }); expect(t.secrets.decrypt((await t.appRepo.listEnv(app.id))[0].valueEnc)).toBe(`redis://:${rootPw(d.id)}@db-cache:6379`);
    });
    it('refuses duplicates, compose apps, unknown apps, bad names and stopped databases', async () => {
      const d = await create(); const app = await mkApp(); await call('post', `databases/${d.id}/links`, mgr, { appId: app.id }).expect(201); await call('post', `databases/${d.id}/links`, mgr, { appId: app.id }).expect(409);
      const stack = await mkApp('Stack', { sourceType: 'compose', compose: 'services:\n  web:\n    image: nginx\n', image: undefined, port: undefined }); expect((await call('post', `databases/${d.id}/links`, mgr, { appId: stack.id }).expect(400)).body.error.message).toMatch(/Compose/);
      await call('post', `databases/${d.id}/links`, mgr, { appId: 'nope' }).expect(404); const other = await mkApp('Other'); await call('post', `databases/${d.id}/links`, mgr, { appId: other.id, envName: '1BAD' }).expect(400);
      await call('post', `databases/${d.id}/stop`).expect(200); await call('post', `databases/${d.id}/links`, mgr, { appId: other.id }).expect(409);
    });
    it('unlinking removes the variable and the user, and unblocks deletion', async () => {
      const d = await create(); const app = await mkApp(); await call('post', `databases/${d.id}/links`, mgr, { appId: app.id }).expect(201);
      expect((await call('delete', `databases/${d.id}?deleteData=true`).expect(409)).body.error.message).toMatch(/Unlink the applications.*Blog/);
      await call('delete', `databases/${d.id}/links/${app.id}`).expect(200); expect(await t.appRepo.listEnv(app.id)).toEqual([]); expect(t.dbRepo.users).toHaveLength(0); expect(t.agent.dbOps.at(-1)?.op).toBe('drop-user'); await call('delete', `databases/${d.id}/links/${app.id}`).expect(404);
      await call('delete', `databases/${d.id}?deleteData=true`).expect(200);
    });
    it('deleting an application releases its links', async () => {
      const d = await create(); const app = await mkApp(); await call('post', `databases/${d.id}/links`, mgr, { appId: app.id }).expect(201); await call('delete', `apps/${app.id}`, dev).expect(200);
      expect((await get(d.id)).linkedApps).toBe(0); await call('delete', `databases/${d.id}?deleteData=true`).expect(200);
    });
  });

  describe('admin tool (Adminer)', () => {
    it('only SQL engines Adminer supports, and only while running', async () => {
      const redis = await create({ name: 'Cache', engine: 'redis' }); expect((await get(redis.id)).adminer.supported).toBe(false);
      expect((await call('put', `databases/${redis.id}/tools/adminer`, mgr, { enabled: true }).expect(400)).body.error.message).toMatch(/does not support/);
      const d = await create(); await call('post', `databases/${d.id}/stop`).expect(200); await call('put', `databases/${d.id}/tools/adminer`, mgr, { enabled: true }).expect(409);
    });
    it('runs on the tools network plus this database\'s private network only, with a pre-filled login path', async () => {
      const d = await create(); const v = (await call('put', `databases/${d.id}/tools/adminer`, mgr, { enabled: true }).expect(200)).body;
      const run = t.agent.runs.at(-1);
      expect(run).toMatchObject({ name: 'tool-adminer-blog-db', image: 'adminer:5', network: 'panel-tools', aliases: ['tool-adminer-blog-db'], extraNetworks: ['panel-db-blog-db'] }); expect(run.ports).toBeUndefined(); // nothing is published on the host
      expect(run.labels).toEqual({ 'panel.tool': 'adminer', 'panel.db.id': d.id }); expect(run.labels['panel.db.engine']).toBeUndefined(); // it is not a database, so database operations refuse it
      expect(v.adminer).toEqual({ supported: true, enabled: true, path: '/tools/adminer/blog-db/?pgsql=db-blog-db&username=postgres&db=blog_db' });
      expect(JSON.stringify(v)).not.toContain(rootPw(d.id)); // never pre-fills the password
      await call('put', `databases/${d.id}/tools/adminer`, mgr, { enabled: true }).expect(200); expect(t.agent.runs.filter((r) => r.name === 'tool-adminer-blog-db')).toHaveLength(1); // idempotent
    });
    it('uses the right login parameter per engine', async () => {
      const m = await create({ name: 'Shop', engine: 'mysql' }); expect((await call('put', `databases/${m.id}/tools/adminer`, mgr, { enabled: true }).expect(200)).body.adminer.path).toBe('/tools/adminer/shop/?server=db-shop&username=root&db=shop');
    });
    it('can be turned off, and is removed with the database', async () => {
      const d = await create(); await call('put', `databases/${d.id}/tools/adminer`, mgr, { enabled: true }).expect(200); await call('put', `databases/${d.id}/tools/adminer`, mgr, { enabled: false }).expect(200);
      expect(t.agent.removed).toContain('tool-adminer-blog-db'); expect((await get(d.id)).adminer).toMatchObject({ enabled: false, path: null });
      await call('put', `databases/${d.id}/tools/adminer`, mgr, { enabled: true }).expect(200); t.agent.removed.length = 0; await call('delete', `databases/${d.id}?deleteData=true`).expect(200); expect(t.agent.removed).toEqual(expect.arrayContaining(['tool-adminer-blog-db', 'db-blog-db']));
    });
    it('a failed image pull is reported and nothing is enabled', async () => {
      const d = await create(); t.agent.pullResult = { ok: false, error: 'rate limited' }; expect((await call('put', `databases/${d.id}/tools/adminer`, mgr, { enabled: true }).expect(400)).body.error.message).toBe('rate limited'); expect((await get(d.id)).adminer.enabled).toBe(false);
    });
    it('needs database management rights, and the proxy auth check follows the same rule', async () => {
      const d = await create(); await call('put', `databases/${d.id}/tools/adminer`, viewer, { enabled: true }).expect(403); await call('put', `databases/${d.id}/tools/adminer`, dev, { enabled: true }).expect(403);
      await call('get', 'tools/auth', mgr).expect(200); await call('get', 'tools/auth', viewer).expect(403); await call('get', 'tools/auth', dev).expect(403); await request(http).get('/api/tools/auth').expect(401);
    });
  });

  describe('deleting', () => {
    it('must say whether the data goes too, and removes volume, network and backups when asked', async () => {
      const d = await create(); await call('post', `databases/${d.id}/backups`, mgr, {}).expect(202); await t.databases.whenIdle();
      await call('delete', `databases/${d.id}`).expect(400); await call('delete', `databases/${d.id}?deleteData=maybe`).expect(400); expect(t.dbRepo.items.size).toBe(1);
      await call('delete', `databases/${d.id}?deleteData=true`).expect(200); expect(t.agent.removed).toContain('db-blog-db'); expect(t.agent.removedVolumes).toEqual(['panel-db-blog-db']); expect(t.agent.removedNetworks).toEqual(['panel-db-blog-db']); expect(t.agent.backupFiles.size).toBe(0); expect(t.dbRepo.backups.size).toBe(0);
    });
    it('can keep the data volume', async () => {
      const d = await create(); await call('delete', `databases/${d.id}?deleteData=false`).expect(200); expect(t.agent.removed).toContain('db-blog-db'); expect(t.agent.removedVolumes).toEqual([]); expect(t.dbRepo.items.size).toBe(0);
    });
  });

  it('no password ever reaches the audit trail', async () => {
    const d = await create(); const app = await mkApp(); const u = (await call('post', `databases/${d.id}/users`, mgr, { name: 'reporting' }).expect(201)).body; await call('post', `databases/${d.id}/links`, mgr, { appId: app.id }).expect(201);
    const all = JSON.stringify(t.audit.rows); expect(all).not.toContain(u.password); expect(all).not.toContain(rootPw(d.id)); expect(all).not.toMatch(/postgresql:\/\/.*@/);
  });
});
