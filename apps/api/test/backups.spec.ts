import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import request from 'supertest';
import tarStream from 'tar-stream';
import { BackupCryptoError, CHUNK, decryptStream, encryptStream } from '../src/backups/crypto';
import { LocalStore, readAll, safeKey, targetConfigSchema } from '../src/backups/stores';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openPanelDump, readManifest } from '../src/backups/offline';
import { makeApp } from './helpers';

const PW = 'a-long-password-1';
const MASTER = Buffer.alloc(32, 3).toString('base64');
const OTHER = Buffer.alloc(32, 9).toString('base64');
const enc = async (data: Buffer, key = MASTER) => readAll(Readable.from([data]).pipe(encryptStream(key)));
const dec = async (data: Buffer, key = MASTER) => { const out: Buffer[] = []; await pipeline(Readable.from([data]), decryptStream(key), async function* (s) { for await (const c of s) out.push(Buffer.from(c)); }); return Buffer.concat(out); };

describe('backup encryption', () => {
  const sizes = [0, 1, 100, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK + 17];
  it.each(sizes)('round-trips %i bytes', async (n) => {
    const plain = Buffer.alloc(n); for (let i = 0; i < n; i += 4096) plain[i] = (i / 4096) & 255;
    const c = await enc(plain); expect((await dec(c)).equals(plain)).toBe(true); expect(c.length).toBeGreaterThan(n);
  });
  it('hides the data, and gives every file its own key', async () => {
    const plain = Buffer.from('a very recognisable secret sentence '.repeat(50));
    const a = await enc(plain); const b = await enc(plain);
    expect(a.includes(Buffer.from('recognisable'))).toBe(false); expect(a.equals(b)).toBe(false); expect(a.subarray(0, 4).toString()).toBe('PBK1');
  });
  it('is read in small pieces as well as whole', async () => {
    const plain = Buffer.alloc(2 * CHUNK + 5, 7); const c = await enc(plain); const pieces: Buffer[] = []; for (let i = 0; i < c.length; i += 1000) pieces.push(c.subarray(i, i + 1000));
    const out = await readAll(Readable.from(pieces).pipe(decryptStream(MASTER))); expect(out.equals(plain)).toBe(true);
  });
  it('refuses a wrong key, damage, truncation, extension, reordering and foreign files', async () => {
    const plain = Buffer.alloc(3 * CHUNK + 10, 5); const c = await enc(plain);
    await expect(dec(c, OTHER)).rejects.toThrow(BackupCryptoError);
    const flipped = Buffer.from(c); flipped[5000] ^= 1; await expect(dec(flipped)).rejects.toThrow(/damaged|different master key/);
    const flipTag = Buffer.from(c); flipTag[flipTag.length - 3] ^= 1; await expect(dec(flipTag)).rejects.toThrow(BackupCryptoError);
    await expect(dec(c.subarray(0, c.length - 40))).rejects.toThrow(BackupCryptoError); // cut short
    await expect(dec(c.subarray(0, 20))).rejects.toThrow(/incomplete/);
    const first = 4 + 4 + (CHUNK + 16); await expect(dec(c.subarray(0, first))).rejects.toThrow(BackupCryptoError); // a whole number of chunks, but the last one is missing
    await expect(dec(Buffer.concat([c, Buffer.from([0, 0, 0, 20]), Buffer.alloc(20)]))).rejects.toThrow(BackupCryptoError); // data after the end
    const head = 20; const ch = (i: number) => c.subarray(head + i * (4 + CHUNK + 16), head + (i + 1) * (4 + CHUNK + 16)); // swap the first two chunks
    await expect(dec(Buffer.concat([c.subarray(0, head), ch(1), ch(0), c.subarray(head + 2 * (4 + CHUNK + 16))]))).rejects.toThrow(BackupCryptoError);
    await expect(dec(Buffer.from('this is not a backup at all'))).rejects.toThrow(/not a panel backup|incomplete/);
  });
});

