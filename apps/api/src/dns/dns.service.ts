import { BadRequestException, ConflictException, HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { Env } from '../config/env';
import { DNS_QUERY, DOMAIN_REPO, ENV, PDNS, SECRETS } from '../infra/tokens';
import type { DomainRepo } from '../domains/types';
import type { SecretService } from '../secrets/secret.service';
import { groupRRSets, parseBind, exportBind, BindParseError } from './bind';
import { DnsValidationError, MAX_TTL, RECORD_TYPES, ZONE_RE, qualifyName, relativeName, stripDot, unquoteTxt, validateRRSet, type RRSet, type RecordType } from './dns.validation';
import { PdnsError, PdnsUnavailableError, type PdnsApi, type PdnsChange } from './pdns.client';

/** Asks one DNS server about one name. Returns normalised answers ([] for "no such record"); throws on timeouts/errors. */
export type DnsQuery = (server: string, name: string, type: string) => Promise<string[]>;
export const PUBLIC_RESOLVERS = [{ label: 'Cloudflare (1.1.1.1)', host: '1.1.1.1' }, { label: 'Google (8.8.8.8)', host: '8.8.8.8' }];

export const settingsSchema = z.object({
  nameservers: z.array(z.string().trim().toLowerCase().regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\.?$/, 'invalid nameserver host name')).max(8).optional(),
  hostmaster: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/, 'hostmaster must be an email address').nullable().optional(),
}).strict();
export const rrsetSchema = z.object({
  name: z.string().max(253), type: z.enum(RECORD_TYPES), ttl: z.number().int().min(1).max(MAX_TTL).optional(),
  records: z.array(z.object({ content: z.string().min(1).max(5000), disabled: z.boolean().optional() })).min(1).max(100),
});

const SETTINGS_KEY = 'dns.settings';
export interface DnsSettings { nameservers: string[]; hostmaster: string | null }

/** Comparable form of record data, so answers from different servers can be matched. */
export function normalizeData(type: string, content: string): string {
  const c = content.trim();
  switch (type) {
    case 'TXT': return unquoteTxt(c);
    case 'CNAME': case 'NS': case 'PTR': return stripDot(c.toLowerCase());
    case 'MX': { const m = /^(\d+)\s+(\S+)$/.exec(c); return m ? `${m[1]} ${stripDot(m[2].toLowerCase())}` : c; }
    case 'SRV': { const p = c.split(/\s+/); return p.length === 4 ? `${p[0]} ${p[1]} ${p[2]} ${stripDot(p[3].toLowerCase())}` : c; }
    case 'AAAA': return c.toLowerCase();
    case 'SOA': { const p = c.split(/\s+/); return `${stripDot(p[0].toLowerCase())} ${stripDot((p[1] ?? '').toLowerCase())}`; }
    case 'CAA': { const m = /^(\d+)\s+(\S+)\s+"?(.*?)"?$/.exec(c); return m ? `${m[1]} ${m[2].toLowerCase()} "${m[3]}"` : c; }
    default: return c;
  }
}

@Injectable()
export class DnsService {
  constructor(@Inject(PDNS) private pdns: PdnsApi, @Inject(DOMAIN_REPO) private repo: DomainRepo, @Inject(SECRETS) private secrets: SecretService, @Inject(ENV) private env: Env, @Inject(DNS_QUERY) private query: DnsQuery, private audit: AuditService) {}

