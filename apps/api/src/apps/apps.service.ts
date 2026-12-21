import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AgentRejectedError, type AgentClient, type StackValidation, isContainerRef } from '@panel/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import { AGENT, APP_REPO, DB_REPO, SECRETS, USER_REPO } from '../infra/tokens';
import type { UserRepo } from '../users/types';
import type { DbRepo } from '../databases/types';
import { NginxService } from '../domains/nginx.service';
import type { SecretService } from '../secrets/secret.service';
import type { AppRecord, AppRepo, CurrentDeployment, DeploymentStatus } from './types';

const IMAGE = /^[a-zA-Z0-9][a-zA-Z0-9_.:/@-]{0,254}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const port = z.number().int().min(1).max(65535);
export const createSchema = z.object({
  name: z.string().trim().min(1).max(60),
  projectId: z.string().optional(), projectName: z.string().trim().min(1).max(60).optional(),
  sourceType: z.enum(['image', 'upload', 'git', 'compose']),
  compose: z.string().min(1).max(256 * 1024).optional(),
  routeService: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/).optional(),
  env: z.record(z.string().max(8192)).optional(),
  image: z.string().regex(IMAGE, 'invalid image reference').optional(),
  gitUrl: z.string().url().max(300).optional(), gitBranch: z.string().max(100).optional(), gitToken: z.string().max(500).optional(),
  dockerfile: z.string().max(200).optional(), rootDir: z.string().max(200).optional(),
  port: port.optional(), hostPort: z.number().int().min(1024).max(65535).optional(),
  memoryMb: z.number().int().min(16).max(262144).optional(), cpus: z.number().min(0.1).max(256).optional(),
  restart: z.enum(['no', 'always', 'unless-stopped', 'on-failure']).default('unless-stopped'),
});
export const updateSchema = createSchema.pick({ compose: true, routeService: true, image: true, gitUrl: true, gitBranch: true, dockerfile: true, rootDir: true, port: true, hostPort: true, memoryMb: true, cpus: true, restart: true })
  .extend({ gitToken: z.string().max(500).optional(), name: z.string().trim().min(1).max(60).optional() }).partial()
  .extend({ port: port.nullable().optional(), hostPort: z.number().int().min(1024).max(65535).nullable().optional(), memoryMb: z.number().int().min(16).max(262144).nullable().optional(), cpus: z.number().min(0.1).max(256).nullable().optional() });

export const stackName = (slug: string) => `panel-${slug}`;
/** A repository address as it is safe to show: no user name or password in it. */
export const stripCredentials = (u: string | null) => { if (!u) return null; try { const x = new URL(u); x.username = ''; x.password = ''; return x.toString(); } catch { return u; } };
export const slugify = (n: string) => n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');

@Injectable()
export class AppsService {
  constructor(@Inject(APP_REPO) readonly repo: AppRepo, @Inject(SECRETS) private secrets: SecretService, @Inject(AGENT) private agent: AgentClient, private audit: AuditService, private nginx: NginxService, @Inject(DB_REPO) private dbRepo: DbRepo, @Inject(USER_REPO) private users: UserRepo) {}

  view(a: AppRecord, deps?: CurrentDeployment[]) {
    const { gitTokenEnc, composeEnc, ...rest } = a;
    const live = deps?.find((d) => d.id === a.currentDeploymentId && d.status === 'live') ?? null;
    return { ...rest, hasGitToken: !!gitTokenEnc, hasCompose: !!composeEnc, live: live ? { deploymentId: live.id, number: live.number, hostPort: live.hostPort, containerName: live.containerName, commit: live.commit, commitSubject: live.commitSubject } : null };
  }
  async get(id: string) { const a = await this.repo.getApp(id); if (!a) throw new NotFoundException('Application not found'); return a; }

