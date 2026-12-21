import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { AppModule } from '../src/app.module';
import { ErrorFilter } from '../src/common/error.filter';
import { ENV, KV, USER_REPO, ROLE_REPO, AUDIT_STORE, AGENT, METRICS_STORE, APP_REPO, DOMAIN_REPO, DNS_RESOLVER, PROXY_PROBE, PDNS, DNS_QUERY, DB_REPO, TOKEN_REPO, WEBHOOK_REPO, WEBHOOK_POST, ALERT_REPO, ALERT_MAILER, BACKUP_REPO, STORE_FACTORY, PANEL_DUMP, SHELL_CONNECT, PIPELINE_REPO, URL_GUARD, HTTP_POST, MAIL_REPO, MAIL_PROVIDER, MAIL_PROBES } from '../src/infra/tokens';
import { MemoryDbRepo } from '../src/infra/db.repos';
import { MemoryMailRepo } from '../src/infra/mail.repos';
import { MemoryPipelineRepo } from '../src/infra/pipeline.repos';
import { MemoryWebhookRepo } from '../src/infra/webhook.repos';
import { MemoryAlertRepo } from '../src/infra/alert.repos';
import { FactsCollector } from '../src/alerts/facts';
import type { Facts } from '../src/alerts/rules';
import { MemoryTokenRepo } from '../src/infra/token.repos';
import { MemoryBackupRepo } from '../src/infra/backup.repos';
import { MemoryStore } from './fake-store';
import { RunnerService } from '../src/pipelines/runner.service';
import { PipelinesService } from '../src/pipelines/pipelines.service';
import { TerminalService, attachTerminal } from '../src/terminal/terminal.service';
import { BackupService } from '../src/backups/backups.service';
import { MailService } from '../src/mail/mail.service';
import { FakeMailServer, FakeProbes, fakeFactory } from './fake-mail';
import { DatabasesService } from '../src/databases/databases.service';
import { FakePdns } from './fake-pdns';
import { MemoryDomainRepo } from '../src/infra/domain.repos';
import { makeCert } from './certs';
import { MemoryAppRepo } from '../src/infra/apps.repos';
import { DeployService } from '../src/apps/deploy.service';
import { AgentNotFoundError, AgentRejectedError, AgentUnavailableError, MemoryMetricsStore } from '@panel/shared';
import { MemoryKv } from '../src/infra/kv';
import { MemoryUserRepo, MemoryRoleRepo, MemoryAuditStore } from '../src/infra/memory.repos';
import { parseEnv } from '../src/config/env';
import { SecretService } from '../src/secrets/secret.service';
import { hashPassword } from '../src/auth/password';

export const env = parseEnv({ DATABASE_URL: 'x', REDIS_URL: 'x', SESSION_SECRET: 's'.repeat(32), MASTER_KEY: Buffer.alloc(32, 3).toString('base64'), AGENT_URL: 'http://127.0.0.1:1', AGENT_TOKEN: 't'.repeat(16) });

export class FakeAgent {
  down = false; missing = false; calls: string[] = [];
  private guard() { if (this.down) throw new AgentUnavailableError(); }
  async metrics() { this.guard(); return { cpuPercent: 10, mem: { used: 1, total: 2 }, disk: [], net: { rxBytes: 0, txBytes: 0 }, load: [0, 0, 0], uptimeSec: 5 }; }
  containerList: any[] = [{ id: 'abc', name: 'web', image: 'nginx', state: 'running', status: 'Up', created: 1, ports: [] }];
  async containers() { this.guard(); return this.containerList; }
  async container(id: string) {
    this.guard(); if (this.missing) throw new AgentNotFoundError();
    const st = this.state.get(id);
    return { id, name: id, image: 'nginx', state: st?.state ?? 'running', status: 'Up', created: 1, ports: [], restartCount: st?.restartCount ?? 0, health: st?.health, mounts: [], networks: [] };
  }
  async containerAction(id: string, a: string) { this.guard(); if (this.missing) throw new AgentNotFoundError(); this.calls.push(a + ':' + id); }

