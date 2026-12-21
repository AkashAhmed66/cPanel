import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { KV } from '../infra/tokens';
import type { Kv } from '../infra/kv';

export const SESSION_TTL_SEC = 12 * 3600;

@Injectable()
export class SessionStore {
  constructor(@Inject(KV) private kv: Kv) {}
  private async version(userId: string) { return Number((await this.kv.get(`sessver:${userId}`)) ?? 0); }
  async create(userId: string) {
    const sid = randomBytes(32).toString('base64url');
    await this.kv.set(`sess:${sid}`, JSON.stringify({ userId, v: await this.version(userId) }), SESSION_TTL_SEC);
    return sid;
  }
  /** Returns the user id and slides the expiry; null when unknown, expired or revoked. */
  async resolve(sid: string | undefined): Promise<string | null> {
    if (!sid || sid.length > 100) return null;
    const raw = await this.kv.get(`sess:${sid}`); if (!raw) return null;
    const s = JSON.parse(raw) as { userId: string; v: number };
    if (s.v !== (await this.version(s.userId))) { await this.kv.del(`sess:${sid}`); return null; }
    await this.kv.set(`sess:${sid}`, raw, SESSION_TTL_SEC);
    return s.userId;
  }
  /** Who the session belongs to, or null if it is unknown, expired or revoked, without extending it (for checking that a long-lived connection is still allowed). */
  async peek(sid: string | undefined): Promise<string | null> {
    if (!sid || sid.length > 100) return null;
    const raw = await this.kv.get(`sess:${sid}`); if (!raw) return null;
    const s = JSON.parse(raw) as { userId: string; v: number };
    return s.v === (await this.version(s.userId)) ? s.userId : null;
  }
  destroy(sid: string) { return this.kv.del(`sess:${sid}`); }
  async revokeAll(userId: string) { await this.kv.set(`sessver:${userId}`, String((await this.version(userId)) + 1)); }
}
