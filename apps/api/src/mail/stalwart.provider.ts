import { parseBind } from '../dns/bind';
import type { DnsRecordSpec, ListInfo, MailBootstrapper, MailProvider, MailboxInfo, QueueItem } from './provider';

export class MailProviderError extends Error { constructor(m: string, public kind: 'unavailable' | 'rejected' = 'rejected') { super(m); this.name = 'MailProviderError'; } }

const USING = ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'];
type Json = Record<string, any>;

/**
 * Stalwart's management API is JMAP (`x:<Object>/get|set|query`). Notes learnt from the real server (v1.3):
 *  - credentials, aliases and recipients are maps, not lists (`{"0": {...}}`), so changes are patches on `credentials/0`;
 *  - an account has no "disabled" flag: suspending expires its password, which rejects every login immediately;
 *  - the DNS records of a domain come from its own `dnsZoneFile`, which reflects the keys the server actually signs with.
 */
export class StalwartProvider implements MailProvider, MailBootstrapper {
  constructor(private baseUrl: string, private username: string, private secret: string, private fetcher: typeof fetch = fetch) {}

  private async call(calls: [string, Json][]): Promise<Json[]> {
    let res: Response;
    try {
      res = await this.fetcher(`${this.baseUrl.replace(/\/$/, '')}/jmap/`, {
        method: 'POST', signal: AbortSignal.timeout(30_000),
        headers: { 'content-type': 'application/json', authorization: 'Basic ' + Buffer.from(`${this.username}:${this.secret}`).toString('base64') },
        body: JSON.stringify({ using: USING, methodCalls: calls.map(([m, a], i) => [m, a, `c${i}`]) }),
      });
    } catch { throw new MailProviderError('The mail server is not reachable', 'unavailable'); }
    if (res.status === 401 || res.status === 403) throw new MailProviderError('The mail server rejected the panel\'s credentials');
    if (!res.ok) throw new MailProviderError(`The mail server answered ${res.status}`, res.status >= 500 ? 'unavailable' : 'rejected');
    const body = (await res.json()) as { methodResponses?: [string, Json, string][] };
    return (body.methodResponses ?? []).map(([m, a]) => {
      if (m === 'error') throw new MailProviderError(String(a.description ?? a.type ?? 'The mail server reported an error'));
      return a;
    });
  }
  private async one(method: string, args: Json = {}): Promise<Json> { return (await this.call([[method, args]]))[0]; }

  /** Applies a /set response, turning any per-object failure into an error carrying the server's own explanation. */
  private static check(r: Json) {
    for (const k of ['notCreated', 'notUpdated', 'notDestroyed']) {
      const first = Object.values((r[k] ?? {}) as Json)[0] as Json | undefined;
      if (first) throw new MailProviderError(String(first.description ?? first.type ?? 'The mail server refused the change') + (first.properties ? ` (${(first.properties as string[]).join(', ')})` : ''));
    }
  }
  private async set(obj: string, args: Json): Promise<Json> { const r = await this.one(`x:${obj}/set`, args); StalwartProvider.check(r); return r; }
  private async getAll(obj: string, extra: Json = {}): Promise<Json[]> {
    const q = await this.one(`x:${obj}/query`, extra.filter ? { filter: extra.filter } : {});
    const ids = (q.ids ?? []) as string[];
    if (!ids.length) return [];
    return ((await this.one(`x:${obj}/get`, { ids, ...(extra.properties ? { properties: extra.properties } : {}) })).list ?? []) as Json[];
  }

  async ping() { await this.one('x:Bootstrap/get', { ids: ['singleton'] }).catch(async (e) => { if (e instanceof MailProviderError && e.kind === 'unavailable') throw e; await this.one('x:Domain/query', {}); }); }

  async bootstrap(i: { hostname: string; defaultDomain: string }) {
    const r = await this.one('x:Bootstrap/set', { update: { singleton: { defaultHostname: i.hostname, defaultDomain: i.defaultDomain, requestTlsCertificate: false, generateDkimKeys: true } } });
    StalwartProvider.check(r);
    const u = (r.updated?.singleton ?? {}) as Json;
    if (!u.username || !u.secret) throw new MailProviderError('The mail server did not return administrator credentials');
    return { username: String(u.username), secret: String(u.secret) };
  }