  // ---- deployment surface ----
  state = new Map<string, { state: string; restartCount: number; health?: string }>();
  pulls: string[] = []; builds: { bytes?: number; git?: any; opts?: any }[] = []; runs: any[] = []; removed: string[] = [];
  pullResult: any = { ok: true }; buildResult: any = { ok: true, detected: 'static', port: 80 };
  nextState = { state: 'running', restartCount: 0 } as { state: string; restartCount: number; health?: string };
  runError?: Error; runErrorOnce?: Error; gate?: Promise<void>; logText = 'line1\n';
  pullAuths: any[] = [];
  async pullImage(image: string, onLine: (l: string) => void = () => undefined, auth?: any) { this.guard(); this.pulls.push(image); this.pullAuths.push(auth); await this.gate; onLine('Pulling ' + image); return this.pullResult; }
  async buildArchive(data: Uint8Array, opts: any, onLine: (l: string) => void) { this.guard(); this.builds.push({ bytes: data.length, opts }); await this.gate; onLine('Step 1/2'); return { ...this.buildResult, image: opts.tag }; }
  async buildGit(spec: any, onLine: (l: string) => void) { this.guard(); this.builds.push({ git: spec }); await this.gate; onLine('Cloning'); return { ...this.buildResult, image: spec.tag }; }
  async runContainer(spec: any) {
    this.guard(); if (this.runErrorOnce) { const e = this.runErrorOnce; this.runErrorOnce = undefined; throw e; } if (this.runError) throw this.runError;
    this.runs.push(spec); this.state.set(spec.name, { ...this.nextState, ...(spec.healthcheck ? { health: this.dbHealth } : {}) });
    return { id: 'id-' + spec.name, name: spec.name, image: spec.image, state: 'running', status: 'Up', created: 1, restartCount: 0, mounts: [], networks: [], ports: (spec.ports ?? []).map((p: any) => ({ private: p.container, public: p.host || 40000 + this.runs.length, type: 'tcp' })) };
  }
  // ---- nginx, certificates, networks ----
  nginxApplied: Record<string, string>[] = []; nginxLive: Record<string, string> = {}; nginxReject?: string;
  certFiles = new Map<string, { fullchain: string; privkey: string }>(); certsDeleted: string[] = []; putCertError?: string;
  acmeCalls: any[] = []; acmeError?: string; acmeDays = 90; revoked: any[] = []; revokeError?: string; attached: string[] = []; logsCalls: any[] = [];
  async applyNginx(sites: Record<string, string>) { this.guard(); if (this.nginxReject) throw new AgentRejectedError('nginx rejected the configuration', this.nginxReject); this.nginxApplied.push(sites); this.nginxLive = sites; return { output: 'syntax is ok' }; }
  async nginxSites() { this.guard(); return this.nginxLive; }
  async nginxLogs(kind: string, domain: string | undefined, tail: number) { this.guard(); this.logsCalls.push({ kind, domain, tail }); return 'GET / 200\n'; }
  async putCert(domain: string, fullchain: string, privkey: string) { this.guard(); if (this.putCertError) throw new AgentRejectedError(this.putCertError); this.certFiles.set(domain, { fullchain, privkey }); }
  async deleteCert(domain: string) { this.guard(); this.certFiles.delete(domain); this.certsDeleted.push(domain); }
  async selfSignedCert(domains: string[], days = 365) { this.guard(); return { ...(await makeCert(domains, days)), notAfter: '' }; }
  acmeErrorOnce?: string;
  async issueCert(req: any) {
    this.guard(); this.acmeCalls.push(req); if (this.acmeError) throw new AgentRejectedError(this.acmeError);
    if (this.acmeErrorOnce) { const m = this.acmeErrorOnce; this.acmeErrorOnce = undefined; throw new AgentRejectedError(m); }
    return { ...(await makeCert(req.domains, this.acmeDays)), account: { email: req.email, keyPem: 'ACCOUNT-KEY', registration: '{"uri":"https://acme/acct/1"}' } };
  }
  async revokeCert(req: any) { this.guard(); if (this.revokeError) throw new AgentRejectedError(this.revokeError); this.revoked.push(req); }
  async attachNetwork(container: string, network: string, alias: string) { this.guard(); this.attached.push(`${container}:${network}:${alias}`); }

