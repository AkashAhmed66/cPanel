import type { DnsRecordSpec, ListInfo, MailBootstrapper, MailProvider, MailboxInfo, ProviderFactory, QueueItem } from '../src/mail/provider';
import { MailProviderError } from '../src/mail/stalwart.provider';
import type { MailProbes } from '../src/mail/probes';

/** In-memory stand-in for the mail server: the same shape of behaviour the real one showed (map-like aliases, expiring credentials, DKIM per domain). */
export class FakeMailServer {
  queueBusy = false; consoleLogs = false; bootstrapped = false; adminUser = 'admin@example.test'; adminSecret = 'perm-secret-xyz'; down = false; pingFailures = 0; bootstrapError?: string;
  domains = new Map<string, { id: string; name: string; catchAll: string | null }>();
  accounts = new Map<string, { id: string; name: string; domainId: string; password: string; quota: number | null; used: number; suspended: boolean; aliases: { name: string; domainId: string }[] }>();
  lists = new Map<string, { id: string; name: string; domainId: string; recipients: string[] }>();
  queue: QueueItem[] = []; n = 0; auths: string[] = []; bootstraps: { hostname: string; defaultDomain: string }[] = [];
  id() { return `id${++this.n}`; }
  domainName(id: string) { return [...this.domains.values()].find((d) => d.id === id)?.name ?? ''; }
}

export class FakeMailProvider implements MailProvider, MailBootstrapper {
  constructor(private s: FakeMailServer, private user: string, secret: string) {
    s.auths.push(`${user}:${secret}`);
    this.ok = s.bootstrapped ? user === s.adminUser && secret === s.adminSecret : user === 'admin';
  }
  private ok: boolean;
  private guard() { if (this.s.down) throw new MailProviderError('The mail server is not reachable', 'unavailable'); if (!this.ok) throw new MailProviderError('The mail server rejected the panel\'s credentials'); }
  async enableConsoleLogs() { this.guard(); if (this.s.bootstrapped && this.user === 'admin') throw new MailProviderError("The server is in bootstrap mode. Only the 'Bootstrap' object type can be accessed until the bootstrap process is complete."); this.s.consoleLogs = true; } // once setup is done, only the new administrator may change settings
  async ping() { if (this.s.down) throw new MailProviderError('The mail server is not reachable', 'unavailable'); if (this.s.pingFailures > 0) { this.s.pingFailures--; throw new MailProviderError('starting', 'unavailable'); } this.guard(); }
  async bootstrap(i: { hostname: string; defaultDomain: string }) { this.guard(); if (this.s.bootstrapError) throw new MailProviderError(this.s.bootstrapError); this.s.bootstrapped = true; this.s.bootstraps.push(i); if (!this.s.domains.has(i.defaultDomain)) this.s.domains.set(i.defaultDomain, { id: this.s.id(), name: i.defaultDomain, catchAll: null }); const dd = this.s.domains.get(i.defaultDomain)!; this.s.accounts.set('admin-acct', { id: 'admin-acct', name: 'admin', domainId: dd.id, password: this.s.adminSecret, quota: null, used: 0, suspended: false, aliases: [] }); return { username: this.s.adminUser, secret: this.s.adminSecret }; }

  async addDomain(name: string) { this.guard(); const ex = this.s.domains.get(name); if (ex) return { id: ex.id }; const d = { id: this.s.id(), name, catchAll: null }; this.s.domains.set(name, d); return { id: d.id }; }
  async removeDomain(id: string) { this.guard(); for (const [k, d] of this.s.domains) if (d.id === id) this.s.domains.delete(k); }
  async dnsRecords(_id: string, domain: string, hostname: string): Promise<DnsRecordSpec[]> {
    this.guard();
    return [
      { name: domain, type: 'MX', ttl: 3600, content: `10 ${hostname}.`, purpose: 'mx' },
      { name: domain, type: 'TXT', ttl: 3600, content: 'v=spf1 mx -all', purpose: 'spf' },
      { name: `202601e._domainkey.${domain}`, type: 'TXT', ttl: 3600, content: 'v=DKIM1; k=ed25519; p=ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnop0123456789=', purpose: 'dkim' },
      { name: `202601r._domainkey.${domain}`, type: 'TXT', ttl: 3600, content: `v=DKIM1; k=rsa; p=${'M'.repeat(392)}`, purpose: 'dkim' },
      { name: `_imaps._tcp.${domain}`, type: 'SRV', ttl: 3600, content: `0 1 993 ${hostname}.`, purpose: 'srv' },
      { name: `_submissions._tcp.${domain}`, type: 'SRV', ttl: 3600, content: `0 1 465 ${hostname}.`, purpose: 'srv' },
      { name: `_dmarc.${domain}`, type: 'TXT', ttl: 3600, content: `v=DMARC1; p=none; rua=mailto:postmaster@${domain}`, purpose: 'dmarc' },
    ];
  }
  async getCatchAll(id: string) { this.guard(); return [...this.s.domains.values()].find((d) => d.id === id)?.catchAll ?? null; }
  async setCatchAll(id: string, a: string | null) { this.guard(); const d = [...this.s.domains.values()].find((x) => x.id === id); if (d) d.catchAll = a; }

