import { Global, Module } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { AgentClient, RedisMetricsStore } from '@panel/shared';
import { parseEnv, type Env } from '../config/env';
import { SecretService } from '../secrets/secret.service';
import { PrismaAppRepo } from './apps.repos';
import { RedisKv } from './kv';
import { PrismaAuditStore, PrismaRoleRepo, PrismaUserRepo } from './prisma.repos';
import { AGENT, APP_REPO, AUDIT_STORE, ENV, KV, METRICS_STORE, PRISMA, ROLE_REPO, SECRETS, USER_REPO } from './tokens';

// Production wiring. Tests override these tokens with in-memory fakes (test/helpers.ts).
@Global()
@Module({
  providers: [
    { provide: ENV, useFactory: () => parseEnv(process.env) },
    { provide: PRISMA, inject: [ENV], useFactory: (e: Env) => new PrismaClient({ datasources: { db: { url: e.DATABASE_URL } } }) },
    { provide: KV, inject: [ENV], useFactory: (e: Env) => new RedisKv(new Redis(e.REDIS_URL)) },
    { provide: SECRETS, inject: [ENV], useFactory: (e: Env) => new SecretService(e.MASTER_KEY) },
    { provide: AGENT, inject: [ENV], useFactory: (e: Env) => new AgentClient(e.AGENT_URL, e.AGENT_TOKEN) },
    { provide: METRICS_STORE, inject: [ENV], useFactory: (e: Env) => new RedisMetricsStore(new Redis(e.REDIS_URL)) },
    { provide: USER_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaUserRepo(db) },
    { provide: ROLE_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaRoleRepo(db) },
    { provide: APP_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaAppRepo(db) },
    { provide: AUDIT_STORE, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaAuditStore(db) },
  ],
  exports: [ENV, PRISMA, KV, SECRETS, AGENT, METRICS_STORE, USER_REPO, ROLE_REPO, AUDIT_STORE, APP_REPO],
})
export class InfraModule {}