  async listProjects() { return this.repo.listProjects(); }
  async createProject(actor: string, name: string, description = '') {
    if (await this.repo.findProjectByName(name)) throw new ConflictException('A project with that name already exists');
    const p = await this.repo.createProject(name, description);
    await this.audit.record({ actorId: actor, action: 'project.created', target: p.id, meta: { name } });
    return p;
  }
  /** Two queries however many applications there are: the apps, and the one deployment each of them is running. */
  async list() { const apps = await this.repo.listApps(); const cur = await this.repo.currentDeployments(apps.flatMap((a) => (a.currentDeploymentId ? [a.currentDeploymentId] : []))); return apps.map((a) => this.view(a, cur)); }
  /** Every deployment of every application, newest first, a page at a time. `next` is the cursor for older ones, or null at the end. */
  async deploymentFeed(q: { limit: number; appId?: string; status?: DeploymentStatus; before?: string }) {
    let before: { at: Date; id: string } | undefined;
    if (q.before) { const [iso, id] = q.before.split('|'); const at = new Date(iso); if (!id || Number.isNaN(at.getTime())) throw new BadRequestException('Invalid cursor'); before = { at, id }; }
    if (q.appId) await this.get(q.appId);
    const rows = await this.repo.recentDeployments({ limit: q.limit + 1, appId: q.appId, status: q.status, before });
    const page = rows.slice(0, q.limit);
    const apps = new Map((await this.repo.listApps()).map((a) => [a.id, a]));
    const emails = new Map<string, string | null>();
    for (const id of new Set(page.flatMap((d) => (d.actorId ? [d.actorId] : [])))) emails.set(id, (await this.users.findById(id))?.email ?? null);
    const last = page[page.length - 1];
    return {
      items: page.map((d) => { const a = apps.get(d.appId); return { id: d.id, appId: d.appId, appName: a?.name ?? 'Deleted application', appSlug: a?.slug ?? null, number: d.number, status: d.status, trigger: d.trigger, imageRef: d.imageRef, commit: d.commit, commitSubject: d.commitSubject, error: d.error,
        actorEmail: d.actorId ? emails.get(d.actorId) ?? null : null, createdAt: d.createdAt, finishedAt: d.finishedAt, durationMs: d.finishedAt ? d.finishedAt.getTime() - d.createdAt.getTime() : null, isCurrent: !!a && a.currentDeploymentId === d.id }; }),
      next: rows.length > q.limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
    };
  }

  /** The applications that deploy from a Git repository, with the commit that is live and the outcome of the latest attempt. Credentials never appear. */
  async gitRepositories() {
    const apps = (await this.repo.listApps()).filter((a) => a.sourceType === 'git');
    const [latest, current] = await Promise.all([this.repo.latestDeployments(apps.map((a) => a.id)), this.repo.currentDeployments(apps.flatMap((a) => (a.currentDeploymentId ? [a.currentDeploymentId] : [])))]);
    const lastBy = new Map(latest.map((d) => [d.appId, d])); const curBy = new Map(current.map((d) => [d.id, d]));
    return apps.map((a) => {
      const l = lastBy.get(a.id); const c = a.currentDeploymentId ? curBy.get(a.currentDeploymentId) : undefined;
      return { id: a.id, name: a.name, slug: a.slug, url: stripCredentials(a.gitUrl), branch: a.gitBranch, hasToken: !!a.gitTokenEnc, rootDir: a.rootDir, dockerfile: a.dockerfile, status: a.status,
        live: c && c.status === 'live' ? { number: c.number, commit: c.commit, commitSubject: c.commitSubject } : null,
        latest: l ? { number: l.number, status: l.status, trigger: l.trigger, commit: l.commit, commitSubject: l.commitSubject, error: l.error, createdAt: l.createdAt, finishedAt: l.finishedAt } : null };
    }).sort((x, y) => x.name.localeCompare(y.name));
  }

  private current(a: AppRecord) { return a.currentDeploymentId ? this.repo.currentDeployments([a.currentDeploymentId]) : Promise.resolve([]); }
  async detail(id: string) { const a = await this.get(id); return this.view(a, await this.current(a)); }

  private async assertHostPortFree(hostPort: number | null | undefined, exceptId?: string) {
    if (!hostPort) return;
    if ((await this.repo.listApps()).some((x) => x.hostPort === hostPort && x.id !== exceptId)) throw new ConflictException(`Host port ${hostPort} is already used by another application`);
  }
  private checkSource(s: { sourceType: string; image?: string | null; gitUrl?: string | null; compose?: string | null }) {
    if (s.sourceType === 'image' && !s.image) throw new BadRequestException('An image (e.g. nginx:1.27) is required');
    if (s.sourceType === 'compose' && !s.compose) throw new BadRequestException('A compose file is required');
    if (s.sourceType === 'git') {
      if (!s.gitUrl) throw new BadRequestException('A Git repository URL is required');
      let u: URL; try { u = new URL(s.gitUrl); } catch { throw new BadRequestException('Invalid Git URL'); }
      if (u.protocol !== 'https:' || u.username || u.password) throw new BadRequestException('Git URL must be https:// without credentials (use the access token field)');
    }
  }

