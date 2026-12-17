import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { MAX_DB_LOG, type DbBackupRecord, type DbInstanceRecord, type DbLinkRecord, type DbRepo, type DbUserRecord } from '../databases/types';

const toBackup = (b: any): DbBackupRecord => ({ ...b, sizeBytes: b.sizeBytes === null || b.sizeBytes === undefined ? null : Number(b.sizeBytes) });

export class PrismaDbRepo implements DbRepo {
  constructor(private db: PrismaClient) {}
  async list() { return (await this.db.dbInstance.findMany({ orderBy: { createdAt: 'desc' } })) as DbInstanceRecord[]; }
  async get(id: string) { return (await this.db.dbInstance.findUnique({ where: { id } })) as DbInstanceRecord | null; }
  async findBySlug(slug: string) { return (await this.db.dbInstance.findUnique({ where: { slug } })) as DbInstanceRecord | null; }
  async create(d: any) { return (await this.db.dbInstance.create({ data: d })) as DbInstanceRecord; }
  async update(id: string, patch: any) { return (await this.db.dbInstance.update({ where: { id }, data: patch })) as DbInstanceRecord; }
  async appendLog(id: string, text: string) { await this.db.$executeRaw`UPDATE "DbInstance" SET "log" = "log" || ${text} WHERE "id" = ${id} AND length("log") < ${MAX_DB_LOG}`; }
  async delete(id: string) { await this.db.dbInstance.delete({ where: { id } }); }

  listUsers(instanceId: string) { return this.db.dbUser.findMany({ where: { instanceId }, orderBy: { name: 'asc' } }) as Promise<DbUserRecord[]>; }
  getUser(instanceId: string, name: string) { return this.db.dbUser.findUnique({ where: { instanceId_name: { instanceId, name } } }) as Promise<DbUserRecord | null>; }
  upsertUser(u: any) { return this.db.dbUser.upsert({ where: { instanceId_name: { instanceId: u.instanceId, name: u.name } }, update: { passwordEnc: u.passwordEnc, privilege: u.privilege, database: u.database, appId: u.appId }, create: u }) as Promise<DbUserRecord>; }
  async deleteUser(instanceId: string, name: string) { await this.db.dbUser.deleteMany({ where: { instanceId, name } }); }

  async listBackups(instanceId: string) { return (await this.db.dbBackup.findMany({ where: { instanceId }, orderBy: { createdAt: 'desc' } })).map(toBackup); }
  async getBackup(id: string) { const b = await this.db.dbBackup.findUnique({ where: { id } }); return b ? toBackup(b) : null; }
  async createBackup(b: any) { return toBackup(await this.db.dbBackup.create({ data: b })); }
  async updateBackup(id: string, patch: any) { const { sizeBytes, ...rest } = patch; return toBackup(await this.db.dbBackup.update({ where: { id }, data: { ...rest, ...(sizeBytes !== undefined ? { sizeBytes: sizeBytes === null ? null : BigInt(sizeBytes) } : {}) } })); }
  async deleteBackup(id: string) { await this.db.dbBackup.delete({ where: { id } }); }

  listLinks(instanceId: string) { return this.db.dbLink.findMany({ where: { instanceId } }) as Promise<DbLinkRecord[]>; }
  async linksForApp(appId: string) { return (await this.db.dbLink.findMany({ where: { appId }, include: { instance: true } })) as any; }
  createLink(l: any) { return this.db.dbLink.create({ data: l }) as Promise<DbLinkRecord>; }
  async deleteLink(instanceId: string, appId: string) { await this.db.dbLink.deleteMany({ where: { instanceId, appId } }); }
}

export class MemoryDbRepo implements DbRepo {
  items = new Map<string, DbInstanceRecord>(); users: DbUserRecord[] = []; backups = new Map<string, DbBackupRecord>(); links: DbLinkRecord[] = [];
  async list() { return [...this.items.values()].reverse(); }
  async get(id: string) { return this.items.get(id) ?? null; }
  async findBySlug(slug: string) { return [...this.items.values()].find((i) => i.slug === slug) ?? null; }
  async create(d: any) { const r: DbInstanceRecord = { ...d, id: randomUUID(), status: 'creating', externalPort: null, adminerEnabled: false, lastError: null, log: '', createdAt: new Date(), updatedAt: new Date() }; this.items.set(r.id, r); return r; }
  async update(id: string, patch: any) { const r = { ...this.items.get(id)!, ...patch, updatedAt: new Date() }; this.items.set(id, r); return r; }
  async appendLog(id: string, text: string) { const r = this.items.get(id)!; if (r.log.length < MAX_DB_LOG) r.log += text; }
  async delete(id: string) { this.items.delete(id); this.users = this.users.filter((u) => u.instanceId !== id); this.links = this.links.filter((l) => l.instanceId !== id); for (const [k, b] of this.backups) if (b.instanceId === id) this.backups.delete(k); }
  async listUsers(instanceId: string) { return this.users.filter((u) => u.instanceId === instanceId).sort((a, b) => a.name.localeCompare(b.name)); }
  async getUser(instanceId: string, name: string) { return this.users.find((u) => u.instanceId === instanceId && u.name === name) ?? null; }
  async upsertUser(u: any) { const i = this.users.findIndex((x) => x.instanceId === u.instanceId && x.name === u.name); const r = i >= 0 ? { ...this.users[i], ...u } : { ...u, id: randomUUID(), createdAt: new Date() }; if (i >= 0) this.users[i] = r; else this.users.push(r); return r; }
  async deleteUser(instanceId: string, name: string) { this.users = this.users.filter((u) => !(u.instanceId === instanceId && u.name === name)); }
  async listBackups(instanceId: string) { return [...this.backups.values()].filter((b) => b.instanceId === instanceId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || 0); }
  async getBackup(id: string) { return this.backups.get(id) ?? null; }
  async createBackup(b: any) { const r: DbBackupRecord = { id: randomUUID(), file: null, kind: null, sizeBytes: null, status: 'running', error: null, createdAt: new Date(), ...b }; this.backups.set(r.id, r); return r; }
  async updateBackup(id: string, patch: any) { const r = { ...this.backups.get(id)!, ...patch }; this.backups.set(id, r); return r; }
  async deleteBackup(id: string) { this.backups.delete(id); }
  async listLinks(instanceId: string) { return this.links.filter((l) => l.instanceId === instanceId); }
  async linksForApp(appId: string) { return this.links.filter((l) => l.appId === appId).map((l) => ({ ...l, instance: this.items.get(l.instanceId)! })); }
  async createLink(l: any) { const r = { ...l, id: randomUUID(), createdAt: new Date() }; this.links.push(r); return r; }
  async deleteLink(instanceId: string, appId: string) { this.links = this.links.filter((l) => !(l.instanceId === instanceId && l.appId === appId)); }
  /** mirrors the cascade the database performs when an application is deleted */
  dropAppLinks(appId: string) { this.links = this.links.filter((l) => l.appId !== appId); }
}
