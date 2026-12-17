import { randomInt } from 'node:crypto';
import { BadRequestException, ConflictException, HttpException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { AgentClient, RunSpec } from '@panel/shared';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { viaAgent } from '../common/agent-errors';
import type { Env } from '../config/env';
import { DnsService, PUBLIC_RESOLVERS, normalizeData, type DnsQuery } from '../dns/dns.service';
import { unquoteTxt } from '../dns/dns.validation';
import { NginxService, WEBMAIL_ALIAS } from '../domains/nginx.service';
import type { DomainRepo } from '../domains/types';
import { AGENT, DNS_QUERY, DOMAIN_REPO, ENV, MAIL_PROBES, MAIL_PROVIDER, MAIL_REPO, SECRETS } from '../infra/tokens';
import type { SecretService } from '../secrets/secret.service';
import type { DnsRecordSpec, MailProvider, ProviderFactory } from './provider';
import type { MailProbes } from './probes';
import { MailProviderError } from './stalwart.provider';
import type { MailDomainRecord, MailRepo, MailServerRecord } from './types';

export const MAIL_NETWORK = 'panel-mail';
export const MAIL_CONTAINER = 'mail-server';
export const WEBMAIL_CONTAINER = 'mail-webmail';
export const WEBMAIL_VOLUME = 'panel-webmail-db';
/** Ports the mail server publishes on the host. */
export const MAIL_PORTS: { port: number; name: string }[] = [{ port: 25, name: 'SMTP' }, { port: 465, name: 'SMTPS (submission)' }, { port: 993, name: 'IMAPS' }, { port: 995, name: 'POP3S' }];

export const DELIVERABILITY_DISCLAIMER = 'These checks show whether your server is set up correctly. They cannot guarantee that mail reaches an inbox: big providers (Gmail, Microsoft, Yahoo) also judge the sending address\'s reputation, its history and message content, and a new server address often starts with a poor reputation. Expect to warm it up slowly, and use a dedicated sending service if delivery is business-critical.';

const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const LOCAL_RE = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;
const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,63}$/;
const PASSWORD_RE = /^[\x21-\x7e]{12,128}$/;
const PASSWORD_MSG = 'Password must be 12-128 printable characters without spaces';

export const installSchema = z.object({ hostname: z.string().trim().toLowerCase().regex(HOST_RE, 'Enter the mail server\'s host name, for example mail.example.com') });
export const domainSchema = z.object({ name: z.string().trim().toLowerCase().regex(HOST_RE, 'Enter a domain name such as example.com') });
export const mailboxSchema = z.object({
  localPart: z.string().trim().toLowerCase().regex(LOCAL_RE, 'Use letters, digits and . _ + - in the address (no leading or trailing punctuation)'),
  domain: z.string().trim().toLowerCase(),
  password: z.string().regex(PASSWORD_RE, PASSWORD_MSG).optional(),
  quotaMb: z.number().int().min(1).max(1_000_000).nullable().optional(),
});
export const mailboxUpdateSchema = z.object({
  password: z.string().regex(PASSWORD_RE, PASSWORD_MSG).optional(),
  quotaMb: z.number().int().min(1).max(1_000_000).nullable().optional(), suspended: z.boolean().optional(),
}).strict();
export const aliasSchema = z.object({ localPart: z.string().trim().toLowerCase().regex(LOCAL_RE), domain: z.string().trim().toLowerCase() });
export const recipientsSchema = z.array(z.string().trim().regex(EMAIL_RE, 'Each recipient must be an email address')).min(1).max(500);
export const listSchema = z.object({ localPart: z.string().trim().toLowerCase().regex(LOCAL_RE), domain: z.string().trim().toLowerCase(), recipients: recipientsSchema });

/** 20 characters, no look-alikes, with upper, lower, digit and a symbol. */
export function genMailPassword(len = 20): string {
  const U = 'ABCDEFGHJKLMNPQRSTUVWXYZ', L = 'abcdefghijkmnopqrstuvwxyz', D = '23456789', S = '-_.!#', all = U + L + D;
  const c = Array.from({ length: len }, () => all[randomInt(all.length)]);
  const slots = new Set<number>(); while (slots.size < 4) slots.add(randomInt(len));
  const [a, b, d, e] = [...slots]; c[a] = U[randomInt(U.length)]; c[b] = L[randomInt(L.length)]; c[d] = D[randomInt(D.length)]; c[e] = S[randomInt(S.length)];
  return c.join('');
}

export interface MailOptions { attempts: number; intervalMs: number }
export type Check = { id: string; label: string; status: 'pass' | 'warn' | 'fail' | 'info'; detail: string; fix?: string };
const AUTH = 'This server (PowerDNS)';

@Injectable()
export class MailService {
  private log = new Logger('Mail');
  /** Readiness wait: how often and how many times to ask. Tests shorten this. */
  opts: MailOptions = { attempts: 90, intervalMs: 2000 };
  private inflight = new Set<Promise<void>>();

  constructor(
    @Inject(MAIL_REPO) private repo: MailRepo, @Inject(MAIL_PROVIDER) private factory: ProviderFactory, @Inject(MAIL_PROBES) private probes: MailProbes,
    @Inject(AGENT) private agent: AgentClient, @Inject(SECRETS) private secrets: SecretService, @Inject(ENV) private env: Env, @Inject(DNS_QUERY) private query: DnsQuery,
    @Inject(DOMAIN_REPO) private domains: DomainRepo, private dns: DnsService, private nginx: NginxService, private audit: AuditService,
  ) {}