describe('storage keys and target configuration', () => {
  it('only accepts safe key segments', () => {
    expect(safeKey('panel-backup/20260101-120000-abc123/01-panel-panel-db.enc')).toContain('panel-backup/');
    for (const k of ['../x', 'a/../b', '/abs', 'a//b', 'a/.hidden', 'a b/c', '', 'a/b/c/d/e/f/g', 'a/' + 'x'.repeat(200)]) expect(() => safeKey(k)).toThrow();
  });
  it('validates each kind of target', () => {
    const ok = (c: any) => targetConfigSchema.safeParse(c).success;
    expect(ok({ kind: 'local', subdir: 'nightly' })).toBe(true); for (const s of ['../x', '/etc', 'a/b', '', 'A B']) expect(ok({ kind: 'local', subdir: s })).toBe(false);
    expect(ok({ kind: 's3', bucket: 'my-backups', accessKeyId: 'k', secretAccessKey: 's' })).toBe(true); expect(ok({ kind: 's3', bucket: 'X', accessKeyId: 'k', secretAccessKey: 's' })).toBe(false); expect(ok({ kind: 's3', bucket: 'my-backups', accessKeyId: 'k' })).toBe(false);
    expect(ok({ kind: 'sftp', host: 'h', username: 'u', password: 'p', remotePath: '/backups' })).toBe(true); expect(ok({ kind: 'sftp', host: 'h', username: 'u', remotePath: '/backups' })).toBe(false); expect(ok({ kind: 'sftp', host: 'h', username: 'u', password: 'p', remotePath: 'relative' })).toBe(false);
    expect(ok({ kind: 'sftp', host: 'h', username: 'u', password: 'p', remotePath: '/b', hostFingerprint: 'SHA256:' + 'A'.repeat(43) })).toBe(true); expect(ok({ kind: 'sftp', host: 'h', username: 'u', password: 'p', remotePath: '/b', hostFingerprint: 'md5:abc' })).toBe(false);
    expect(ok({ kind: 'ftp' })).toBe(false); expect(ok({ kind: 'local', subdir: 'a', extra: 1 })).toBe(false);
  });
});

describe('local storage', () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pls-'));
  it('writes, reads back, tests itself and deletes whole backups', async () => {
    const root = dir(); const st = new LocalStore(path.join(root, 'nightly'));
    expect(await st.test()).toMatch(/writable/); expect(fs.readdirSync(path.join(root, 'nightly'))).toEqual([]); // the test leaves nothing behind
    expect(await st.put('panel-backup/run1/01-a.enc', Readable.from([Buffer.from('hello'), Buffer.from(' world')]))).toBe(11);
    expect(await st.put('panel-backup/run1/02-b.enc', Readable.from([Buffer.from('x')]))).toBe(1); await st.put('panel-backup/run2/01-a.enc', Readable.from([Buffer.from('y')]));
    expect((await readAll(await st.get('panel-backup/run1/01-a.enc'))).toString()).toBe('hello world'); if (process.platform !== 'win32') expect(fs.statSync(path.join(root, 'nightly', 'panel-backup/run1/01-a.enc')).mode & 0o077).toBe(0); // private to the owner (where the OS has modes)
    await st.deletePrefix('panel-backup/run1'); expect(fs.existsSync(path.join(root, 'nightly', 'panel-backup/run1'))).toBe(false); expect(fs.existsSync(path.join(root, 'nightly', 'panel-backup/run2/01-a.enc'))).toBe(true);
    await expect(st.get('panel-backup/run1/01-a.enc')).rejects.toThrow(); await st.delete('panel-backup/run2/01-a.enc');
  });
  it('cannot be made to touch anything outside its folder', async () => {
    const root = dir(); fs.writeFileSync(path.join(root, 'secret.txt'), 'outside'); const st = new LocalStore(path.join(root, 'nightly'));
    for (const k of ['../secret.txt', 'a/../../secret.txt', '/etc/passwd', 'a/./b', '.hidden']) { await expect(st.put(k, Readable.from([Buffer.from('x')]))).rejects.toThrow(/invalid backup key/); await expect(st.get(k)).rejects.toThrow(); await expect(st.deletePrefix(k)).rejects.toThrow(/invalid backup key/); }
    expect(fs.readFileSync(path.join(root, 'secret.txt'), 'utf8')).toBe('outside');
  });
  it('a failing source leaves no partial file reported as stored', async () => {
    const st = new LocalStore(path.join(dir(), 'n')); const bad = new Readable({ read() { this.push(Buffer.from('part')); this.destroy(new Error('source died')); } });
    await expect(st.put('panel-backup/r/01.enc', bad)).rejects.toThrow(/source died/);
  });
});

