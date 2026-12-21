import { Inject, Injectable } from '@nestjs/common';
import type { AgentClient, ContainerSummary } from '@panel/shared';
import type { AppRepo } from '../apps/types';
import type { BackupRepo } from '../backups/types';
import type { DbRepo } from '../databases/types';
import type { DomainRepo } from '../domains/types';
import { AGENT, APP_REPO, BACKUP_REPO, DB_REPO, DOMAIN_REPO, MAIL_REPO, PROXY_PROBE } from '../infra/tokens';
import type { MailRepo } from '../mail/types';
import type { ContainerFact, Facts } from './rules';

type Probe = (host: string) => Promise<{ status: number; ms: number }>;
const DAY = 86_400_000;

/** What state a container is "in" for alerting: a finished one-shot job that exited cleanly is fine, not down. */
function observed(c: ContainerSummary): { state: string; unhealthy: boolean } {
  const done = c.state === 'exited' && /^Exited \(0\)/.test(c.status);
  return { state: done ? 'completed' : c.state, unhealthy: /\(unhealthy\)/.test(c.status) };
}

@Injectable()
export class FactsCollector {
  opts = { probeEveryMs: 120_000, probeMax: 40, probeConcurrency: 5 };
  private probes = new Map<string, { ok: boolean; detail: string; at: number }>();
  private probing: Promise<void> | null = null;

  constructor(
    @Inject(AGENT) private agent: AgentClient, @Inject(APP_REPO) private apps: AppRepo, @Inject(DB_REPO) private dbs: DbRepo, @Inject(MAIL_REPO) private mail: MailRepo,
    @Inject(DOMAIN_REPO) private domains: DomainRepo, @Inject(BACKUP_REPO) private backups: BackupRepo, @Inject(PROXY_PROBE) private probe: Probe,
  ) {}

  async collect(now = new Date()): Promise<Facts> {
    const facts: Facts = { now, agent: { ok: true }, host: null, containers: null, domains: null, certs: [], backups: null };
    let list: ContainerSummary[] | null = null;
    try {
      const [m, c] = await Promise.all([this.agent.metrics(), this.agent.containers()]);
      list = c;
      facts.host = { cpuPercent: m.cpuPercent, memPercent: m.mem.total ? (m.mem.used / m.mem.total) * 100 : 0, disks: m.disk.filter((d) => d.total > 0).map((d) => ({ mount: d.mount, usedPercent: (d.used / d.total) * 100 })) };
    } catch (e) { facts.agent = { ok: false, error: (e as Error).message }; }
    if (list) facts.containers = await this.expectedContainers(list);
    const [doms, certs, schedules, runs] = await Promise.all([this.domains.listDomains(), this.domains.listCerts(), this.backups.listSchedules(), this.backups.listRuns(100)]);
    facts.certs = certs.filter((c) => c.status === 'active').map((c) => ({ domain: c.domain, daysLeft: Math.floor((c.notAfter.getTime() - now.getTime()) / DAY) }));
    const success = runs.filter((r) => r.status === 'succeeded' && r.finishedAt).sort((a, b) => b.finishedAt!.getTime() - a.finishedAt!.getTime())[0];
    facts.backups = { configured: schedules.some((s) => s.enabled), lastSuccessAt: success?.finishedAt ?? null };
    facts.domains = await this.domainFacts(doms.filter((d) => d.status === 'verified' && (d.appId || d.isPanel)).map((d) => d.name), now.getTime());
    return facts;
  }

  /** Everything the panel believes should be running, with what Docker says about it. */
  private async expectedContainers(list: ContainerSummary[]): Promise<ContainerFact[]> {
    const out: ContainerFact[] = []; const byName = new Map(list.map((c) => [c.name, c]));
    const apps = (await this.apps.listApps()).filter((a) => a.status === 'running');
    for (const a of apps) {
      const own = list.filter((c) => c.labels?.['panel.app'] === a.id);
      if (!own.length) out.push({ name: a.slug, owner: `Application ${a.name}`, state: 'missing', unhealthy: false });
      for (const c of own) out.push({ name: c.name, owner: `Application ${a.name}`, ...observed(c) });
    }
    for (const d of (await this.dbs.list()).filter((x) => x.status === 'running')) {
      const c = byName.get(d.containerName); out.push({ name: d.containerName, owner: `Database ${d.name}`, ...(c ? observed(c) : { state: 'missing', unhealthy: false }) });
    }
    const mail = await this.mail.getServer();
    if (mail?.status === 'running') { const c = byName.get(mail.containerName); out.push({ name: mail.containerName, owner: 'The mail server', ...(c ? observed(c) : { state: 'missing', unhealthy: false }) }); }
    return out;
  }

  /** Websites are requested at most every two minutes each (not on every evaluation), a few at a time; the last answer is what rules see. */
  private async domainFacts(names: string[], now: number): Promise<{ name: string; ok: boolean; detail: string }[]> {
    for (const k of [...this.probes.keys()]) if (!names.includes(k)) this.probes.delete(k);
    const stale = names.filter((n) => !this.probes.has(n) || now - this.probes.get(n)!.at >= this.opts.probeEveryMs).slice(0, this.opts.probeMax);
    if (stale.length && !this.probing) {
      this.probing = (async () => {
        const queue = [...stale];
        await Promise.all(Array.from({ length: this.opts.probeConcurrency }, async () => {
          for (let n = queue.shift(); n; n = queue.shift()) {
            try { const r = await this.probe(n); this.probes.set(n, { ok: r.status < 500, detail: `HTTP ${r.status}`, at: now }); }
            catch (e) { this.probes.set(n, { ok: false, detail: ((e as Error).name === 'TimeoutError' ? 'timed out' : (e as Error).message).slice(0, 120), at: now }); }
          }
        }));
      })().finally(() => { this.probing = null; });
      await this.probing; // the first evaluation waits so a site that is down is noticed straight away
    }
    return names.flatMap((n) => { const p = this.probes.get(n); return p ? [{ name: n, ok: p.ok, detail: p.detail }] : []; });
  }
}
