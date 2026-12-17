import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { AppModule } from '../src/app.module';
import { ErrorFilter } from '../src/common/error.filter';
import { ENV, KV, USER_REPO, ROLE_REPO, AUDIT_STORE, AGENT, METRICS_STORE, APP_REPO, DOMAIN_REPO, DNS_RESOLVER, PROXY_PROBE, PDNS, DNS_QUERY } from '../src/infra/tokens';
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
  async containers() { this.guard(); return [{ id: 'abc', name: 'web', image: 'nginx', state: 'running', status: 'Up', created: 1, ports: [] }]; }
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
  runError?: Error; gate?: Promise<void>; logText = 'line1\n';
  pullAuths: any[] = [];
  async pullImage(image: string, onLine: (l: string) => void, auth?: any) { this.guard(); this.pulls.push(image); this.pullAuths.push(auth); await this.gate; onLine('Pulling ' + image); return this.pullResult; }
  async buildArchive(data: Uint8Array, opts: any, onLine: (l: string) => void) { this.guard(); this.builds.push({ bytes: data.length, opts }); await this.gate; onLine('Step 1/2'); return { ...this.buildResult, image: opts.tag }; }
  async buildGit(spec: any, onLine: (l: string) => void) { this.guard(); this.builds.push({ git: spec }); await this.gate; onLine('Cloning'); return { ...this.buildResult, image: spec.tag }; }
  async runContainer(spec: any) {
    this.guard(); if (this.runError) throw this.runError;
    this.runs.push(spec); this.state.set(spec.name, { ...this.nextState });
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
  const pdns = new FakePdns();
  // what each DNS server answers, keyed "server|name|type"; unset means "no such record"
  const answers = new Map<string, string[] | Error>();
  const dnsQuery = async (server: string, name: string, type: string) => { const a = answers.get(`${server}|${name}|${type}`); if (a instanceof Error) throw a; return a ?? []; };
  const dns = { records: new Map<string, string[][]>(), async resolveTxt(n: string) { const r = this.records.get(n); if (!r) { const e: any = new Error('queryTxt ENOTFOUND'); e.code = 'ENOTFOUND'; throw e; } return r; } };
  const probe = { status: 200, down: false, fn: async (_host: string) => { if (probe.down) throw new Error('ECONNREFUSED'); return { status: probe.status, ms: 4 }; } };
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV).useValue(env).overrideProvider(KV).useValue(kv)
    .overrideProvider(USER_REPO).useValue(users).overrideProvider(ROLE_REPO).useValue(roles)
    .overrideProvider(AUDIT_STORE).useValue(audit).overrideProvider(AGENT).useValue(agent).overrideProvider(METRICS_STORE).useValue(metrics).overrideProvider(APP_REPO).useValue(appRepo).overrideProvider(DOMAIN_REPO).useValue(domainRepo).overrideProvider(DNS_RESOLVER).useValue(dns).overrideProvider(PDNS).useValue(pdns).overrideProvider(DNS_QUERY).useValue(dnsQuery).overrideProvider(PROXY_PROBE).useValue(probe.fn).compile();
  const app = mod.createNestApplication<import('@nestjs/platform-express').NestExpressApplication>();
  app.setGlobalPrefix('api'); app.useBodyParser('json', { limit: '3mb' }); app.use(cookieParser()); app.useGlobalFilters(new ErrorFilter());
  await app.init();
  const deploy = app.get(DeployService); deploy.opts = { attempts: 3, intervalMs: 1, stableMs: 0, maxConcurrent: 2 };
  const secrets = new SecretService(env.MASTER_KEY);
  const seed = async (email: string, password: string, role: any) =>
    users.create({ email, passwordHash: await hashPassword(password), role, disabled: false, totpEnabled: false, totpSecretEnc: null, recoveryHashes: [] });
  return { app, kv, users, roles, audit, clock, secrets, seed, agent, metrics, appRepo, deploy, domainRepo, dns, probe, pdns, answers };
}