  private mb(a: (typeof this.s.accounts extends Map<string, infer V> ? V : never)): MailboxInfo {
    return { id: a.id, name: a.name, domainId: a.domainId, email: `${a.name}@${this.s.domainName(a.domainId)}`, quotaBytes: a.quota, usedBytes: a.used, suspended: a.suspended, aliases: a.aliases.map((x) => `${x.name}@${this.s.domainName(x.domainId)}`) };
  }
  async listMailboxes(domainId?: string) { this.guard(); return [...this.s.accounts.values()].filter((a) => !domainId || a.domainId === domainId).map((a) => this.mb(a)); }
  async createMailbox(i: { name: string; domainId: string; password: string; quotaBytes: number | null }) {
    this.guard(); const a = { id: this.s.id(), name: i.name, domainId: i.domainId, password: i.password, quota: i.quotaBytes, used: 0, suspended: false, aliases: [] }; this.s.accounts.set(a.id, a); return this.mb(a);
  }
  private acct(id: string) { const a = this.s.accounts.get(id); if (!a) throw new MailProviderError('Mailbox not found'); return a; }
  async setPassword(id: string, p: string) { this.guard(); this.acct(id).password = p; }
  async setQuota(id: string, q: number | null) { this.guard(); this.acct(id).quota = q; }
  async setSuspended(id: string, s: boolean) { this.guard(); this.acct(id).suspended = s; }
  async deleteMailbox(id: string) { this.guard(); this.acct(id); this.s.accounts.delete(id); }
  async addAlias(id: string, name: string, domainId: string) { this.guard(); const a = this.acct(id); if (!a.aliases.some((x) => x.name === name && x.domainId === domainId)) a.aliases.push({ name, domainId }); }
  async removeAlias(id: string, name: string, domainId: string) { this.guard(); const a = this.acct(id); a.aliases = a.aliases.filter((x) => !(x.name === name && x.domainId === domainId)); }

  private li(l: { id: string; name: string; domainId: string; recipients: string[] }): ListInfo { return { id: l.id, name: l.name, domainId: l.domainId, email: `${l.name}@${this.s.domainName(l.domainId)}`, recipients: [...l.recipients] }; }
  async listLists(domainId?: string) { this.guard(); return [...this.s.lists.values()].filter((l) => !domainId || l.domainId === domainId).map((l) => this.li(l)); }
  async createList(i: { name: string; domainId: string; recipients: string[] }) { this.guard(); const l = { id: this.s.id(), ...i }; this.s.lists.set(l.id, l); return this.li(l); }
  async setListRecipients(id: string, r: string[]) { this.guard(); this.s.lists.get(id)!.recipients = r; }
  async deleteList(id: string) { this.guard(); this.s.lists.delete(id); }

  async listQueue() { this.guard(); return this.s.queue.map((q) => ({ ...q })); }
  async retryQueued(id: string) { this.guard(); const q = this.s.queue.find((x) => x.id === id); if (!q) throw new MailProviderError('Message not found'); q.nextRetry = 'now'; }
  async deleteQueued(id: string) { this.guard(); if (this.s.queueBusy) throw new MailProviderError('The message is being delivered or modified, retry later.'); this.s.queue = this.s.queue.filter((x) => x.id !== id); }
}

export const fakeFactory = (s: FakeMailServer): ProviderFactory => (_url, user, secret) => new FakeMailProvider(s, user, secret);

export class FakeProbes implements MailProbes {
  egress = { ok: true } as { ok: boolean; error?: string }; ptrs: string[] = []; listed: string[] = [];
  smtpResult = { ok: true, banner: '220 mail.example.test Stalwart ESMTP', starttls: true } as { ok: boolean; banner: string; starttls: boolean; error?: string };
  ehlos: string[] = [];
  async smtp(_h: string, _p: number, ehlo: string) { this.ehlos.push(ehlo); return this.smtpResult; }
  async egress25() { return this.egress; }
  async ptr() { return this.ptrs; }
  async dnsbl() { return this.listed; }
}