  /** Resolves the compose file with the app's variables and applies the safety policy (agent-side). */
  async validateCompose(slug: string, compose: string, env: Record<string, string>): Promise<StackValidation> {
    let v: StackValidation;
    try { v = await viaAgent(() => this.agent.validateStack(stackName(slug), { compose, env })); }
    catch (e) { if (e instanceof AgentRejectedError) throw new BadRequestException(e.message); throw e; }
    if (!v.ok) throw new BadRequestException(`Compose file rejected: ${v.errors.slice(0, 8).join('; ')}`);
    return v;
  }
  private async envMap(id: string) { return Object.fromEntries((await this.repo.listEnv(id)).map((e) => [e.key, this.secrets.decrypt(e.valueEnc)])); }
  async previewCompose(compose: string, env: Record<string, string> = {}) { return this.validateCompose('validate', compose, env); }

  async create(actor: string, b: z.infer<typeof createSchema>) {
    this.checkSource(b);
    for (const k of Object.keys(b.env ?? {})) if (!ENV_KEY.test(k)) throw new BadRequestException(`Invalid variable name ${k}`);
    const slug = slugify(b.name);
    if (!slug) throw new BadRequestException('Name must contain letters or digits');
    if (await this.repo.findAppBySlug(slug)) throw new ConflictException('An application with a similar name already exists');
    await this.assertHostPortFree(b.hostPort);
    if (b.sourceType === 'compose') await this.validateCompose(slug, b.compose!, b.env ?? {});
    let project = b.projectId ? await this.repo.getProject(b.projectId) : await this.repo.findProjectByName(b.projectName ?? 'Default');
    if (!project && b.projectId) throw new NotFoundException('Project not found');
    if (!project) {
      // two requests can both find no such project and both create it; the loser of that race uses the winner's
      const name = b.projectName ?? 'Default';
      try { project = await this.repo.createProject(name, ''); } catch (e) { project = await this.repo.findProjectByName(name); if (!project) throw e; }
    }
    const a = await this.repo.createApp({
      projectId: project.id, name: b.name, slug, sourceType: b.sourceType,
      image: b.sourceType === 'image' ? b.image ?? null : null,
      gitUrl: b.sourceType === 'git' ? b.gitUrl ?? null : null, gitBranch: b.gitBranch || null,
      gitTokenEnc: b.sourceType === 'git' && b.gitToken ? this.secrets.encrypt(b.gitToken) : null,
      composeEnc: b.sourceType === 'compose' ? this.secrets.encrypt(b.compose!) : null,
      routeService: b.sourceType === 'compose' ? b.routeService ?? null : null,
      dockerfile: b.dockerfile || null, rootDir: b.rootDir || null,
      port: b.port ?? null, hostPort: b.hostPort ?? null, memoryMb: b.memoryMb ?? null, cpus: b.cpus ?? null, restart: b.restart,
    });
    for (const [k, v] of Object.entries(b.env ?? {})) await this.repo.setEnv(a.id, { key: k, valueEnc: this.secrets.encrypt(v), secret: true });
    await this.audit.record({ actorId: actor, action: 'app.created', target: a.id, meta: { name: a.name, sourceType: a.sourceType, gitToken: b.gitToken } });
    return this.view(a);
  }

  async update(actor: string, id: string, b: z.infer<typeof updateSchema>) {
    const a = await this.get(id);
    const { gitToken, name, compose, ...rest } = b;
    if (compose !== undefined && a.sourceType !== 'compose') throw new BadRequestException('Only compose applications have a compose file');
    const merged = { ...a, ...rest, compose: compose ?? (a.composeEnc ? 'x' : null) };
    this.checkSource(merged);
    await this.assertHostPortFree(rest.hostPort, id);
    const patch: Partial<AppRecord> = { ...(rest as Partial<AppRecord>), ...(name ? { name } : {}) };
    if (compose !== undefined) { await this.validateCompose(a.slug, compose, await this.envMap(id)); patch.composeEnc = this.secrets.encrypt(compose); }
    if (gitToken !== undefined) patch.gitTokenEnc = gitToken ? this.secrets.encrypt(gitToken) : null;
    const u = await this.repo.updateApp(id, patch);
    // domains proxy to the app's port / exposed service, so keep nginx in step with these settings
    if ('port' in rest || 'routeService' in rest) await this.nginx.applyIfRouted(actor, id, `settings changed for ${a.name}`);
    await this.audit.record({ actorId: actor, action: 'app.updated', target: id, meta: { ...rest, gitToken, composeChanged: compose !== undefined } });
    return this.view(u, await this.current(u));
  }