  async whenIdle() { while (this.inflight.size) await Promise.allSettled([...this.inflight]); }
  private launch(fn: () => Promise<void>) { const p = fn().catch((e) => this.log.error((e as Error).message)).finally(() => this.inflight.delete(p)); this.inflight.add(p); }
  private async note(line: string) { await this.repo.appendLog(line.endsWith('\n') ? line : line + '\n').catch(() => undefined); }

  // ---------------- server ----------------

  private hostPort(p: number) { return p + this.env.MAIL_PORT_OFFSET; }
  private ports() { return MAIL_PORTS.map((p) => ({ ...p, hostPort: this.hostPort(p.port) })); }
  private imageRef(s: MailServerRecord) { return `${this.env.MAIL_IMAGE.split(':')[0]}:${s.version}`; }

  /** What the host must provide before mail can work. These are warnings: the panel cannot fix them. */
  async preflight() {
    const e25 = await this.probes.egress25().catch((e) => ({ ok: false, error: (e as Error).message }));
    const ip = this.env.PANEL_PUBLIC_IP ?? null;
    const ptr = ip ? await this.probes.ptr(ip).catch(() => [] as string[]) : [];
    const listed = ip ? await this.probes.dnsbl(ip).catch(() => [] as string[]) : [];
    const off = this.env.MAIL_PORT_OFFSET;
    const checks: Check[] = [
      { id: 'public-ip', label: 'Public IP address', status: ip ? 'pass' : 'warn', detail: ip ?? 'PANEL_PUBLIC_IP is not set, so DNS records that need the server address cannot be generated automatically.' },
      { id: 'egress-25', label: 'Outbound port 25', status: e25.ok ? 'pass' : 'fail', detail: e25.ok ? 'This machine can reach other mail servers on port 25.' : `Outbound port 25 appears blocked (${e25.error ?? 'no response'}). Most cloud providers block it by default; you cannot send mail to other servers until it is opened.` },
      { id: 'ports', label: 'Mail ports', status: off ? 'warn' : 'info', detail: off ? `Ports are shifted by ${off} (SMTP is on ${this.hostPort(25)}). Other servers can only deliver to port 25, so this is for testing only.` : 'Ports 25, 465, 993 and 995 must not be used by another program (for example a system Postfix).' },
      { id: 'ptr', label: 'Reverse DNS (PTR)', status: !ip ? 'info' : ptr.length ? 'pass' : 'warn', detail: !ip ? 'Needs the public IP.' : ptr.length ? `${ip} → ${ptr.join(', ')}` : `${ip} has no reverse DNS. Ask your hosting provider to set it to your mail host name; many providers reject mail without it.` },
      { id: 'blocklists', label: 'Block lists', status: !ip ? 'info' : listed.length ? 'fail' : 'pass', detail: !ip ? 'Needs the public IP.' : listed.length ? `${ip} is listed on ${listed.join(', ')}.` : `${ip} is not listed on the common block lists.` },
    ];
    return { publicIp: ip, portOffset: off, ports: this.ports(), checks };
  }

  private async serverOrThrow(): Promise<MailServerRecord> { const s = await this.repo.getServer(); if (!s) throw new NotFoundException('The mail server is not installed yet'); return s; }
  private async liveState(s: MailServerRecord) { if (s.status === 'installing' || s.status === 'failed') return null; try { const c = await this.agent.container(s.containerName); return { state: c.state, health: c.health ?? null }; } catch { return null; } }

  async status() {
    const s = await this.repo.getServer();
    if (!s) return { installed: false as const, ports: this.ports(), publicIp: this.env.PANEL_PUBLIC_IP ?? null };
    const live = await this.liveState(s);
    return {
      installed: true as const, status: s.status, version: s.version, hostname: s.hostname, state: live?.state ?? null, health: live?.health ?? null, lastError: s.lastError,
      webmail: { enabled: s.webmailEnabled, domains: (await this.domains.listDomains()).filter((d) => d.isWebmail).map((d) => ({ id: d.id, name: d.name })) },
      ports: this.ports(), publicIp: this.env.PANEL_PUBLIC_IP ?? null, createdAt: s.createdAt,
    };
  }
  async installLog(offset = 0) { const s = await this.repo.getServer(); return { log: (s?.log ?? '').slice(offset), logLength: s?.log.length ?? 0 }; }

  private serverSpec(s: MailServerRecord, recoverySecret: string | null): RunSpec {
    return {
      name: s.containerName, image: this.imageRef(s),
      env: recoverySecret ? { STALWART_RECOVERY_ADMIN: `admin:${recoverySecret}` } : {},
      ports: MAIL_PORTS.map((p) => ({ container: p.port, host: this.hostPort(p.port), bind: '0.0.0.0' })),
      volumes: [{ name: s.volumeEtc, target: '/etc/stalwart' }, { name: s.volumeData, target: '/var/lib/stalwart' }],
      restart: 'unless-stopped', memoryMb: 1024, labels: { 'panel.service': 'mail' }, network: MAIL_NETWORK, aliases: [MAIL_CONTAINER],
    };
  }