describe('reading a backup without the panel (disaster recovery)', () => {
  const dump = Buffer.from('PGDMP-binary-dump-contents'.repeat(1000));
  const make = async (over: { corrupt?: boolean; noPanel?: boolean } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbk-')); const item = await enc(dump);
    fs.writeFileSync(path.join(dir, '01-panel-panel-db.enc'), item);
    const items = over.noPanel ? [] : [{ kind: 'panel', name: 'panel-db', key: 'panel-backup/x/01-panel-panel-db.enc', size: dump.length, sha256: createHash('sha256').update(dump).digest('hex'), encSize: item.length, ok: true }];
    fs.writeFileSync(path.join(dir, 'manifest.enc'), await enc(Buffer.from(JSON.stringify({ version: 1, createdAt: '2026-01-01T00:00:00Z', prefix: 'panel-backup/x', items }))));
    if (over.corrupt) { const f = path.join(dir, '01-panel-panel-db.enc'); const b = fs.readFileSync(f); b[100] ^= 1; fs.writeFileSync(f, b); }
    return dir;
  };
  it('needs only the folder and the master key', async () => {
    const dir = await make(); const r = await openPanelDump(dir, MASTER); expect(r).toMatchObject({ size: dump.length, createdAt: '2026-01-01T00:00:00Z' }); expect((await readAll(r.stream)).equals(dump)).toBe(true);
    expect((await readManifest(dir, MASTER)).items).toHaveLength(1);
  });
  it('refuses a damaged file, the wrong key, a missing manifest and a backup without the panel database', async () => {
    await expect(openPanelDump(await make({ corrupt: true }), MASTER)).rejects.toThrow(/damaged|different master key/);
    await expect(openPanelDump(await make(), OTHER)).rejects.toThrow(/manifest/);
    await expect(openPanelDump(fs.mkdtempSync(path.join(os.tmpdir(), 'pbk-')), MASTER)).rejects.toThrow(/No manifest/);
    await expect(openPanelDump(await make({ noPanel: true }), MASTER)).rejects.toThrow(/does not contain the panel database/);
  });
});