  async enableConsoleLogs() {
    const existing = await this.getAll('Tracer');
    if (existing.some((t) => t['@type'] === 'Stdout' && t.enable !== false)) return;
    await this.set('Tracer', { create: { t1: { '@type': 'Stdout', level: 'info', enable: true, ansi: false, multiline: false } } });
  }

  // ---- domains ----
  async addDomain(name: string) {
    // first-run setup already created the server's own default domain: adopt it instead of failing on a duplicate name
    const existing = (await this.getAll('Domain', { properties: ['name'] })).find((d) => String(d.name).toLowerCase() === name);
    if (existing) return { id: String(existing.id) };
    const r = await this.set('Domain', { create: { d1: { name, dkimManagement: { '@type': 'Automatic' }, dnsManagement: { '@type': 'Manual' }, certificateManagement: { '@type': 'Manual' } } } });
    return { id: String(r.created.d1.id) };
  }
  async removeDomain(id: string) { await this.set('Domain', { destroy: [id] }); }

  async dnsRecords(domainId: string, domain: string, hostname: string): Promise<DnsRecordSpec[]> {
    const g = (await this.one('x:Domain/get', { ids: [domainId], properties: ['name', 'dnsZoneFile'] })).list?.[0] as Json | undefined;
    if (!g?.dnsZoneFile) throw new MailProviderError('The mail server has no DNS records for this domain yet');
    const { records } = parseBind(String(g.dnsZoneFile), domain);
    const out: DnsRecordSpec[] = [];
    for (const r of records) {
      const name = r.name.replace(/\.$/, '').toLowerCase();
      const ttl = r.ttl ?? 3600;
      const type = r.type as DnsRecordSpec['type'];
      if (type === 'MX') out.push({ name, type, ttl, content: r.content, purpose: 'mx' });
      else if (type === 'TXT') {
        const c = r.content;
        if (/^"?v=spf1/i.test(c)) out.push({ name, type, ttl, content: c, purpose: 'spf' });
        else if (/^"?v=dmarc1/i.test(c)) out.push({ name, type, ttl, content: c, purpose: 'dmarc' });
        else if (name.includes('._domainkey.')) out.push({ name, type, ttl, content: c, purpose: 'dkim' });
      } else if (type === 'SRV') out.push({ name, type, ttl, content: r.content, purpose: 'srv' });
      else if (type === 'CNAME' && /^(autoconfig|autodiscover)\./.test(name)) out.push({ name, type, ttl, content: r.content, purpose: 'autoconfig' });
    }
    void hostname;
    return out;
  }
  async getCatchAll(domainId: string) { const d = (await this.one('x:Domain/get', { ids: [domainId], properties: ['catchAllAddress'] })).list?.[0] as Json | undefined; return d?.catchAllAddress ?? null; }
  async setCatchAll(domainId: string, address: string | null) { await this.set('Domain', { update: { [domainId]: { catchAllAddress: address } } }); }

  // ---- mailboxes ----
  private static mailbox(a: Json): MailboxInfo {
    const exp = a.credentials?.['0']?.expiresAt as string | null | undefined;
    const aliases = Object.values((a.aliases ?? {}) as Json).map((x: any) => `${x.name}@${x.__domain ?? ''}`);
    return {
      id: String(a.id), name: String(a.name), domainId: String(a.domainId), email: String(a.emailAddress ?? a.name),
      quotaBytes: a.quotas?.maxDiskQuota ?? null, usedBytes: Number(a.usedDiskQuota ?? 0), suspended: !!exp && Date.parse(exp) <= Date.now(), aliases,
    };
  }
  private static readonly ACCOUNT_PROPS = ['name', 'domainId', 'emailAddress', 'quotas', 'usedDiskQuota', 'credentials', 'aliases', 'description'];
  async listMailboxes(domainId?: string) {
    const rows = await this.getAll('Account', { properties: StalwartProvider.ACCOUNT_PROPS });
    const domains = new Map((await this.getAll('Domain', { properties: ['name'] })).map((d) => [String(d.id), String(d.name)]));
    return rows.filter((a) => a['@type'] !== 'Group' && a.emailAddress && (!domainId || a.domainId === domainId)).map((a) => {
      for (const x of Object.values((a.aliases ?? {}) as Json) as Json[]) x.__domain = domains.get(String(x.domainId)) ?? '';
      return StalwartProvider.mailbox(a);
    });
  }
  private async one1(id: string) { const m = (await this.listMailboxes()).find((x) => x.id === id); if (!m) throw new MailProviderError('Mailbox not found'); return m; }
  async createMailbox(i: { name: string; domainId: string; password: string; quotaBytes: number | null }) {
    const r = await this.set('Account', { create: { a1: { '@type': 'User', name: i.name, domainId: i.domainId, credentials: { '0': { '@type': 'Password', secret: i.password } }, roles: { '@type': 'User' }, ...(i.quotaBytes ? { quotas: { maxDiskQuota: i.quotaBytes } } : {}) } } });
    return this.one1(String(r.created.a1.id));
  }
  async setPassword(id: string, password: string) { await this.set('Account', { update: { [id]: { credentials: { '0': { '@type': 'Password', secret: password } } } } }); }
  async setQuota(id: string, quotaBytes: number | null) { await this.set('Account', { update: { [id]: { 'quotas/maxDiskQuota': quotaBytes } } }); }
  async setSuspended(id: string, suspended: boolean) { await this.set('Account', { update: { [id]: { 'credentials/0/expiresAt': suspended ? '2000-01-01T00:00:00Z' : null } } }); }
  async deleteMailbox(id: string) { await this.set('Account', { destroy: [id] }); }

  private async aliasKeys(mailboxId: string) { const a = (await this.one('x:Account/get', { ids: [mailboxId], properties: ['aliases'] })).list?.[0] as Json | undefined; return (a?.aliases ?? {}) as Record<string, Json>; }
  async addAlias(mailboxId: string, name: string, domainId: string) {
    const cur = await this.aliasKeys(mailboxId);
    if (Object.values(cur).some((x) => x.name === name && x.domainId === domainId)) return;
    let k = 0; while (String(k) in cur) k++;
    await this.set('Account', { update: { [mailboxId]: { [`aliases/${k}`]: { name, domainId, enable: true } } } });
  }
  async removeAlias(mailboxId: string, name: string, domainId: string) {
    const cur = await this.aliasKeys(mailboxId);
    const k = Object.keys(cur).find((x) => cur[x].name === name && cur[x].domainId === domainId);
    if (k === undefined) return;
    await this.set('Account', { update: { [mailboxId]: { [`aliases/${k}`]: null } } });
  }

  // ---- lists / forwarders ----
  private static list(l: Json, domains: Map<string, string>): ListInfo { return { id: String(l.id), name: String(l.name), domainId: String(l.domainId), email: `${l.name}@${domains.get(String(l.domainId)) ?? ''}`, recipients: Object.keys((l.recipients ?? {}) as Json) }; }
  async listLists(domainId?: string) {
    const domains = new Map((await this.getAll('Domain', { properties: ['name'] })).map((d) => [String(d.id), String(d.name)]));
    return (await this.getAll('MailingList')).filter((l) => !domainId || l.domainId === domainId).map((l) => StalwartProvider.list(l, domains));
  }
  async createList(i: { name: string; domainId: string; recipients: string[] }) {
    const r = await this.set('MailingList', { create: { l1: { name: i.name, domainId: i.domainId, recipients: Object.fromEntries(i.recipients.map((x) => [x, true])) } } });
    return (await this.listLists()).find((l) => l.id === String(r.created.l1.id))!;
  }
  async setListRecipients(id: string, recipients: string[]) { await this.set('MailingList', { update: { [id]: { recipients: Object.fromEntries(recipients.map((x) => [x, true])) } } }); }
  async deleteList(id: string) { await this.set('MailingList', { destroy: [id] }); }

  // ---- queue ----
  async listQueue(): Promise<QueueItem[]> {
    return (await this.getAll('QueuedMessage')).map((m) => ({
      id: String(m.id), from: String(m.returnPath ?? ''), size: Number(m.size ?? 0), nextRetry: m.nextRetry ?? null, createdAt: m.createdAt ?? null,
      recipients: Object.entries((m.recipients ?? {}) as Json).map(([address, v]: [string, any]) => ({ address, status: String(v?.status?.['@type'] ?? v?.status ?? 'scheduled') })),
    }));
  }
  async retryQueued(id: string) { await this.set('QueuedMessage', { update: { [id]: { nextRetry: new Date().toISOString().replace(/\.\d+Z$/, 'Z') } } }); }
  async deleteQueued(id: string) { await this.set('QueuedMessage', { destroy: [id] }); }
}