  async remove(actor: string, id: string, volumes = false) {
    const a = await this.get(id);
    if (a.status === 'deploying') throw new ConflictException('A deployment is in progress; wait for it to finish');
    if (a.sourceType === 'compose') await viaAgent(() => this.agent.removeStack(stackName(a.slug), volumes)).catch((e) => { if (!(e instanceof Error && /not found/i.test(e.message))) throw e; });
    else for (const d of await this.repo.listDeployments(id)) if (d.containerName && d.status !== 'failed') await this.agent.removeContainer(d.containerName).catch(() => {});
    await this.nginx.detachApp(actor, id);
    for (const l of await this.dbRepo.linksForApp(id)) await this.dbRepo.deleteLink(l.instanceId, id);
    await this.repo.deleteApp(id);
    await this.audit.record({ actorId: actor, action: 'app.deleted', target: id, meta: { name: a.name, volumes } });
  }

  // ---- environment variables (encrypted at rest; secret values are never returned) ----
  async listEnv(id: string) {
    await this.get(id);
    return (await this.repo.listEnv(id)).map((e) => ({ key: e.key, secret: e.secret, value: e.secret ? null : this.secrets.decrypt(e.valueEnc) }));
  }
  async setEnv(actor: string, id: string, key: string, value: string, secret: boolean) {
    await this.get(id);
    if (!ENV_KEY.test(key)) throw new BadRequestException('Variable names may contain letters, digits and underscores and must not start with a digit');
    if (value.length > 8192) throw new BadRequestException('Value is too long');
    await this.repo.setEnv(id, { key, valueEnc: this.secrets.encrypt(value), secret });
    await this.audit.record({ actorId: actor, action: 'app.env.set', target: id, meta: { key, secret } });
  }
  async deleteEnv(actor: string, id: string, key: string) {
    await this.get(id);
    if (!(await this.repo.deleteEnv(id, key))) throw new NotFoundException('Variable not found');
    await this.audit.record({ actorId: actor, action: 'app.env.deleted', target: id, meta: { key } });
  }

  // ---- lifecycle & runtime logs (operate on the live deployment's container) ----
  private async liveContainer(a: AppRecord) {
    const dep = a.currentDeploymentId ? await this.repo.getDeployment(a.currentDeploymentId) : null;
    if (!dep?.containerName || dep.status !== 'live') throw new ConflictException('This application has no running deployment yet');
    return dep.containerName;
  }
  async lifecycle(actor: string, id: string, action: 'start' | 'stop' | 'restart') {
    const a = await this.get(id);
    if (a.status === 'deploying') throw new ConflictException('A deployment is in progress');
    const name = await this.liveContainer(a);
    if (a.sourceType === 'compose') await viaAgent(() => this.agent.stackAction(name, action));
    else await viaAgent(() => this.agent.containerAction(name, action));
    const u = await this.repo.updateApp(id, { status: action === 'stop' ? 'stopped' : 'running' });
    await this.audit.record({ actorId: actor, action: `app.${action}`, target: id });
    return this.view(u, await this.current(u));
  }
  async logs(id: string, tail: number, service?: string) {
    const a = await this.get(id);
    const name = await this.liveContainer(a);
    if (a.sourceType === 'compose') {
      if (service && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(service)) throw new BadRequestException('Invalid service name');
      return viaAgent(() => this.agent.stackLogs(name, service, tail));
    }
    if (!isContainerRef(name)) throw new BadRequestException('Invalid container');
    return viaAgent(() => this.agent.logs(name, tail));
  }

  /** Live state of a compose app's services (empty for single-container apps). */
  async services(id: string) {
    const a = await this.get(id);
    if (a.sourceType !== 'compose' || !a.currentDeploymentId) return [];
    return viaAgent(() => this.agent.stackStatus(stackName(a.slug)));
  }
  async composeText(actor: string, id: string) {
    const a = await this.get(id);
    if (a.sourceType !== 'compose' || !a.composeEnc) throw new NotFoundException('This application has no compose file');
    return { compose: this.secrets.decrypt(a.composeEnc) };
  }
}
