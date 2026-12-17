import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { AppModule } from '../src/app.module';
import { ErrorFilter } from '../src/common/error.filter';
import { ENV, KV, USER_REPO, ROLE_REPO, AUDIT_STORE, AGENT, METRICS_STORE } from '../src/infra/tokens';
import { AgentNotFoundError, AgentUnavailableError, MemoryMetricsStore } from '@panel/shared';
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
  async container(id: string) { this.guard(); if (this.missing) throw new AgentNotFoundError(); return { id, name: 'web', image: 'nginx', state: 'running', status: 'Up', created: 1, ports: [], restartCount: 0, mounts: [], networks: [] }; }
  async containerAction(id: string, a: string) { this.guard(); if (this.missing) throw new AgentNotFoundError(); this.calls.push(a + ':' + id); }
  async logs(id: string, tail: number) { this.guard(); return 'line1\n'; }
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
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV).useValue(env).overrideProvider(KV).useValue(kv)
    .overrideProvider(USER_REPO).useValue(users).overrideProvider(ROLE_REPO).useValue(roles)
    .overrideProvider(AUDIT_STORE).useValue(audit).overrideProvider(AGENT).useValue(agent).overrideProvider(METRICS_STORE).useValue(metrics).compile();
  const app = mod.createNestApplication();
  app.setGlobalPrefix('api'); app.use(cookieParser()); app.useGlobalFilters(new ErrorFilter());
  await app.init();
  const secrets = new SecretService(env.MASTER_KEY);
  const seed = async (email: string, password: string, role: any) =>
    users.create({ email, passwordHash: await hashPassword(password), role, disabled: false, totpEnabled: false, totpSecretEnc: null, recoveryHashes: [] });
  return { app, kv, users, roles, audit, clock, secrets, seed, agent, metrics };
}