describe('backups', () => {
  let t: Awaited<ReturnType<typeof makeApp>>; let http: any; let root: string; let admin: string; let dev: string; let viewer: string; let targetId: string;
  const login = async (email: string) => (await request(http).post('/api/auth/login').send({ email, password: PW }).expect(201)).headers['set-cookie'][0];
  const call = (m: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, c = admin, body?: any) => (request(http) as any)[m]('/api/' + path).set('Cookie', c).send(body);
  const run = async (items = ['panel', 'apps', 'databases', 'mail', 'dns'], over: any = {}) => { const r = (await call('post', 'backups/runs', admin, { targetId, items, verify: true, ...over }).expect(202)).body; await t.backups.whenIdle(); return (await call('get', `backups/runs/${r.id}`).expect(200)).body; };
  const tarOf = (files: Record<string, string>) => new Promise<Buffer>((res, rej) => { const p = tarStream.pack(); const parts: Buffer[] = []; p.on('data', (c: any) => parts.push(c)); p.on('end', () => res(Buffer.concat(parts))); p.on('error', rej); for (const [n, c] of Object.entries(files)) p.entry({ name: n }, c); p.finalize(); });
  const mkDb = async () => { await call('post', 'databases', root, { name: 'Blog DB', engine: 'postgres' }).expect(202); await t.databases.whenIdle(); };
  const installMail = async () => { await call('post', 'mail/server', root, { hostname: 'mail.example.test' }).expect(202); await t.mail.whenIdle(); };

  beforeEach(async () => {
    t = await makeApp(); http = t.app.getHttpServer();
    await t.seed('root@x.io', PW, 'super_admin'); await t.seed('admin@x.io', PW, 'administrator'); await t.seed('dev@x.io', PW, 'developer'); await t.seed('v@x.io', PW, 'viewer');
    root = await login('root@x.io'); admin = await login('admin@x.io'); dev = await login('dev@x.io'); viewer = await login('v@x.io');
    targetId = (await call('post', 'backups/targets', admin, { name: 'Local', config: { kind: 'local', subdir: 'nightly' } }).expect(201)).body.id;
  });
  afterEach(() => t.app.close());

  describe('access control', () => {
    it('viewers see, administrators manage and restore, developers have nothing', async () => {
      for (const p of ['backups/status', 'backups/targets', 'backups/schedules', 'backups/runs']) { await call('get', p, viewer).expect(200); await call('get', p, dev).expect(403); }
      for (const [m, p, b] of [['post', 'backups/runs', { targetId, items: ['panel'] }], ['post', 'backups/targets', { name: 'x', config: { kind: 'local', subdir: 'x' } }], ['post', 'backups/schedules', {}], ['post', 'backups/targets/probe', {}], ['delete', `backups/targets/${targetId}`]] as any[]) await call(m, p, viewer, b).expect(403);
      await call('get', 'backups/runs/x/items/0/preview', viewer).expect(403); await call('post', 'backups/runs/x/items/0/restore', viewer, { confirm: 'x' }).expect(403);
    });
  });

  describe('targets', () => {
    it('are tested before they are saved, and secrets are never shown again', async () => {
      t.store.down = true; expect((await call('post', 'backups/targets', admin, { name: 'S3', config: { kind: 's3', bucket: 'bkt', accessKeyId: 'AKIA', secretAccessKey: 'SECRET-KEY-VALUE', endpoint: 'http://minio:9000', forcePathStyle: true } }).expect(400)).body.error.message).toMatch(/could not be reached/);
      t.store.down = false; const ok = (await call('post', 'backups/targets', admin, { name: 'S3', config: { kind: 's3', bucket: 'bkt', accessKeyId: 'AKIA', secretAccessKey: 'SECRET-KEY-VALUE' } }).expect(201)).body;
      expect(ok.config).toMatchObject({ kind: 's3', bucket: 'bkt', accessKeyId: 'AKIA', hasSecretAccessKey: true }); expect(JSON.stringify(ok)).not.toContain('SECRET-KEY-VALUE');
      expect(JSON.stringify((await call('get', 'backups/targets').expect(200)).body)).not.toContain('SECRET-KEY-VALUE'); expect(JSON.stringify(t.audit.rows)).not.toContain('SECRET-KEY-VALUE');
      expect([...t.backupRepo.targets.values()].find((x) => x.name === 'S3')!.configEnc).not.toContain('SECRET-KEY-VALUE');
      await call('post', 'backups/targets', admin, { name: 'S3', config: { kind: 'local', subdir: 'x' } }).expect(409); await call('post', 'backups/targets', admin, { name: 'bad', config: { kind: 'local', subdir: '../x' } }).expect(400);
    });
    it('probe reports a failure without saving anything, and can be re-tested', async () => {
      expect((await call('post', 'backups/targets/probe', admin, { config: { kind: 'local', subdir: 'x' } }).expect(200)).body).toMatchObject({ ok: true }); t.store.down = true;
      expect((await call('post', 'backups/targets/probe', admin, { config: { kind: 'local', subdir: 'x' } }).expect(200)).body).toMatchObject({ ok: false, error: expect.stringMatching(/refused/) }); expect(t.backupRepo.targets.size).toBe(1);
      expect((await call('post', `backups/targets/${targetId}/test`, admin).expect(200)).body.ok).toBe(false);
    });
    it('cannot be deleted while backups or schedules use them', async () => {
      await run(['dns']); await call('delete', `backups/targets/${targetId}`, admin).expect(409);
      const r = (await call('get', 'backups/runs').expect(200)).body[0]; await call('delete', `backups/runs/${r.id}`, admin).expect(200);
      await call('post', 'backups/schedules', admin, { name: 's', cron: '0 3 * * *', targetId, items: ['dns'] }).expect(201); await call('delete', `backups/targets/${targetId}`, admin).expect(409);
      const s = (await call('get', 'backups/schedules').expect(200)).body[0]; await call('delete', `backups/schedules/${s.id}`, admin).expect(200); await call('delete', `backups/targets/${targetId}`, admin).expect(200);
    });
  });

  describe('running a backup', () => {
    it('stores every selected item encrypted, with a manifest, and checks the result by reading it back', async () => {
      await mkDb(); await installMail(); await call('post', 'dns/zones', root, { name: 'example.test' }).expect(201);
      t.agent.volumeData.set('panel-shop_data', await tarOf({ 'index.html': 'hello world' }));
      const r = await run(); expect(r.status).toBe('succeeded'); expect(r.verifyOk).toBe(true); expect(r.verifiedAt).toBeTruthy();
      expect(r.items.map((i: any) => [i.kind, i.name, i.ok])).toEqual([['panel', 'panel-db', true], ['volume', 'panel-shop_data', true], ['database', 'blog-db', true], ['volume', 'panel-mail-etc', true], ['volume', 'panel-mail-data', true], ['dns', 'dns-zones', true]]);
      const keys = [...t.store.objects.keys()]; expect(keys.filter((k) => k.endsWith('manifest.enc'))).toHaveLength(1); expect(keys.every((k) => k.startsWith(r.prefix + '/'))).toBe(true);
      for (const b of t.store.objects.values()) { expect(b.subarray(0, 4).toString()).toBe('PBK1'); expect(b.includes(Buffer.from('hello world'))).toBe(false); expect(b.includes(Buffer.from('PGDMP'))).toBe(false); }
      const man = JSON.parse((await dec(t.store.objects.get(`${r.prefix}/manifest.enc`)!)).toString()); expect(man.items).toHaveLength(6); expect(man.prefix).toBe(r.prefix);
      const vol = [...t.backupRepo.runs.values()][0].items.find((i) => i.name === 'panel-shop_data')!; expect((await dec(t.store.objects.get(vol.key)!)).toString()).toContain('hello world');
      expect(t.agent.calls).toEqual(expect.arrayContaining(['stop:mail-server', 'start:mail-server'])); expect(t.agent.calls.indexOf('stop:mail-server')).toBeLessThan(t.agent.calls.lastIndexOf('start:mail-server'));
      const a = t.audit.rows.map((x) => x.action); expect(a).toEqual(expect.arrayContaining(['backup.started', 'backup.completed', 'backup.verified']));
      const adminId = (await t.users.findByEmail('admin@x.io'))!.id; for (const row of t.audit.rows.filter((x) => x.action.startsWith('db.backup'))) expect(row.actorId).toBe(adminId); // attributed to a real user: the audit log refers to users, a made-up actor name would be rejected by the database expect(JSON.stringify(t.audit.rows)).not.toContain(MASTER);
    });
    it('records usage and the key needed to read the backups', async () => {
      await run(['dns']); const s = (await call('get', 'backups/status').expect(200)).body;
      expect(s).toMatchObject({ lastGood: { status: 'succeeded', verifyOk: true }, targets: 1, running: false }); expect(s.keyId).toMatch(/^[0-9a-f]{12}$/); expect(JSON.stringify(s)).not.toContain(MASTER);
    });
    it('keeps going when one item fails, reports it, and leaves nothing half-written', async () => {
      t.agent.archiveError.set('panel-shop_data', new Error('volume vanished')); const r = await run(['panel', 'apps', 'dns']);
      expect(r.status).toBe('partial'); expect(r.items.map((i: any) => [i.name, i.ok])).toEqual([['panel-db', true], ['panel-shop_data', false], ['dns-zones', true]]); expect(r.items[1].error).toMatch(/vanished/); expect(r.error).toMatch(/panel-shop_data/);
      expect([...t.store.objects.keys()].some((k) => k.includes('panel-shop_data'))).toBe(false); expect(r.verifyOk).toBe(true); // the verification covers what exists
    });
    it('a dump that breaks half way is a failed item, not a corrupt backup', async () => {
      t.dumpState.error = new Error('pg_dump failed (1): connection lost'); const r = await run(['panel']);
      expect(r.status).toBe('failed'); expect(r.items[0]).toMatchObject({ ok: false, error: expect.stringMatching(/connection lost/) }); expect([...t.store.objects.keys()].filter((k) => !k.endsWith('manifest.enc'))).toEqual([]);
    });
    it('fails clearly and cleans up when the target stops working', async () => {
      t.store.failPut = (k) => (k.endsWith('manifest.enc') ? new Error('disk full') : undefined); const r = await run(['panel', 'dns']);
      expect(r.status).toBe('failed'); expect(r.error).toMatch(/disk full/); expect([...t.store.objects.keys()]).toEqual([]); expect(r.log).toMatch(/ERROR: disk full/);
    });
    it('runs one at a time', async () => {
      let release!: () => void; const gate = new Promise<void>((x) => { release = x; }); const orig = t.agent.volumeArchive.bind(t.agent); t.agent.volumeArchive = async (v: string) => { await gate; return orig(v); };
      const first = (await call('post', 'backups/runs', admin, { targetId, items: ['apps'] }).expect(202)).body; await call('post', 'backups/runs', admin, { targetId, items: ['dns'] }).expect(409);
      release(); await t.backups.whenIdle(); expect((await call('get', `backups/runs/${first.id}`).expect(200)).body.status).toBe('succeeded'); await call('post', 'backups/runs', admin, { targetId, items: ['dns'] }).expect(202); await t.backups.whenIdle();
    });
    it('validates what is asked for', async () => {
      for (const b of [{ targetId, items: [] }, { targetId, items: ['everything'] }, { targetId: 'nope', items: ['dns'] }, { items: ['dns'] }, { targetId, items: ['dns'], extra: 1 }]) await call('post', 'backups/runs', admin, b).expect(400);
      await call('post', 'backups/runs', admin, { targetId: '00000000-0000-4000-8000-000000000000', items: ['dns'] }).expect(404);
    });
    it('skips mail that is not installed and databases that are not ready, and says so', async () => {
      const r = await run(['mail', 'databases']); expect(r.items).toEqual([]); expect(r.status).toBe('succeeded'); expect(r.log).toMatch(/Skipping mail/);
    });
    it('restarts the mail server even when its copy fails', async () => {
      await installMail(); t.agent.archiveError.set('panel-mail-data', new Error('boom')); const r = await run(['mail']); expect(r.status).toBe('partial'); expect(t.agent.calls.filter((c) => c === 'start:mail-server')).toHaveLength(1);
    });
  });

  describe('verifying', () => {
    it('notices a stored file that was changed, or that has gone', async () => {
      const r = await run(['panel', 'dns']); const items = [...t.backupRepo.runs.values()][0].items;
      const flip = t.store.objects.get(items[0].key)!; flip[flip.length - 20] ^= 1; const v = (await call('post', `backups/runs/${r.id}/verify`, admin).expect(200)).body;
      expect(v.ok).toBe(false); expect(v.problems[0]).toMatch(/panel-db/); expect((await call('get', `backups/runs/${r.id}`).expect(200)).body.verifyOk).toBe(false);
      flip[flip.length - 20] ^= 1; expect((await call('post', `backups/runs/${r.id}/verify`, admin).expect(200)).body.ok).toBe(true);
      t.store.objects.delete(items[1].key); expect((await call('post', `backups/runs/${r.id}/verify`, admin).expect(200)).body).toMatchObject({ ok: false, problems: [expect.stringMatching(/dns-zones.*NoSuchKey/)] });
      expect(t.audit.rows.map((x) => x.action)).toEqual(expect.arrayContaining(['backup.verify_failed', 'backup.verified']));
    });
    it('notices a backup read with the wrong master key', async () => {
      const r = await run(['dns']); const rec = [...t.backupRepo.runs.values()][0]; const k = rec.items[0].key; const wrong = await enc(await dec(t.store.objects.get(k)!), OTHER); t.store.objects.set(k, wrong);
      expect((await call('post', `backups/runs/${r.id}/verify`, admin).expect(200)).body.ok).toBe(false);
    });
  });

  describe('schedules and retention', () => {
    const sched = async (over: any = {}) => (await call('post', 'backups/schedules', admin, { name: 'nightly', cron: '30 3 * * *', targetId, items: ['dns'], keepLast: 2, ...over }).expect(201)).body;
    it('validates, lists, edits and removes schedules', async () => {
      for (const b of [{ cron: 'not cron' }, { cron: '* * *' }, { keepLast: 0 }, { items: [] }, { targetId: 'x' }]) await call('post', 'backups/schedules', admin, { name: 's', cron: '0 3 * * *', targetId, items: ['dns'], ...b }).expect(400);
      const s = await sched(); await sched.call(null).catch(() => undefined); await call('post', 'backups/schedules', admin, { name: 'nightly', cron: '0 3 * * *', targetId, items: ['dns'] }).expect(409);
      expect((await call('patch', `backups/schedules/${s.id}`, admin, { enabled: false, keepLast: 5 }).expect(200)).body).toMatchObject({ enabled: false, keepLast: 5 }); await call('patch', `backups/schedules/${s.id}`, admin, { cron: 'bad' }).expect(400);
    });
    it('starts one run when the schedule fires, not again for the same minute, and not while one is running', async () => {
      await sched(); expect(await t.backups.tick(new Date('2026-03-01T03:29:30Z'))).toEqual({ started: 0 }); expect(await t.backups.tick(new Date('2026-03-01T03:30:10Z'))).toEqual({ started: 1 }); await t.backups.whenIdle();
      expect(await t.backups.tick(new Date('2026-03-01T03:30:50Z'))).toEqual({ started: 0 }); expect(await t.backups.tick(new Date('2026-03-02T03:31:20Z'))).toEqual({ started: 1 }); await t.backups.whenIdle();
      expect((await call('get', 'backups/runs').expect(200)).body.map((r: any) => r.trigger)).toEqual(['schedule', 'schedule']);
      const s2 = (await call('get', 'backups/schedules').expect(200)).body[0]; await call('patch', `backups/schedules/${s2.id}`, admin, { enabled: false }); expect(await t.backups.tick(new Date('2026-03-03T03:30:10Z'))).toEqual({ started: 0 });
    });
    it('keeps the newest N runs of a schedule, deletes the rest with their files, and never touches manual runs', async () => {
      const s = await sched(); const manual = await run(['dns']);
      for (let i = 0; i < 4; i++) { await t.backups.tick(new Date(Date.UTC(2026, 2, 1 + i, 3, 30, 30))); await t.backups.whenIdle(); }
      const runs = (await call('get', 'backups/runs').expect(200)).body; const scheduled = runs.filter((r: any) => r.scheduleId === s.id);
      expect(scheduled).toHaveLength(2); expect(runs.some((r: any) => r.id === manual.id)).toBe(true);
      const prefixes = new Set(runs.map((r: any) => r.prefix)); expect([...t.store.objects.keys()].every((k) => [...prefixes].some((p) => k.startsWith(p + '/')))).toBe(true); expect(t.store.deletedPrefixes.length).toBe(2);
    });
    it('also drops runs older than keepDays', async () => {
      const s = await sched({ keepLast: 50, keepDays: 7 }); await t.backups.tick(new Date('2026-03-01T03:30:30Z')); await t.backups.whenIdle(); await t.backups.tick(new Date('2026-03-02T03:30:30Z')); await t.backups.whenIdle();
      const [newest, oldest] = [...t.backupRepo.runs.values()].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime()); oldest.startedAt = new Date(Date.now() - 10 * 86_400_000); newest.startedAt = new Date();
      expect(await t.backups.retain(s.id)).toBe(1); expect(t.backupRepo.runs.has(oldest.id)).toBe(false); expect(t.backupRepo.runs.has(newest.id)).toBe(true);
    });
  });

  describe('previewing and restoring', () => {
    it('previews what a volume, a zone set and a database contain without changing anything', async () => {
      await mkDb(); await call('post', 'dns/zones', root, { name: 'example.test' }).expect(201); t.agent.volumeData.set('panel-shop_data', await tarOf({ 'index.html': 'hi', 'css/a.css': 'body{}' }));
      const r = await run(['panel', 'apps', 'databases', 'dns']);
      const p = async (n: number) => (await call('get', `backups/runs/${r.id}/items/${n}/preview`).expect(200)).body;
      expect(await p(1)).toMatchObject({ kind: 'volume', totalEntries: 2, truncated: false, entries: [{ path: 'index.html', size: 2 }, { path: 'css/a.css' }] }); expect((await p(3)).zones[0]).toMatchObject({ name: 'example.test' }); expect(await p(2)).toMatchObject({ kind: 'database', engine: 'postgres' }); expect((await p(0)).note).toMatch(/command line/);
      expect(t.agent.restoredVolumes).toEqual([]); await call('get', `backups/runs/${r.id}/items/999/preview`).expect(400); await call('get', `backups/runs/${r.id}/items/-1/preview`).expect(400); await call('get', `backups/runs/${r.id}/items/9/preview`).expect(404);
    });
    it('restores an application volume after confirmation, stopping what uses it and starting it again', async () => {
      const tar = await tarOf({ 'index.html': 'restored' }); t.agent.volumeData.set('panel-shop_data', tar); const r = await run(['apps']);
      const url = `backups/runs/${r.id}/items/0/restore`;
      expect((await call('post', url, admin, { confirm: 'wrong' }).expect(400)).body.error.message).toMatch(/Type "panel-shop_data"/); expect(t.agent.restoredVolumes).toEqual([]);
      await call('post', url, admin, { confirm: 'panel-shop_data', wipe: true }).expect(200);
      expect(t.agent.restoredVolumes).toEqual([{ vol: 'panel-shop_data', bytes: tar, wipe: true }]); expect(t.agent.calls).toEqual(expect.arrayContaining(['stop:c1', 'start:c1'])); expect(t.agent.calls.indexOf('stop:c1')).toBeLessThan(t.agent.calls.indexOf('start:c1'));
      await call('post', url, admin, { confirm: 'panel-shop_data', wipe: false }).expect(200); expect(t.agent.restoredVolumes[1].wipe).toBe(false);
      expect(t.audit.rows.map((x) => x.action)).toEqual(expect.arrayContaining(['backup.restore.started', 'backup.restore.completed']));
    });
    it('starts the containers again even when the restore fails, and refuses a volume that no longer exists', async () => {
      const r = await run(['apps']); t.agent.volumeRestore = async () => { throw new Error('disk error'); };
      await call('post', `backups/runs/${r.id}/items/0/restore`, admin, { confirm: 'panel-shop_data' }).expect(500); expect(t.agent.calls).toContain('start:c1'); expect(t.audit.rows.some((x) => x.action === 'backup.restore.failed')).toBe(true);
      t.agent.volumeList = t.agent.volumeList.filter((v: any) => v.name !== 'panel-shop_data');
      expect((await call('post', `backups/runs/${r.id}/items/0/restore`, admin, { confirm: 'panel-shop_data' }).expect(400)).body.error.message).toMatch(/does not exist/);
    });
    it('restores mail volumes with the mail server stopped', async () => {
      await installMail(); const r = await run(['mail']); t.agent.calls.length = 0;
      await call('post', `backups/runs/${r.id}/items/1/restore`, admin, { confirm: 'panel-mail-data' }).expect(200); expect(t.agent.calls).toEqual(['stop:mail-server', 'start:mail-server']); expect(t.agent.restoredVolumes[0].vol).toBe('panel-mail-data');
    });
    it('restores a database through the engine: the file is put back, then restored', async () => {
      await mkDb(); const r = await run(['databases']); const db = [...t.dbRepo.items.values()][0];
      t.agent.removed.length = 0; await call('post', `backups/runs/${r.id}/items/0/restore`, admin, { confirm: 'blog-db' }).expect(200); await t.databases.whenIdle();
      expect(t.agent.putBackups).toHaveLength(1); expect(t.agent.putBackups[0].file).toMatch(/\.sql\.gz|\.gz|\.tar/); expect(t.agent.putBackups[0].bytes.length).toBeGreaterThan(0);
      expect([...t.dbRepo.backups.values()].some((b: any) => b.instanceId === db.id && b.note === 'restored from a panel backup' && b.status === 'ready')).toBe(true);
      expect(t.audit.rows.map((x) => x.action)).toEqual(expect.arrayContaining(['db.restore.started', 'db.restore.completed']));
      await call('delete', 'databases/' + db.id + '?deleteData=true', root).expect(200); expect((await call('post', `backups/runs/${r.id}/items/0/restore`, admin, { confirm: 'blog-db' }).expect(400)).body.error.message).toMatch(/no database/);
    });
    it('restores DNS zones, creating missing ones and replacing the content', async () => {
      await call('post', 'dns/zones', root, { name: 'example.test' }).expect(201); await call('put', 'dns/zones/example.test/records', root, { name: 'www', type: 'A', ttl: 3600, records: [{ content: '203.0.113.5' }] }).expect(200);
      const r = await run(['dns']); await call('put', 'dns/zones/example.test/records', root, { name: 'www', type: 'A', ttl: 3600, records: [{ content: '198.51.100.9' }] }).expect(200); await call('put', 'dns/zones/example.test/records', root, { name: 'extra', type: 'A', ttl: 3600, records: [{ content: '198.51.100.1' }] }).expect(200);
      await call('delete', 'dns/zones/example.test', root).expect(200);
      await call('post', `backups/runs/${r.id}/items/0/restore`, admin, { confirm: 'dns-zones' }).expect(200);
      const zone = (await call('get', 'dns/zones/example.test', root).expect(200)).body; const rec = (n: string) => zone.rrsets.find((x: any) => x.label === n);
      expect(rec('www').records[0].content).toBe('203.0.113.5'); expect(rec('extra')).toBeUndefined();
    });
    it('does not offer the panel database for restore from the UI', async () => {
      const r = await run(['panel']); expect((await call('post', `backups/runs/${r.id}/items/0/restore`, admin, { confirm: 'panel-db' }).expect(400)).body.error.message).toMatch(/command line/);
    });
  });

  describe('deleting', () => {
    it('removes the stored files with the record, and refuses while running', async () => {
      const r = await run(['panel', 'dns']); expect(t.store.objects.size).toBe(3);
      await call('delete', `backups/runs/${r.id}`, admin).expect(200); expect(t.store.objects.size).toBe(0); await call('get', `backups/runs/${r.id}`, admin).expect(404); await call('delete', `backups/runs/${r.id}`, admin).expect(404);
    });
  });

  describe('after a restart', () => {
    it('fails a run that was in progress and makes sure the mail server is running', async () => {
      await installMail(); const rec = await t.backupRepo.createRun({ targetId, scheduleId: null, trigger: 'manual', prefix: 'panel-backup/x', requested: ['mail'], actorId: null });
      t.agent.state.set('mail-server', { state: 'exited', restartCount: 0 }); t.agent.calls.length = 0; await t.backups.recover();
      expect(t.backupRepo.runs.get(rec.id)).toMatchObject({ status: 'failed', error: 'Interrupted by a panel restart' }); expect(t.agent.calls).toContain('start:mail-server');
    });
  });
});
