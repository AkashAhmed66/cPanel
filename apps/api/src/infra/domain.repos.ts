import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { CertRecord, DomainRecord, DomainRepo, NginxVersionRecord } from '../domains/types';

const toDomain = (d: any): DomainRecord => d;
const toVersion = (v: any): NginxVersionRecord => ({ ...v, files: v.files as Record<string, string> });

export class PrismaDomainRepo implements DomainRepo {
  constructor(private db: PrismaClient) {}
  async listDomains() { return (await this.db.domain.findMany({ orderBy: { createdAt: 'desc' } })).map(toDomain); }
  async getDomain(id: string) { const d = await this.db.domain.findUnique({ where: { id } }); return d ? toDomain(d) : null; }
  async findDomainByName(name: string) { const d = await this.db.domain.findUnique({ where: { name } }); return d ? toDomain(d) : null; }
  async createDomain(d: any) { return toDomain(await this.db.domain.create({ data: { ...d, verifiedAt: d.status === 'verified' ? new Date() : null } })); }
  async updateDomain(id: string, patch: any) { const { options, ...rest } = patch; return toDomain(await this.db.domain.update({ where: { id }, data: { ...rest, ...(options ? { options: options as Prisma.InputJsonValue } : {}) } })); }
  async deleteDomain(id: string) { await this.db.domain.delete({ where: { id } }); }
  async clearAppDomains(appId: string) { await this.db.domain.updateMany({ where: { appId }, data: { appId: null } }); }
  listCerts() { return this.db.certificate.findMany({ orderBy: { notAfter: 'asc' } }) as Promise<CertRecord[]>; }
  getCert(id: string) { return this.db.certificate.findUnique({ where: { id } }) as Promise<CertRecord | null>; }
  createCert(c: any) { return this.db.certificate.create({ data: c }) as Promise<CertRecord>; }
  updateCert(id: string, patch: any) { return this.db.certificate.update({ where: { id }, data: patch }) as Promise<CertRecord>; }
  async deleteCert(id: string) { await this.db.certificate.delete({ where: { id } }); }
  async listVersions() { return (await this.db.nginxVersion.findMany({ orderBy: { number: 'desc' }, take: 100 })).map(toVersion); }
  async getVersion(id: string) { const v = await this.db.nginxVersion.findUnique({ where: { id } }); return v ? toVersion(v) : null; }
  async createVersion(v: any) {
    for (let i = 0; ; i++) {
      const max = await this.db.nginxVersion.aggregate({ _max: { number: true } });
      try { return toVersion(await this.db.nginxVersion.create({ data: { ...v, files: v.files as Prisma.InputJsonValue, number: (max._max.number ?? 0) + 1 } })); }
      catch (e: any) { if (e?.code !== 'P2002' || i > 4) throw e; }
    }
  }
  async updateVersion(id: string, patch: any) { const { files, ...rest } = patch; return toVersion(await this.db.nginxVersion.update({ where: { id }, data: { ...rest, ...(files ? { files: files as Prisma.InputJsonValue } : {}) } })); }
  async getSetting(key: string) { return (await this.db.systemSetting.findUnique({ where: { key } }))?.valueEnc ?? null; }
  async setSetting(key: string, valueEnc: string) { await this.db.systemSetting.upsert({ where: { key }, update: { valueEnc }, create: { key, valueEnc } }); }
}

export class MemoryDomainRepo implements DomainRepo {
  domains = new Map<string, DomainRecord>(); certs = new Map<string, CertRecord>(); versions = new Map<string, NginxVersionRecord>(); settings = new Map<string, string>();
  async listDomains() { return [...this.domains.values()].reverse(); }
  async getDomain(id: string) { return this.domains.get(id) ?? null; }
  async findDomainByName(name: string) { return [...this.domains.values()].find((d) => d.name === name) ?? null; }
  async createDomain(d: any) { const r: DomainRecord = { id: randomUUID(), name: d.name, status: d.status, verifyToken: d.verifyToken, verifiedAt: d.status === 'verified' ? new Date() : null, appId: null, forceHttps: true, options: {}, customSnippet: null, customApproved: false, certificateId: null, createdAt: new Date(), aliases: [], isPanel: false, isWebmail: false }; this.domains.set(r.id, r); return r; }
  async updateDomain(id: string, patch: any) { const r = { ...this.domains.get(id)!, ...patch }; this.domains.set(id, r); return r; }
  async deleteDomain(id: string) { this.domains.delete(id); }
  async clearAppDomains(appId: string) { for (const [k, d] of this.domains) if (d.appId === appId) this.domains.set(k, { ...d, appId: null }); }
  async listCerts() { return [...this.certs.values()].sort((a, b) => a.notAfter.getTime() - b.notAfter.getTime()); }
  async getCert(id: string) { return this.certs.get(id) ?? null; }
  async createCert(c: any) { const r: CertRecord = { lastRenewAt: null, lastRenewError: null, status: 'active', method: 'http-01', ...c, id: randomUUID(), createdAt: new Date() }; this.certs.set(r.id, r); return r; }
  async updateCert(id: string, patch: any) { const r = { ...this.certs.get(id)!, ...patch }; this.certs.set(id, r); return r; }
  async deleteCert(id: string) { this.certs.delete(id); }
  async listVersions() { return [...this.versions.values()].sort((a, b) => b.number - a.number); }
  async getVersion(id: string) { return this.versions.get(id) ?? null; }
  async createVersion(v: any) { const number = Math.max(0, ...[...this.versions.values()].map((x) => x.number)) + 1; const r = { ...v, id: randomUUID(), number, createdAt: new Date() } as NginxVersionRecord; this.versions.set(r.id, r); return r; }
  async updateVersion(id: string, patch: any) { const r = { ...this.versions.get(id)!, ...patch }; this.versions.set(id, r); return r; }
  async getSetting(key: string) { return this.settings.get(key) ?? null; }
  async setSetting(key: string, v: string) { this.settings.set(key, v); }
}
