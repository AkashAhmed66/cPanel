import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { type AgentClient, type StackService } from '@panel/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import { AGENT, APP_REPO, DNS_RESOLVER, DOMAIN_REPO, ENV } from '../infra/tokens';
import type { Env } from '../config/env';
import type { AppRecord, AppRepo } from '../apps/types';
import { APPS_NETWORK, appAlias, NginxService } from './nginx.service';
import { checkSnippet, DOMAIN_RE, isLocalDomain } from './nginx.template';
import type { CertRecord, DomainRecord, DomainRepo } from './types';

export interface DnsResolver { resolveTxt(name: string): Promise<string[][]> }
export const CHALLENGE_PREFIX = '_panel-challenge';

export const optionsSchema = z.object({
  websocket: z.boolean().optional(), gzip: z.boolean().optional(), hsts: z.boolean().optional(), rateLimit: z.boolean().optional(),
  clientMaxBodyMb: z.number().int().min(1).max(1024).optional(),
}).strict();

@Injectable()
export class DomainsService {
  constructor(
    @Inject(DOMAIN_REPO) readonly repo: DomainRepo, @Inject(APP_REPO) private apps: AppRepo, @Inject(AGENT) private agent: AgentClient,
    @Inject(DNS_RESOLVER) private dns: DnsResolver, @Inject(ENV) private env: Env, private nginx: NginxService, private audit: AuditService,
  ) {}

  private daysLeft(c: CertRecord, now = Date.now()) { return Math.floor((c.notAfter.getTime() - now) / 86_400_000); }

  async view(d: DomainRecord) {
    const app = d.appId ? await this.apps.getApp(d.appId) : null;
    const cert = d.certificateId ? await this.repo.getCert(d.certificateId) : null;
    return {
      id: d.id, name: d.name, status: d.status, appId: d.appId, appName: app?.name ?? null, appPort: app?.port ?? null,
      forceHttps: d.forceHttps, options: d.options, hasSnippet: !!d.customSnippet, snippetApproved: d.customApproved, createdAt: d.createdAt, local: isLocalDomain(d.name),
      certificate: cert ? { id: cert.id, kind: cert.kind, issuer: cert.issuer, notAfter: cert.notAfter, daysLeft: this.daysLeft(cert), status: cert.status, autoRenew: cert.autoRenew } : null,
      verification: d.status === 'pending' ? { type: 'TXT', name: `${CHALLENGE_PREFIX}.${d.name}`, value: `panel-verify=${d.verifyToken}` } : null,
      dns: { type: 'A', name: d.name, value: this.env.PANEL_PUBLIC_IP ?? null },
    };
  }
  async list() { return Promise.all((await this.repo.listDomains()).map((d) => this.view(d))); }
  async get(id: string) { const d = await this.repo.getDomain(id); if (!d) throw new NotFoundException('Domain not found'); return d; }
  async detail(id: string) { return this.view(await this.get(id)); }

  async create(actor: string, rawName: string) {
    const name = rawName.trim().toLowerCase().replace(/\.$/, '');
    if (name.includes('*')) throw new BadRequestException('Wildcard domains need DNS-based validation, which is not available yet');
    if (!DOMAIN_RE.test(name)) throw new BadRequestException('Enter a valid domain name such as app.example.com');
    if (await this.repo.findDomainByName(name)) throw new ConflictException('That domain is already added');
    // *.localhost resolves to this machine in browsers, so there is nothing to prove; useful for trying the panel locally
    const d = await this.repo.createDomain({ name, verifyToken: randomBytes(16).toString('hex'), status: isLocalDomain(name) ? 'verified' : 'pending' });
    await this.audit.record({ actorId: actor, action: 'domain.created', target: d.id, meta: { name } });
    return this.view(d);
  }

  async verify(actor: string, id: string) {
    const d = await this.get(id);
    if (d.status === 'verified') return this.view(d);
    const recordName = `${CHALLENGE_PREFIX}.${d.name}`; const expected = `panel-verify=${d.verifyToken}`;
    let found: string[] = [];
    try { found = (await this.dns.resolveTxt(recordName)).map((parts) => parts.join('')); }
    catch (e: any) { if (!['ENOTFOUND', 'ENODATA', 'NXDOMAIN'].includes(e?.code)) throw new BadRequestException(`DNS lookup failed (${e?.code ?? 'error'}). Try again in a moment.`); }
    if (!found.includes(expected)) {
      throw new BadRequestException(found.length ? `Found ${found.length} TXT record(s) on ${recordName}, but none match. Expected: ${expected}` : `No TXT record found on ${recordName} yet. DNS changes can take a few minutes to propagate.`);
    }
    const u = await this.repo.updateDomain(id, { status: 'verified', verifiedAt: new Date() });
    await this.audit.record({ actorId: actor, action: 'domain.verified', target: id, meta: { name: d.name } });
    return this.view(u);
  }

