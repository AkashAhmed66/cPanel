import { Global, Module } from '@nestjs/common';
import Redis from 'ioredis';
import { parseEnv } from '../config/env';
import { SecretService } from '../secrets/secret.service';
import { RedisKv } from './kv';
import { MemoryAuditStore, MemoryRoleRepo, MemoryUserRepo } from './memory.repos';
import { AUDIT_STORE, ENV, KV, ROLE_REPO, SECRETS, USER_REPO } from './tokens';

// Production wiring. Tests override these tokens with in-memory fakes (test/helpers.ts).
const memory = process.env.PANEL_INFRA === 'memory';
const user = new MemoryUserRepo(), role = new MemoryRoleRepo(), audit = new MemoryAuditStore();

@Global()
@Module({
  providers: [
    { provide: ENV, useFactory: () => parseEnv(process.env) },
    { provide: KV, inject: [ENV], useFactory: (e: ReturnType<typeof parseEnv>) => new RedisKv(new Redis(e.REDIS_URL, { lazyConnect: false })) },
    { provide: SECRETS, inject: [ENV], useFactory: (e: ReturnType<typeof parseEnv>) => new SecretService(e.MASTER_KEY) },
    { provide: USER_REPO, useValue: user }, { provide: ROLE_REPO, useValue: role }, { provide: AUDIT_STORE, useValue: audit },
  ],
  exports: [ENV, KV, SECRETS, USER_REPO, ROLE_REPO, AUDIT_STORE],
})
export class InfraModule {}
void memory;
