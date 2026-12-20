import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import SftpClient from 'ssh2-sftp-client';
import { z } from 'zod';
import { Tap } from './crypto';

/** Where backups are kept. Keys are always relative, made of safe segments, and never escape the target's own folder. */
export interface BackupStore {
  put(key: string, body: Readable): Promise<number>;
  get(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
  /** Writes, reads back and removes a small object. Returns a description of what was reached. */
  test(): Promise<string>;
}
export type StoreFactory = (config: TargetConfig, localRoot: string) => BackupStore;

const SEG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
export function safeKey(key: string): string {
  const segs = key.split('/'); if (!segs.length || segs.length > 6 || segs.some((s) => !SEG.test(s) || s === '..')) throw new Error('invalid backup key');
  return segs.join('/');
}

export const targetConfigSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local'), subdir: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,60}$/, 'use letters, digits, dots, dashes') }).strict(),
  z.object({
    kind: z.literal('s3'), endpoint: z.string().url().optional(), region: z.string().min(1).max(40).default('us-east-1'), bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'invalid bucket name'),
    accessKeyId: z.string().min(1).max(128), secretAccessKey: z.string().min(1).max(256), prefix: z.string().regex(/^[A-Za-z0-9._\/-]{0,100}$/).default(''), forcePathStyle: z.boolean().default(false),
  }).strict(),
  z.object({
    kind: z.literal('sftp'), host: z.string().min(1).max(253), port: z.number().int().min(1).max(65535).default(22), username: z.string().min(1).max(64),
    password: z.string().max(256).optional(), privateKey: z.string().max(10_000).optional(), remotePath: z.string().regex(/^\/[A-Za-z0-9._\/-]{0,200}$/, 'an absolute path such as /backups'),
    hostFingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+\/]{43}$/, 'a fingerprint like SHA256:abc…').optional(),
  }).strict(),
]).superRefine((c, ctx) => { if (c.kind === 'sftp' && !c.password && !c.privateKey) ctx.addIssue({ code: 'custom', path: ['password'], message: 'give a password or a private key' }); });
export type TargetConfig = z.infer<typeof targetConfigSchema>;
/** Fields that are secrets and are never shown again. */
export const SECRET_FIELDS = ['secretAccessKey', 'password', 'privateKey'];

// ---------------- local ----------------

export class LocalStore implements BackupStore {
  constructor(private dir: string) {}
  private p(key: string) { const f = path.join(this.dir, safeKey(key)); if (!f.startsWith(this.dir + path.sep)) throw new Error('invalid backup key'); return f; }
  async put(key: string, body: Readable) { const f = this.p(key); await fs.promises.mkdir(path.dirname(f), { recursive: true }); const tap = new Tap(); await pipeline(body, tap, fs.createWriteStream(f, { mode: 0o600 })); return tap.bytes; }
  async get(key: string) { const f = this.p(key); await fs.promises.access(f); return fs.createReadStream(f); }
  async delete(key: string) { await fs.promises.rm(this.p(key), { force: true }); }
  async deletePrefix(prefix: string) { await fs.promises.rm(this.p(prefix), { recursive: true, force: true }); }
  async test() { await fs.promises.mkdir(this.dir, { recursive: true }); const k = `healthcheck-${Date.now()}`; await this.put(k, Readable.from([Buffer.from('ok')])); const b = await readAll(await this.get(k)); await this.delete(k); if (b.toString() !== 'ok') throw new Error('read back differs'); return `Local folder ${path.basename(this.dir)} is writable`; }
}

export async function readAll(r: Readable): Promise<Buffer> { const parts: Buffer[] = []; for await (const c of r) parts.push(Buffer.from(c)); return Buffer.concat(parts); }

// ---------------- S3 ----------------

