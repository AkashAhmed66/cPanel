import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AgentRejectedError, type AgentClient } from '@panel/shared';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import { AGENT, APP_REPO, DOMAIN_REPO } from '../infra/tokens';
import type { AppRepo } from '../apps/types';
import { renderSite, siteFileName, type SiteTarget } from './nginx.template';
import type { DomainRepo, NginxVersionRecord } from './types';

export const APPS_NETWORK = 'panel-apps';
export const appAlias = (slug: string) => `app-${slug}`;
/** The webmail container's alias on the shared apps network. */
export const WEBMAIL_ALIAS = 'mail-webmail';

@Injectable()
export class NginxService {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(@Inject(DOMAIN_REPO) private repo: DomainRepo, @Inject(APP_REPO) private apps: AppRepo, @Inject(AGENT) private agent: AgentClient, private audit: AuditService) {}

  /** Desired state: one file per verified domain that is assigned to a routable app. */
  async build(): Promise<Record<string, string>> {
    const files: Record<string, string> = {};
    const certs = new Map((await this.repo.listCerts()).map((c) => [c.id, c]));
    for (const d of await this.repo.listDomains()) {
      if (d.status !== 'verified') continue;
      let target: SiteTarget | null = null;
      if (d.options.redirectTo) target = { kind: 'redirect', url: d.options.redirectTo, code: d.options.redirectCode ?? 301 };
      else if (d.isPanel) target = { kind: 'panel' };
      else if (d.isWebmail) target = { kind: 'app', alias: WEBMAIL_ALIAS, port: 80 };
      else if (d.appId) {
        const app = await this.apps.getApp(d.appId);
        if (app?.port) target = { kind: 'app', alias: appAlias(app.slug), port: app.port }; // a port is required to know where to proxy
      }
      if (!target) continue;
      const cert = d.certificateId ? certs.get(d.certificateId) : undefined;
      files[siteFileName(d.name)] = renderSite({
        name: d.name, aliases: d.aliases, target, hasCert: !!cert && cert.status === 'active', forceHttps: d.forceHttps, options: d.options,
        customSnippet: d.customApproved ? d.customSnippet : null,
      });
    }
    return files;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Writes the desired config through the agent's test-then-reload pipeline. A rejected config is recorded and never goes live. */
  apply(actor: string | null, note: string): Promise<NginxVersionRecord | null> {
    return this.serial(async () => {
      const files = await this.build();
      return this.push(actor, files, note);
    });
  }

  private async push(actor: string | null, files: Record<string, string>, note: string): Promise<NginxVersionRecord | null> {
    const last = (await this.repo.listVersions()).find((v) => v.status === 'applied');
    try {
      await viaAgent(() => this.agent.applyNginx(files));
    } catch (e) {
      if (e instanceof AgentRejectedError) {
        await this.repo.createVersion({ files, status: 'failed', note, error: e.detail ?? e.message, actorId: actor });
        await this.audit.record({ actorId: actor, action: 'nginx.apply.failed', meta: { note, error: e.detail ?? e.message } });
        throw new BadRequestException(`nginx rejected the configuration; the previous configuration is still live. ${e.detail ?? e.message}`);
      }
      throw e;
    }
    const same = last && JSON.stringify(last.files) === JSON.stringify(files);
    const v = same ? null : await this.repo.createVersion({ files, status: 'applied', note, error: null, actorId: actor });
    if (v) await this.audit.record({ actorId: actor, action: 'nginx.applied', target: v.id, meta: { number: v.number, note } });
    return v;
  }

  /** Re-applies when an app that has domains changes (port, route, deletion). */
  async applyIfRouted(actor: string | null, appId: string, note: string) {
    if ((await this.repo.listDomains()).some((d) => d.appId === appId)) await this.apply(actor, note);
  }
  async detachApp(actor: string | null, appId: string) {
    const had = (await this.repo.listDomains()).some((d) => d.appId === appId);
    await this.repo.clearAppDomains(appId);
    if (had) await this.apply(actor, 'application deleted').catch(() => undefined);
  }

  async versions() { return (await this.repo.listVersions()).map(({ files, ...v }) => ({ ...v, fileCount: Object.keys(files).length })); }
  async version(id: string) { const v = await this.repo.getVersion(id); if (!v) throw new NotFoundException('Version not found'); return v; }

  /** Pushes an older version's files as-is. Later changes regenerate from current state, so this is a temporary revert. */
  rollback(actor: string, id: string) {
    return this.serial(async () => {
      const v = await this.version(id);
      const nv = await this.push(actor, v.files, `rollback to #${v.number}`);
      await this.audit.record({ actorId: actor, action: 'nginx.rollback', target: id, meta: { to: v.number } });
      return nv ?? v;
    });
  }

  async current() { return viaAgent(() => this.agent.nginxSites()); }
  async logs(kind: 'access' | 'error', domain: string | undefined, tail: number) { return viaAgent(() => this.agent.nginxLogs(kind, domain, tail)); }
}
