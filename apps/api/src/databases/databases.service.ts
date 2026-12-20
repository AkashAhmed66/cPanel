import { randomInt } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AgentRejectedError, type AgentClient, type RunSpec } from '@panel/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import type { Env } from '../config/env';
import { AGENT, APP_REPO, DB_REPO, ENV, SECRETS } from '../infra/tokens';
import { AppsService, slugify } from '../apps/apps.service';
import { appAlias } from '../domains/nginx.service';
import type { AppRepo } from '../apps/types';
import type { SecretService } from '../secrets/secret.service';
import { connectionString, renderService, type ServiceDefinition } from '../services/definition';
import { DefinitionRegistry } from '../services/registry';
import type { DbBackupRecord, DbInstanceRecord, DbRepo, DbUserRecord } from './types';

export const NAME_RE = /^[a-z][a-z0-9_]{0,30}$/;
const RESERVED_USERS = new Set(['root', 'postgres', 'admin', 'default', 'mysql', 'system', 'elastic', 'public', 'replication']);

export const createSchema = z.object({
  name: z.string().trim().min(1).max(60),
  engine: z.string().min(1).max(30),
  version: z.string().max(40).optional(),
  database: z.string().regex(NAME_RE, 'use lowercase letters, digits and underscores, starting with a letter').optional(),
  memoryMb: z.number().int().min(32).max(65536).optional(),
  cpus: z.number().min(0.1).max(64).optional(),
  externalAccess: z.boolean().default(false),
});
export const updateSchema = z.object({ memoryMb: z.number().int().min(32).max(65536).optional(), cpus: z.number().min(0.1).max(64).nullable().optional(), externalAccess: z.boolean().optional() }).strict();
export const userSchema = z.object({
  name: z.string().regex(NAME_RE, 'use lowercase letters, digits and underscores, starting with a letter'),
  privilege: z.enum(['readwrite', 'readonly']).default('readwrite'),
  database: z.string().regex(NAME_RE).optional(),
  password: z.string().regex(/^[A-Za-z0-9!#%^*()_+=.,:@-]{12,128}$/, 'password must be 12-128 characters from letters, digits and !#%^*()_+=.,:@-').optional(),
});

/** 28 characters with at least one upper, lower, digit and one of -_. (engines such as OpenSearch insist on a mix). */
export function genPassword(len = 28): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ', lower = 'abcdefghijkmnopqrstuvwxyz', digit = '23456789', all = upper + lower + digit;
  const chars = Array.from({ length: len }, () => all[randomInt(all.length)]);
  const slots = new Set<number>();
  while (slots.size < 4) slots.add(randomInt(len));
  const [a, b, c, d] = [...slots];
  chars[a] = upper[randomInt(upper.length)]; chars[b] = lower[randomInt(lower.length)]; chars[c] = digit[randomInt(digit.length)]; chars[d] = '-_.'[randomInt(3)];
  return chars.join('');
}

export interface DbOptions { attempts: number; intervalMs: number }

/** Engines Adminer can administer, and the query parameter its login page uses for each. */
export const ADMINER_DRIVERS: Record<string, string> = { postgres: 'pgsql', mysql: 'server', mariadb: 'server' };
export const TOOLS_NETWORK = 'panel-tools';
const ADMINER_IMAGE = 'adminer:5';
const FAILED_CLEANUP = 'failed';

@Injectable()
export class DatabasesService {
  private log = new Logger('Databases');
  /** Health wait: how often and how many times to ask. Tests shorten this. */
  opts: DbOptions = { attempts: 150, intervalMs: 2000 };
  private inflight = new Set<Promise<void>>();

  constructor(
    @Inject(DB_REPO) private repo: DbRepo, @Inject(SECRETS) private secrets: SecretService, @Inject(AGENT) private agent: AgentClient, @Inject(ENV) private env: Env,
    @Inject(APP_REPO) private apps: AppRepo, private audit: AuditService, private defs: DefinitionRegistry, private appsSvc: AppsService,
  ) {}

  /** Resolves when background work (provisioning, backups, restores) has settled. */
  async whenIdle() { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }
  private launch(fn: () => Promise<void>) { const p = fn().catch((e) => this.log.error((e as Error).message)).finally(() => this.inflight.delete(p)); this.inflight.add(p); }

  engines() { return this.defs.list('database').map((d) => ({ id: d.id, name: d.name, category: d.category, description: d.description, versions: d.versions, defaultVersion: d.defaultVersion, port: d.port, database: d.database, memoryMb: d.resources.memoryMb, minMemoryMb: d.resources.minMemoryMb, capabilities: d.capabilities, envName: d.connection.envName })); }
  private def(r: Pick<DbInstanceRecord, 'engine'>): ServiceDefinition { return this.defs.get(r.engine); }
  private rootPassword(r: DbInstanceRecord) { return this.secrets.decrypt(r.rootPasswordEnc); }
  async get(id: string) { const r = await this.repo.get(id); if (!r) throw new NotFoundException('Database not found'); return r; }

  /** Live container state; null when the agent cannot be reached. */
  private async live(r: DbInstanceRecord) {
    if (r.status === 'creating' || r.status === 'failed') return null;
    try { const c = await this.agent.container(r.containerName); return { state: c.state, health: c.health ?? null }; } catch { return null; }
  }
  async view(r: DbInstanceRecord, withLive = true) {
    const d = this.defs.find(r.engine); const live = withLive ? await this.live(r) : null; const links = await this.repo.listLinks(r.id);
    return {
      id: r.id, name: r.name, slug: r.slug, engine: r.engine, engineName: d?.name ?? r.engine, category: d?.category ?? null, version: r.version, status: r.status,
      state: live?.state ?? null, health: live?.health ?? null, containerName: r.containerName, networkName: r.networkName, database: r.database,
      memoryMb: r.memoryMb, cpus: r.cpus, externalEnabled: r.externalEnabled, externalPort: r.externalPort, lastError: r.lastError, createdAt: r.createdAt,
      capabilities: d?.capabilities ?? null, port: d?.port ?? null, linkedApps: links.length,
      adminer: { supported: r.engine in ADMINER_DRIVERS, enabled: r.adminerEnabled, path: r.adminerEnabled ? this.adminerPath(r) : null },
    };
  }
  async list() { return Promise.all((await this.repo.list()).map((r) => this.view(r))); }
  async detail(id: string) { return this.view(await this.get(id)); }
  async logOf(id: string, offset = 0) { const r = await this.get(id); return { log: r.log.slice(offset), logLength: r.log.length }; }

  // ---------------- provisioning ----------------

  private spec(r: DbInstanceRecord): RunSpec {
    const d = this.def(r);
    const s = renderService(d, r.version, { rootPassword: this.rootPassword(r), database: r.database ?? undefined, name: r.name });
    return {
      name: r.containerName, image: s.image, env: s.env, ...(s.command.length ? { command: s.command } : {}),
      ports: r.externalEnabled ? [{ container: d.port, host: 0, bind: '0.0.0.0' }] : [],
      volumes: [{ name: r.volumeName, target: d.dataPath }], restart: 'unless-stopped', memoryMb: r.memoryMb, ...(r.cpus ? { cpus: r.cpus } : {}),
      labels: { 'panel.db.engine': r.engine, 'panel.db.id': r.id },
      network: r.networkName, aliases: [r.containerName], healthcheck: s.healthcheck, ...(d.resources.nofile ? { nofile: d.resources.nofile } : {}),
    };
  }

  async create(actor: string, b: z.infer<typeof createSchema>) {
    const d = this.defs.find(b.engine);
    if (!d || d.kind !== 'database') throw new BadRequestException(`Unknown database engine "${b.engine}"`);
    const version = b.version ?? d.defaultVersion;
    if (!d.versions.includes(version)) throw new BadRequestException(`${d.name} version ${version} is not available (choose from ${d.versions.join(', ')})`);
    const memoryMb = b.memoryMb ?? d.resources.memoryMb;
    if (memoryMb < d.resources.minMemoryMb) throw new BadRequestException(`${d.name} needs at least ${d.resources.minMemoryMb} MB of memory`);
    const slug = slugify(b.name).slice(0, 30).replace(/-+$/, '');
    if (!slug) throw new BadRequestException('Name must contain letters or digits');
    if (await this.repo.findBySlug(slug)) throw new ConflictException('A database with a similar name already exists');
    let database: string | null = null;
    if (d.database) { database = b.database ?? (/^[a-z]/.test(slug) ? slug : `db_${slug}`).replace(/-/g, '_').slice(0, 31); if (!NAME_RE.test(database)) throw new BadRequestException('Could not derive a valid database name; set one explicitly'); }
    else if (b.database) throw new BadRequestException(`${d.name} has no separate databases to name`);
    const r = await this.repo.create({
      name: b.name, slug, engine: d.id, version, containerName: `db-${slug}`, networkName: `panel-db-${slug}`, volumeName: `panel-db-${slug}`,
      rootUser: d.rootUser, rootPasswordEnc: this.secrets.encrypt(genPassword()), database, memoryMb, cpus: b.cpus ?? null, externalEnabled: b.externalAccess,
    });
    await this.audit.record({ actorId: actor, action: 'db.created', target: r.id, meta: { name: r.name, engine: r.engine, version, external: r.externalEnabled } });
    this.launch(() => this.provision(r.id, actor));
    return this.view(r, false);
  }

  private async note(id: string, line: string) { await this.repo.appendLog(id, line.endsWith('\n') ? line : line + '\n').catch(() => undefined); }

  /** Waits for the engine's own health check (a real query), not merely for the container to exist. */
  private async waitHealthy(r: DbInstanceRecord): Promise<{ ok: true } | { ok: false; reason: string }> {
    for (let i = 0; i < this.opts.attempts; i++) {
      const c = await viaAgent(() => this.agent.container(r.containerName));
      if (c.state === 'exited' || c.state === 'dead') return { ok: false, reason: 'The database container stopped right after starting' };
      if (c.health === 'healthy') return { ok: true };
      if (c.health === 'unhealthy') return { ok: false, reason: 'The database started but its health check keeps failing' };
      await new Promise((res) => setTimeout(res, this.opts.intervalMs));
    }
    return { ok: false, reason: 'The database did not become healthy in time' };
  }

  private async provision(id: string, actor: string) {
    const r = (await this.repo.get(id))!; const d = this.def(r);
    try {
      const image = `${d.image}:${r.version}`;
      await this.note(id, `Pulling ${image}`);
      const pulled = await this.agent.pullImage(image, (l) => void this.note(id, l));
      if (!pulled.ok) throw new Error(pulled.error ?? 'Could not pull the image');
      await this.note(id, 'Starting the database');
      const detail = await this.agent.runContainer(this.spec(r));
      const external = r.externalEnabled ? detail.ports.find((p) => p.private === d.port && p.public)?.public ?? null : null;
      await this.repo.update(id, { externalPort: external });
      await this.note(id, 'Waiting for the database to accept queries');
      const h = await this.waitHealthy(r);
      if (!h.ok) { const logs = await this.agent.logs(r.containerName, 30).catch(() => ''); if (logs) await this.note(id, `--- last output ---\n${logs}`); throw new Error(h.reason); }
      let version = '';
      try { version = (await this.agent.dbOp(r.containerName, 'info')).info ?? ''; } catch { /* version display only */ }
      if (version) await this.note(id, `Server: ${version}`);
      await this.repo.update(id, { status: 'running', lastError: null });
      await this.note(id, 'Ready');
      await this.audit.record({ actorId: actor, action: 'db.provisioned', target: id, meta: { name: r.name } });
    } catch (e) {
      const msg = (e as Error).message || 'Provisioning failed';
      await this.note(id, `ERROR: ${msg}`);
      // nothing worth keeping from a database that never worked: remove the half-created pieces
      await this.agent.removeContainer(r.containerName).catch(() => undefined);
      await this.agent.removeVolume(r.volumeName).catch(() => undefined);
      await this.agent.removeNetwork(r.networkName).catch(() => undefined);
      await this.repo.update(id, { status: FAILED_CLEANUP, lastError: msg });
      await this.audit.record({ actorId: actor, action: 'db.provision.failed', target: id, meta: { name: r.name, error: msg } });
    }
  }

  // ---------------- lifecycle ----------------

  async lifecycle(actor: string, id: string, action: 'start' | 'stop' | 'restart') {
    const r = await this.get(id);
    if (!['running', 'stopped'].includes(r.status)) throw new ConflictException(`The database is ${r.status}`);
    await viaAgent(() => this.agent.containerAction(r.containerName, action));
    const u = await this.repo.update(id, { status: action === 'stop' ? 'stopped' : 'running' });
    await this.audit.record({ actorId: actor, action: `db.${action}`, target: id, meta: { name: r.name } });
    return this.view(u);
  }

  /** Applies memory, CPU or external-access changes by recreating the container on the same data volume. */
  async update(actor: string, id: string, b: z.infer<typeof updateSchema>) {
    const r = await this.get(id); const d = this.def(r);
    if (!['running', 'stopped'].includes(r.status)) throw new ConflictException(`The database is ${r.status}`);
    if (b.memoryMb !== undefined && b.memoryMb < d.resources.minMemoryMb) throw new BadRequestException(`${d.name} needs at least ${d.resources.minMemoryMb} MB of memory`);
    const next = { memoryMb: b.memoryMb ?? r.memoryMb, cpus: b.cpus === undefined ? r.cpus : b.cpus, externalEnabled: b.externalAccess ?? r.externalEnabled };
    if (next.memoryMb === r.memoryMb && next.cpus === r.cpus && next.externalEnabled === r.externalEnabled) return this.view(r);
    const wasRunning = r.status === 'running';
    const u = await this.repo.update(id, { status: 'updating', lastError: null });
    await this.audit.record({ actorId: actor, action: 'db.update', target: id, meta: { name: r.name, ...b } });
    this.launch(() => this.recreate(r, next, wasRunning));
    return this.view(u, false);
  }

  private async recreate(old: DbInstanceRecord, next: Pick<DbInstanceRecord, 'memoryMb' | 'cpus' | 'externalEnabled'>, wasRunning: boolean) {
    const d = this.def(old);
    const apply = async (cfg: DbInstanceRecord) => {
      await this.agent.removeContainer(cfg.containerName).catch(() => undefined);
      const detail = await this.agent.runContainer(this.spec(cfg));
      const external = cfg.externalEnabled ? detail.ports.find((p) => p.private === d.port && p.public)?.public ?? null : null;
      await this.repo.update(cfg.id, { memoryMb: cfg.memoryMb, cpus: cfg.cpus, externalEnabled: cfg.externalEnabled, externalPort: external });
      if (!wasRunning) { await this.agent.containerAction(cfg.containerName, 'stop'); return; }
      const h = await this.waitHealthy(cfg);
      if (!h.ok) throw new Error(h.reason);
    };
    try {
      await apply({ ...old, ...next });
      await this.repo.update(old.id, { status: wasRunning ? 'running' : 'stopped', lastError: null });
    } catch (e) {
      const msg = (e as Error).message;
      // put the previous configuration back so the data stays reachable
      try { await apply(old); await this.repo.update(old.id, { status: wasRunning ? 'running' : 'stopped', lastError: `The change was not applied: ${msg}` }); }
      catch (e2) { await this.repo.update(old.id, { status: 'failed', lastError: `${msg}. Restoring the previous settings also failed: ${(e2 as Error).message}` }); }
    }
  }

  async remove(actor: string, id: string, deleteData: boolean) {
    const r = await this.get(id);
    if (['creating', 'updating', 'restoring'].includes(r.status)) throw new ConflictException(`The database is ${r.status}; wait for it to finish`);
    const links = await this.repo.listLinks(r.id);
    if (links.length) {
      const names = await Promise.all(links.map(async (l) => (await this.apps.getApp(l.appId))?.name ?? l.appId));
      throw new ConflictException(`Unlink the applications that use this database first: ${names.join(', ')}`);
    }
    if (r.adminerEnabled) await this.agent.removeContainer(this.adminerContainer(r)).catch(() => undefined);
    await viaAgent(() => this.agent.removeContainer(r.containerName)).catch((e) => { if (!(e instanceof HttpException && e.getStatus() === 404) && !(e instanceof NotFoundException)) throw e; });
    if (deleteData) {
      await this.agent.removeVolume(r.volumeName).catch(() => undefined);
      await this.agent.removeNetwork(r.networkName).catch(() => undefined);
      for (const b of await this.repo.listBackups(r.id)) if (b.file) await this.agent.deleteBackup(b.file).catch(() => undefined);
    }
    await this.repo.delete(id);
    await this.audit.record({ actorId: actor, action: 'db.deleted', target: id, meta: { name: r.name, deleteData } });
  }

  // ---------------- admin tool (Adminer), reachable only through the panel's login ----------------

  private adminerContainer(r: DbInstanceRecord) { return `tool-adminer-${r.slug}`; }
  /** Pre-filled login page; the user still has to enter the password. */
  private adminerPath(r: DbInstanceRecord) {
    const q = new URLSearchParams({ [ADMINER_DRIVERS[r.engine]]: r.containerName, username: r.rootUser, ...(r.database ? { db: r.database } : {}) });
    return `/tools/adminer/${r.slug}/?${q}`;
  }
  async setAdminer(actor: string, id: string, enabled: boolean) {
    const r = await this.get(id);
    if (!(r.engine in ADMINER_DRIVERS)) throw new BadRequestException(`Adminer does not support ${this.def(r).name}`);
    if (enabled) {
      if (r.status !== 'running') throw new ConflictException('Start the database first');
      if (r.adminerEnabled) return this.view(r);
      const pulled = await viaAgent(() => this.agent.pullImage(ADMINER_IMAGE, () => undefined));
      if (!pulled.ok) throw new BadRequestException(pulled.error ?? 'Could not pull the Adminer image');
      await this.agent.removeContainer(this.adminerContainer(r)).catch(() => undefined);
      // reachable by the proxy over the tools network and by nothing else; it joins only this database's private network
      await viaAgent(() => this.agent.runContainer({
        name: this.adminerContainer(r), image: ADMINER_IMAGE, restart: 'unless-stopped', memoryMb: 128, network: TOOLS_NETWORK, aliases: [this.adminerContainer(r)], extraNetworks: [r.networkName],
        env: { ADMINER_DEFAULT_SERVER: r.containerName }, labels: { 'panel.tool': 'adminer', 'panel.db.id': r.id },
      }));
    } else await this.agent.removeContainer(this.adminerContainer(r)).catch(() => undefined);
    const u = await this.repo.update(id, { adminerEnabled: enabled });
    await this.audit.record({ actorId: actor, action: enabled ? 'db.tool.enabled' : 'db.tool.disabled', target: id, meta: { tool: 'adminer' } });
    return this.view(u);
  }

  // ---------------- connection details, stats, logs ----------------

  private async credentials(r: DbInstanceRecord, userName?: string) {
    if (!userName || userName === r.rootUser) return { user: r.rootUser, password: this.rootPassword(r), database: r.database ?? undefined, isRoot: true };
    const u = await this.repo.getUser(r.id, userName); if (!u) throw new NotFoundException('User not found');
    return { user: u.name, password: this.secrets.decrypt(u.passwordEnc), database: u.database, isRoot: false };
  }
  /** Connection strings with the secret included, so this is a manage-only view. */
  async connection(actor: string, id: string, userName?: string) {
    const r = await this.get(id); const d = this.def(r); const c = await this.credentials(r, userName);
    const url = (host: string, port: number) => connectionString(d, { user: c.user, password: c.password, host, port, database: c.database });
    await this.audit.record({ actorId: actor, action: 'db.connection.viewed', target: id, meta: { user: c.user } });
    const ext = r.externalEnabled && r.externalPort ? { host: this.env.PANEL_PUBLIC_IP ?? null, port: r.externalPort, url: url(this.env.PANEL_PUBLIC_IP ?? 'YOUR-SERVER-ADDRESS', r.externalPort) } : null;
    return { user: c.user, password: c.password, database: c.database ?? null, envName: d.connection.envName, internal: { host: r.containerName, port: d.port, url: url(r.containerName, d.port) }, external: ext };
  }
  async stats(id: string) {
    const r = await this.get(id);
    if (r.status !== 'running') return { status: r.status, cpuPercent: null, memUsed: null, memLimit: null, health: null, version: null };
    const [c, s] = await Promise.all([viaAgent(() => this.agent.container(r.containerName)), viaAgent(() => this.agent.stats(r.containerName))]);
    let version: string | null = null;
    try { version = (await this.agent.dbOp(r.containerName, 'info')).info ?? null; } catch { /* leave blank */ }
    return { status: r.status, state: c.state, health: c.health ?? null, cpuPercent: s.cpuPercent, memUsed: s.memUsed, memLimit: s.memLimit, version };
  }
  async logs(id: string, tail: number) { const r = await this.get(id); return viaAgent(() => this.agent.logs(r.containerName, tail)); }

  // ---------------- users and databases (SQL engines) ----------------

  private requireUsers(r: DbInstanceRecord) {
    const d = this.def(r);
    if (d.capabilities.users !== 'sql') throw new BadRequestException(`${d.name} has a single admin credential; the panel does not manage separate users for it`);
    if (r.status !== 'running') throw new ConflictException('Start the database first');
  }
  private async op(r: DbInstanceRecord, op: string, args: Parameters<AgentClient['dbOp']>[2] = {}) {
    try { return await viaAgent(() => this.agent.dbOp(r.containerName, op, args)); }
    catch (e) { if (e instanceof AgentRejectedError) throw new BadRequestException(e.message); throw e; }
  }

  async listUsers(id: string) {
    const r = await this.get(id); const d = this.def(r);
    if (d.capabilities.users !== 'sql') return { managed: false, users: [] as unknown[] };
    const rows = await this.repo.listUsers(id);
    let inEngine: Set<string> | null = null;
    if (r.status === 'running') { try { inEngine = new Set((await this.agent.dbOp(r.containerName, 'list-users')).items ?? []); } catch { /* unknown */ } }
    const appNames = new Map((await this.apps.listApps()).map((a) => [a.id, a.name]));
    return { managed: true, users: rows.map((u) => ({ name: u.name, privilege: u.privilege, database: u.database, appId: u.appId, appName: u.appId ? appNames.get(u.appId) ?? null : null, inEngine: inEngine ? inEngine.has(u.name) : null, createdAt: u.createdAt })) };
  }

  /** Creates the user, or updates the password/privilege of an existing panel-managed one. The password is returned once. */
  async createUser(actor: string, id: string, b: z.infer<typeof userSchema>, appId: string | null = null) {
    const r = await this.get(id); this.requireUsers(r);
    if (RESERVED_USERS.has(b.name) || b.name.startsWith('pg_')) throw new BadRequestException(`"${b.name}" is a reserved name`);
    const database = b.database ?? r.database;
    if (!database) throw new BadRequestException('Choose a database for this user');
    const password = b.password ?? genPassword();
    await this.op(r, 'create-user', { name: b.name, password, database, privilege: b.privilege });
    const existing = await this.repo.getUser(id, b.name);
    await this.repo.upsertUser({ instanceId: id, name: b.name, passwordEnc: this.secrets.encrypt(password), privilege: b.privilege, database, appId: appId ?? existing?.appId ?? null });
    await this.audit.record({ actorId: actor, action: existing ? 'db.user.updated' : 'db.user.created', target: id, meta: { user: b.name, privilege: b.privilege, database } });
    return { name: b.name, privilege: b.privilege, database, password };
  }

  async deleteUser(actor: string, id: string, name: string) {
    const r = await this.get(id); this.requireUsers(r);
    const u = await this.repo.getUser(id, name); if (!u) throw new NotFoundException('User not found');
    if ((await this.repo.listLinks(id)).some((l) => l.userName === name)) throw new ConflictException('An application is linked with this user; unlink it first');
    await this.op(r, 'drop-user', { name, database: u.database });
    await this.repo.deleteUser(id, name);
    await this.audit.record({ actorId: actor, action: 'db.user.deleted', target: id, meta: { user: name } });
  }

  async listDatabases(id: string) {
    const r = await this.get(id); const d = this.def(r);
    if (!d.database) return { managed: false, databases: [] as string[] };
    if (r.status !== 'running') return { managed: true, databases: r.database ? [r.database] : [] };
    return { managed: true, databases: (await this.op(r, 'list-databases')).items ?? [] };
  }
  async createDatabase(actor: string, id: string, name: string) {
    const r = await this.get(id); this.requireUsers(r);
    if (!NAME_RE.test(name)) throw new BadRequestException('Use lowercase letters, digits and underscores, starting with a letter');
    await this.op(r, 'create-database', { name });
    await this.audit.record({ actorId: actor, action: 'db.database.created', target: id, meta: { database: name } });
    return { name };
  }
  async dropDatabase(actor: string, id: string, name: string) {
    const r = await this.get(id); this.requireUsers(r);
    if (name === r.database) throw new ConflictException('This is the database the instance was created with; delete the whole instance instead');
    if ((await this.repo.listUsers(id)).some((u) => u.database === name)) throw new ConflictException('A user still has access to this database; delete the user first');
    await this.op(r, 'drop-database', { name });
    await this.audit.record({ actorId: actor, action: 'db.database.dropped', target: id, meta: { database: name } });
  }

  // ---------------- backups ----------------

  async backups(id: string) { await this.get(id); return (await this.repo.listBackups(id)).map((b) => ({ ...b, actorId: undefined })); }

  async backup(actor: string | null, id: string, note = '') {
    const r = await this.get(id); const d = this.def(r);
    if (!['running', 'stopped'].includes(r.status)) throw new ConflictException(`The database is ${r.status}`);
    if (d.capabilities.backup === 'logical' && r.status !== 'running') throw new ConflictException('Start the database before taking a backup');
    if ((await this.repo.listBackups(id)).some((b) => b.status === 'running')) throw new ConflictException('A backup is already running');
    const b = await this.repo.createBackup({ instanceId: id, note, actorId: actor });
    await this.audit.record({ actorId: actor, action: 'db.backup.started', target: id, meta: { backup: b.id, kind: d.capabilities.backup } });
    this.launch(async () => {
      try {
        const info = await this.agent.dbBackup(r.containerName);
        // a cold backup stops the database briefly; report it finished only once the database answers queries again
        if (info.kind === 'volume' && r.status === 'running') {
          const h = await this.waitHealthy(r);
          if (!h.ok) await this.repo.update(id, { lastError: `The backup was saved, but the database did not come back healthy afterwards: ${h.reason}` });
        }
        await this.repo.updateBackup(b.id, { status: 'ready', file: info.file, kind: info.kind, sizeBytes: info.size });
        await this.audit.record({ actorId: actor, action: 'db.backup.completed', target: id, meta: { backup: b.id, size: info.size } });
      } catch (e) {
        await this.repo.updateBackup(b.id, { status: 'failed', error: (e as Error).message.slice(0, 500) });
        await this.audit.record({ actorId: actor, action: 'db.backup.failed', target: id, meta: { backup: b.id, error: (e as Error).message } });
      }
    });
    return b;
  }

  /** Replaces the database's contents with a backup. For SQL engines the panel's users are re-applied afterwards. */
  async restore(actor: string, id: string, backupId: string) {
    const r = await this.get(id); const d = this.def(r);
    const b = await this.repo.getBackup(backupId);
    if (!b || b.instanceId !== id) throw new NotFoundException('Backup not found');
    if (b.status !== 'ready' || !b.file) throw new BadRequestException('That backup is not ready');
    if (!['running', 'stopped'].includes(r.status)) throw new ConflictException(`The database is ${r.status}`);
    if (d.capabilities.backup === 'logical' && r.status !== 'running') throw new ConflictException('Start the database before restoring');
    const wasRunning = r.status === 'running';
    await this.repo.update(id, { status: 'restoring', lastError: null });
    await this.audit.record({ actorId: actor, action: 'db.restore.started', target: id, meta: { backup: backupId } });
    this.launch(async () => {
      try {
        await this.agent.dbRestore(r.containerName, b.file!);
        if (d.capabilities.backup === 'volume') { const h = wasRunning ? await this.waitHealthy(r) : ({ ok: true } as const); if (!h.ok) throw new Error(h.reason); }
        if (d.capabilities.users === 'sql') await this.resyncUsers(r);
        await this.repo.update(id, { status: wasRunning ? 'running' : 'stopped', lastError: null });
        await this.audit.record({ actorId: actor, action: 'db.restore.completed', target: id, meta: { backup: backupId } });
      } catch (e) {
        await this.repo.update(id, { status: wasRunning ? 'running' : 'stopped', lastError: `Restore failed: ${(e as Error).message}`.slice(0, 500) });
        await this.audit.record({ actorId: actor, action: 'db.restore.failed', target: id, meta: { backup: backupId, error: (e as Error).message } });
      }
    });
    return this.view((await this.repo.get(id))!, false);
  }

  private async resyncUsers(r: DbInstanceRecord) {
    for (const u of await this.repo.listUsers(r.id)) await this.agent.dbOp(r.containerName, 'create-user', { name: u.name, password: this.secrets.decrypt(u.passwordEnc), database: u.database, privilege: u.privilege });
  }

  /** A backup file that was kept elsewhere (a panel backup) is put back on the host and restored like any other backup. */
  async restoreFromFile(actor: string, id: string, file: string, kind: 'logical' | 'volume', size: number) {
    await this.get(id);
    const b = await this.repo.createBackup({ instanceId: id, note: 'restored from a panel backup', actorId: actor });
    await this.repo.updateBackup(b.id, { status: 'ready', file, kind, sizeBytes: size });
    return this.restore(actor, id, b.id);
  }

  async downloadBackup(actor: string, id: string, backupId: string) {
    await this.get(id); const b = await this.repo.getBackup(backupId);
    if (!b || b.instanceId !== id || b.status !== 'ready' || !b.file) throw new NotFoundException('Backup not found');
    await this.audit.record({ actorId: actor, action: 'db.backup.downloaded', target: id, meta: { backup: backupId } });
    return { file: b.file, response: await viaAgent(() => this.agent.backupResponse(b.file!)) };
  }
  async deleteBackup(actor: string | null, id: string, backupId: string) {
    await this.get(id); const b = await this.repo.getBackup(backupId);
    if (!b || b.instanceId !== id) throw new NotFoundException('Backup not found');
    if (b.status === 'running') throw new ConflictException('The backup is still running');
    if (b.file) await viaAgent(() => this.agent.deleteBackup(b.file!));
    await this.repo.deleteBackup(backupId);
    await this.audit.record({ actorId: actor, action: 'db.backup.deleted', target: id, meta: { backup: backupId } });
  }

  // ---------------- linking to applications ----------------

  private async liveContainerOf(appId: string) {
    const app = await this.apps.getApp(appId); if (!app) throw new NotFoundException('Application not found');
    const dep = app.currentDeploymentId ? await this.apps.getDeployment(app.currentDeploymentId) : null;
    return { app, container: dep && dep.status === 'live' ? dep.containerName : null };
  }

  /**
   * Gives an application access: its own database user (where the engine supports users), the database's private network,
   * and a connection-string environment variable. The application needs a redeploy to see the variable.
   */
  async link(actor: string, id: string, b: { appId: string; envName?: string }) {
    const r = await this.get(id); const d = this.def(r);
    if (r.status !== 'running') throw new ConflictException('Start the database first');
    const { app, container } = await this.liveContainerOf(b.appId);
    if (app.sourceType === 'compose') throw new BadRequestException('Compose applications cannot be linked automatically yet. Add the connection string to the compose variables instead.');
    if ((await this.repo.listLinks(id)).some((l) => l.appId === b.appId)) throw new ConflictException('This application is already linked');
    const envName = b.envName ?? d.connection.envName;
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(envName)) throw new BadRequestException('Invalid environment variable name');
    let userName: string | null = null; let creds = await this.credentials(r);
    if (d.capabilities.users === 'sql') {
      userName = `app_${app.slug.replace(/-/g, '_')}`.slice(0, 31).replace(/_+$/, '');
      const made = await this.createUser(actor, id, { name: userName, privilege: 'readwrite', database: r.database ?? undefined }, app.id);
      creds = { user: made.name, password: made.password, database: made.database, isRoot: false };
    }
    const url = connectionString(d, { user: creds.user, password: creds.password, host: r.containerName, port: d.port, database: creds.database });
    await this.appsSvc.setEnv(actor, app.id, envName, url, true);
    if (container) await viaAgent(() => this.agent.attachNetwork(container, r.networkName, appAlias(app.slug)));
    const l = await this.repo.createLink({ instanceId: id, appId: app.id, envName, userName });
    await this.audit.record({ actorId: actor, action: 'db.linked', target: id, meta: { app: app.name, envName, user: userName } });
    return { id: l.id, appId: app.id, appName: app.name, envName, userName, needsRedeploy: true };
  }

  async unlink(actor: string, id: string, appId: string) {
    const r = await this.get(id);
    const l = (await this.repo.listLinks(id)).find((x) => x.appId === appId); if (!l) throw new NotFoundException('That application is not linked');
    await this.appsSvc.deleteEnv(actor, appId, l.envName).catch(() => undefined);
    if (l.userName && r.status === 'running') { const u = await this.repo.getUser(id, l.userName); if (u) { await this.repo.deleteLink(id, appId); await this.deleteUser(actor, id, l.userName).catch(() => undefined); } }
    await this.repo.deleteLink(id, appId);
    await this.audit.record({ actorId: actor, action: 'db.unlinked', target: id, meta: { appId } });
  }

  async links(id: string) {
    await this.get(id);
    return Promise.all((await this.repo.listLinks(id)).map(async (l) => ({ appId: l.appId, appName: (await this.apps.getApp(l.appId))?.name ?? null, envName: l.envName, userName: l.userName, createdAt: l.createdAt })));
  }

  /** Private networks an application must join so it can reach its linked databases. */
  async networksForApp(appId: string): Promise<string[]> { return (await this.repo.linksForApp(appId)).map((l) => l.instance.networkName); }
}

export type { DbBackupRecord, DbUserRecord };