  async install(actor: string, b: z.infer<typeof installSchema>) {
    if (await this.repo.getServer()) throw new ConflictException('The mail server is already installed');
    const version = this.env.MAIL_IMAGE.includes(':') ? this.env.MAIL_IMAGE.split(':')[1] : 'latest';
    const s = await this.repo.createServer({ version, hostname: b.hostname, containerName: MAIL_CONTAINER, volumeEtc: 'panel-mail-etc', volumeData: 'panel-mail-data', bootstrapSecretEnc: this.secrets.encrypt(genMailPassword(24)) });
    await this.audit.record({ actorId: actor, action: 'mail.install', target: 'mail', meta: { hostname: b.hostname, version } });
    this.launch(() => this.provision(s, actor));
    return this.status();
  }

  private async waitReady(p: MailProvider, what: string): Promise<void> {
    let last = '';
    for (let i = 0; i < this.opts.attempts; i++) {
      try { await p.ping(); return; } catch (e) { last = (e as Error).message; }
      await new Promise((r) => setTimeout(r, this.opts.intervalMs));
    }
    throw new Error(`The mail server did not become ready (${what}: ${last})`);
  }

  private async provision(s: MailServerRecord, actor: string) {
    try {
      await this.note(`Pulling ${this.imageRef(s)}`);
      const pulled = await this.agent.pullImage(this.imageRef(s), (l) => void this.note(l));
      if (!pulled.ok) throw new Error(pulled.error ?? 'Could not pull the image');
      const recovery = this.secrets.decrypt(s.bootstrapSecretEnc);
      await this.note('Starting the mail server');
      await this.agent.runContainer(this.serverSpec(s, recovery));
      const url = this.env.MAIL_SERVER_URL;
      const boot = this.factory(url, 'admin', recovery);
      await this.note('Waiting for the management API');
      await this.waitReady(boot, 'first start');
      const defaultDomain = s.hostname.split('.').slice(1).join('.') || s.hostname;
      await this.note(`Configuring the server as ${s.hostname}`);
      const admin = await boot.bootstrap({ hostname: s.hostname, defaultDomain });
      await this.repo.updateServer({ adminUser: admin.username, adminSecretEnc: this.secrets.encrypt(admin.secret) });
      // the temporary recovery credential is not kept: recreate the container (same volumes) without it
      await this.note('Restarting with the permanent configuration');
      await this.agent.removeContainer(s.containerName);
      await this.agent.runContainer(this.serverSpec(s, null));
      const adminApi = this.factory(url, admin.username, admin.secret);
      await this.waitReady(adminApi, 'after setup');
      // A fresh server logs to a file inside its container. Send the log to the container output so the panel can show it. This can only be
      // done as the new administrator (the recovery credential is locked out once setup completes) and applies on the next start.
      try {
        await adminApi.enableConsoleLogs();
        await this.note('Restarting to apply log settings');
        await this.agent.containerAction(s.containerName, 'restart');
        await this.waitReady(adminApi, 'after log settings');
      } catch (e) { await this.note(`Could not enable log output: ${(e as Error).message}`); }
      await this.repo.updateServer({ status: 'running', lastError: null });
      await this.note('Ready');
      await this.audit.record({ actorId: actor, action: 'mail.provisioned', target: 'mail' });
    } catch (e) {
      const msg = (e as Error).message || 'Installation failed';
      await this.note(`ERROR: ${msg}`);
      const logs = await this.agent.logs(s.containerName, 30).catch(() => '');
      if (logs) await this.note(`--- last output ---\n${logs}`);
      await this.agent.removeContainer(s.containerName).catch(() => undefined);
      await this.agent.removeVolume(s.volumeEtc).catch(() => undefined);
      await this.agent.removeVolume(s.volumeData).catch(() => undefined);
      await this.repo.updateServer({ status: 'failed', lastError: msg });
      await this.audit.record({ actorId: actor, action: 'mail.provision.failed', target: 'mail', meta: { error: msg } });
    }
  }

  /** A failed installation can be discarded so it can be retried. */
  async resetFailed(actor: string) {
    const s = await this.serverOrThrow();
    if (s.status !== 'failed') throw new ConflictException('Only a failed installation can be reset');
    // leftovers of the failed attempt would make the next one start from stale data instead of a clean first run
    await this.agent.removeContainer(s.containerName).catch(() => undefined);
    await this.agent.removeVolume(s.volumeEtc).catch(() => undefined); await this.agent.removeVolume(s.volumeData).catch(() => undefined);
    await this.repo.deleteServer();
    await this.audit.record({ actorId: actor, action: 'mail.reset', target: 'mail' });
  }

  async lifecycle(actor: string, action: 'start' | 'stop' | 'restart') {
    const s = await this.serverOrThrow();
    if (!['running', 'stopped'].includes(s.status)) throw new ConflictException(`The mail server is ${s.status}`);
    await viaAgent(() => this.agent.containerAction(s.containerName, action));
    await this.repo.updateServer({ status: action === 'stop' ? 'stopped' : 'running' });
    await this.audit.record({ actorId: actor, action: `mail.${action}`, target: 'mail' });
    return this.status();
  }

  async serverLogs(tail: number) { const s = await this.serverOrThrow(); return viaAgent(() => this.agent.logs(s.containerName, tail)); }