  // ---- databases ----
  dbOps: { container: string; op: string; args: any }[] = []; dbOpError?: string; dbUsersInEngine = new Set<string>(); dbItems: Record<string, string[]> = {};
  dbHealth: string = 'healthy'; backupKind: 'logical' | 'volume' = 'logical'; backupError?: string; restoreError?: string; backupGate?: Promise<void>; dbBackupN = 0;
  backupFiles = new Set<string>(); dbRestores: { container: string; file: string }[] = []; removedVolumes: string[] = []; removedNetworks: string[] = []; infoError = false;
  async dbOp(container: string, op: string, args: any = {}) {
    this.guard(); this.dbOps.push({ container, op, args });
    if (this.dbOpError && op !== 'info') throw new AgentRejectedError(this.dbOpError);
    if (op === 'info') { if (this.infoError) throw new AgentRejectedError('no'); return { info: 'PostgreSQL 16.4 on x86_64' }; }
    if (op === 'list-users') return { items: [...this.dbUsersInEngine] };
    if (op === 'create-user') this.dbUsersInEngine.add(args.name);
    if (op === 'drop-user') this.dbUsersInEngine.delete(args.name);
    if (op === 'list-databases') return { items: this.dbItems[container] ?? [] };
    return {};
  }
  async dbBackup(container: string) {
    this.guard(); await this.backupGate; if (this.backupError) throw new AgentRejectedError(this.backupError);
    const file = `${container}-20261217-10000${++this.dbBackupN}.${this.backupKind === 'logical' ? 'dump.gz' : 'volume.tar.gz'}`; this.backupFiles.add(file);
    return { file, kind: this.backupKind, size: 1234 };
  }
  async dbRestore(container: string, file: string) { this.guard(); if (this.restoreError) throw new AgentRejectedError(this.restoreError); this.dbRestores.push({ container, file }); }
  async backupResponse(file: string) { this.guard(); if (!this.backupFiles.has(file)) throw new AgentNotFoundError(); return new Response('gz-bytes', { headers: { 'content-length': '8' } }); }
  async deleteBackup(file: string) { this.guard(); this.backupFiles.delete(file); }
  async removeVolume(name: string) { this.guard(); this.removedVolumes.push(name); }
  async removeNetwork(name: string) { this.guard(); this.removedNetworks.push(name); }

