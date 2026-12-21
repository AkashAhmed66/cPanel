import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { MAX_LOG, type AppRecord, type AppRepo, type CurrentDeployment, type DeploymentQuery, type DeploymentRecord, type DeploymentSummary, type EnvRecord, type Project, type RegistryRecord, type Snapshot } from '../apps/types';

const toApp = (a: any): AppRecord => a;
const SUMMARY = { id: true, appId: true, number: true, status: true, trigger: true, imageRef: true, commit: true, commitSubject: true, containerId: true, containerName: true, hostPort: true, error: true, actorId: true, createdAt: true, finishedAt: true } as const;
const toDep = (d: any): DeploymentRecord => ({ ...d, snapshot: d.snapshot as Snapshot });

export class PrismaAppRepo implements AppRepo {
  constructor(private db: PrismaClient) {}
  listProjects() { return this.db.project.findMany({ orderBy: { createdAt: 'asc' } }) as Promise<Project[]>; }
  getProject(id: string) { return this.db.project.findUnique({ where: { id } }) as Promise<Project | null>; }
  findProjectByName(name: string) { return this.db.project.findFirst({ where: { name: { equals: name, mode: 'insensitive' } } }) as Promise<Project | null>; }
  createProject(name: string, description: string) { return this.db.project.create({ data: { name, description } }) as Promise<Project>; }
  async listApps() { return (await this.db.application.findMany({ orderBy: { createdAt: 'desc' } })).map(toApp); }
  async getApp(id: string) { const a = await this.db.application.findUnique({ where: { id } }); return a ? toApp(a) : null; }
  async findAppBySlug(slug: string) { const a = await this.db.application.findUnique({ where: { slug } }); return a ? toApp(a) : null; }
  async createApp(a: any) { return toApp(await this.db.application.create({ data: a })); }
  async updateApp(id: string, patch: any) { return toApp(await this.db.application.update({ where: { id }, data: patch })); }
  async deleteApp(id: string) { await this.db.application.delete({ where: { id } }); }
  listEnv(appId: string) { return this.db.envVar.findMany({ where: { appId }, orderBy: { key: 'asc' }, select: { key: true, valueEnc: true, secret: true } }) as Promise<EnvRecord[]>; }
  async setEnv(appId: string, e: EnvRecord) { await this.db.envVar.upsert({ where: { appId_key: { appId, key: e.key } }, update: { valueEnc: e.valueEnc, secret: e.secret }, create: { appId, ...e } }); }
  async deleteEnv(appId: string, key: string) { return (await this.db.envVar.deleteMany({ where: { appId, key } })).count > 0; }
  async createDeployment(d: any) {
    // number = per-app sequence; retry on the unique (appId, number) race
    for (let i = 0; ; i++) {
      const max = await this.db.deployment.aggregate({ where: { appId: d.appId }, _max: { number: true } });
      try { return toDep(await this.db.deployment.create({ data: { ...d, status: d.status ?? 'queued', snapshot: d.snapshot as unknown as Prisma.InputJsonValue, number: (max._max.number ?? 0) + 1 } })); }
      catch (e: any) { if (e?.code !== 'P2002' || i > 4) throw e; }
    }
  }
  async getDeployment(id: string) { const d = await this.db.deployment.findUnique({ where: { id } }); return d ? toDep(d) : null; }
  async listDeployments(appId: string) { return (await this.db.deployment.findMany({ where: { appId }, orderBy: { number: 'desc' } })).map(toDep); }
  async recentDeployments(q: DeploymentQuery) {
    const where: Prisma.DeploymentWhereInput = { ...(q.appId ? { appId: q.appId } : {}), ...(q.status ? { status: q.status } : {}), ...(q.before ? { OR: [{ createdAt: { lt: q.before.at } }, { createdAt: q.before.at, id: { lt: q.before.id } }] } : {}) };
    return (await this.db.deployment.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit, select: SUMMARY })) as unknown as DeploymentSummary[];
  }
  async latestDeployments(appIds: string[]) { return appIds.length ? (await this.db.deployment.findMany({ where: { appId: { in: appIds } }, orderBy: [{ appId: 'asc' }, { number: 'desc' }], distinct: ['appId'], select: SUMMARY })) as unknown as DeploymentSummary[] : []; }
  async currentDeployments(ids: string[]) { return ids.length ? (await this.db.deployment.findMany({ where: { id: { in: ids } }, select: { id: true, number: true, status: true, hostPort: true, containerName: true, commit: true, commitSubject: true } })) as CurrentDeployment[] : []; }
  async updateDeployment(id: string, patch: any) { const { snapshot, ...rest } = patch; return toDep(await this.db.deployment.update({ where: { id }, data: { ...rest, ...(snapshot ? { snapshot: snapshot as unknown as Prisma.InputJsonValue } : {}) } })); }
  listRegistries() { return this.db.registry.findMany({ orderBy: { createdAt: 'asc' } }) as Promise<RegistryRecord[]>; }
  getRegistry(id: string) { return this.db.registry.findUnique({ where: { id } }) as Promise<RegistryRecord | null>; }
  findRegistryByServer(server: string) { return this.db.registry.findUnique({ where: { server } }) as Promise<RegistryRecord | null>; }
  createRegistry(r: Omit<RegistryRecord, 'id' | 'createdAt'>) { return this.db.registry.create({ data: r }) as Promise<RegistryRecord>; }
  updateRegistry(id: string, patch: Partial<RegistryRecord>) { return this.db.registry.update({ where: { id }, data: patch }) as Promise<RegistryRecord>; }
  async deleteRegistry(id: string) { await this.db.registry.delete({ where: { id } }); }
  async appendLog(id: string, text: string) {
    // atomic append, capped so a runaway build cannot bloat the row
    await this.db.$executeRaw`UPDATE "Deployment" SET "log" = "log" || ${text} WHERE "id" = ${id} AND length("log") < ${MAX_LOG}`;
  }
}

