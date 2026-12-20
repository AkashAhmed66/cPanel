import { createHash, randomBytes } from 'node:crypto';
import { Readable, Writable, pipeline } from 'node:stream';
import { pipeline as pipe } from 'node:stream/promises';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { AgentClient } from '@panel/shared';
import tarStream from 'tar-stream';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { Env } from '../config/env';
import { DatabasesService } from '../databases/databases.service';
import { DnsService } from '../dns/dns.service';
import { AGENT, BACKUP_REPO, DB_REPO, ENV, MAIL_REPO, PANEL_DUMP, SECRETS, STORE_FACTORY } from '../infra/tokens';
import type { DbRepo } from '../databases/types';
import type { MailRepo } from '../mail/types';
import { firedBetween, parseCron } from '../pipelines/cron';
import type { SecretService } from '../secrets/secret.service';
import { Tap, decryptStream, encryptStream } from './crypto';
import type { PanelDump } from './panel-dump';
import { SECRET_FIELDS, SftpStore, readAll, targetConfigSchema, type BackupStore, type StoreFactory, type TargetConfig } from './stores';
import { BACKUP_ITEMS, type BackupRepo, type ManifestItem, type RunRecord, type ScheduleRecord, type TargetRecord } from './types';

export const targetSchema = z.object({ name: z.string().trim().min(1).max(60), config: targetConfigSchema }).strict();
const itemsSchema = z.array(z.enum(BACKUP_ITEMS)).min(1).max(BACKUP_ITEMS.length);
export const runSchema = z.object({ targetId: z.string().uuid(), items: itemsSchema, verify: z.boolean().default(true) }).strict();
export const scheduleSchema = z.object({
  name: z.string().trim().min(1).max(60), cron: z.string().trim().max(100), targetId: z.string().uuid(), items: itemsSchema, keepLast: z.number().int().min(1).max(365).default(7),
  keepDays: z.number().int().min(1).max(3650).nullable().default(null), verify: z.boolean().default(true),
}).strict();
export const scheduleUpdateSchema = scheduleSchema.partial().extend({ enabled: z.boolean().optional() }).strict();
export const restoreSchema = z.object({ confirm: z.string().max(200), wipe: z.boolean().default(true) }).strict();

export interface BackupOptions { dbWaitMs: number; dbPollMs: number; keepFailedDays: number }
interface Planned { kind: ManifestItem['kind']; name: string; meta?: ManifestItem['meta']; open: () => Promise<{ stream: Readable; after?: () => Promise<void> }> }

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-');
const toNode = (r: Response): Readable => { if (!r.body) throw new Error('the agent returned no data'); return Readable.fromWeb(r.body as any); };

@Injectable()
export class BackupService implements OnModuleInit, OnModuleDestroy {
  private log = new Logger('Backups');
  opts: BackupOptions = { dbWaitMs: 2 * 3600_000, dbPollMs: 1000, keepFailedDays: 30 };
  private timer: NodeJS.Timeout | null = null; private current: Promise<void> | null = null; private inflight = new Set<Promise<void>>();

  constructor(
    @Inject(BACKUP_REPO) private repo: BackupRepo, @Inject(SECRETS) private secrets: SecretService, @Inject(AGENT) private agent: AgentClient, @Inject(ENV) private env: Env,
    @Inject(STORE_FACTORY) private stores: StoreFactory, @Inject(PANEL_DUMP) private dump: PanelDump, @Inject(MAIL_REPO) private mail: MailRepo, @Inject(DB_REPO) private dbRepo: DbRepo,
    private dbs: DatabasesService, private dns: DnsService, private audit: AuditService,
  ) {}

  onModuleInit() {
    void this.recover();
    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) this.timer = setInterval(() => void this.tick().catch((e) => this.log.warn((e as Error).message)), 30_000).unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  async whenIdle() { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }

  /** A run that was in progress when the panel stopped never finished: fail it, and make sure the mail server it may have paused is running again. */
  async recover() {
    try {
      for (const r of await this.repo.listRuns(200)) if (r.status === 'running') await this.repo.updateRun(r.id, { status: 'failed', error: 'Interrupted by a panel restart', finishedAt: new Date() });
      const m = await this.mail.getServer();
      if (m?.status === 'running') { const c = await this.agent.container(m.containerName).catch(() => null); if (c && c.state !== 'running') await this.agent.containerAction(m.containerName, 'start').catch(() => undefined); }
    } catch (e) { this.log.warn(`recovery skipped: ${(e as Error).message}`); }
  }