  // ---- registries & compose stacks ----
  checked: any[] = [];
  async checkRegistry(a: any) { this.guard(); if (a.password === 'bad') throw new AgentRejectedError('registry login failed: unauthorized: incorrect username or password'); this.checked.push(a); }
  validations: { name: string; spec: any }[] = []; stackDeploys: any[] = []; stackActions: string[] = []; removedStacks: { name: string; volumes: boolean }[] = [];
  stackValidation: any = { ok: true, errors: [], services: [{ name: 'web', image: 'nginx', ports: [] }] };
  stackResult: any = { ok: true };
  stackServices: any[] = [{ service: 'web', container: 'panel-x-web-1', state: 'running', exitCode: 0, ports: [{ private: 80, public: 18081 }] }];
  stackLogsArgs: any[] = [];
  async validateStack(name: string, spec: any) { this.guard(); this.validations.push({ name, spec }); return this.stackValidation; }
  async deployStack(name: string, spec: any, onLine: (l: string) => void) { this.guard(); this.stackDeploys.push({ name, ...spec }); await this.gate; onLine('Container started'); return this.stackResult; }
  async stackStatus(name: string) { this.guard(); return this.stackServices; }
  async stackAction(name: string, a: string) { this.guard(); this.stackActions.push(a + ':' + name); }
  async stackLogs(name: string, service: string | undefined, tail: number) { this.guard(); this.stackLogsArgs.push({ name, service, tail }); return this.logText; }
  async removeStack(name: string, volumes = false) { this.guard(); this.removedStacks.push({ name, volumes }); }
  // ---- Docker inventory, files ----
  imageList: any[] = [{ id: 'sha256:aaaaaaaaaaaa', tags: ['nginx:1.27'], size: 10, created: 1, usedBy: [], dangling: false, removable: true }];
  volumeList: any[] = [
    { name: 'panel-shop_data', driver: 'local', created: '', size: 5, usedBy: ['c1'], kind: 'application', owner: 'shop', access: 'rw', removable: false },
    { name: 'panel-db-blog', driver: 'local', created: '', size: 9, usedBy: ['db-blog'], kind: 'database', owner: 'blog', access: 'ro', removable: false },
    { name: 'cpanel_pgdata', driver: 'local', created: '', size: 1, usedBy: [], kind: 'panel', access: '', removable: false },
    { name: 'panel-mail-etc', driver: 'local', created: '', size: 3, usedBy: ['mail-server'], kind: 'mail', access: '', removable: false },
    { name: 'panel-mail-data', driver: 'local', created: '', size: 3, usedBy: ['mail-server'], kind: 'mail', access: '', removable: false },
    { name: 'foreign_vol', driver: 'local', created: '', size: 1, usedBy: [], kind: 'other', access: '', removable: true },
  ];
  networkList: any[] = [{ id: 'abcdef123456', name: 'mynet', driver: 'bridge', scope: 'local', containers: [], protected: false, removable: true }];
  adminCalls: string[] = []; adminError?: Error; fileCalls: { op: string; args: any[] }[] = []; fileError?: Error; fileBody = 'file body';
  async images() { this.guard(); return this.imageList; }
  async volumes() { this.guard(); return this.volumeList; }
  async networks() { this.guard(); return this.networkList; }
  async top(id: string) { this.guard(); return { titles: ['PID', 'CMD'], processes: [['1', id]] }; }
  async removeImage(id: string) { this.guard(); if (this.adminError) throw this.adminError; this.adminCalls.push('image:' + id); }
  async pruneImages() { this.guard(); this.adminCalls.push('prune'); return { removed: 2, bytes: 2048 }; }
  async removeUnusedVolume(n: string) { this.guard(); if (this.adminError) throw this.adminError; this.adminCalls.push('volume:' + n); }
  async removeNetworkById(id: string) { this.guard(); if (this.adminError) throw this.adminError; this.adminCalls.push('network:' + id); }
  private fc(op: string, ...args: any[]) { this.guard(); this.fileCalls.push({ op, args }); if (this.fileError) throw this.fileError; }
  async fileList(vol: string, p: string) { this.fc('list', vol, p); return [{ name: 'a.txt', type: 'file', size: 3, mtime: 1, mode: '644' }]; }
  async fileSearch(vol: string, p: string, q: string) { this.fc('search', vol, p, q); return [{ name: 'x/' + q, type: 'file', size: 1, mtime: 1, mode: '644' }]; }
  async fileRead(vol: string, p: string) { this.fc('read', vol, p); return { binary: false, truncated: false, content: 'hello world' }; }
  async fileWrite(vol: string, dir: string, name: string, body: any, size: number, overwrite: boolean) {
    let bytes = 0; if (body instanceof Uint8Array) bytes = body.length; else for await (const ch of body) bytes += (ch as Buffer).length;
    this.fc('write', vol, dir, name, size, overwrite, bytes);
  }
  async fileMkdir(vol: string, p: string) { this.fc('mkdir', vol, p); }
  async fileMove(vol: string, a: string, b: string) { this.fc('move', vol, a, b); }
  async fileCopy(vol: string, a: string, b: string) { this.fc('copy', vol, a, b); }
  async fileExtract(vol: string, a: string, b: string) { this.fc('extract', vol, a, b); }
  async fileDelete(vol: string, p: string) { this.fc('delete', vol, p); }
  async fileDownload(vol: string, p: string) { this.fc('download', vol, p); return new Response(this.fileBody, { headers: { 'content-type': 'application/octet-stream', 'content-disposition': "attachment; filename*=UTF-8''a.txt", 'content-length': String(this.fileBody.length) } }); }
  shellUrl(id: string) { return { url: 'ws://agent/' + id, token: 'x' }; }