export class MemoryAppRepo implements AppRepo {
  projects = new Map<string, Project>(); apps = new Map<string, AppRecord>(); env = new Map<string, EnvRecord[]>(); deps = new Map<string, DeploymentRecord>();
  async listProjects() { return [...this.projects.values()]; }
  async getProject(id: string) { return this.projects.get(id) ?? null; }
  async findProjectByName(n: string) { return [...this.projects.values()].find((p) => p.name.toLowerCase() === n.toLowerCase()) ?? null; }
  async createProject(name: string, description: string) { const p = { id: randomUUID(), name, description, createdAt: new Date() }; this.projects.set(p.id, p); return p; }
  async listApps() { return [...this.apps.values()].reverse(); }
  async getApp(id: string) { return this.apps.get(id) ?? null; }
  async findAppBySlug(slug: string) { return [...this.apps.values()].find((a) => a.slug === slug) ?? null; }
  async createApp(a: any) { const r = { ...a, id: randomUUID(), status: 'created', currentDeploymentId: null, createdAt: new Date(), updatedAt: new Date() } as AppRecord; this.apps.set(r.id, r); return r; }
  async updateApp(id: string, patch: any) { const r = { ...this.apps.get(id)!, ...patch, updatedAt: new Date() }; this.apps.set(id, r); return r; }
  async deleteApp(id: string) { this.apps.delete(id); this.env.delete(id); for (const [k, d] of this.deps) if (d.appId === id) this.deps.delete(k); }
  async listEnv(appId: string) { return [...(this.env.get(appId) ?? [])].sort((a, b) => a.key.localeCompare(b.key)); }
  async setEnv(appId: string, e: EnvRecord) { const l = (this.env.get(appId) ?? []).filter((x) => x.key !== e.key); l.push(e); this.env.set(appId, l); }
  async deleteEnv(appId: string, key: string) { const l = this.env.get(appId) ?? []; const n = l.filter((x) => x.key !== key); this.env.set(appId, n); return n.length !== l.length; }
  async createDeployment(d: any) {
    const number = Math.max(0, ...[...this.deps.values()].filter((x) => x.appId === d.appId).map((x) => x.number)) + 1;
    const r: DeploymentRecord = { commit: null, commitSubject: null, containerId: null, containerName: null, hostPort: null, log: '', error: null, ...d, status: d.status ?? 'queued', id: randomUUID(), number, createdAt: new Date(), finishedAt: null };
    this.deps.set(r.id, r); return r;
  }
  async getDeployment(id: string) { return this.deps.get(id) ?? null; }
  async listDeployments(appId: string) { return [...this.deps.values()].filter((d) => d.appId === appId).sort((a, b) => b.number - a.number); }
  private summary(d: DeploymentRecord): DeploymentSummary { const { log, snapshot, ...r } = d; return r; }
  async recentDeployments(q: DeploymentQuery) {
    return [...this.deps.values()].filter((d) => (!q.appId || d.appId === q.appId) && (!q.status || d.status === q.status) && (!q.before || d.createdAt < q.before.at || (d.createdAt.getTime() === q.before.at.getTime() && d.id < q.before.id)))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1)).slice(0, q.limit).map((d) => this.summary(d));
  }
  async latestDeployments(appIds: string[]) { return appIds.flatMap((id) => { const l = [...this.deps.values()].filter((d) => d.appId === id).sort((a, b) => b.number - a.number)[0]; return l ? [this.summary(l)] : []; }); }
  async currentDeployments(ids: string[]) { return ids.map((id) => this.deps.get(id)).filter((d): d is DeploymentRecord => !!d).map((d) => ({ id: d.id, number: d.number, status: d.status, hostPort: d.hostPort, containerName: d.containerName, commit: d.commit, commitSubject: d.commitSubject })); }
  async updateDeployment(id: string, patch: any) { const r = { ...this.deps.get(id)!, ...patch }; this.deps.set(id, r); return r; }
  async appendLog(id: string, text: string) { const d = this.deps.get(id)!; if (d.log.length < MAX_LOG) d.log += text; }
  regs = new Map<string, RegistryRecord>();
  async listRegistries() { return [...this.regs.values()]; }
  async getRegistry(id: string) { return this.regs.get(id) ?? null; }
  async findRegistryByServer(server: string) { return [...this.regs.values()].find((r) => r.server === server) ?? null; }
  async createRegistry(r: Omit<RegistryRecord, 'id' | 'createdAt'>) { const x = { ...r, id: randomUUID(), createdAt: new Date() }; this.regs.set(x.id, x); return x; }
  async updateRegistry(id: string, patch: Partial<RegistryRecord>) { const x = { ...this.regs.get(id)!, ...patch }; this.regs.set(id, x); return x; }
  async deleteRegistry(id: string) { this.regs.delete(id); }
}