  /** Turns DNS-server failures into HTTP errors the UI can show. */
  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); }
    catch (e) {
      if (e instanceof PdnsUnavailableError) throw new HttpException(e.message, 503);
      if (e instanceof DnsValidationError || e instanceof BindParseError) throw new BadRequestException(e.message);
      if (e instanceof PdnsError) { if (e.status === 409) throw new ConflictException(e.message); throw new BadRequestException(e.message); }
      throw e;
    }
  }

  async settings(): Promise<DnsSettings> {
    const e = await this.repo.getSetting(SETTINGS_KEY);
    return { nameservers: [], hostmaster: null, ...(e ? (JSON.parse(this.secrets.decrypt(e)) as Partial<DnsSettings>) : {}) };
  }
  async saveSettings(actor: string, b: z.infer<typeof settingsSchema>) {
    const cur = await this.settings();
    const next: DnsSettings = { nameservers: (b.nameservers ?? cur.nameservers).map(stripDot), hostmaster: b.hostmaster === undefined ? cur.hostmaster : b.hostmaster };
    await this.repo.setSetting(SETTINGS_KEY, this.secrets.encrypt(JSON.stringify(next)));
    await this.audit.record({ actorId: actor, action: 'dns.settings.updated', meta: { nameservers: next.nameservers } });
    return next;
  }

  async status() {
    const s = await this.settings();
    try { const zones = await this.pdns.listZones(); return { available: true, zones: zones.length, publicIp: this.env.PANEL_PUBLIC_IP ?? null, ...s }; }
    catch (e) { if (e instanceof PdnsUnavailableError) return { available: false, zones: 0, publicIp: this.env.PANEL_PUBLIC_IP ?? null, error: e.message, ...s }; throw e; }
  }

  listZones() { return this.guard(async () => (await this.pdns.listZones()).sort((a, b) => a.name.localeCompare(b.name))); }

  private async zone(name: string) {
    const n = stripDot(name.toLowerCase());
    const z = await this.pdns.getZone(n);
    if (!z) throw new NotFoundException(`Zone ${n} not found`);
    return z;
  }

  async createZone(actor: string, rawName: string, opts: { nameservers?: string[] } = {}) {
    const name = stripDot(rawName.trim().toLowerCase());
    if (!ZONE_RE.test(name)) throw new BadRequestException('Enter a domain name such as example.com');
    const s = await this.settings();
    const ns = (opts.nameservers?.length ? opts.nameservers : s.nameservers.length ? s.nameservers : [`ns1.${name}`]).map((n) => stripDot(n.toLowerCase()));
    return this.guard(async () => {
      await this.pdns.createZone(name, ns);
      const changes: PdnsChange[] = [{ changetype: 'REPLACE', name, type: 'SOA', ttl: 3600, records: [{ content: `${ns[0]}. ${(s.hostmaster ?? `hostmaster@${name}`).replace('@', '.')}. 1 10800 3600 604800 3600`, disabled: false }] }];
      // a nameserver that lives inside the zone needs an address record, otherwise nobody can find it
      const ip = this.env.PANEL_PUBLIC_IP;
      if (ip) for (const n of ns) if (n === name || n.endsWith('.' + name)) changes.push({ changetype: 'REPLACE', name: n, type: ip.includes(':') ? 'AAAA' : 'A', ttl: 3600, records: [{ content: ip, disabled: false }] });
      await this.pdns.patchRRSets(name, changes);
      await this.audit.record({ actorId: actor, action: 'dns.zone.created', target: name, meta: { nameservers: ns } });
      return this.zoneView(name);
    });
  }

  async deleteZone(actor: string, name: string) {
    const n = stripDot(name.toLowerCase());
    await this.guard(async () => { await this.zone(n); await this.pdns.deleteZone(n); });
    await this.audit.record({ actorId: actor, action: 'dns.zone.deleted', target: n });
  }

  private view(zone: string, s: RRSet | { name: string; type: string; ttl: number; records: { content: string; disabled: boolean }[] }) {
    return { name: stripDot(s.name), label: relativeName(s.name, zone), type: s.type, ttl: s.ttl, records: s.records.map((r) => ({ content: r.content, disabled: r.disabled, display: s.type === 'TXT' ? unquoteTxt(r.content) : r.content })) };
  }

  async zoneView(name: string, filter: { q?: string; type?: string } = {}) {
    return this.guard(async () => {
      const z = await this.zone(name);
      const q = filter.q?.trim().toLowerCase(); const t = filter.type?.toUpperCase();
      const rows = z.rrsets.filter((s) => (!t || s.type === t) && (!q || s.name.toLowerCase().includes(q) || s.records.some((r) => r.content.toLowerCase().includes(q)))).map((s) => this.view(z.name, s));
      const order = (r: { type: string; label: string }) => (r.type === 'SOA' ? 0 : r.type === 'NS' && r.label === '@' ? 1 : 2);
      rows.sort((a, b) => order(a) - order(b) || (a.label === '@' ? -1 : b.label === '@' ? 1 : a.label.localeCompare(b.label)) || a.type.localeCompare(b.type));
      return { name: z.name, kind: z.kind, serial: z.serial, total: z.rrsets.length, rrsets: rows };
    });
  }

  async putRRSet(actor: string, zoneName: string, input: z.infer<typeof rrsetSchema>) {
    return this.guard(async () => {
      const z = await this.zone(zoneName);
      const set = validateRRSet(z.name, { ...input, type: input.type as RecordType }, z.rrsets);
      await this.pdns.patchRRSets(z.name, [{ changetype: 'REPLACE', ...set, name: stripDot(set.name) }]);
      await this.audit.record({ actorId: actor, action: 'dns.record.set', target: z.name, meta: { name: set.name, type: set.type, count: set.records.length } });
      return this.view(z.name, { ...set, name: stripDot(set.name) });
    });
  }

  async deleteRRSet(actor: string, zoneName: string, rawName: string, type: string) {
    return this.guard(async () => {
      const z = await this.zone(zoneName);
      const t = type.toUpperCase();
      if (!RECORD_TYPES.includes(t as RecordType)) throw new BadRequestException('Unsupported record type');
      if (t === 'SOA') throw new BadRequestException('The SOA record cannot be deleted');
      const name = qualifyName(rawName, z.name);
      if (!z.rrsets.some((s) => stripDot(s.name) === name && s.type === t)) throw new NotFoundException('Record not found');
      await this.pdns.patchRRSets(z.name, [{ changetype: 'DELETE', name, type: t }]);
      await this.audit.record({ actorId: actor, action: 'dns.record.deleted', target: z.name, meta: { name, type: t } });
    });
  }

  async exportZone(name: string) { return this.guard(async () => { const z = await this.zone(name); return exportBind(z.name, z.rrsets); }); }

  /** Imports a BIND zone file. All-or-nothing: nothing is changed unless every record validates. SOA is skipped (the server manages the serial). */
  async importZone(actor: string, zoneName: string, text: string, mode: 'merge' | 'replace') {
    if (text.length > 2_000_000) throw new BadRequestException('The zone file is too large (2 MB max)');
    return this.guard(async () => {
      const z = await this.zone(zoneName);
      const { records, skipped } = parseBind(text, z.name);
      const groups = groupRRSets(records.filter((r) => r.type !== 'SOA'));
      if (records.some((r) => r.type === 'SOA')) skipped.push({ line: records.find((r) => r.type === 'SOA')!.line, reason: 'the SOA record is managed by the server and was not imported' });
      const working: RRSet[] = z.rrsets.map((s) => ({ ...s }));
      const errors: string[] = []; const sets: RRSet[] = [];
      for (const g of groups) {
        try {
          const v = validateRRSet(z.name, { name: g.name, type: g.type, ttl: g.ttl, records: g.contents.map((content) => ({ content })) }, working.filter((w) => !(stripDot(w.name) === g.name && w.type === g.type)));
          const i = working.findIndex((w) => stripDot(w.name) === g.name && w.type === g.type);
          if (i >= 0) working[i] = v; else working.push(v);
          sets.push(v);
        } catch (e) { errors.push(`${g.name} ${g.type}: ${(e as Error).message}`); }
      }
      if (errors.length) throw new BadRequestException(`Nothing was imported. ${errors.slice(0, 10).join(' | ')}${errors.length > 10 ? ` (+${errors.length - 10} more)` : ''}`);
      const existing = new Map(z.rrsets.map((s) => [`${stripDot(s.name)}|${s.type}`, s]));
      const changes: PdnsChange[] = sets.map((s) => ({ changetype: 'REPLACE' as const, ...s, name: stripDot(s.name) }));
      let removed = 0;
      if (mode === 'replace') {
        const keep = new Set(sets.map((s) => `${stripDot(s.name)}|${s.type}`));
        for (const s of z.rrsets) { const k = `${stripDot(s.name)}|${s.type}`; if (keep.has(k) || s.type === 'SOA' || (s.type === 'NS' && stripDot(s.name) === z.name && !sets.some((x) => x.type === 'NS' && stripDot(x.name) === z.name))) continue; changes.push({ changetype: 'DELETE', name: stripDot(s.name), type: s.type }); removed++; }
      }
      if (changes.length) await this.pdns.patchRRSets(z.name, changes);
      const updated = sets.filter((s) => existing.has(`${stripDot(s.name)}|${s.type}`)).length;
      await this.audit.record({ actorId: actor, action: 'dns.zone.imported', target: z.name, meta: { mode, added: sets.length - updated, updated, removed } });
      return { added: sets.length - updated, updated, removed, skipped };
    });
  }

  // ---- propagation & delegation ----

  private async serversFor() { return [{ label: 'This server (PowerDNS)', host: 'authoritative' }, ...PUBLIC_RESOLVERS]; }

  async check(zoneName: string, rawName: string, type: string) {
    return this.guard(async () => {
      const z = await this.zone(zoneName); const t = type.toUpperCase();
      if (!RECORD_TYPES.includes(t as RecordType)) throw new BadRequestException('Unsupported record type');
      const name = qualifyName(rawName, z.name);
      const rr = z.rrsets.find((s) => stripDot(s.name) === name && s.type === t);
      const expected = (rr?.records ?? []).filter((r) => !r.disabled).map((r) => normalizeData(t, r.content)).sort();
      const results = await Promise.all((await this.serversFor()).map(async (srv) => {
        try {
          const answers = (await this.query(srv.host, name, t)).map((a) => normalizeData(t, a)).sort();
          const status = !answers.length ? 'missing' : JSON.stringify(answers) === JSON.stringify(expected) ? 'match' : 'differs';
          return { server: srv.label, answers, status };
        } catch (e) { return { server: srv.label, answers: [] as string[], status: 'error', error: (e as Error).message }; }
      }));
      return { name, type: t, expected, results, propagated: expected.length > 0 && results.every((r) => r.status === 'match') };
    });
  }

  /** Is the registrar pointing at our nameservers, and do in-zone nameservers have glue? */
  async delegation(zoneName: string) {
    return this.guard(async () => {
      const z = await this.zone(zoneName);
      const ns = z.rrsets.find((s) => s.type === 'NS' && stripDot(s.name) === z.name);
      const expected = (ns?.records ?? []).filter((r) => !r.disabled).map((r) => stripDot(r.content.toLowerCase())).sort();
      let actual: string[] = []; let lookupError: string | null = null;
      try { actual = (await this.query(PUBLIC_RESOLVERS[0].host, z.name, 'NS')).map((n) => stripDot(n.toLowerCase())).sort(); } catch (e) { lookupError = (e as Error).message; }
      const overlap = actual.filter((a) => expected.includes(a)).length;
      const status = lookupError ? 'unknown' : !actual.length ? 'not_delegated' : overlap === expected.length && actual.length === expected.length ? 'delegated' : overlap > 0 ? 'partial' : 'not_delegated';
      const glue = await Promise.all(expected.filter((h) => h === z.name || h.endsWith('.' + z.name)).map(async (host) => {
        const addrs = z.rrsets.filter((s) => stripDot(s.name) === host && (s.type === 'A' || s.type === 'AAAA')).flatMap((s) => s.records.filter((r) => !r.disabled).map((r) => r.content));
        let published: string[] = [];
        try { published = [...(await this.query(PUBLIC_RESOLVERS[0].host, host, 'A')), ...(await this.query(PUBLIC_RESOLVERS[0].host, host, 'AAAA'))]; } catch { /* unknown */ }
        return { host, addresses: addrs, hasAddress: addrs.length > 0, published, publishedMatches: addrs.length > 0 && addrs.every((a) => published.includes(a)) };
      }));
      const issues: string[] = [];
      if (!expected.length) issues.push('The zone has no NS records.');
      if (expected.length === 1) issues.push('Registrars usually require at least two nameservers; add a second NS record for redundancy.');
      for (const g of glue) { if (!g.hasAddress) issues.push(`${g.host} is inside this zone but has no A/AAAA record. Add one, then register it as a glue record at your registrar.`); else if (!g.publishedMatches) issues.push(`Register ${g.host} → ${g.addresses.join(', ')} as a glue record (child nameserver) at your registrar.`); }
      if (status === 'not_delegated' && expected.length) issues.push(`Set the nameservers for ${z.name} at your registrar to: ${expected.join(', ')}.`);
      if (status === 'partial') issues.push(`The registrar lists ${actual.join(', ')}; it should list exactly ${expected.join(', ')}.`);
      return { zone: z.name, status, expected, actual, glue, issues, lookupError, registrar: { nameservers: expected, glue: glue.filter((g) => g.addresses.length).map((g) => ({ host: g.host, addresses: g.addresses })) } };
    });
  }

  /** Names of all hosted zones, or [] when the DNS server is not available. */
  async zoneNames(): Promise<string[]> {
    try { return (await this.pdns.listZones()).map((z) => z.name); } catch (e) { if (e instanceof PdnsUnavailableError) return []; throw e; }
  }

  /** The hosted zone that contains `name` (longest match), or null if the domain's DNS is not on this server. */
  async hostedZoneFor(name: string): Promise<string | null> {
    let zones: { name: string }[];
    try { zones = await this.pdns.listZones(); } catch (e) { if (e instanceof PdnsUnavailableError) return null; throw e; }
    const n = stripDot(name.toLowerCase());
    return zones.map((z) => z.name).filter((z) => n === z || n.endsWith('.' + z)).sort((a, b) => b.length - a.length)[0] ?? null;
  }
}
