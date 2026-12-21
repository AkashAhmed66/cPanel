import { createHash, randomBytes } from 'node:crypto';
import { BadRequestException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PERMISSIONS, type Permission } from '@panel/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { KV, ROLE_REPO, TOKEN_REPO, USER_REPO } from '../infra/tokens';
import type { Kv } from '../infra/kv';
import type { RoleRepo, UserRepo } from '../users/types';
import type { TokenRecord, TokenRepo } from './types';

export const TOKEN_PREFIX = 'pnl_';
/** Permissions a token can never carry: they lead to account takeover or an interactive shell, which belong to a signed-in person. */
export const FORBIDDEN_SCOPES: Permission[] = ['roles:manage', 'users:manage', 'terminal:use', 'updates:manage', 'webhooks:manage', 'webhooks:view', 'alerts:manage'];
export const MAX_DAYS = 365; export const DEFAULT_DAYS = 90; export const MAX_PER_USER = 25; export const MAX_RATE = 1200;

export const createSchema = z.object({
  name: z.string().trim().min(1).max(60),
  scopes: z.array(z.enum(PERMISSIONS)).min(1).max(PERMISSIONS.length),
  expiresInDays: z.number().int().min(1).max(MAX_DAYS).default(DEFAULT_DAYS),
  rateLimit: z.number().int().min(1).max(MAX_RATE).default(120),
}).strict();

export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export interface TokenIdentity { token: TokenRecord; userId: string; permissions: string[] }

@Injectable()
export class TokensService {
  constructor(@Inject(TOKEN_REPO) private repo: TokenRepo, @Inject(USER_REPO) private users: UserRepo, @Inject(ROLE_REPO) private roles: RoleRepo, @Inject(KV) private kv: Kv, private audit: AuditService) {}

  view(t: TokenRecord, now = new Date()) {
    const status = t.revokedAt ? 'revoked' : t.expiresAt && t.expiresAt <= now ? 'expired' : 'active';
    return { id: t.id, userId: t.userId, name: t.name, prefix: t.prefix, scopes: t.scopes, expiresAt: t.expiresAt, lastUsedAt: t.lastUsedAt, rateLimit: t.rateLimit, createdAt: t.createdAt, status };
  }

  async create(userId: string, perms: string[], b: z.infer<typeof createSchema>) {
    const scopes = [...new Set(b.scopes)];
    const bad = scopes.filter((s) => FORBIDDEN_SCOPES.includes(s));
    if (bad.length) throw new BadRequestException(`A token cannot carry ${bad.join(', ')}: those stay with a signed-in person`);
    const notYours = scopes.filter((s) => !perms.includes(s));
    if (notYours.length) throw new ForbiddenException(`You cannot give a token a permission you do not have (${notYours.join(', ')})`);
    if ((await this.repo.listForUser(userId)).filter((t) => !t.revokedAt && (!t.expiresAt || t.expiresAt > new Date())).length >= MAX_PER_USER) throw new BadRequestException(`At most ${MAX_PER_USER} active tokens per user`);
    const secret = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const t = await this.repo.create({ userId, name: b.name, prefix: secret.slice(0, 12), tokenHash: hashToken(secret), scopes, expiresAt: new Date(Date.now() + b.expiresInDays * 86_400_000), rateLimit: b.rateLimit });
    await this.audit.record({ actorId: userId, action: 'token.created', target: t.id, meta: { name: t.name, scopes, expiresInDays: b.expiresInDays } });
    return { ...this.view(t), token: secret }; // the only time the secret exists in the clear
  }

  list(userId: string) { return this.repo.listForUser(userId).then((l) => l.map((t) => this.view(t))); }
  listAll() { return this.repo.listAll().then((l) => l.map((t) => this.view(t))); }

  /** A user revokes their own; someone with users:manage can revoke anyone's. */
  async revoke(actor: { id: string; permissions: string[] }, id: string) {
    const t = await this.repo.get(id);
    if (!t || (t.userId !== actor.id && !actor.permissions.includes('users:manage'))) throw new NotFoundException('Token not found');
    if (!t.revokedAt) await this.repo.update(id, { revokedAt: new Date() });
    await this.audit.record({ actorId: actor.id, action: 'token.revoked', target: id, meta: { owner: t.userId } });
  }

  /** Resolves a presented bearer token to an identity, or null. Never reveals why a token failed. */
  async authenticate(presented: string, now = new Date()): Promise<TokenIdentity | null> {
    if (!presented.startsWith(TOKEN_PREFIX) || presented.length > 200) return null;
    const t = await this.repo.findByHash(hashToken(presented));
    if (!t || t.revokedAt || (t.expiresAt && t.expiresAt <= now)) return null;
    const user = await this.users.findById(t.userId);
    if (!user || user.disabled) return null;
    const role = await this.roles.get(user.role);
    // what the owner can do right now, narrowed to what the token was granted: taking a permission from the owner takes it from the token too
    const permissions = (role?.permissions ?? []).filter((p) => t.scopes.includes(p) && !FORBIDDEN_SCOPES.includes(p));
    if (!t.lastUsedAt || now.getTime() - t.lastUsedAt.getTime() > 60_000) await this.repo.update(t.id, { lastUsedAt: now }).catch(() => undefined);
    return { token: t, userId: user.id, permissions };
  }

  /** Fixed one-minute window per token. */
  async rateLimit(t: TokenRecord, now = Date.now()) {
    const win = Math.floor(now / 60_000);
    const n = await this.kv.incr(`rl:tok:${t.id}:${win}`, 70);
    const retry = Math.max(1, 60 - Math.floor((now % 60_000) / 1000));
    if (n > t.rateLimit) throw Object.assign(new HttpException('Rate limit exceeded for this token', 429), { retryAfter: retry });
    return { limit: t.rateLimit, remaining: Math.max(0, t.rateLimit - n), retryAfter: retry };
  }
}