  /** Removes the server. Mail data is only deleted when asked for explicitly. */
  async uninstall(actor: string, deleteData: boolean) {
    const s = await this.serverOrThrow();
    if (s.status === 'installing') throw new ConflictException('The mail server is still installing');
    if ((await this.repo.listDomains()).length && !deleteData) throw new ConflictException('Mail domains exist. Remove them first, or uninstall with deleteData=true to discard all mail.');
    await this.disableWebmail(actor).catch(() => undefined);
    await this.agent.removeContainer(s.containerName).catch(() => undefined);
    if (deleteData) {
      await this.agent.removeVolume(s.volumeEtc).catch(() => undefined); await this.agent.removeVolume(s.volumeData).catch(() => undefined);
      await this.agent.removeVolume(WEBMAIL_VOLUME).catch(() => undefined); // webmail's own preferences and address books (turning webmail off keeps them)
      for (const d of await this.repo.listDomains()) await this.repo.deleteDomain(d.name);
    }
    await this.repo.deleteServer();
    await this.audit.record({ actorId: actor, action: 'mail.uninstall', target: 'mail', meta: { deleteData } });
  }

  private async provider(): Promise<MailProvider> {
    const s = await this.serverOrThrow();
    if (s.status !== 'running' || !s.adminUser || !s.adminSecretEnc) throw new ConflictException(s.status === 'installing' ? 'The mail server is still installing' : `The mail server is ${s.status}`);
    return this.factory(this.env.MAIL_SERVER_URL, s.adminUser, this.secrets.decrypt(s.adminSecretEnc));
  }
  /** Maps provider failures to HTTP errors the UI can show. */
  private async via<T>(fn: (p: MailProvider) => Promise<T>): Promise<T> {
    const p = await this.provider();
    try { return await fn(p); }
    catch (e) {
      if (e instanceof MailProviderError) {
        if (e.kind === 'unavailable') throw new HttpException(e.message, 503);
        if (/retry later|being delivered/i.test(e.message)) throw new ConflictException(e.message); // transient: the server is busy with that message
        throw new BadRequestException(e.message);
      }
      throw e;
    }
  }

  // ---------------- domains ----------------

  private async mailDomain(name: string): Promise<MailDomainRecord> { const d = await this.repo.getDomain(name.toLowerCase()); if (!d) throw new NotFoundException(`${name} is not a mail domain`); return d; }

  async listDomains() {
    const hostname = (await this.repo.getServer())?.hostname ?? null;
    return Promise.all((await this.repo.listDomains()).map(async (d) => ({ name: d.name, dnsPublished: d.dnsPublished, hostedZone: await this.dns.hostedZoneFor(d.name), createdAt: d.createdAt, mailHost: hostname })));
  }

  async addDomain(actor: string, b: z.infer<typeof domainSchema>) {
    if (await this.repo.getDomain(b.name)) throw new ConflictException('This domain is already set up for mail');
    const created = await this.via((p) => p.addDomain(b.name));
    await this.repo.createDomain({ name: b.name, providerId: created.id });
    await this.audit.record({ actorId: actor, action: 'mail.domain.added', target: b.name });
    return this.records(b.name);
  }

  async removeDomain(actor: string, name: string, removeDns: boolean) {
    const d = await this.mailDomain(name);
    const admin = (await this.repo.getServer())?.adminUser?.toLowerCase() ?? '';
    if (admin.endsWith('@' + d.name)) throw new ConflictException(`${d.name} hosts the mail server's own administrator account, so it cannot be removed. Uninstall the mail server instead.`);
    const boxes = await this.mailboxes(d.providerId);
    if (boxes.length) throw new ConflictException(`Delete its ${boxes.length} mailbox${boxes.length > 1 ? 'es' : ''} first`);
    if (removeDns) await this.unpublishDns(actor, d.name).catch(() => undefined); // needs the server's keys, so it goes first
    await this.via(async (p) => { for (const l of await p.listLists(d.providerId)) await p.deleteList(l.id); await p.removeDomain(d.providerId); });
    await this.repo.deleteDomain(d.name);
    await this.audit.record({ actorId: actor, action: 'mail.domain.removed', target: d.name });
  }

  /** The records the domain needs, from the server's current keys plus the host address record. */
  private async specs(d: MailDomainRecord): Promise<DnsRecordSpec[]> {
    const s = await this.serverOrThrow();
    const out = await this.via((p) => p.dnsRecords(d.providerId, d.name, s.hostname));
    const ip = this.env.PANEL_PUBLIC_IP;
    if (ip && (s.hostname === d.name || s.hostname.endsWith('.' + d.name))) out.push({ name: s.hostname, type: ip.includes(':') ? 'AAAA' : 'A', ttl: 3600, content: ip, purpose: 'host' });
    return out;
  }

  /** Records with live status: queried from this server's DNS (when hosted here) and from public resolvers. */
  async records(name: string) {
    const d = await this.mailDomain(name);
    const specs = await this.specs(d);
    const zone = await this.dns.hostedZoneFor(d.name);
    const servers = [...(zone ? [{ label: AUTH, host: 'authoritative' }] : []), ...PUBLIC_RESOLVERS];
    const records = await Promise.all(specs.map(async (r) => {
      const shown = r.type === 'TXT' ? unquoteTxt(r.content) || r.content : r.content;
      const want = normalizeData(r.type, r.content);
      const results = await Promise.all(servers.map(async (srv) => {
        try { const ans = (await this.query(srv.host, r.name, r.type)).map((a) => normalizeData(r.type, a)); return { server: srv.label, status: !ans.length ? 'missing' : ans.includes(want) ? 'match' : 'differs', answers: ans }; }
        catch (e) { return { server: srv.label, status: 'error', answers: [] as string[], error: (e as Error).message }; }
      }));
      return { ...r, display: shown, results, ok: results.every((x) => x.status === 'match') };
    }));
    return { domain: d.name, hostedZone: zone, mode: zone ? ('managed' as const) : ('external' as const), dnsPublished: d.dnsPublished, records };
  }

