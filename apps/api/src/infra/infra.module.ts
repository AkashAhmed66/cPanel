import { Global, Module } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { AgentClient, RedisMetricsStore } from '@panel/shared';
import { parseEnv, type Env } from '../config/env';
import { SecretService } from '../secrets/secret.service';
import { promises as dns } from 'node:dns';
import { PrismaAppRepo } from './apps.repos';
import { PrismaDomainRepo } from './domain.repos';
import { PrismaDbRepo } from './db.repos';
import { PrismaMailRepo } from './mail.repos';
import { PrismaPipelineRepo } from './pipeline.repos';
import { PrismaTokenRepo } from './token.repos';
import { PrismaWebhookRepo } from './webhook.repos';
import { PrismaAlertRepo } from './alert.repos';
import { sendMail } from '../alerts/smtp';
import { PrismaBackupRepo } from './backup.repos';
import { realStoreFactory } from '../backups/stores';
import { spawnPanelDump } from '../backups/panel-dump';
import { agentConnector } from '../terminal/terminal.service';
import { guardPublicUrl, postJson, postRaw } from '../pipelines/notify';
import { StalwartProvider } from '../mail/stalwart.provider';
import { makeMailProbes } from '../mail/probes';
import { DisabledPdns, PdnsClient } from '../dns/pdns.client';
import { makeDnsQuery } from '../dns/dns.query';
import { RedisKv } from './kv';
import { PrismaAuditStore, PrismaRoleRepo, PrismaUserRepo } from './prisma.repos';
import { AGENT, APP_REPO, AUDIT_STORE, DB_REPO, MAIL_PROBES, MAIL_PROVIDER, MAIL_REPO, PIPELINE_REPO, TOKEN_REPO, BACKUP_REPO, STORE_FACTORY, PANEL_DUMP, SHELL_CONNECT, URL_GUARD, HTTP_POST, WEBHOOK_POST, WEBHOOK_REPO, ALERT_REPO, ALERT_MAILER, DNS_QUERY, DNS_RESOLVER, DOMAIN_REPO, PDNS, PROXY_PROBE, ENV, KV, METRICS_STORE, PRISMA, ROLE_REPO, SECRETS, USER_REPO } from './tokens';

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
    { provide: DB_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaDbRepo(db) },
    { provide: SHELL_CONNECT, inject: [AGENT], useFactory: (a: AgentClient) => agentConnector(a) },
    { provide: BACKUP_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaBackupRepo(db) },
    { provide: STORE_FACTORY, useValue: realStoreFactory },
    { provide: PANEL_DUMP, inject: [ENV], useFactory: (e: Env) => spawnPanelDump(e.DATABASE_URL) },
    { provide: TOKEN_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaTokenRepo(db) },
    { provide: PIPELINE_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaPipelineRepo(db) },
    { provide: URL_GUARD, useValue: guardPublicUrl },
    { provide: HTTP_POST, useValue: postJson },
    { provide: WEBHOOK_POST, useValue: postRaw },
    { provide: ALERT_MAILER, useValue: (cfg: any, m: any) => sendMail(cfg, m) },
    { provide: ALERT_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaAlertRepo(db) },
    { provide: WEBHOOK_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaWebhookRepo(db) },
    { provide: MAIL_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaMailRepo(db) },
    { provide: MAIL_PROVIDER, useValue: (url: string, user: string, secret: string) => new StalwartProvider(url, user, secret) },
    { provide: MAIL_PROBES, useFactory: () => makeMailProbes() },
    { provide: DOMAIN_REPO, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaDomainRepo(db) },
    { provide: PDNS, inject: [ENV], useFactory: (e: Env) => (e.PDNS_API_URL && e.PDNS_API_KEY ? new PdnsClient(e.PDNS_API_URL, e.PDNS_API_KEY) : new DisabledPdns()) },
    { provide: DNS_QUERY, inject: [ENV], useFactory: (e: Env) => makeDnsQuery(e.PDNS_API_URL ? new URL(e.PDNS_API_URL).hostname : null) },
    { provide: DNS_RESOLVER, useValue: { resolveTxt: (n: string) => dns.resolveTxt(n) } },
    {
      provide: PROXY_PROBE, inject: [ENV],
      useFactory: (e: Env) => async (host: string) => {
        const t = Date.now();
        const r = await fetch(e.NGINX_INTERNAL_URL, { headers: { host }, redirect: 'manual', signal: AbortSignal.timeout(5000) });
        return { status: r.status, ms: Date.now() - t };
      },
    },
    { provide: AUDIT_STORE, inject: [PRISMA], useFactory: (db: PrismaClient) => new PrismaAuditStore(db) },
  ],
  exports: [ENV, PRISMA, KV, SECRETS, AGENT, METRICS_STORE, USER_REPO, ROLE_REPO, AUDIT_STORE, APP_REPO, DOMAIN_REPO, DNS_RESOLVER, PROXY_PROBE, PDNS, DNS_QUERY, DB_REPO, MAIL_REPO, MAIL_PROVIDER, MAIL_PROBES, PIPELINE_REPO, TOKEN_REPO, BACKUP_REPO, STORE_FACTORY, PANEL_DUMP, SHELL_CONNECT, URL_GUARD, HTTP_POST, WEBHOOK_POST, WEBHOOK_REPO, ALERT_REPO, ALERT_MAILER],
})
export class InfraModule {}
