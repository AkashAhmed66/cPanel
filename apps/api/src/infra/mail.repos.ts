import type { PrismaClient } from '@prisma/client';
import { MAX_MAIL_LOG, type MailDomainRecord, type MailRepo, type MailServerRecord } from '../mail/types';

export class PrismaMailRepo implements MailRepo {
  constructor(private db: PrismaClient) {}
  async getServer() { return (await this.db.mailServer.findUnique({ where: { id: 'main' } })) as MailServerRecord | null; }
  async createServer(d: any) { return (await this.db.mailServer.create({ data: { id: 'main', ...d } })) as MailServerRecord; }
  async updateServer(patch: any) { return (await this.db.mailServer.update({ where: { id: 'main' }, data: patch })) as MailServerRecord; }
  async appendLog(text: string) { await this.db.$executeRaw`UPDATE "MailServer" SET "log" = "log" || ${text} WHERE "id" = 'main' AND length("log") < ${MAX_MAIL_LOG}`; }
  async deleteServer() { await this.db.mailServer.deleteMany({ where: { id: 'main' } }); }
  async listDomains() { return (await this.db.mailDomain.findMany({ orderBy: { name: 'asc' } })) as MailDomainRecord[]; }
  async getDomain(name: string) { return (await this.db.mailDomain.findUnique({ where: { name } })) as MailDomainRecord | null; }
  async createDomain(d: any) { return (await this.db.mailDomain.create({ data: d })) as MailDomainRecord; }
  async updateDomain(name: string, patch: any) { return (await this.db.mailDomain.update({ where: { name }, data: patch })) as MailDomainRecord; }
  async deleteDomain(name: string) { await this.db.mailDomain.deleteMany({ where: { name } }); }
}

export class MemoryMailRepo implements MailRepo {
  server: MailServerRecord | null = null; domains = new Map<string, MailDomainRecord>();
  async getServer() { return this.server; }
  async createServer(d: any) { this.server = { id: 'main', status: 'installing', adminUser: null, adminSecretEnc: null, webmailEnabled: false, webmailContainer: null, lastError: null, log: '', createdAt: new Date(), updatedAt: new Date(), ...d }; return this.server!; }
  async updateServer(patch: any) { this.server = { ...this.server!, ...patch, updatedAt: new Date() }; return this.server!; }
  async appendLog(text: string) { if (this.server && this.server.log.length < MAX_MAIL_LOG) this.server.log += text; }
  async deleteServer() { this.server = null; }
  async listDomains() { return [...this.domains.values()].sort((a, b) => a.name.localeCompare(b.name)); }
  async getDomain(name: string) { return this.domains.get(name) ?? null; }
  async createDomain(d: any) { const r: MailDomainRecord = { id: `md-${this.domains.size + 1}-${d.name}`, dnsPublished: false, createdAt: new Date(), ...d }; this.domains.set(r.name, r); return r; }
  async updateDomain(name: string, patch: any) { const r = { ...this.domains.get(name)!, ...patch }; this.domains.set(name, r); return r; }
  async deleteDomain(name: string) { this.domains.delete(name); }
}