  /** Makes sure the app's container can be reached by name from nginx (apps deployed before the domain was added). */
  private async ensureRoutable(app: AppRecord) {
    const dep = app.currentDeploymentId ? await this.apps.getDeployment(app.currentDeploymentId) : null;
    if (!dep?.containerName || dep.status !== 'live') return; // not running yet: the next deployment joins the network on its own
    const alias = appAlias(app.slug);
    if (app.sourceType === 'compose') {
      const svcs: StackService[] = await viaAgent(() => this.agent.stackStatus(dep.containerName!));
      const target = svcs.find((s) => s.service === app.routeService);
      if (target) await viaAgent(() => this.agent.attachNetwork(target.container, APPS_NETWORK, alias));
    } else await viaAgent(() => this.agent.attachNetwork(dep.containerName!, APPS_NETWORK, alias));
  }

  async assign(actor: string, id: string, appId: string | null) {
    const d = await this.get(id);
    if (appId === null) {
      const u = await this.repo.updateDomain(id, { appId: null });
      await this.nginx.apply(actor, `unassigned ${d.name}`);
      await this.audit.record({ actorId: actor, action: 'domain.unassigned', target: id, meta: { name: d.name } });
      return this.view(u);
    }
    if (d.status !== 'verified') throw new BadRequestException('Verify ownership of the domain before pointing it at an application');
    const app = await this.apps.getApp(appId); if (!app) throw new NotFoundException('Application not found');
    if (!app.port) throw new BadRequestException('Set the application\'s container port first (Application > Settings), so the proxy knows where to send traffic');
    if (app.sourceType === 'compose' && !app.routeService) throw new BadRequestException('Choose which compose service to expose (Application > Settings > Service to expose)');
    await this.ensureRoutable(app);
    const prev = d.appId;
    const u = await this.repo.updateDomain(id, { appId });
    try { await this.nginx.apply(actor, `assigned ${d.name} to ${app.name}`); }
    catch (e) { await this.repo.updateDomain(id, { appId: prev }); throw e; }
    await this.audit.record({ actorId: actor, action: 'domain.assigned', target: id, meta: { name: d.name, app: app.name } });
    return this.view(u);
  }

  async update(actor: string, id: string, b: { forceHttps?: boolean; options?: z.infer<typeof optionsSchema> }) {
    const d = await this.get(id);
    const patch: Partial<DomainRecord> = { ...(b.forceHttps !== undefined ? { forceHttps: b.forceHttps } : {}), ...(b.options ? { options: { ...d.options, ...b.options } } : {}) };
    const u = await this.repo.updateDomain(id, patch);
    try { await this.nginx.apply(actor, `settings for ${d.name}`); }
    catch (e) { await this.repo.updateDomain(id, { forceHttps: d.forceHttps, options: d.options }); throw e; }
    await this.audit.record({ actorId: actor, action: 'domain.updated', target: id, meta: { name: d.name, ...b } });
    return this.view(u);
  }

  // ---- custom nginx snippet: save as a draft, then approve explicitly ----
  async setSnippet(actor: string, id: string, snippet: string | null) {
    const d = await this.get(id);
    if (snippet !== null && snippet.trim()) { const err = checkSnippet(snippet); if (err) throw new BadRequestException(err); }
    const had = d.customApproved;
    const u = await this.repo.updateDomain(id, { customSnippet: snippet?.trim() ? snippet : null, customApproved: false });
    if (had) await this.nginx.apply(actor, `custom snippet removed for ${d.name}`); // editing withdraws approval, so the live config reverts until re-approved
    await this.audit.record({ actorId: actor, action: 'domain.snippet.saved', target: id, meta: { name: d.name, length: snippet?.length ?? 0 } });
    return this.view(u);
  }
  async snippet(id: string) { const d = await this.get(id); return { snippet: d.customSnippet ?? '', approved: d.customApproved }; }
  async approveSnippet(actor: string, id: string) {
    const d = await this.get(id);
    if (!d.customSnippet) throw new BadRequestException('There is no snippet to approve');
    const err = checkSnippet(d.customSnippet); if (err) throw new BadRequestException(err);
    await this.repo.updateDomain(id, { customApproved: true });
    try { await this.nginx.apply(actor, `custom snippet approved for ${d.name}`); }
    catch (e) { await this.repo.updateDomain(id, { customApproved: false }); throw e; } // nginx -t failed: not approved, previous config untouched
    await this.audit.record({ actorId: actor, action: 'domain.snippet.approved', target: id, meta: { name: d.name } });
    return this.view((await this.repo.getDomain(id))!);
  }

  async remove(actor: string, id: string) {
    const d = await this.get(id);
    const certs = (await this.repo.listCerts()).filter((c) => c.domain === d.name);
    await this.repo.deleteDomain(id);
    for (const c of certs) await this.repo.deleteCert(c.id);
    await this.nginx.apply(actor, `removed ${d.name}`);
    if (certs.length) await viaAgent(() => this.agent.deleteCert(d.name)).catch(() => undefined);
    await this.audit.record({ actorId: actor, action: 'domain.deleted', target: id, meta: { name: d.name } });
  }

  /** Is nginx answering for this host, and with what? Answers from inside the stack (no public DNS involved). */
  async health(id: string, probe: (host: string) => Promise<{ status: number; ms: number }>) {
    const d = await this.get(id);
    try { const r = await probe(d.name); return { reachable: true, status: r.status, ms: r.ms, ok: r.status < 500 }; }
    catch { return { reachable: false, status: 0, ms: 0, ok: false }; }
  }
}