  // ---- backups ----
  volumeData = new Map<string, Buffer>(); archiveError = new Map<string, Error>(); restoredVolumes: { vol: string; bytes: Buffer; wipe: boolean }[] = []; putBackups: { file: string; bytes: Buffer }[] = [];
  async volumeArchive(vol: string) {
    this.guard(); const e = this.archiveError.get(vol); if (e) throw e;
    const { Readable } = await import('node:stream'); const buf = this.volumeData.get(vol) ?? Buffer.from('default-tar-content-for-' + vol);
    return new Response(Readable.toWeb(Readable.from([buf])) as any);
  }
  async volumeRestore(vol: string, body: any, wipe: boolean) { this.guard(); const parts: Buffer[] = []; for await (const ch of body) parts.push(Buffer.from(ch)); this.restoredVolumes.push({ vol, bytes: Buffer.concat(parts), wipe }); }
  async putBackup(file: string, body: any) { this.guard(); const parts: Buffer[] = []; for await (const ch of body) parts.push(Buffer.from(ch)); this.putBackups.push({ file, bytes: Buffer.concat(parts) }); }

  // ---- updater ----
  updaterRequests: any[] = []; updaterError: Error | null = null;
  updaterStatus: any = { state: 'none', exitCode: 0, action: '', ref: '', actor: '', startedAt: '', finishedAt: '', log: '', project: { dir: '/opt/panel', name: 'panel', mountable: true } };
  async startUpdater(req: any) { this.guard(); if (this.updaterError) throw this.updaterError; this.updaterRequests.push(req); }
  async updater(_tail = 400) { this.guard(); if (this.updaterError && /501/.test(this.updaterError.message)) throw this.updaterError; return this.updaterStatus; }

  // ---- CI ----
  ciSteps: any[] = []; ciBuilds: any[] = []; ciCanceled: string[] = []; ciRemoved: string[] = []; ciCachesRemoved: string[] = []; ciGate?: Promise<void>;
  /** Decides what a step does. Return lines to print and an exit code; throw to make the agent fail. */
  ciHandler: (spec: any) => { lines?: string[]; exitCode?: number; timedOut?: boolean; truncated?: boolean; error?: string } = () => ({});
  ciBuildResult: any = { ok: true };
  async ciStep(spec: any, onLine: (l: string) => void = () => undefined) {
    this.guard(); this.ciSteps.push(spec); await this.ciGate;
    const r = this.ciHandler(spec);
    if (r.error) return { ok: false, error: r.error };
    for (const l of r.lines ?? []) onLine(l);
    return { ok: true, exitCode: r.exitCode ?? 0, timedOut: !!r.timedOut, truncated: !!r.truncated, canceled: this.ciCanceled.includes(spec.run) };
  }
  async ciBuild(spec: any, onLine: (l: string) => void = () => undefined) { this.guard(); this.ciBuilds.push(spec); await this.ciGate; onLine('Step 1/2 : FROM scratch'); return { ...this.ciBuildResult, ...(this.ciBuildResult.ok ? { image: spec.tag } : {}) }; }
  async ciCancel(run: string) { this.guard(); this.ciCanceled.push(run); }
  async ciRemove(run: string) { this.guard(); this.ciRemoved.push(run); }
  async ciRemoveCache(prefix: string, name: string) { this.guard(); this.ciCachesRemoved.push(`${prefix}/${name}`); }
  async removeContainer(id: string) { this.guard(); this.removed.push(id); this.state.delete(id); }
  async logs(id: string, tail: number) { this.guard(); return this.logText; }
  async stats() { this.guard(); return { cpuPercent: 1, memUsed: 1, memLimit: 2 }; }
}