  /** Marker identifying which existing TXT value a new one replaces (there must be exactly one SPF / DMARC / DKIM per name). */
  private static txtKind(c: string): string | null { const t = (unquoteTxt(c) || c).toLowerCase(); return t.startsWith('v=spf1') ? 'spf' : t.startsWith('v=dmarc1') ? 'dmarc' : t.startsWith('v=dkim1') ? 'dkim' : null; }

  /** Adds the records to the zone hosted here, MERGING with what is already there so web records, other MX hosts and other TXT values survive. */
  async publishDns(actor: string, name: string) {
    const d = await this.mailDomain(name);
    const zone = await this.dns.hostedZoneFor(d.name);
    if (!zone) throw new BadRequestException(`DNS for ${d.name} is not hosted on this server. Add the records shown on the page at your DNS provider.`);
    const specs = await this.specs(d);
    const existing = (await this.dns.zoneView(zone)).rrsets;
    const groups = new Map<string, DnsRecordSpec[]>();
    for (const r of specs) { const k = `${r.name}|${r.type}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
    let changed = 0;
    for (const rs of groups.values()) {
      const { name: n, type, ttl } = rs[0];
      const cur = existing.find((x) => x.name === n && x.type === type)?.records.filter((r) => !r.disabled).map((r) => r.content) ?? [];
      const norm = (c: string) => normalizeData(type, c);
      let keep = cur.filter((c) => !rs.some((r) => norm(r.content) === norm(c))); // never duplicate a value (MX, SRV, ... are multi-valued)
      if (type === 'TXT') { const kinds = new Set(rs.map((r) => MailService.txtKind(r.content)).filter(Boolean)); keep = keep.filter((c) => { const k = MailService.txtKind(c); return !(k && kinds.has(k)); }); }
      else if (type === 'A' || type === 'AAAA' || type === 'CNAME') keep = []; // a host has one address / one alias target
      const next = [...keep, ...rs.map((r) => r.content)];
      if (next.length === cur.length && next.every((c) => cur.some((x) => norm(x) === norm(c)))) continue; // already exactly as wanted
      await this.dns.putRRSet(actor, zone, { name: n, type, ttl, records: next.map((content) => ({ content })) });
      changed++;
    }
    await this.repo.updateDomain(d.name, { dnsPublished: true });
    await this.audit.record({ actorId: actor, action: 'mail.dns.published', target: d.name, meta: { zone, changed } });
    return { changed, ...(await this.records(d.name)) };
  }

  /** Removes only this domain's SPF/DKIM/DMARC values, leaving anything else in those rrsets alone. */
  private async unpublishDns(actor: string, name: string) {
    const zone = await this.dns.hostedZoneFor(name); if (!zone) return;
    const d = await this.mailDomain(name);
    const mine = (await this.specs(d)).filter((r) => ['dkim', 'dmarc', 'spf'].includes(r.purpose));
    const existing = (await this.dns.zoneView(zone)).rrsets;
    for (const r of mine) {
      const cur = existing.find((x) => x.name === r.name && x.type === r.type);
      if (!cur) continue;
      const left = cur.records.filter((c) => MailService.txtKind(c.content) !== MailService.txtKind(r.content)).map((c) => c.content);
      if (left.length) await this.dns.putRRSet(actor, zone, { name: r.name, type: 'TXT', ttl: r.ttl, records: left.map((content) => ({ content })) });
      else await this.dns.deleteRRSet(actor, zone, r.name, 'TXT');
    }
  }

  // ---------------- mailboxes ----------------

  private async emailOf(localPart: string, domain: string) { const d = await this.mailDomain(domain); return { d, email: `${localPart}@${d.name}` }; }
  private view(m: { id: string; email: string; quotaBytes: number | null; usedBytes: number; suspended: boolean; aliases: string[] }) {
    return { id: m.id, email: m.email, quotaMb: m.quotaBytes === null ? null : Math.round(m.quotaBytes / 1048576), usedBytes: m.usedBytes, suspended: m.suspended, aliases: m.aliases };
  }

  /** Mailboxes of the panel's domains. The server's own administrator account is never offered: changing it would cut the panel off. */
  private async mailboxes(providerDomainId?: string) {
    const admin = (await this.repo.getServer())?.adminUser?.toLowerCase();
    return (await this.via((p) => p.listMailboxes(providerDomainId))).filter((m) => m.email.toLowerCase() !== admin);
  }
  async listMailboxes(domain?: string) {
    const d = domain ? await this.mailDomain(domain) : null;
    const rows = await this.mailboxes(d?.providerId);
    const known = new Set((await this.repo.listDomains()).map((x) => x.providerId));
    return rows.filter((m) => known.has(m.domainId)).map((m) => this.view(m)).sort((a, b) => a.email.localeCompare(b.email));
  }
  private async findMailbox(email: string) {
    const m = (await this.mailboxes()).find((x) => x.email === email.toLowerCase());
    if (!m) throw new NotFoundException('Mailbox not found');
    return m;
  }

  async createMailbox(actor: string, b: z.infer<typeof mailboxSchema>) {
    const { d, email } = await this.emailOf(b.localPart, b.domain);
    if ((await this.via((p) => p.listMailboxes(d.providerId))).some((m) => m.email === email)) throw new ConflictException(`${email} already exists`); // includes the admin account on purpose
    const password = b.password ?? genMailPassword();
    const m = await this.via((p) => p.createMailbox({ name: b.localPart, domainId: d.providerId, password, quotaBytes: b.quotaMb ? b.quotaMb * 1048576 : null }));
    await this.audit.record({ actorId: actor, action: 'mail.mailbox.created', target: email, meta: { quotaMb: b.quotaMb ?? null } });
    return { ...this.view(m), ...(b.password ? {} : { generatedPassword: password }) };
  }
  async updateMailbox(actor: string, email: string, b: z.infer<typeof mailboxUpdateSchema>) {
    const m = await this.findMailbox(email);
    await this.via(async (p) => {
      if (b.password) await p.setPassword(m.id, b.password);
      if (b.quotaMb !== undefined) await p.setQuota(m.id, b.quotaMb === null ? null : b.quotaMb * 1048576);
      if (b.suspended !== undefined) await p.setSuspended(m.id, b.suspended);
    });
    await this.audit.record({ actorId: actor, action: 'mail.mailbox.updated', target: m.email, meta: { password: b.password ? 'changed' : undefined, quotaMb: b.quotaMb, suspended: b.suspended } });
    return this.view(await this.findMailbox(email));
  }
  async resetPassword(actor: string, email: string) {
    const m = await this.findMailbox(email); const password = genMailPassword();
    await this.via((p) => p.setPassword(m.id, password));
    await this.audit.record({ actorId: actor, action: 'mail.mailbox.password_reset', target: m.email });
    return { email: m.email, generatedPassword: password };
  }
  async deleteMailbox(actor: string, email: string) {
    const m = await this.findMailbox(email);
    await this.via((p) => p.deleteMailbox(m.id));
    await this.audit.record({ actorId: actor, action: 'mail.mailbox.deleted', target: m.email });
  }

  // ---------------- aliases, forwarders, catch-all, lists ----------------

  async addAlias(actor: string, email: string, b: z.infer<typeof aliasSchema>) {
    const m = await this.findMailbox(email); const { d, email: alias } = await this.emailOf(b.localPart, b.domain);
    const clash = (await this.via((p) => p.listMailboxes())).find((x) => x.email === alias || x.aliases.includes(alias)) ?? (await this.via((p) => p.listLists())).find((l) => l.email === alias);
    if (clash) throw new ConflictException(`${alias} is already in use`);
    await this.via((p) => p.addAlias(m.id, b.localPart, d.providerId));
    await this.audit.record({ actorId: actor, action: 'mail.alias.added', target: m.email, meta: { alias } });
    return this.view(await this.findMailbox(email));
  }
  async removeAlias(actor: string, email: string, alias: string) {
    const m = await this.findMailbox(email); const [local, domain] = alias.toLowerCase().split('@');
    if (!local || !domain || !m.aliases.includes(alias.toLowerCase())) throw new NotFoundException('Alias not found');
    const d = await this.mailDomain(domain);
    await this.via((p) => p.removeAlias(m.id, local, d.providerId));
    await this.audit.record({ actorId: actor, action: 'mail.alias.removed', target: m.email, meta: { alias } });
  }

  async getCatchAll(domain: string) { const d = await this.mailDomain(domain); return { domain: d.name, address: await this.via((p) => p.getCatchAll(d.providerId)) }; }
  async setCatchAll(actor: string, domain: string, address: string | null) {
    const d = await this.mailDomain(domain);
    if (address) {
      if (!EMAIL_RE.test(address)) throw new BadRequestException('Enter an email address');
      const target = address.toLowerCase();
      const exists = (await this.via((p) => p.listMailboxes(d.providerId))).some((m) => m.email === target || m.aliases.includes(target)) || (await this.via((p) => p.listLists(d.providerId))).some((l) => l.email === target);
      if (!exists) throw new BadRequestException(`${address} is not a mailbox, alias or list in ${d.name}`);
    }
    await this.via((p) => p.setCatchAll(d.providerId, address ? address.toLowerCase() : null));
    await this.audit.record({ actorId: actor, action: 'mail.catchall.set', target: d.name, meta: { address } });
    return this.getCatchAll(d.name);
  }

  /** Lists double as forwarders: one address delivering to any number of local or external recipients. */
  async listLists(domain?: string) {
    const d = domain ? await this.mailDomain(domain) : null; const known = new Set((await this.repo.listDomains()).map((x) => x.providerId));
    return (await this.via((p) => p.listLists(d?.providerId))).filter((l) => known.has(l.domainId)).map((l) => ({ id: l.id, email: l.email, recipients: l.recipients }));
  }
  async createList(actor: string, b: z.infer<typeof listSchema>) {
    const { d, email } = await this.emailOf(b.localPart, b.domain);
    const taken = (await this.via((p) => p.listMailboxes(d.providerId))).some((m) => m.email === email || m.aliases.includes(email)) || (await this.via((p) => p.listLists(d.providerId))).some((l) => l.email === email);
    if (taken) throw new ConflictException(`${email} is already in use`);
    const l = await this.via((p) => p.createList({ name: b.localPart, domainId: d.providerId, recipients: [...new Set(b.recipients.map((r) => r.toLowerCase()))] }));
    await this.audit.record({ actorId: actor, action: 'mail.list.created', target: email, meta: { recipients: l.recipients.length } });
    return { id: l.id, email: l.email, recipients: l.recipients };
  }
  async updateList(actor: string, email: string, recipients: string[]) {
    const l = (await this.listLists()).find((x) => x.email === email.toLowerCase()); if (!l) throw new NotFoundException('List not found');
    const r = [...new Set(recipients.map((x) => x.toLowerCase()))];
    await this.via((p) => p.setListRecipients(l.id, r));
    await this.audit.record({ actorId: actor, action: 'mail.list.updated', target: l.email, meta: { recipients: r.length } });
    return { ...l, recipients: r };
  }
  async deleteList(actor: string, email: string) {
    const l = (await this.listLists()).find((x) => x.email === email.toLowerCase()); if (!l) throw new NotFoundException('List not found');
    await this.via((p) => p.deleteList(l.id));
    await this.audit.record({ actorId: actor, action: 'mail.list.deleted', target: l.email });
  }

  // ---------------- queue ----------------

  queue() { return this.via((p) => p.listQueue()); }
  async retryQueued(actor: string, id: string) { await this.via((p) => p.retryQueued(id)); await this.audit.record({ actorId: actor, action: 'mail.queue.retry', target: id }); }
  async deleteQueued(actor: string, id: string) { await this.via((p) => p.deleteQueued(id)); await this.audit.record({ actorId: actor, action: 'mail.queue.deleted', target: id }); }

  // ---------------- deliverability ----------------

  async deliverability(name: string) {
    const d = await this.mailDomain(name); const s = await this.serverOrThrow();
    const rec = await this.records(d.name);
    const checks: Check[] = [];
    const rr = (id: string, label: string, purpose: string, fix: string) => {
      const rs = rec.records.filter((r) => r.purpose === purpose);
      if (!rs.length) checks.push({ id, label, status: 'fail', detail: 'The mail server has no record for this.', fix });
      else if (rs.every((r) => r.results.some((x) => x.server !== AUTH && x.status === 'match') || (!rec.hostedZone && r.ok))) checks.push({ id, label, status: 'pass', detail: 'Published and visible from the public resolvers.' });
      else if (rs.every((r) => r.results.some((x) => x.status === 'match'))) checks.push({ id, label, status: 'warn', detail: 'Published on this server, but not visible from the public resolvers yet (DNS can take time to propagate, or the domain is not delegated to this server).', fix });
      else checks.push({ id, label, status: 'fail', detail: 'Not found in DNS.', fix });
    };
    rr('mx', 'MX record', 'mx', `Add an MX record for ${d.name} pointing to ${s.hostname}.`);
    rr('spf', 'SPF record', 'spf', 'Publish the SPF TXT record shown on the DNS records tab.');
    rr('dkim', 'DKIM signature', 'dkim', 'Publish the DKIM TXT record(s); receivers use them to verify your signature.');
    rr('dmarc', 'DMARC record', 'dmarc', 'Publish the DMARC TXT record.');
    const ip = this.env.PANEL_PUBLIC_IP ?? null;
    try {
      const a = [...(await this.query(PUBLIC_RESOLVERS[0].host, s.hostname, 'A')), ...(await this.query(PUBLIC_RESOLVERS[0].host, s.hostname, 'AAAA'))];
      checks.push(!a.length ? { id: 'host', label: 'Mail host address', status: 'fail', detail: `${s.hostname} does not resolve.`, fix: `Create an A record for ${s.hostname}${ip ? ` → ${ip}` : ''}.` }
        : ip && !a.includes(ip) ? { id: 'host', label: 'Mail host address', status: 'warn', detail: `${s.hostname} resolves to ${a.join(', ')}, not this server (${ip}).` }
        : { id: 'host', label: 'Mail host address', status: 'pass', detail: `${s.hostname} → ${a.join(', ')}` });
    } catch (e) { checks.push({ id: 'host', label: 'Mail host address', status: 'warn', detail: `Could not look up ${s.hostname}: ${(e as Error).message}` }); }
    const pre = await this.preflight();
    for (const c of pre.checks) if (['egress-25', 'ptr', 'blocklists'].includes(c.id)) checks.push(c);
    const smtp = await this.probes.smtp(MAIL_CONTAINER, 25, s.hostname).catch((e) => ({ ok: false, banner: '', starttls: false, error: (e as Error).message }));
    checks.push(smtp.ok
      ? { id: 'smtp', label: 'SMTP on port 25', status: smtp.starttls ? 'pass' : 'warn', detail: smtp.starttls ? `Greeting: ${smtp.banner}. STARTTLS is offered.` : `Greeting: ${smtp.banner}, but STARTTLS is not offered, so mail is sent unencrypted.` }
      : { id: 'smtp', label: 'SMTP on port 25', status: 'fail', detail: `The mail server does not answer on port 25 (${smtp.error ?? 'no greeting'}).` });
    checks.push({ id: 'tls-cert', label: 'Server certificate', status: 'info', detail: 'The mail server uses a self-signed certificate. Mail clients will ask you to trust it; delivery between servers still works.' });
    const failures = checks.filter((c) => c.status === 'fail').length, warnings = checks.filter((c) => c.status === 'warn').length;
    return { domain: d.name, summary: failures ? 'needs_attention' : warnings ? 'mostly_ready' : 'ready', failures, warnings, checks, disclaimer: DELIVERABILITY_DISCLAIMER };
  }

  // ---------------- webmail ----------------

  /**
   * Roundcube talks to the mail server over the private panel-mail network, where the server's certificate (self-signed, issued
   * for the public host name, not for "mail-server") cannot be verified, so verification is switched off for that one connection.
   * Roundcube's image only reads extra settings from files, and the panel cannot place files in a container, so the container's
   * start command writes the file and then hands over to the image's normal entrypoint.
   */
  static readonly WEBMAIL_START = [
    "mkdir -p /var/roundcube/config && printf '%s\\n' '<?php'",
    `'$config["imap_conn_options"] = ["ssl" => ["verify_peer" => false, "verify_peer_name" => false, "allow_self_signed" => true]];'`,
    `'$config["smtp_conn_options"] = ["ssl" => ["verify_peer" => false, "verify_peer_name" => false, "allow_self_signed" => true]];'`,
    `'$config["product_name"] = "Webmail";'`,
    '> /var/roundcube/config/panel.php && exec /docker-entrypoint.sh apache2-foreground',
  ].join(' ');

  private webmailSpec(s: MailServerRecord): RunSpec {
    return {
      command: ['sh', '-c', MailService.WEBMAIL_START],
      name: WEBMAIL_CONTAINER, image: this.env.WEBMAIL_IMAGE,
      env: {
        ROUNDCUBEMAIL_DB_TYPE: 'sqlite', ROUNDCUBEMAIL_DEFAULT_HOST: `ssl://${MAIL_CONTAINER}`, ROUNDCUBEMAIL_DEFAULT_PORT: '993',
        ROUNDCUBEMAIL_SMTP_SERVER: `ssl://${MAIL_CONTAINER}`, ROUNDCUBEMAIL_SMTP_PORT: '465', ROUNDCUBEMAIL_SMTP_USER: '%u', ROUNDCUBEMAIL_SMTP_PASS: '%p',
        ROUNDCUBEMAIL_SKIN: 'elastic', ROUNDCUBEMAIL_PLUGINS: 'archive,zipdownload', ROUNDCUBEMAIL_UPLOAD_MAX_FILESIZE: '25M',
      },
      volumes: [{ name: WEBMAIL_VOLUME, target: '/var/roundcube/db' }], restart: 'unless-stopped', memoryMb: 256,
      labels: { 'panel.service': 'webmail', 'panel.mail.host': s.hostname }, network: 'panel-apps', aliases: [WEBMAIL_ALIAS], extraNetworks: [MAIL_NETWORK],
    };
  }

  /** Starts Roundcube (once). Which host names serve it is a separate choice (setWebmailDomain). */
  async enableWebmail(actor: string) {
    const s = await this.serverOrThrow();
    if (s.status !== 'running') throw new ConflictException(`The mail server is ${s.status}`);
    if (!s.webmailEnabled) {
      const pulled = await viaAgent(() => this.agent.pullImage(this.env.WEBMAIL_IMAGE));
      if (!pulled.ok) throw new BadRequestException(pulled.error ?? 'Could not pull the webmail image');
      await this.agent.removeContainer(WEBMAIL_CONTAINER).catch(() => undefined);
      await viaAgent(() => this.agent.runContainer(this.webmailSpec(s)));
      await this.repo.updateServer({ webmailEnabled: true, webmailContainer: WEBMAIL_CONTAINER });
      await this.audit.record({ actorId: actor, action: 'mail.webmail.enabled', target: 'mail' });
    }
    return this.status();
  }
  async disableWebmail(actor: string) {
    const s = await this.repo.getServer(); if (!s?.webmailEnabled) return this.status();
    for (const d of await this.domains.listDomains()) if (d.isWebmail) await this.domains.updateDomain(d.id, { isWebmail: false });
    await this.nginx.apply(actor, 'webmail disabled').catch(() => undefined);
    await this.agent.removeContainer(WEBMAIL_CONTAINER).catch(() => undefined);
    await this.repo.updateServer({ webmailEnabled: false, webmailContainer: null });
    await this.audit.record({ actorId: actor, action: 'mail.webmail.disabled', target: 'mail' });
    return this.status();
  }
  /** Serves webmail on one of the panel's verified domains, e.g. webmail.example.com (its certificate is managed under SSL). */
  async setWebmailDomain(actor: string, domainId: string, enabled: boolean) {
    const s = await this.serverOrThrow();
    if (enabled && !s.webmailEnabled) throw new ConflictException('Turn webmail on first');
    const d = await this.domains.getDomain(domainId); if (!d) throw new NotFoundException('Domain not found');
    if (enabled) {
      if (d.status !== 'verified') throw new BadRequestException('Verify ownership of the domain first');
      if (d.isPanel || d.appId) throw new ConflictException(`${d.name} already serves ${d.isPanel ? 'the panel' : 'an application'}`);
    }
    await this.domains.updateDomain(d.id, { isWebmail: enabled });
    try { await this.nginx.apply(actor, `${enabled ? 'enabled' : 'disabled'} webmail on ${d.name}`); }
    catch (e) { await this.domains.updateDomain(d.id, { isWebmail: d.isWebmail }); throw e; }
    await this.audit.record({ actorId: actor, action: enabled ? 'mail.webmail.domain_on' : 'mail.webmail.domain_off', target: d.name });
    return { name: d.name, isWebmail: enabled };
  }
}
