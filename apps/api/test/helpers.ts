import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { AppModule } from '../src/app.module';
import { ErrorFilter } from '../src/common/error.filter';
import { ENV, KV, USER_REPO, ROLE_REPO, AUDIT_STORE } from '../src/infra/tokens';
import { MemoryKv } from '../src/infra/kv';
import { MemoryUserRepo, MemoryRoleRepo, MemoryAuditStore } from '../src/infra/memory.repos';
import { parseEnv } from '../src/config/env';
import { SecretService } from '../src/secrets/secret.service';
import { hashPassword } from '../src/auth/password';

export const env = parseEnv({ DATABASE_URL: 'x', REDIS_URL: 'x', SESSION_SECRET: 's'.repeat(32), MASTER_KEY: Buffer.alloc(32, 3).toString('base64'), AGENT_URL: 'http://127.0.0.1:1', AGENT_TOKEN: 't'.repeat(16) });

export async function makeApp() {
  let now = 1_000_000;
  const clock = { now: () => now, advance: (ms: number) => { now += ms; } };
  const kv = new MemoryKv(clock.now);
  const users = new MemoryUserRepo();
  const roles = new MemoryRoleRepo();
  const audit = new MemoryAuditStore();
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV).useValue(env).overrideProvider(KV).useValue(kv)
    .overrideProvider(USER_REPO).useValue(users).overrideProvider(ROLE_REPO).useValue(roles)
    .overrideProvider(AUDIT_STORE).useValue(audit).compile();
  const app = mod.createNestApplication();
  app.setGlobalPrefix('api'); app.use(cookieParser()); app.useGlobalFilters(new ErrorFilter());
  await app.init();
  const secrets = new SecretService(env.MASTER_KEY);
  const seed = async (email: string, password: string, role: any) =>
    users.create({ email, passwordHash: await hashPassword(password), role, disabled: false, totpEnabled: false, totpSecretEnc: null, recoveryHashes: [] });
  return { app, kv, users, roles, audit, clock, secrets, seed };
}