export async function makeApp() {
  let now = 1_000_000;
  const clock = { now: () => now, advance: (ms: number) => { now += ms; } };
  const kv = new MemoryKv(clock.now);
  const users = new MemoryUserRepo();
  const roles = new MemoryRoleRepo();
  const audit = new MemoryAuditStore();
  const agent = new FakeAgent();
  const metrics = new MemoryMetricsStore();
  const appRepo = new MemoryAppRepo();
  const domainRepo = new MemoryDomainRepo();
  const dbRepo = new MemoryDbRepo();
  const mailRepo = new MemoryMailRepo(); const mailServer = new FakeMailServer(); const mailProbes = new FakeProbes();
  const pipelineRepo = new MemoryPipelineRepo(); const hooks = { guardError: undefined as string | undefined, posts: [] as { url: string; body: any }[], status: 200, guarded: [] as string[] };
  const shell = { connect: async (_c: string, _cols: number, _rows: number): Promise<any> => { throw new Error('no shell configured'); }, upstreams: [] as any[], requests: [] as any[] };
  const alertRepo = new MemoryAlertRepo(); const mailer = { sent: [] as { cfg: any; m: any }[], error: undefined as Error | undefined };
  const healthy = (): Facts => ({ now: new Date(), agent: { ok: true }, host: { cpuPercent: 10, memPercent: 40, disks: [{ mount: '/', usedPercent: 50 }] }, containers: [], domains: [], certs: [], backups: { configured: false, lastSuccessAt: null } });
  const factsState = { facts: healthy(), healthy };
  const factsFake = { collect: async (now?: Date) => ({ ...factsState.facts, now: now ?? new Date() }) };
  const webhookRepo = new MemoryWebhookRepo(); const wh = { posts: [] as { url: string; raw: string; headers: Record<string, string> }[], status: 200, script: [] as (number | Error)[] };
  const tokenRepo = new MemoryTokenRepo(); const backupRepo = new MemoryBackupRepo(); const store = new MemoryStore(); const dumpState = { bytes: Buffer.from('PGDMP-fake-panel-database-dump'), error: undefined as Error | undefined };
  const pdns = new FakePdns();
  // what each DNS server answers, keyed "server|name|type"; unset means "no such record"
  const answers = new Map<string, string[] | Error>();
  const dnsQuery = async (server: string, name: string, type: string) => { const a = answers.get(`${server}|${name}|${type}`); if (a instanceof Error) throw a; return a ?? []; };
  const dns = { records: new Map<string, string[][]>(), async resolveTxt(n: string) { const r = this.records.get(n); if (!r) { const e: any = new Error('queryTxt ENOTFOUND'); e.code = 'ENOTFOUND'; throw e; } return r; } };
  const probe = { status: 200, down: false, fn: async (_host: string) => { if (probe.down) throw new Error('ECONNREFUSED'); return { status: probe.status, ms: 4 }; } };
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV).useValue(env).overrideProvider(KV).useValue(kv)
    .overrideProvider(USER_REPO).useValue(users).overrideProvider(ROLE_REPO).useValue(roles)
    .overrideProvider(AUDIT_STORE).useValue(audit).overrideProvider(AGENT).useValue(agent).overrideProvider(METRICS_STORE).useValue(metrics).overrideProvider(APP_REPO).useValue(appRepo).overrideProvider(DOMAIN_REPO).useValue(domainRepo).overrideProvider(DB_REPO).useValue(dbRepo).overrideProvider(TOKEN_REPO).useValue(tokenRepo).overrideProvider(ALERT_REPO).useValue(alertRepo).overrideProvider(ALERT_MAILER).useValue(async (cfg: any, m: any) => { if (mailer.error) throw mailer.error; mailer.sent.push({ cfg, m }); }).overrideProvider(FactsCollector).useValue(factsFake).overrideProvider(WEBHOOK_REPO).useValue(webhookRepo).overrideProvider(WEBHOOK_POST).useValue(async (url: string, raw: string, headers: Record<string, string>) => { wh.posts.push({ url, raw, headers }); const next = wh.script.length ? wh.script.shift()! : wh.status; if (next instanceof Error) throw next; return { status: next, ms: 3 }; }).overrideProvider(BACKUP_REPO).useValue(backupRepo).overrideProvider(STORE_FACTORY).useValue(() => store).overrideProvider(PANEL_DUMP).useValue(() => { const { Readable } = require('node:stream'); if (dumpState.error) return new Readable({ read() { this.destroy(dumpState.error); } }); return Readable.from([dumpState.bytes]); }).overrideProvider(SHELL_CONNECT).useValue(async (c: string, cols: number, rows: number) => { shell.requests.push({ c, cols, rows }); return shell.connect(c, cols, rows); }).overrideProvider(PIPELINE_REPO).useValue(pipelineRepo).overrideProvider(URL_GUARD).useValue(async (u: string) => { hooks.guarded.push(u); if (hooks.guardError) throw new Error(hooks.guardError); }).overrideProvider(HTTP_POST).useValue(async (url: string, body: any) => { hooks.posts.push({ url, body }); return hooks.status; }).overrideProvider(MAIL_REPO).useValue(mailRepo).overrideProvider(MAIL_PROVIDER).useValue(fakeFactory(mailServer)).overrideProvider(MAIL_PROBES).useValue(mailProbes).overrideProvider(DNS_RESOLVER).useValue(dns).overrideProvider(PDNS).useValue(pdns).overrideProvider(DNS_QUERY).useValue(dnsQuery).overrideProvider(PROXY_PROBE).useValue(probe.fn).compile();
  const app = mod.createNestApplication<import('@nestjs/platform-express').NestExpressApplication>({ rawBody: true });
  app.setGlobalPrefix('api'); app.useBodyParser('json', { limit: '3mb' }); app.use(cookieParser()); app.useGlobalFilters(new ErrorFilter());
  await app.init();
  const terminal = app.get(TerminalService); attachTerminal(app.getHttpServer(), terminal);
  const databases = app.get(DatabasesService); databases.opts = { attempts: 3, intervalMs: 1 };
  const runner = app.get(RunnerService); runner.opts = { ...runner.opts, logFlushMs: 1, deployPollMs: 5, deployTimeoutMs: 5000 }; const pipelines = app.get(PipelinesService);
  const backups = app.get(BackupService); backups.opts = { ...backups.opts, dbPollMs: 5 };
  const mail = app.get(MailService); mail.opts = { attempts: 4, intervalMs: 1 };
  const deploy = app.get(DeployService); deploy.opts = { attempts: 3, intervalMs: 1, stableMs: 0, maxConcurrent: 2 };
  const secrets = new SecretService(env.MASTER_KEY);
  const seed = async (email: string, password: string, role: any) =>
    users.create({ email, passwordHash: await hashPassword(password), role, disabled: false, totpEnabled: false, totpSecretEnc: null, recoveryHashes: [] });
  return { app, kv, users, roles, audit, clock, secrets, seed, agent, metrics, appRepo, deploy, domainRepo, dns, probe, pdns, answers, dbRepo, databases, mail, mailRepo, mailServer, mailProbes, pipelineRepo, runner, pipelines, hooks, shell, terminal, tokenRepo, webhookRepo, wh, alertRepo, mailer, factsState, backupRepo, store, dumpState, backups };
}