export class S3Store implements BackupStore {
  private c: S3Client; private bucket: string; private prefix: string;
  constructor(cfg: Extract<TargetConfig, { kind: 's3' }>) {
    this.bucket = cfg.bucket; this.prefix = cfg.prefix ? cfg.prefix.replace(/^\/+|\/+$/g, '') + '/' : '';
    this.c = new S3Client({ region: cfg.region, ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}), forcePathStyle: cfg.forcePathStyle, credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey } });
  }
  private k(key: string) { return this.prefix + safeKey(key); }
  async put(key: string, body: Readable) { const tap = new Tap(); const up = new Upload({ client: this.c, params: { Bucket: this.bucket, Key: this.k(key), Body: body.pipe(tap) }, partSize: 8 * 1024 * 1024, queueSize: 2 }); body.on('error', (e) => tap.destroy(e)); await up.done(); return tap.bytes; }
  async get(key: string) { const r = await this.c.send(new GetObjectCommand({ Bucket: this.bucket, Key: this.k(key) })); return r.Body as Readable; }
  async delete(key: string) { await this.c.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: this.k(key) })); }
  async deletePrefix(prefix: string) {
    let token: string | undefined;
    do { const l = await this.c.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: this.k(prefix) + '/', ContinuationToken: token })); for (const o of l.Contents ?? []) await this.c.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: o.Key! })); token = l.IsTruncated ? l.NextContinuationToken : undefined; } while (token);
  }
  async test() { const k = `healthcheck-${Date.now()}`; await this.put(k, Readable.from([Buffer.from('ok')])); const b = await readAll(await this.get(k)); await this.delete(k); if (b.toString() !== 'ok') throw new Error('read back differs'); return `Bucket ${this.bucket} is writable`; }
}

// ---------------- SFTP ----------------

export class SftpStore implements BackupStore {
  constructor(private cfg: Extract<TargetConfig, { kind: 'sftp' }>) {}
  private async connect() {
    const c = new SftpClient(); let seen = '';
    await c.connect({
      host: this.cfg.host, port: this.cfg.port, username: this.cfg.username, ...(this.cfg.password ? { password: this.cfg.password } : {}), ...(this.cfg.privateKey ? { privateKey: this.cfg.privateKey } : {}), readyTimeout: 15_000,
      // the server's key must match the pinned fingerprint: a backup target that can be impersonated is a place to read every backup from
      hostHash: 'sha256', hostVerifier: (hash: string) => { seen = 'SHA256:' + Buffer.from(hash, 'hex').toString('base64').replace(/=+$/, ''); return !this.cfg.hostFingerprint || seen === this.cfg.hostFingerprint; },
    } as any).catch((e: Error) => { throw new Error(this.cfg.hostFingerprint && /verif|handshake|host/i.test(e.message) ? `The server's host key does not match the saved fingerprint (${seen || 'unknown'})` : e.message); });
    return { c, seen };
  }
  private p(key: string) { return this.cfg.remotePath.replace(/\/+$/, '') + '/' + safeKey(key); }
  private async with<T>(fn: (c: SftpClient) => Promise<T>): Promise<T> { const { c } = await this.connect(); try { return await fn(c); } finally { await c.end().catch(() => undefined); } }
  async put(key: string, body: Readable) { return this.with(async (c) => { const f = this.p(key); await c.mkdir(f.slice(0, f.lastIndexOf('/')), true); const tap = new Tap(); body.on('error', (e) => tap.destroy(e)); await c.put(body.pipe(tap) as any, f); return tap.bytes; }); }
  async get(key: string) {
    const { c } = await this.connect(); const { PassThrough } = await import('node:stream'); const out = new PassThrough();
    c.get(this.p(key), out as any).catch((e: Error) => out.destroy(e)).finally(() => void c.end().catch(() => undefined));
    return out;
  }
  async delete(key: string) { await this.with((c) => c.delete(this.p(key), true).then(() => undefined)); }
  async deletePrefix(prefix: string) { await this.with((c) => c.rmdir(this.p(prefix), true).then(() => undefined).catch((e: Error) => { if (!/No such file/i.test(e.message)) throw e; })); }
  async test() { return this.with(async (c) => { const k = `healthcheck-${Date.now()}`; const f = this.p(k); await c.mkdir(this.cfg.remotePath, true); await c.put(Buffer.from('ok'), f); const b = (await c.get(f)) as Buffer; await c.delete(f); if (b.toString() !== 'ok') throw new Error('read back differs'); return `${this.cfg.remotePath} on ${this.cfg.host} is writable`; }); }
  /** The fingerprint the server presents, for pinning on first use. */
  async fingerprint() { const { c, seen } = await this.connect(); await c.end().catch(() => undefined); return seen; }
}
export const hostKeyHash = (b: Buffer) => 'SHA256:' + createHash('sha256').update(b).digest('base64').replace(/=+$/, '');

export const realStoreFactory: StoreFactory = (cfg, localRoot) => {
  if (cfg.kind === 'local') return new LocalStore(path.join(localRoot, cfg.subdir));
  if (cfg.kind === 's3') return new S3Store(cfg);
  return new SftpStore(cfg);
};