  // ---------------- targets ----------------

  private config(t: TargetRecord): TargetConfig { return JSON.parse(this.secrets.decrypt(t.configEnc)) as TargetConfig; }
  private store(t: TargetRecord): BackupStore { return this.stores(this.config(t), this.env.BACKUP_LOCAL_DIR); }
  targetView(t: TargetRecord) {
    const cfg = this.config(t) as Record<string, any>; const view: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(cfg)) if (!SECRET_FIELDS.includes(k)) view[k] = v;
    for (const f of SECRET_FIELDS) if (f in cfg) view[`has${f[0].toUpperCase()}${f.slice(1)}`] = true;
    return { id: t.id, name: t.name, kind: t.kind, config: view, createdAt: t.createdAt };
  }
  async listTargets() { return (await this.repo.listTargets()).map((t) => this.targetView(t)); }
  private async target(id: string) { const t = await this.repo.getTarget(id); if (!t) throw new NotFoundException('Backup target not found'); return t; }

  /** Tries a target without saving it. For SFTP also returns the server's host-key fingerprint, which is pinned when the target is saved. */
  async probe(config: TargetConfig) {
    const store = this.stores(config, this.env.BACKUP_LOCAL_DIR);
    try {
      const detail = await store.test();
      const fingerprint = store instanceof SftpStore ? await store.fingerprint().catch(() => null) : null;
      return { ok: true as const, detail, ...(fingerprint ? { fingerprint } : {}) };
    } catch (e) { return { ok: false as const, error: this.clean((e as Error).message, config) }; }
  }
  /** Error text from a storage service can echo what was sent; never show a secret that was part of the configuration. */
  private clean(msg: string, cfg: Record<string, any>) { let m = msg; for (const f of SECRET_FIELDS) if (typeof cfg[f] === 'string' && cfg[f].length > 3) m = m.split(cfg[f]).join('***'); return m.slice(0, 300); }

  async createTarget(actor: string, b: z.infer<typeof targetSchema>) {
    if (await this.repo.findTargetByName(b.name)) throw new ConflictException('A target with that name already exists');
    let config = b.config;
    const r = await this.probe(config);
    if (!r.ok) throw new BadRequestException(`The target could not be reached: ${r.error}`);
    if (config.kind === 'sftp' && !config.hostFingerprint && 'fingerprint' in r && r.fingerprint) config = { ...config, hostFingerprint: r.fingerprint }; // pinned on first use
    const t = await this.repo.createTarget({ name: b.name, kind: config.kind, configEnc: this.secrets.encrypt(JSON.stringify(config)) });
    await this.audit.record({ actorId: actor, action: 'backup.target.created', target: t.id, meta: { name: t.name, kind: t.kind } });
    return { ...this.targetView(t), test: r.detail };
  }
  async testTarget(id: string) { const t = await this.target(id); return this.probe(this.config(t)); }
  async deleteTarget(actor: string, id: string) {
    const t = await this.target(id);
    if ((await this.repo.runsForTarget(id)).length) throw new ConflictException('This target still holds backups. Delete them first (that removes their files), then the target.');
    if ((await this.repo.listSchedules()).some((s) => s.targetId === id)) throw new ConflictException('A schedule uses this target');
    await this.repo.deleteTarget(id);
    await this.audit.record({ actorId: actor, action: 'backup.target.deleted', target: id, meta: { name: t.name } });
  }

  // ---------------- schedules ----------------

  scheduleView(s: ScheduleRecord) { return { id: s.id, name: s.name, cron: s.cron, targetId: s.targetId, items: s.items, keepLast: s.keepLast, keepDays: s.keepDays, verify: s.verify, enabled: s.enabled, lastRunAt: s.lastRunAt, createdAt: s.createdAt }; }
  async listSchedules() { return (await this.repo.listSchedules()).map((s) => this.scheduleView(s)); }
  private checkCron(c: string) { try { parseCron(c); } catch (e) { throw new BadRequestException((e as Error).message); } }
  async createSchedule(actor: string, b: z.infer<typeof scheduleSchema>) {
    this.checkCron(b.cron); await this.target(b.targetId);
    if (await this.repo.findScheduleByName(b.name)) throw new ConflictException('A schedule with that name already exists');
    const s = await this.repo.createSchedule({ name: b.name, cron: b.cron, targetId: b.targetId, items: b.items, keepLast: b.keepLast, keepDays: b.keepDays, verify: b.verify });
    await this.audit.record({ actorId: actor, action: 'backup.schedule.created', target: s.id, meta: { name: s.name, cron: s.cron } }); return this.scheduleView(s);
  }
  async updateSchedule(actor: string, id: string, b: z.infer<typeof scheduleUpdateSchema>) {
    const s = await this.repo.getSchedule(id); if (!s) throw new NotFoundException('Schedule not found');
    if (b.cron) this.checkCron(b.cron); if (b.targetId) await this.target(b.targetId);
    if (b.name && b.name !== s.name && (await this.repo.findScheduleByName(b.name))) throw new ConflictException('A schedule with that name already exists');
    const u = await this.repo.updateSchedule(id, b as Partial<ScheduleRecord>);
    await this.audit.record({ actorId: actor, action: 'backup.schedule.updated', target: id, meta: { fields: Object.keys(b) } }); return this.scheduleView(u);
  }
  async deleteSchedule(actor: string, id: string) { if (!(await this.repo.getSchedule(id))) throw new NotFoundException('Schedule not found'); await this.repo.deleteSchedule(id); await this.audit.record({ actorId: actor, action: 'backup.schedule.deleted', target: id }); }

  /** Starts a run for every schedule that fired since its last check. Exactly one run per firing, and none while another run is in progress. */
  async tick(now = new Date()) {
    let started = 0;
    for (const s of await this.repo.listSchedules()) {
      if (!s.enabled) continue; let spec; try { spec = parseCron(s.cron); } catch { continue; }
      if (!firedBetween(spec, s.lastRunAt ?? new Date(now.getTime() - 60_000), now)) continue;
      if (this.current) continue; // try again on the next tick
      await this.repo.updateSchedule(s.id, { lastRunAt: now });
      try { await this.start(null, { targetId: s.targetId, items: s.items as any, verify: s.verify }, 'schedule', s.id); started++; } catch (e) { this.log.warn(`scheduled backup ${s.name} skipped: ${(e as Error).message}`); }
    }
    return { started };
  }

  // ---------------- runs ----------------

  runView(r: RunRecord) { return { id: r.id, targetId: r.targetId, scheduleId: r.scheduleId, status: r.status, trigger: r.trigger, prefix: r.prefix, requested: r.requested, sizeBytes: r.sizeBytes, error: r.error, verifiedAt: r.verifiedAt, verifyOk: r.verifyOk, startedAt: r.startedAt, finishedAt: r.finishedAt, items: r.items.map((i) => ({ kind: i.kind, name: i.name, size: i.size, encSize: i.encSize, ok: i.ok, error: i.error ?? null })) }; }
  async listRuns(limit = 50) { return (await this.repo.listRuns(Math.min(limit, 200))).map((r) => this.runView(r)); }
  async getRun(id: string) { const r = await this.repo.getRun(id); if (!r) throw new NotFoundException('Backup not found'); return r; }
  async runDetail(id: string) { const r = await this.getRun(id); return { ...this.runView(r), log: r.log }; }

  async start(actor: string | null, b: z.infer<typeof runSchema>, trigger: 'manual' | 'schedule' = 'manual', scheduleId: string | null = null) {
    const t = await this.target(b.targetId);
    if (this.current) throw new ConflictException('A backup is already running');
    const run = await this.repo.createRun({ targetId: t.id, scheduleId, trigger, prefix: `panel-backup/${stamp()}-${randomBytes(3).toString('hex')}`, requested: [...new Set(b.items)], actorId: actor });
    await this.audit.record({ actorId: actor, action: 'backup.started', target: run.id, meta: { items: run.requested, trigger } });
    const p = this.execute(run.id, b.verify).catch((e) => this.log.error(`backup ${run.id}: ${(e as Error).message}`)).finally(() => { this.current = null; this.inflight.delete(p); });
    this.current = p; this.inflight.add(p);
    return this.runView(run);
  }

  private async note(id: string, line: string) { await this.repo.appendLog(id, line.endsWith('\n') ? line : line + '\n').catch(() => undefined); }

  private async plan(requested: string[], runId: string, actorId: string | null): Promise<{ groups: { before?: () => Promise<void>; after?: () => Promise<void>; items: Planned[] }[] }> {
    const groups: { before?: () => Promise<void>; after?: () => Promise<void>; items: Planned[] }[] = [];
    if (requested.includes('panel')) groups.push({ items: [{ kind: 'panel', name: 'panel-db', open: async () => ({ stream: this.dump() }) }] });
    if (requested.includes('apps')) {
      const vols = (await this.agent.volumes()).filter((v) => v.kind === 'application');
      groups.push({ items: vols.map((v) => ({ kind: 'volume' as const, name: v.name, meta: { volumeKind: 'application' }, open: async () => ({ stream: toNode(await this.agent.volumeArchive(v.name)) }) })) });
    }
    if (requested.includes('databases')) {
      for (const d of await this.dbs.list()) {
        if (!['running', 'stopped'].includes(d.status)) { await this.note(runId, `Skipping database ${d.name}: it is ${d.status}`); continue; }
        groups.push({ items: [{ kind: 'database', name: d.slug, meta: { engine: d.engine, slug: d.slug }, open: () => this.openDatabase(d.id, d.slug, d.name, runId, actorId) }] });
      }
    }
    if (requested.includes('mail')) {
      const m = await this.mail.getServer();
      if (m && m.status === 'running') {
        groups.push({
          // the mail store is copied cold: stopping the server for the copy is the only way to get a consistent one
          before: async () => { await this.note(runId, 'Pausing the mail server for a consistent copy'); await this.agent.containerAction(m.containerName, 'stop'); },
          after: async () => { await this.agent.containerAction(m.containerName, 'start'); await this.note(runId, 'Mail server started again'); },
          items: [m.volumeEtc, m.volumeData].map((v) => ({ kind: 'volume' as const, name: v, meta: { volumeKind: 'mail' }, open: async () => ({ stream: toNode(await this.agent.volumeArchive(v)) }) })),
        });
      } else await this.note(runId, 'Skipping mail: the mail server is not installed or not running');
    }
    if (requested.includes('dns')) groups.push({ items: [{ kind: 'dns', name: 'dns-zones', open: async () => ({ stream: Readable.from([Buffer.from(JSON.stringify({ zones: await this.exportZones() }))]) }) }] });
    return { groups };
  }

  private async exportZones() { const out: { name: string; bind: string }[] = []; for (const z of await this.dns.zoneNames()) out.push({ name: z, bind: await this.dns.exportZone(z) }); return out; }

  /** Takes a database's own backup, waits for it, streams the file, then removes the temporary copy kept on the host. */
  private async openDatabase(id: string, slug: string, name: string, runId: string, actorId: string | null) {
    await this.note(runId, `Backing up database ${name}`);
    const b = await this.dbs.backup(actorId, id, 'panel backup');
    const until = Date.now() + this.opts.dbWaitMs; let rec = await this.dbRepo.getBackup(b.id);
    while (rec && rec.status === 'running' && Date.now() < until) { await new Promise((r) => setTimeout(r, this.opts.dbPollMs)); rec = await this.dbRepo.getBackup(b.id); }
    if (!rec || rec.status !== 'ready' || !rec.file) throw new Error(rec?.error ?? 'the database backup did not finish');
    const res = await this.agent.backupResponse(rec.file);
    const meta = { file: rec.file, backupKind: rec.kind ?? 'logical' };
    return { stream: toNode(res), meta, after: async () => { await this.dbs.deleteBackup(actorId, id, rec!.id).catch(() => undefined); } };
  }

  private async execute(runId: string, verify: boolean) {
    const run = (await this.repo.getRun(runId))!; const target = (await this.repo.getTarget(run.targetId))!; const store = this.store(target); const master = this.env.MASTER_KEY;
    const items: ManifestItem[] = []; let n = 0; const uploaded: string[] = [];
    try {
      const { groups } = await this.plan(run.requested, runId, run.actorId);
      for (const g of groups) {
        let paused = false;
        try {
          if (g.before) { await g.before(); paused = true; }
          for (const it of g.items) {
            const key = `${run.prefix}/${String(++n).padStart(2, '0')}-${it.kind}-${it.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60)}.enc`;
            await this.note(runId, `Backing up ${it.kind} ${it.name}`);
            let opened: Awaited<ReturnType<Planned['open']>> | null = null;
            try {
              opened = await it.open();
              const tap = new Tap(); const enc = encryptStream(master);
              pipeline(opened.stream, tap, enc, (e) => { if (e) enc.destroy(e); });
              const encSize = await store.put(key, enc);
              uploaded.push(key);
              items.push({ kind: it.kind, name: it.name, key, size: tap.bytes, sha256: tap.sha256, encSize, ok: true, meta: { ...it.meta, ...((opened as any).meta ?? {}) } });
              await this.note(runId, `  ${(tap.bytes / 1048576).toFixed(1)} MB stored`);
            } catch (e) {
              const msg = this.clean((e as Error).message || 'failed', {});
              await store.delete(key).catch(() => undefined);
              items.push({ kind: it.kind, name: it.name, key, size: 0, sha256: '', encSize: 0, ok: false, error: msg });
              await this.note(runId, `  FAILED: ${msg}`);
            } finally { await opened?.after?.().catch(() => undefined); }
          }
        } finally { if (paused && g.after) await g.after().catch((e) => this.note(runId, `Could not start the mail server again: ${(e as Error).message}`)); }
      }
      const ok = items.filter((i) => i.ok);
      // the manifest travels with the data, so a backup can be read on a new machine without this panel's database
      const manifest = JSON.stringify({ version: 1, createdAt: new Date().toISOString(), prefix: run.prefix, items });
      await store.put(`${run.prefix}/manifest.enc`, Readable.from([Buffer.from(manifest)]).pipe(encryptStream(master)));
      const size = ok.reduce((a, i) => a + i.encSize, 0);
      const status = !items.length ? 'succeeded' : ok.length === items.length ? 'succeeded' : ok.length ? 'partial' : 'failed';
      await this.repo.updateRun(runId, { status, items, sizeBytes: size, finishedAt: new Date(), error: status === 'succeeded' ? null : items.filter((i) => !i.ok).map((i) => `${i.name}: ${i.error}`).join('; ').slice(0, 500) });
      await this.note(runId, `Finished: ${status}`);
      await this.audit.record({ actorId: run.actorId, action: `backup.${status === 'failed' ? 'failed' : 'completed'}`, target: runId, meta: { status, items: items.length, failed: items.length - ok.length, bytes: size } });
      if (verify && ok.length) await this.verify(null, runId).catch((e) => this.note(runId, `Verification could not run: ${(e as Error).message}`));
      if (run.scheduleId) await this.retain(run.scheduleId).catch((e) => this.note(runId, `Retention failed: ${(e as Error).message}`));
    } catch (e) {
      for (const k of uploaded) await store.delete(k).catch(() => undefined);
      const msg = this.clean((e as Error).message || 'The backup failed', {});
      await this.note(runId, `ERROR: ${msg}`);
      await this.repo.updateRun(runId, { status: 'failed', items, error: msg, finishedAt: new Date() });
      await this.audit.record({ actorId: run.actorId, action: 'backup.failed', target: runId, meta: { error: msg } });
    }
  }

  // ---------------- integrity ----------------

  /** Reads every stored file back, decrypts it and compares size and SHA-256 with the manifest. Proves the data is there and readable now. */
  async verify(actor: string | null, id: string) {
    const run = await this.getRun(id); const target = await this.target(run.targetId); const store = this.store(target); const master = this.env.MASTER_KEY;
    if (run.status === 'running') throw new ConflictException('The backup is still running');
    const problems: string[] = [];
    for (const it of run.items.filter((i) => i.ok)) {
      try {
        const tap = new Tap(); await pipe(await store.get(it.key), decryptStream(master), tap, new Writable({ write(_c, _e, cb) { cb(); } }));
        if (tap.bytes !== it.size || tap.sha256 !== it.sha256) problems.push(`${it.name}: content differs from what was backed up`);
      } catch (e) { problems.push(`${it.name}: ${this.clean((e as Error).message, {})}`); }
    }
    try { const m = JSON.parse((await readAll((await store.get(`${run.prefix}/manifest.enc`)).pipe(decryptStream(master)))).toString()); if (!Array.isArray(m.items) || m.items.length !== run.items.length) problems.push('the stored manifest does not match this record'); } catch (e) { problems.push(`manifest: ${(e as Error).message}`); }
    const ok = problems.length === 0;
    await this.repo.updateRun(id, { verifiedAt: new Date(), verifyOk: ok });
    await this.note(id, ok ? 'Verification passed: every file was read back and matches.' : `Verification FAILED: ${problems.join('; ')}`);
    await this.audit.record({ actorId: actor, action: ok ? 'backup.verified' : 'backup.verify_failed', target: id, meta: { problems: problems.slice(0, 5) } });
    return { ok, problems, checked: run.items.filter((i) => i.ok).length };
  }

  // ---------------- retention ----------------

  private async deleteFiles(run: RunRecord) { const store = this.store((await this.repo.getTarget(run.targetId))!); await store.deletePrefix(run.prefix); }
  async deleteRun(actor: string, id: string) {
    const run = await this.getRun(id); if (run.status === 'running') throw new ConflictException('The backup is still running');
    await this.deleteFiles(run); await this.repo.deleteRun(id);
    await this.audit.record({ actorId: actor, action: 'backup.deleted', target: id, meta: { prefix: run.prefix } });
  }
  /** Keeps the newest `keepLast` finished runs of a schedule and drops anything older than `keepDays`; failed runs hold no data and are dropped after a month. */
  async retain(scheduleId: string) {
    const s = await this.repo.getSchedule(scheduleId); if (!s) return 0; let removed = 0;
    const done = (await this.repo.runsForSchedule(scheduleId)).filter((r) => r.status !== 'running');
    const good = done.filter((r) => r.status === 'succeeded' || r.status === 'partial');
    for (const [i, r] of good.entries()) {
      const tooMany = i >= s.keepLast; const tooOld = s.keepDays !== null && Date.now() - r.startedAt.getTime() > s.keepDays * 86_400_000;
      if (tooMany || tooOld) { await this.deleteFiles(r).catch(() => undefined); await this.repo.deleteRun(r.id); removed++; }
    }
    for (const r of done.filter((x) => x.status === 'failed' && Date.now() - x.startedAt.getTime() > this.opts.keepFailedDays * 86_400_000)) { await this.repo.deleteRun(r.id); removed++; }
    if (removed) await this.audit.record({ actorId: null, action: 'backup.retention', target: scheduleId, meta: { removed } });
    return removed;
  }

  // ---------------- preview & restore ----------------

  private async decrypted(run: RunRecord, it: ManifestItem): Promise<Readable> {
    const target = await this.target(run.targetId); const src = await this.store(target).get(it.key);
    const dec = decryptStream(this.env.MASTER_KEY); pipeline(src, dec, (e) => { if (e) dec.destroy(e); }); return dec;
  }
  private item(run: RunRecord, n: number) { const it = run.items[n]; if (!it || !it.ok) throw new NotFoundException('That item is not in this backup'); return it; }

  /** What a restore would put back, without changing anything. */
  async preview(id: string, n: number) {
    const run = await this.getRun(id); const it = this.item(run, n);
    const base = { kind: it.kind, name: it.name, size: it.size, sha256: it.sha256 };
    if (it.kind === 'volume') {
      const ex = tarStream.extract(); const entries: { path: string; size: number; type: string }[] = []; let total = 0;
      const src = await this.decrypted(run, it);
      await new Promise<void>((res, rej) => {
        ex.on('entry', (h, s, next) => { total++; if (entries.length < 300) entries.push({ path: h.name, size: h.size ?? 0, type: h.type ?? 'file' }); s.on('end', next); s.resume(); });
        ex.on('finish', res); ex.on('error', rej); src.on('error', rej); src.pipe(ex);
      });
      return { ...base, entries, totalEntries: total, truncated: total > entries.length };
    }
    if (it.kind === 'dns') {
      const z = JSON.parse((await readAll(await this.decrypted(run, it))).toString()) as { zones: { name: string; bind: string }[] };
      return { ...base, zones: z.zones.map((x) => ({ name: x.name, records: x.bind.split('\n').filter((l) => l && !l.startsWith(';') && !l.startsWith('$')).length })) };
    }
    if (it.kind === 'database') return { ...base, engine: it.meta?.engine, backupKind: it.meta?.backupKind };
    return { ...base, note: 'The panel database is restored from the command line while the panel is stopped; see docs/backups.md.' };
  }

  async restore(actor: string, id: string, n: number, b: z.infer<typeof restoreSchema>) {
    const run = await this.getRun(id); const it = this.item(run, n);
    if (run.status === 'running') throw new ConflictException('The backup is still running');
    if (it.kind === 'panel') throw new BadRequestException('The panel database is restored from the command line while the panel is stopped (see docs/backups.md)');
    if (b.confirm !== it.name) throw new BadRequestException(`Type "${it.name}" to confirm`);
    if (this.current) throw new ConflictException('A backup is running; try again when it has finished');
    await this.audit.record({ actorId: actor, action: 'backup.restore.started', target: id, meta: { item: it.name, kind: it.kind, wipe: b.wipe } });
    try {
      if (it.kind === 'volume') await this.restoreVolume(it, run, b.wipe);
      else if (it.kind === 'database') await this.restoreDatabase(actor, it, run);
      else await this.restoreDns(actor, it, run);
    } catch (e) { await this.audit.record({ actorId: actor, action: 'backup.restore.failed', target: id, meta: { item: it.name, error: (e as Error).message } }); throw e; }
    await this.audit.record({ actorId: actor, action: 'backup.restore.completed', target: id, meta: { item: it.name } });
    return { ok: true, restored: it.name };
  }

  private async restoreVolume(it: ManifestItem, run: RunRecord, wipe: boolean) {
    const vol = (await this.agent.volumes()).find((v) => v.name === it.name);
    if (!vol) throw new BadRequestException(`The volume ${it.name} does not exist on this host (restore targets an existing volume: recreate the application or mail server first)`);
    const isMail = it.meta?.volumeKind === 'mail'; const m = isMail ? await this.mail.getServer() : null;
    const users = isMail && m ? [m.containerName] : vol.usedBy; const stopped: string[] = [];
    try {
      for (const c of users) { const st = await this.agent.container(c).catch(() => null); if (st?.state === 'running') { await this.agent.containerAction(c, 'stop'); stopped.push(c); } }
      await this.agent.volumeRestore(it.name, await this.decrypted(run, it), wipe);
    } finally { for (const c of stopped) await this.agent.containerAction(c, 'start').catch(() => undefined); }
  }

  private async restoreDatabase(actor: string, it: ManifestItem, run: RunRecord) {
    const db = await this.dbRepo.findBySlug(it.meta?.slug ?? it.name);
    if (!db) throw new BadRequestException(`There is no database "${it.name}" to restore into. Create a ${it.meta?.engine ?? ''} database with that name first.`);
    if (it.meta?.engine && db.engine !== it.meta.engine) throw new BadRequestException(`That backup is from a ${it.meta.engine} database, but ${db.name} is ${db.engine}`);
    const file = it.meta?.file; if (!file) throw new BadRequestException('The backup does not record its file name');
    await this.agent.putBackup(file, await this.decrypted(run, it));
    await this.dbs.restoreFromFile(actor, db.id, file, (it.meta?.backupKind as 'logical' | 'volume') ?? 'logical', it.size);
  }

  private async restoreDns(actor: string, it: ManifestItem, run: RunRecord) {
    const z = JSON.parse((await readAll(await this.decrypted(run, it))).toString()) as { zones: { name: string; bind: string }[] };
    const have = new Set(await this.dns.zoneNames());
    for (const zone of z.zones) { if (!have.has(zone.name)) await this.dns.createZone(actor, zone.name); await this.dns.importZone(actor, zone.name, zone.bind, 'replace'); }
  }

  /** What the Backups page shows first: the last good backup, whether it was checked, and which master key is needed to read any of them. */
  async status() {
    const runs = await this.repo.listRuns(100); const good = runs.filter((r) => r.status === 'succeeded' || r.status === 'partial');
    const last = good[0] ?? null; const schedules = (await this.repo.listSchedules()).filter((s) => s.enabled);
    return { lastGood: last ? { id: last.id, at: last.finishedAt ?? last.startedAt, status: last.status, verifyOk: last.verifyOk } : null, scheduled: schedules.length, targets: (await this.repo.listTargets()).length, running: !!this.current, keyId: this.keyFingerprint(), unverified: good.filter((r) => r.verifyOk === null).length };
  }

  /** The key to give to people who keep copies of the master key: a short fingerprint, to tell which key a backup needs. */
  keyFingerprint() { return createHash('sha256').update(Buffer.from(this.env.MASTER_KEY, 'base64')).update('panel-backup-key-id').digest('hex').slice(0, 12); }
}

