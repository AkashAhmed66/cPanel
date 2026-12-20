import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { TokenRecord, TokenRepo } from '../tokens/types';

export class PrismaTokenRepo implements TokenRepo {
  constructor(private db: PrismaClient) {}
  async create(t: any) { return (await this.db.apiToken.create({ data: t })) as TokenRecord; }
  async findByHash(tokenHash: string) { return (await this.db.apiToken.findUnique({ where: { tokenHash } })) as TokenRecord | null; }
  async get(id: string) { return (await this.db.apiToken.findUnique({ where: { id } })) as TokenRecord | null; }
  async listForUser(userId: string) { return (await this.db.apiToken.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } })) as TokenRecord[]; }
  async listAll() { return (await this.db.apiToken.findMany({ orderBy: { createdAt: 'desc' } })) as TokenRecord[]; }
  async update(id: string, patch: any) { return (await this.db.apiToken.update({ where: { id }, data: patch })) as TokenRecord; }
}
export class MemoryTokenRepo implements TokenRepo {
  items = new Map<string, TokenRecord>();
  async create(t: any) { const r: TokenRecord = { id: randomUUID(), revokedAt: null, lastUsedAt: null, createdAt: new Date(), ...t }; this.items.set(r.id, r); return r; }
  async findByHash(h: string) { return [...this.items.values()].find((x) => x.tokenHash === h) ?? null; }
  async get(id: string) { return this.items.get(id) ?? null; }
  async listForUser(u: string) { return [...this.items.values()].filter((x) => x.userId === u).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()); }
  async listAll() { return [...this.items.values()]; }
  async update(id: string, patch: any) { const r = { ...this.items.get(id)!, ...patch }; this.items.set(id, r); return r; }
}
